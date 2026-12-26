import { convertFileSrc } from "@tauri-apps/api/core";
import { Merge, Plus, Redo2, Scissors, Trash2, Undo2 } from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { getDictionary, normalizeUiLanguage } from "../i18n";
import {
  formatShortcutForDisplay,
  resolveEffectiveShortcuts,
} from "../lib/shortcuts";
import { isTauriRuntime } from "../lib/subtitleUtils";
import {
  prepareAudioPlaybackUrl,
  prepareAudioWaveform,
  readAudioPlaybackBytes,
} from "../lib/tauri";
import {
  DENSE_TIMELINE_DOM_CLIP_LIMIT,
  MAX_TIMELINE_ZOOM_PCT,
  MEDIA_BIN_DRAG_MIME,
  MIN_TIMELINE_ZOOM_PCT,
  clearMediaSession,
  computeButtonZoomPct,
  computeFollowPlayheadScrollLeft,
  computeSafeCanvasSize,
  computeVisibleTimeWindow,
  computeWheelZoomPct,
  findClipForTime,
  findCueForTime,
  formatRulerTimestamp,
  getEffectiveTimelineClips,
  getTimelineClipsTotalDurationMs,
  getVisibleCueRange,
  inferAudioMimeType,
  isAnyModalOpen,
  isTextEntryElement,
  parseMediaBinDragPayload,
  resolveTimelineMediaState,
  shouldCaptureTimelineSpace,
  shouldDecodeIntoWebAudio,
} from "../lib/timelineUtils";
import { useAppStore } from "../stores/appStore";
import type {
  JobPhase,
  PlaybackMediaSource,
  SubtitleCue,
  TimelineAudioClip,
} from "../types/models";

const PROCESSING_PHASES = new Set<JobPhase>([
  "queued",
  "convertingAudio",
  "transcribing",
  "segmenting",
  "translating",
  "polishing",
]);

const FRAME_STEP_MS = 40; // 1 frame @ 25fps
const LARGE_JUMP_MS = 1000; // 1 second jump
const MIN_SPLIT_MARGIN_MS = 80;
const WAVEFORM_TARGET_BUCKETS = 2000;

interface TrackState {
  mp3: { muted: boolean; locked: boolean };
  original: { hidden: boolean; locked: boolean };
  prevod: { hidden: boolean; locked: boolean };
}

interface TrimDragState {
  cueId: number;
  edge: "start" | "end";
  startClientX: number;
  origStartMs: number;
  origEndMs: number;
  contentWidthPx: number;
  previewStartMs: number;
  previewEndMs: number;
}

type PendingClipAction =
  | { type: "reorder"; fromIdx: number; toIdx: number }
  | { type: "remove"; clipId: string; fileName: string };

interface CachedMediaSource extends PlaybackMediaSource {
  isBlobUrl?: boolean;
}

function formatTimecode(ms: number, showHours: boolean): string {
  const safe = Math.max(0, Math.round(ms));
  const hours = Math.floor(safe / 3_600_000);
  const mins = Math.floor((safe % 3_600_000) / 60_000);
  const secs = Math.floor((safe % 60_000) / 1000);
  const cs = Math.floor((safe % 1000) / 10);
  const hh = showHours ? String(hours).padStart(2, "0") : "00";
  return `${hh}:${String(mins).padStart(2, "0")}:${String(secs).padStart(
    2,
    "0",
  )}.${String(cs).padStart(2, "0")}`;
}

function formatRulerSec(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function buildDemoWavBuffer(
  durationMs: number,
  cues: SubtitleCue[],
): ArrayBuffer {
  const sampleRate = 16000;
  const clampedMs = Math.max(2000, Math.min(durationMs, 120000));
  const numSamples = Math.floor((clampedMs / 1000) * sampleRate);
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);

  for (let i = 0; i < numSamples; i += 1) {
    const tSec = i / sampleRate;
    const tMs = tSec * 1000;
    const active = cues.find((c) => tMs >= c.startMs && tMs <= c.endMs);
    let sample = 0;
    if (active) {
      const spanSec = Math.max(0.1, (active.endMs - active.startMs) / 1000);
      const posSec = tSec - active.startMs / 1000;
      const env = Math.sin(
        Math.min(1, Math.min(posSec * 8, (spanSec - posSec) * 8)) *
          (Math.PI / 2),
      );
      const baseHz = 185 + ((active.id * 29) % 75);
      const wave =
        0.55 * Math.sin(2 * Math.PI * baseHz * tSec) +
        0.3 * Math.sin(2 * Math.PI * baseHz * 1.498 * tSec);
      sample = Math.round(wave * env * 0.14 * 32767);
    }
    view.setInt16(44 + i * 2, sample, true);
  }
  return buffer;
}

export function WaveformTimeline() {
  const config = useAppStore((s) => s.config);
  const batchQueue = useAppStore((s) => s.batchQueue);
  const activeJobId = useAppStore((s) => s.activeJobId);
  const activeProject = useAppStore((s) => s.activeProject);
  const activeCueId = useAppStore((s) => s.activeCueId);
  const jobOptions = useAppStore((s) => s.jobOptions);
  const playbackRequest = useAppStore((s) => s.playbackRequest);
  const canUndo = useAppStore((s) => s.canUndo);
  const canRedo = useAppStore((s) => s.canRedo);

  const setActiveCueId = useAppStore((s) => s.setActiveCueId);
  const playCueSegment = useAppStore((s) => s.playCueSegment);
  const updateCue = useAppStore((s) => s.updateCue);
  const splitCueAtMidpoint = useAppStore((s) => s.splitCueAtMidpoint);
  const mergeCueWithNext = useAppStore((s) => s.mergeCueWithNext);
  const deleteCueById = useAppStore((s) => s.deleteCueById);
  const addCueAtEnd = useAppStore((s) => s.addCueAtEnd);
  const undoCueEdit = useAppStore((s) => s.undoCueEdit);
  const redoCueEdit = useAppStore((s) => s.redoCueEdit);
  const updateConfig = useAppStore((s) => s.updateConfig);
  const addMediaToTimeline = useAppStore((s) => s.addMediaToTimeline);
  const reorderTimelineClips = useAppStore((s) => s.reorderTimelineClips);
  const removeTimelineClip = useAppStore((s) => s.removeTimelineClip);
  const updateTimelineClipDuration = useAppStore(
    (s) => s.updateTimelineClipDuration,
  );

  const followPlayhead = config.followPlayhead !== false;
  const followPlayheadRef = useRef(followPlayhead);
  followPlayheadRef.current = followPlayhead;

  const lang = normalizeUiLanguage(config.uiLanguage);
  const t = getDictionary(lang);
  const playerDict = t.player as unknown as Record<string, unknown>;
  const isMac =
    typeof navigator !== "undefined" &&
    /mac/i.test(navigator.platform || navigator.userAgent || "");
  const effectiveShortcuts = useMemo(
    () => resolveEffectiveShortcuts(config.shortcuts),
    [config.shortcuts],
  );
  const fmtTooltip = useCallback(
    (label: string, actionId: keyof typeof effectiveShortcuts) => {
      const cleaned = label.replace(/\s*\([^)]*\)\s*$/, "").trim();
      const sc = formatShortcutForDisplay(effectiveShortcuts[actionId], isMac);
      return sc ? `${cleaned} (${sc})` : cleaned;
    },
    [effectiveShortcuts, isMac],
  );
  const lowConfLabel =
    typeof playerDict.lowConfidenceCue === "string" &&
    playerDict.lowConfidenceCue.length > 0
      ? playerDict.lowConfidenceCue
      : lang === "en"
        ? "Low ASR confidence"
        : "Niska ASR pouzdanost";
  const playPauseLabel =
    typeof playerDict.playPauseTooltip === "string" &&
    playerDict.playPauseTooltip.length > 0
      ? playerDict.playPauseTooltip
      : lang === "en"
        ? "Play / Pause"
        : "Pusti / Pauziraj";

  const selectedQueueItem = useMemo(
    () =>
      activeJobId
        ? (batchQueue.find((q) => q.jobId === activeJobId) ?? null)
        : null,
    [batchQueue, activeJobId],
  );

  const mediaState = useMemo(
    () => resolveTimelineMediaState({ activeProject, selectedQueueItem }),
    [activeProject, selectedQueueItem],
  );
  const { hasLoadedProjectOrFile, hasAudioSource, audioPath, audioFileName } =
    mediaState;
  const hasLoadedRef = useRef(hasLoadedProjectOrFile);
  hasLoadedRef.current = hasLoadedProjectOrFile;

  const [zoomPct, setZoomPct] = useState(MIN_TIMELINE_ZOOM_PCT);
  const zoomPctRef = useRef(zoomPct);
  zoomPctRef.current = zoomPct;
  const renderedZoomPctRef = useRef(zoomPct);
  const pendingZoomAnchorRef = useRef<{
    timeRatio: number;
    cursorX: number;
  } | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const [canSplitAtPlayhead, setCanSplitAtPlayhead] = useState(false);
  const [visibleWindow, setVisibleWindow] = useState<{
    startMs: number;
    endMs: number;
  }>({ startMs: 0, endMs: 0 });
  const [liveAudioDurationMs, setLiveAudioDurationMs] = useState(0);
  const [waveformVersion, setWaveformVersion] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(1000);
  const viewportWidthRef = useRef(viewportWidth);
  viewportWidthRef.current = viewportWidth;
  const [viewportHeight, setViewportHeight] = useState(200);
  const [canvasResizeTick, setCanvasResizeTick] = useState(0);
  const [trimDrag, setTrimDrag] = useState<TrimDragState | null>(null);
  const trimDragRef = useRef<TrimDragState | null>(null);
  const [isMediaDropActive, setIsMediaDropActive] = useState(false);
  const [draggedClipIdx, setDraggedClipIdx] = useState<number | null>(null);
  const [dropTargetClipIdx, setDropTargetClipIdx] = useState<number | null>(
    null,
  );
  const [pendingClipAction, setPendingClipAction] =
    useState<PendingClipAction | null>(null);
  const [tracks, setTracks] = useState<TrackState>({
    mp3: { muted: false, locked: false },
    original: { hidden: false, locked: false },
    prevod: { hidden: false, locked: false },
  });

  // Per-clip caches for multi-clip peaks, loopback/blob URLs, and decoded AudioBuffers
  const peaksCacheRef = useRef<
    Map<string, { peaks: Float32Array; durationMs: number }>
  >(new Map());
  const mediaSourceCacheRef = useRef<Map<string, CachedMediaSource>>(new Map());
  const webAudioBufferCacheRef = useRef<Map<string, AudioBuffer>>(new Map());
  const clipLoadPromisesRef = useRef<Map<string, Promise<AudioBuffer | null>>>(
    new Map(),
  );

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const webAudioCtxRef = useRef<AudioContext | null>(null);
  const webAudioSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const webAudioGainRef = useRef<GainNode | null>(null);
  const webAudioStartCtxTimeRef = useRef(0);
  const webAudioStartGlobalMsRef = useRef(0);
  const webAudioCoveredUntilMsRef = useRef(0);
  const webAudioRequestIdRef = useRef(0);

  const activeHtmlClipIndexRef = useRef<number>(-1);
  const activeHtmlClipPathRef = useRef<string>("");
  const htmlAudioSwitchSeqRef = useRef<number>(0);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const rulerRef = useRef<HTMLDivElement | null>(null);
  const clipBlockElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const clipCanvasElsRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const laneOriginalRef = useRef<HTMLDivElement | null>(null);
  const lanePrevodRef = useRef<HTMLDivElement | null>(null);
  const origOverviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevOverviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const playheadElRef = useRef<HTMLDivElement | null>(null);
  const timecodeCurRef = useRef<HTMLSpanElement | null>(null);

  const playheadRef = useRef(0);
  const canSplitAtPlayheadRef = useRef(false);
  const segmentEndMsRef = useRef<number | null>(null);
  const scrubbingRef = useRef(false);
  const allowHtmlAudioPlaybackRef = useRef(false);
  const pendingHtmlAudioSeekSecRef = useRef<number | null>(null);
  const pendingHtmlAudioSeekDeadlineRef = useRef<number>(0);
  const userManualScrollDuringPlayRef = useRef(false);
  const ignoreNextScrollEventRef = useRef(false);
  const scrollWindowRafRef = useRef<number | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const lastRafTickRef = useRef<number>(0);
  const lastResetJobIdRef = useRef<string | null>(null);
  const lastResetPhaseRef = useRef<JobPhase | null>(null);
  const lastResetCueCountRef = useRef<number>(0);
  const lastHandledPlaybackRequestRef = useRef<typeof playbackRequest>(null);

  const cues = activeProject?.cues ?? [];
  const cuesRef = useRef(cues);
  cuesRef.current = cues;
  const activeCueIdRef = useRef(activeCueId);
  activeCueIdRef.current = activeCueId;
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;

  const effectiveClips = useMemo<TimelineAudioClip[]>(() => {
    const projectClips = getEffectiveTimelineClips(activeProject);
    if (projectClips.length > 0) {
      let cursorMs = 0;
      return projectClips.map((clip) => {
        const cachedDur =
          peaksCacheRef.current.get(clip.audioPath)?.durationMs ?? 0;
        const durationMs =
          clip.durationMs > 0
            ? clip.durationMs
            : cachedDur > 0
              ? cachedDur
              : liveAudioDurationMs > 0 && projectClips.length === 1
                ? liveAudioDurationMs
                : 0;
        const gapBeforeMs = Math.max(0, clip.gapBeforeMs || 0);
        const timelineStartMs = cursorMs + gapBeforeMs;
        cursorMs = timelineStartMs + durationMs;
        return {
          ...clip,
          timelineStartMs,
          durationMs,
          gapBeforeMs,
        };
      });
    }
    if (hasAudioSource && audioPath && audioFileName) {
      const cachedDur = peaksCacheRef.current.get(audioPath)?.durationMs ?? 0;
      const durationMs =
        cachedDur > 0 ? cachedDur : Math.max(liveAudioDurationMs, 0);
      return [
        {
          clipId: "clip-queued-preview",
          audioPath,
          audioFileName,
          timelineStartMs: 0,
          durationMs,
          gapBeforeMs: 0,
        },
      ];
    }
    return [];
  }, [
    activeProject,
    hasAudioSource,
    audioPath,
    audioFileName,
    liveAudioDurationMs,
    waveformVersion,
  ]);

  const effectiveClipsRef = useRef(effectiveClips);
  effectiveClipsRef.current = effectiveClips;

  const cueByIdMap = useMemo(() => {
    const map = new Map<number, SubtitleCue>();
    for (const c of cues) {
      map.set(c.id, c);
    }
    return map;
  }, [cues]);

  const maxCueEndMs = useMemo(
    () => cues.reduce((max, c) => Math.max(max, c.endMs), 0),
    [cues],
  );
  const clipsTotalDurationMs = useMemo(
    () => getTimelineClipsTotalDurationMs(effectiveClips),
    [effectiveClips],
  );
  const actualAudioDurationMs = useMemo(() => {
    if (!hasLoadedProjectOrFile) return 0;
    if (clipsTotalDurationMs > 0) return clipsTotalDurationMs;
    if (liveAudioDurationMs > 0) return liveAudioDurationMs;
    return Math.max(activeProject?.durationMs ?? 0, maxCueEndMs, 1000);
  }, [
    hasLoadedProjectOrFile,
    clipsTotalDurationMs,
    liveAudioDurationMs,
    activeProject?.durationMs,
    maxCueEndMs,
  ]);
  const audioEndMs = useMemo(() => {
    if (!hasLoadedProjectOrFile) return 0;
    return Math.max(
      clipsTotalDurationMs,
      activeProject?.durationMs ?? 0,
      liveAudioDurationMs,
      maxCueEndMs,
      1000,
    );
  }, [
    hasLoadedProjectOrFile,
    clipsTotalDurationMs,
    activeProject?.durationMs,
    liveAudioDurationMs,
    maxCueEndMs,
  ]);
  const totalMs = useMemo(() => {
    if (!hasLoadedProjectOrFile) return 0;
    return Math.max(Math.round(audioEndMs * 1.04), maxCueEndMs + 500, 1000);
  }, [hasLoadedProjectOrFile, audioEndMs, maxCueEndMs]);

  const audioEndMsRef = useRef(audioEndMs);
  audioEndMsRef.current = audioEndMs;
  const totalMsRef = useRef(totalMs);
  totalMsRef.current = totalMs;

  const activeCue = useMemo(() => {
    if (cues.length === 0 || activeCueId === null) return null;
    return cueByIdMap.get(activeCueId) ?? null;
  }, [cues.length, cueByIdMap, activeCueId]);

  const updateVisibleWindow = useCallback(() => {
    const totMs = totalMsRef.current;
    if (!hasLoadedRef.current || totMs <= 0) {
      setVisibleWindow((prev) =>
        prev.startMs === 0 && prev.endMs === 0
          ? prev
          : { startMs: 0, endMs: 0 },
      );
      return;
    }
    const vp = viewportRef.current;
    const vpWidth = Math.max(300, vp?.clientWidth ?? viewportWidthRef.current);
    const contentWidthPx = vpWidth * (zoomPctRef.current / 100);
    const next = computeVisibleTimeWindow({
      scrollLeft: vp?.scrollLeft ?? 0,
      viewportWidthPx: vpWidth,
      contentWidthPx,
      totalMs: totMs,
    });
    setVisibleWindow((prev) =>
      prev.startMs === next.startMs && prev.endMs === next.endMs ? prev : next,
    );
  }, []);

  const syncPlayheadDom = useCallback((ms: number) => {
    const loaded = hasLoadedRef.current;
    const totMs = totalMsRef.current;
    const safeMs = loaded ? Math.max(0, ms) : 0;
    const pct =
      loaded && totMs > 0
        ? Math.max(0, Math.min(100, (safeMs / totMs) * 100))
        : 0;
    if (playheadElRef.current) {
      playheadElRef.current.style.left = `${pct}%`;
    }
    if (timecodeCurRef.current) {
      timecodeCurRef.current.textContent = loaded
        ? formatTimecode(safeMs, totMs >= 3_600_000)
        : "00:00:00.00";
    }
    const hit = loaded ? findCueForTime(cuesRef.current, safeMs, false) : null;
    const nextSplit = Boolean(
      hit &&
        safeMs >= hit.startMs + MIN_SPLIT_MARGIN_MS &&
        safeMs <= hit.endMs - MIN_SPLIT_MARGIN_MS,
    );
    if (nextSplit !== canSplitAtPlayheadRef.current) {
      canSplitAtPlayheadRef.current = nextSplit;
      setCanSplitAtPlayhead(nextSplit);
    }
  }, []);

  const applyPendingHtmlAudioSeek = useCallback((el: HTMLAudioElement) => {
    if (!allowHtmlAudioPlaybackRef.current) {
      return;
    }
    const pendingSeek = pendingHtmlAudioSeekSecRef.current;
    if (pendingSeek === null) {
      return;
    }
    const bounded =
      Number.isFinite(el.duration) && el.duration > 0
        ? Math.min(el.duration, pendingSeek)
        : pendingSeek;
    if (Math.abs(el.currentTime - bounded) <= 0.35) {
      pendingHtmlAudioSeekSecRef.current = null;
      return;
    }
    if (el.seeking) {
      return;
    }
    try {
      el.currentTime = bounded;
      if (Math.abs(el.currentTime - bounded) <= 0.35) {
        pendingHtmlAudioSeekSecRef.current = null;
      }
    } catch {
      // Wait for loadedmetadata/canplay when media element becomes seekable
    }
  }, []);

  const detachHtmlAudioElement = useCallback((el: HTMLAudioElement | null) => {
    allowHtmlAudioPlaybackRef.current = false;
    pendingHtmlAudioSeekSecRef.current = null;
    pendingHtmlAudioSeekDeadlineRef.current = 0;
    activeHtmlClipIndexRef.current = -1;
    activeHtmlClipPathRef.current = "";
    htmlAudioSwitchSeqRef.current += 1;
    if (el) {
      el.pause();
      if (el.hasAttribute("src") || el.src) {
        el.removeAttribute("src");
        el.load();
      }
    }
    clearMediaSession();
  }, []);

  const suspendWebAudioContext = useCallback(() => {
    const ctx = webAudioCtxRef.current;
    if (ctx && ctx.state === "running") {
      void ctx.suspend().catch(() => {});
    }
  }, []);

  const ensureAudioContext = useCallback((): AudioContext | null => {
    if (typeof AudioContext === "undefined") {
      return null;
    }
    if (!webAudioCtxRef.current || webAudioCtxRef.current.state === "closed") {
      webAudioCtxRef.current = new AudioContext();
    }
    return webAudioCtxRef.current;
  }, []);

  const stopWebAudioSources = useCallback((invalidatePending = true) => {
    if (invalidatePending) {
      webAudioRequestIdRef.current += 1;
    }
    for (const src of webAudioSourcesRef.current) {
      src.onended = null;
      try {
        src.stop();
      } catch {
        // Ignore stop errors if already ended
      }
      try {
        src.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    webAudioSourcesRef.current = [];
    webAudioCoveredUntilMsRef.current = 0;
    if (webAudioGainRef.current) {
      try {
        webAudioGainRef.current.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      webAudioGainRef.current = null;
    }
  }, []);

  /**
   * Sample-accurate multi-clip Web Audio scheduler:
   * Schedules clip `k` at `offsetSec` and lookahead-schedules any contiguous following clips
   * whose `AudioBuffer` is decoded onto the exact same `AudioContext` clock.
   */
  const startWebAudioAtGlobalMs = useCallback(
    async (globalMs: number): Promise<boolean> => {
      const reqId = ++webAudioRequestIdRef.current;
      const clips = effectiveClipsRef.current;
      const match = findClipForTime(clips, globalMs);
      if (!match) {
        return false;
      }

      let buf = webAudioBufferCacheRef.current.get(match.clip.audioPath) ?? null;
      if (!buf) {
        const pending = clipLoadPromisesRef.current.get(match.clip.audioPath);
        if (pending) {
          buf = await pending;
          if (reqId !== webAudioRequestIdRef.current || !isPlayingRef.current) {
            return false;
          }
        }
      }
      if (!buf || buf.duration <= 0) {
        return false;
      }

      const ctx = ensureAudioContext();
      if (!ctx) {
        return false;
      }
      if (ctx.state === "suspended") {
        try {
          await ctx.resume();
        } catch {
          // Proceed and attempt playback
        }
        if (reqId !== webAudioRequestIdRef.current || !isPlayingRef.current) {
          return false;
        }
      }

      stopWebAudioSources(false);
      const gain = ctx.createGain();
      gain.gain.value = tracksRef.current.mp3.muted ? 0 : 1;
      gain.connect(ctx.destination);
      webAudioGainRef.current = gain;

      const baseCtxTime = ctx.currentTime;
      webAudioStartCtxTimeRef.current = baseCtxTime;
      webAudioStartGlobalMsRef.current = globalMs;

      const scheduled: AudioBufferSourceNode[] = [];
      let coveredUntilMs = globalMs;

      // Schedule active clip k and lookahead-schedule consecutive decoded clips seamlessly
      for (let i = match.index; i < clips.length; i += 1) {
        const c = clips[i];
        const cBuf = webAudioBufferCacheRef.current.get(c.audioPath);
        if (!cBuf || cBuf.duration <= 0) {
          break;
        }
        const offsetSec =
          i === match.index
            ? Math.max(
                0,
                Math.min(
                  Math.max(0, cBuf.duration - 0.005),
                  match.localMs / 1000,
                ),
              )
            : 0;
        const whenSec =
          i === match.index
            ? baseCtxTime
            : baseCtxTime + Math.max(0, (c.timelineStartMs - globalMs) / 1000);

        const source = ctx.createBufferSource();
        source.buffer = cBuf;
        source.connect(gain);
        source.onended = () => {
          webAudioSourcesRef.current = webAudioSourcesRef.current.filter(
            (s) => s !== source,
          );
        };
        source.start(whenSec, offsetSec);
        scheduled.push(source);

        const cDurMs =
          c.durationMs > 0 ? c.durationMs : Math.round(cBuf.duration * 1000);
        coveredUntilMs = Math.max(coveredUntilMs, c.timelineStartMs + cDurMs);
      }

      webAudioSourcesRef.current = scheduled;
      webAudioCoveredUntilMsRef.current = coveredUntilMs;
      return scheduled.length > 0;
    },
    [ensureAudioContext, stopWebAudioSources],
  );

  // Clean up all caches, blob URLs, AudioContext, and <audio> on unmount
  useEffect(() => {
    clearMediaSession();
    return () => {
      if (scrollWindowRafRef.current !== null) {
        window.cancelAnimationFrame(scrollWindowRafRef.current);
        scrollWindowRafRef.current = null;
      }
      stopWebAudioSources();
      detachHtmlAudioElement(audioRef.current);
      for (const cached of mediaSourceCacheRef.current.values()) {
        if (cached.isBlobUrl && cached.streamUrl) {
          URL.revokeObjectURL(cached.streamUrl);
        }
      }
      mediaSourceCacheRef.current.clear();
      if (webAudioCtxRef.current) {
        void webAudioCtxRef.current.close().catch(() => {});
        webAudioCtxRef.current = null;
      }
    };
  }, [stopWebAudioSources, detachHtmlAudioElement]);

  // Prepare Rust waveform peaks + playback URL / Web Audio decode per unique clip audioPath
  const clipPathsKey = useMemo(
    () =>
      Array.from(new Set(effectiveClips.map((c) => c.audioPath)))
        .sort()
        .join("\0"),
    [effectiveClips],
  );

  useEffect(() => {
    let active = true;

    if (!hasAudioSource || effectiveClips.length === 0) {
      stopWebAudioSources();
      detachHtmlAudioElement(audioRef.current);
      setLiveAudioDurationMs(0);
      setWaveformVersion((v) => v + 1);
      return;
    }

    const prepareClipPath = (clip: TimelineAudioClip) => {
      const targetPath = clip.audioPath;
      if (clipLoadPromisesRef.current.has(targetPath)) {
        return;
      }

      const decodeIntoWebAudio = async (
        rawBuf: ArrayBuffer,
      ): Promise<AudioBuffer | null> => {
        const ctx = ensureAudioContext();
        if (!ctx) return null;
        try {
          const decoded = await ctx.decodeAudioData(rawBuf.slice(0));
          if (!active) return null;
          webAudioBufferCacheRef.current.set(targetPath, decoded);
          if (decoded.duration > 0) {
            const decodedMs = Math.round(decoded.duration * 1000);
            const existingPeaks = peaksCacheRef.current.get(targetPath);
            if (existingPeaks && existingPeaks.durationMs <= 0) {
              peaksCacheRef.current.set(targetPath, {
                ...existingPeaks,
                durationMs: decodedMs,
              });
            }
            if (effectiveClipsRef.current.length === 1) {
              setLiveAudioDurationMs((prev) => (prev > 0 ? prev : decodedMs));
            }
          }
          return decoded;
        } catch (err) {
          console.warn(
            "[WaveformTimeline] Web Audio decodeAudioData failed",
            err,
          );
          return null;
        }
      };

      const promise = (async (): Promise<AudioBuffer | null> => {
        try {
          const preview = await prepareAudioWaveform(
            targetPath,
            WAVEFORM_TARGET_BUCKETS,
          );
          if (!active) return null;

          peaksCacheRef.current.set(targetPath, {
            peaks: Float32Array.from(preview.peaks),
            durationMs: preview.durationMs,
          });
          if (preview.durationMs > 0) {
            if (effectiveClipsRef.current.length === 1) {
              setLiveAudioDurationMs(preview.durationMs);
            }
            for (const c of effectiveClipsRef.current) {
              if (c.audioPath === targetPath && c.durationMs <= 0) {
                updateTimelineClipDuration(c.clipId, preview.durationMs);
              }
            }
          }
          setWaveformVersion((v) => v + 1);

          if (isTauriRuntime()) {
            try {
              const source = await prepareAudioPlaybackUrl(
                preview.canonicalPath,
              );
              if (!active) return null;
              mediaSourceCacheRef.current.set(targetPath, source);

              if (
                !source.canUseWebAudio ||
                !shouldDecodeIntoWebAudio({
                  durationMs: preview.durationMs || audioEndMsRef.current,
                  byteLength: source.byteLength,
                })
              ) {
                // Long/large clips stream via loopback HTTP Range URL
                return null;
              }

              const rawBuf = await readAudioPlaybackBytes(
                preview.canonicalPath,
              );
              if (!active) return null;
              return await decodeIntoWebAudio(rawBuf);
            } catch (streamErr) {
              if (!active) return null;
              console.warn(
                "[WaveformTimeline] Loopback playback preparation failed, falling back to binary IPC",
                streamErr,
              );
              try {
                const rawBuf = await readAudioPlaybackBytes(
                  preview.canonicalPath,
                );
                if (!active) return null;
                const mimeType = inferAudioMimeType(
                  preview.canonicalPath,
                  rawBuf,
                );
                const blob = new Blob([rawBuf], { type: mimeType });
                const blobUrl = URL.createObjectURL(blob);
                mediaSourceCacheRef.current.set(targetPath, {
                  streamUrl: blobUrl,
                  mimeType,
                  byteLength: rawBuf.byteLength,
                  canUseWebAudio: false,
                  isBlobUrl: true,
                });

                if (
                  !shouldDecodeIntoWebAudio({
                    durationMs: preview.durationMs || audioEndMsRef.current,
                    byteLength: rawBuf.byteLength,
                  })
                ) {
                  return null;
                }
                return await decodeIntoWebAudio(rawBuf);
              } catch (err) {
                if (!active) return null;
                console.warn(
                  "[WaveformTimeline] Binary playback fallback triggered",
                  err,
                );
                const assetUrl = convertFileSrc(preview.canonicalPath);
                if (!assetUrl.startsWith("asset://")) {
                  mediaSourceCacheRef.current.set(targetPath, {
                    streamUrl: assetUrl,
                    mimeType: inferAudioMimeType(preview.canonicalPath),
                    byteLength: 0,
                    canUseWebAudio: false,
                  });
                }
                return null;
              }
            }
          }

          const rawBuf = buildDemoWavBuffer(
            preview.durationMs || clip.durationMs || 24000,
            cuesRef.current,
          );
          const blob = new Blob([rawBuf], { type: "audio/wav" });
          const blobUrl = URL.createObjectURL(blob);
          mediaSourceCacheRef.current.set(targetPath, {
            streamUrl: blobUrl,
            mimeType: "audio/wav",
            byteLength: rawBuf.byteLength,
            canUseWebAudio: true,
            isBlobUrl: true,
          });
          return await decodeIntoWebAudio(rawBuf);
        } catch (err) {
          if (!active) return null;
          console.warn(
            "[WaveformTimeline] Waveform/audio preparation failed",
            err,
          );
          if (!isTauriRuntime()) {
            const rawBuf = buildDemoWavBuffer(
              clip.durationMs || 24000,
              cuesRef.current,
            );
            const blob = new Blob([rawBuf], { type: "audio/wav" });
            const blobUrl = URL.createObjectURL(blob);
            mediaSourceCacheRef.current.set(targetPath, {
              streamUrl: blobUrl,
              mimeType: "audio/wav",
              byteLength: rawBuf.byteLength,
              canUseWebAudio: true,
              isBlobUrl: true,
            });
            return await decodeIntoWebAudio(rawBuf);
          }
          return null;
        }
      })();

      clipLoadPromisesRef.current.set(targetPath, promise);
    };

    for (const clip of effectiveClips) {
      prepareClipPath(clip);
    }

    return () => {
      active = false;
    };
  }, [
    hasAudioSource,
    clipPathsKey,
    ensureAudioContext,
    stopWebAudioSources,
    detachHtmlAudioElement,
    updateTimelineClipDuration,
  ]);

  // Sync mute state onto both <audio> and Web Audio GainNode
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.muted = tracks.mp3.muted;
    }
    if (webAudioGainRef.current) {
      webAudioGainRef.current.gain.value = tracks.mp3.muted ? 0 : 1;
    }
  }, [tracks.mp3.muted]);

  const startHtmlAudioForClip = useCallback(
    (clipIdx: number, localMs: number): Promise<boolean> => {
      const clips = effectiveClipsRef.current;
      const clip = clips[clipIdx];
      const audioEl = audioRef.current;
      if (!clip || !audioEl) {
        return Promise.resolve(false);
      }
      const cached = mediaSourceCacheRef.current.get(clip.audioPath);
      const srcUrl = cached?.streamUrl ?? "";
      if (!srcUrl) {
        return Promise.resolve(false);
      }

      const switchSeq = ++htmlAudioSwitchSeqRef.current;
      activeHtmlClipIndexRef.current = clipIdx;
      activeHtmlClipPathRef.current = clip.audioPath;
      allowHtmlAudioPlaybackRef.current = true;

      try {
        if (audioEl.src !== srcUrl || audioEl.error) {
          audioEl.src = srcUrl;
          audioEl.load();
        }
        const targetSec = Math.max(0, localMs / 1000);
        pendingHtmlAudioSeekSecRef.current = targetSec > 0.05 ? targetSec : null;
        pendingHtmlAudioSeekDeadlineRef.current =
          targetSec > 0.05 ? performance.now() + 1500 : 0;
        if (audioEl.readyState >= 1) {
          applyPendingHtmlAudioSeek(audioEl);
        }
        audioEl.muted = tracksRef.current.mp3.muted;
        const playPromise = audioEl.play();
        if (playPromise && typeof playPromise.then === "function") {
          return playPromise
            .then(() => {
              if (
                switchSeq !== htmlAudioSwitchSeqRef.current ||
                !isPlayingRef.current
              ) {
                detachHtmlAudioElement(audioEl);
                return false;
              }
              if (audioEl.readyState >= 1) {
                applyPendingHtmlAudioSeek(audioEl);
              }
              return true;
            })
            .catch((err) => {
              console.warn("[WaveformTimeline] <audio> play() failed", err);
              detachHtmlAudioElement(audioEl);
              return false;
            });
        }
        return Promise.resolve(true);
      } catch (err) {
        console.warn("[WaveformTimeline] <audio> playback threw", err);
        detachHtmlAudioElement(audioEl);
        return Promise.resolve(false);
      }
    },
    [applyPendingHtmlAudioSeek, detachHtmlAudioElement],
  );

  const seekPlayhead = useCallback(
    (ms: number, syncCue = true) => {
      if (!hasLoadedRef.current) {
        playheadRef.current = 0;
        syncPlayheadDom(0);
        return;
      }
      const clamped = Math.max(0, Math.min(audioEndMsRef.current, ms));
      playheadRef.current = clamped;
      syncPlayheadDom(clamped);

      if (syncCue) {
        const matched = findCueForTime(cuesRef.current, clamped, false);
        const nextId = matched ? matched.id : null;
        if (nextId !== activeCueIdRef.current) {
          activeCueIdRef.current = nextId;
          setActiveCueId(nextId);
        }
      }

      if (isPlayingRef.current && hasAudioSource) {
        const match = findClipForTime(effectiveClipsRef.current, clamped);
        if (match && webAudioBufferCacheRef.current.has(match.clip.audioPath)) {
          if (allowHtmlAudioPlaybackRef.current) {
            detachHtmlAudioElement(audioRef.current);
          }
          void startWebAudioAtGlobalMs(clamped);
        } else if (
          match &&
          allowHtmlAudioPlaybackRef.current &&
          audioRef.current
        ) {
          if (match.index !== activeHtmlClipIndexRef.current) {
            void startHtmlAudioForClip(match.index, match.localMs);
          } else {
            const targetSec = match.localMs / 1000;
            pendingHtmlAudioSeekSecRef.current = targetSec;
            pendingHtmlAudioSeekDeadlineRef.current = performance.now() + 1500;
            if (audioRef.current.readyState >= 1) {
              applyPendingHtmlAudioSeek(audioRef.current);
            }
          }
        }
      }
    },
    [
      hasAudioSource,
      setActiveCueId,
      startWebAudioAtGlobalMs,
      startHtmlAudioForClip,
      detachHtmlAudioElement,
      syncPlayheadDom,
      applyPendingHtmlAudioSeek,
    ],
  );

  // Keep playhead DOM + visible cue window synced when cues/duration/zoom/viewport update
  useLayoutEffect(() => {
    syncPlayheadDom(playheadRef.current);
    updateVisibleWindow();
  }, [
    hasLoadedProjectOrFile,
    totalMs,
    viewportWidth,
    zoomPct,
    cues,
    syncPlayheadDom,
    updateVisibleWindow,
  ]);

  // When switching projects or clearing to empty state, stop playback & reset playhead
  useEffect(() => {
    const currentJobId = activeProject?.jobId ?? selectedQueueItem?.jobId ?? null;
    const currentPhase = activeProject?.phase ?? selectedQueueItem?.phase ?? null;
    const prevJobId = lastResetJobIdRef.current;
    const prevPhase = lastResetPhaseRef.current;
    const prevCueCount = lastResetCueCountRef.current;

    const jobChanged = currentJobId !== prevJobId;
    const completedNow =
      !jobChanged &&
      currentPhase === "completed" &&
      prevPhase !== null &&
      PROCESSING_PHASES.has(prevPhase);
    const cuesArrivedAtZero =
      !jobChanged &&
      prevCueCount === 0 &&
      cues.length > 0 &&
      playheadRef.current === 0;

    lastResetJobIdRef.current = currentJobId;
    lastResetPhaseRef.current = currentPhase;
    lastResetCueCountRef.current = cues.length;

    if (jobChanged) {
      setPendingClipAction(null);
    }

    if (jobChanged || completedNow) {
      setIsPlaying(false);
      segmentEndMsRef.current = null;
      stopWebAudioSources();
      suspendWebAudioContext();
      detachHtmlAudioElement(audioRef.current);
      playheadRef.current = 0;
      syncPlayheadDom(0);
      if (viewportRef.current) {
        viewportRef.current.scrollLeft = 0;
      }
      updateVisibleWindow();
      const zeroCue = findCueForTime(cuesRef.current, 0, false);
      const nextCueId = zeroCue ? zeroCue.id : null;
      activeCueIdRef.current = nextCueId;
      setActiveCueId(nextCueId);
      return;
    }

    if (cuesArrivedAtZero) {
      const zeroCue = findCueForTime(cuesRef.current, 0, false);
      const nextCueId = zeroCue ? zeroCue.id : null;
      if (nextCueId !== activeCueIdRef.current) {
        activeCueIdRef.current = nextCueId;
        setActiveCueId(nextCueId);
      }
    }
  }, [
    activeProject?.jobId,
    activeProject?.phase,
    selectedQueueItem?.jobId,
    selectedQueueItem?.phase,
    cues.length,
    setActiveCueId,
    stopWebAudioSources,
    suspendWebAudioContext,
    detachHtmlAudioElement,
    syncPlayheadDom,
    updateVisibleWindow,
  ]);

  // Handle external playbackRequest (e.g. playCueSegment)
  useEffect(() => {
    if (
      !playbackRequest ||
      !hasLoadedProjectOrFile ||
      lastHandledPlaybackRequestRef.current === playbackRequest
    ) {
      return;
    }
    lastHandledPlaybackRequestRef.current = playbackRequest;
    userManualScrollDuringPlayRef.current = false;
    const ctx = ensureAudioContext();
    if (ctx && ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    segmentEndMsRef.current = playbackRequest.endMs;
    activeCueIdRef.current = playbackRequest.cueId;
    setActiveCueId(playbackRequest.cueId);
    seekPlayhead(playbackRequest.startMs, false);
    setIsPlaying(true);
  }, [
    playbackRequest,
    hasLoadedProjectOrFile,
    ensureAudioContext,
    seekPlayhead,
    setActiveCueId,
  ]);

  // Seamless multi-clip playback loop (Web Audio lookahead + Range <audio> clip switching + rAF fallback)
  useEffect(() => {
    if (!isPlaying || !hasLoadedProjectOrFile) {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      stopWebAudioSources();
      suspendWebAudioContext();
      detachHtmlAudioElement(audioRef.current);
      return;
    }

    let cancelled = false;
    let clockSource: "webaudio" | "audio" | "raf" = "raf";
    let switchingSource = false;

    const syncEditorToPlayhead = (ms: number) => {
      const list = cuesRef.current;
      const matched = followPlayheadRef.current
        ? findCueForTime(list, ms, true)
        : findCueForTime(list, ms, false);
      const nextId = matched ? matched.id : null;
      if (nextId === activeCueIdRef.current) {
        return;
      }
      if (isTextEntryElement(document.activeElement)) {
        return;
      }
      activeCueIdRef.current = nextId;
      setActiveCueId(nextId);
    };

    const syncViewportScrollToPlayhead = (ms: number) => {
      if (
        !followPlayheadRef.current ||
        userManualScrollDuringPlayRef.current ||
        scrubbingRef.current ||
        isTextEntryElement(document.activeElement)
      ) {
        return;
      }
      const vp = viewportRef.current;
      if (!vp) return;
      const vpWidth = vp.clientWidth;
      const contentWidthPx = vpWidth * (zoomPctRef.current / 100);
      const nextScrollLeft = computeFollowPlayheadScrollLeft({
        playheadMs: ms,
        totalMs: totalMsRef.current,
        contentWidthPx,
        viewportWidthPx: vpWidth,
        currentScrollLeft: vp.scrollLeft,
      });
      if (
        nextScrollLeft !== null &&
        Math.abs(nextScrollLeft - vp.scrollLeft) > 1
      ) {
        ignoreNextScrollEventRef.current = true;
        vp.scrollLeft = nextScrollLeft;
        updateVisibleWindow();
      }
    };

    const activateClipClock = async (globalMs: number) => {
      if (cancelled || switchingSource) return;
      switchingSource = true;
      try {
        if (!hasAudioSource) {
          clockSource = "raf";
          return;
        }
        const clips = effectiveClipsRef.current;
        const match = findClipForTime(clips, globalMs);
        if (!match) {
          stopWebAudioSources();
          detachHtmlAudioElement(audioRef.current);
          clockSource = "raf";
          return;
        }
        const okWeb = await startWebAudioAtGlobalMs(globalMs);
        if (cancelled) return;
        if (okWeb) {
          detachHtmlAudioElement(audioRef.current);
          clockSource = "webaudio";
          return;
        }
        stopWebAudioSources();
        const okHtml = await startHtmlAudioForClip(match.index, match.localMs);
        if (cancelled) return;
        clockSource = okHtml ? "audio" : "raf";
      } finally {
        switchingSource = false;
      }
    };

    const startClock = () => {
      lastRafTickRef.current = performance.now();

      const tick = (now: number) => {
        if (cancelled) return;

        const dt = Math.max(0, now - lastRafTickRef.current);
        lastRafTickRef.current = now;

        const clips = effectiveClipsRef.current;
        let nextMs: number;

        if (
          clockSource === "webaudio" &&
          webAudioCtxRef.current &&
          webAudioSourcesRef.current.length > 0
        ) {
          const elapsedMs = Math.max(
            0,
            (webAudioCtxRef.current.currentTime -
              webAudioStartCtxTimeRef.current) *
              1000,
          );
          nextMs = webAudioStartGlobalMsRef.current + elapsedMs;
          // If sequence mixes short (Web Audio) -> long (Range <audio>), hand off at boundary
          if (
            nextMs >= webAudioCoveredUntilMsRef.current - 10 &&
            nextMs < audioEndMsRef.current - 20 &&
            !switchingSource
          ) {
            const nextMatch = findClipForTime(clips, nextMs + 25);
            if (nextMatch) {
              void activateClipClock(nextMs);
            }
          }
        } else if (clockSource === "audio" && audioRef.current) {
          if (
            pendingHtmlAudioSeekSecRef.current !== null &&
            now >= pendingHtmlAudioSeekDeadlineRef.current
          ) {
            pendingHtmlAudioSeekSecRef.current = null;
          }
          const awaitingSeek =
            (pendingHtmlAudioSeekSecRef.current !== null &&
              now < pendingHtmlAudioSeekDeadlineRef.current) ||
            audioRef.current.seeking;
          const activeClip = clips[activeHtmlClipIndexRef.current];
          if (!activeClip) {
            nextMs = playheadRef.current + dt;
          } else if (awaitingSeek) {
            nextMs = playheadRef.current;
          } else {
            nextMs =
              activeClip.timelineStartMs + audioRef.current.currentTime * 1000;
            const activeClipEnd =
              activeClip.timelineStartMs + Math.max(0, activeClip.durationMs);
            if (
              activeClip.durationMs > 0 &&
              nextMs >= activeClipEnd - 20 &&
              activeHtmlClipIndexRef.current + 1 < clips.length &&
              !switchingSource
            ) {
              const nextClip = clips[activeHtmlClipIndexRef.current + 1];
              nextMs = nextClip.timelineStartMs;
              void activateClipClock(nextClip.timelineStartMs);
            }
          }
        } else {
          nextMs = playheadRef.current + dt;
          // If advancing through an explicit silence gap, start next clip upon reaching it
          if (hasAudioSource && !switchingSource) {
            const entered = findClipForTime(clips, nextMs);
            if (entered) {
              void activateClipClock(nextMs);
            }
          }
        }

        const segEnd = segmentEndMsRef.current;
        const limit =
          segEnd !== null
            ? Math.min(segEnd, audioEndMsRef.current)
            : audioEndMsRef.current;

        if (nextMs >= limit) {
          playheadRef.current = limit;
          syncPlayheadDom(limit);
          syncEditorToPlayhead(limit);
          segmentEndMsRef.current = null;
          stopWebAudioSources();
          suspendWebAudioContext();
          detachHtmlAudioElement(audioRef.current);
          setIsPlaying(false);
          return;
        }

        playheadRef.current = nextMs;
        syncPlayheadDom(nextMs);
        syncEditorToPlayhead(nextMs);
        syncViewportScrollToPlayhead(nextMs);
        rafIdRef.current = window.requestAnimationFrame(tick);
      };

      rafIdRef.current = window.requestAnimationFrame(tick);
    };

    void activateClipClock(playheadRef.current).then(() => {
      if (!cancelled) {
        startClock();
      }
    });

    return () => {
      cancelled = true;
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      stopWebAudioSources();
      suspendWebAudioContext();
      detachHtmlAudioElement(audioRef.current);
    };
  }, [
    isPlaying,
    hasLoadedProjectOrFile,
    hasAudioSource,
    clipPathsKey,
    activeProject?.durationMs,
    setActiveCueId,
    startWebAudioAtGlobalMs,
    startHtmlAudioForClip,
    stopWebAudioSources,
    suspendWebAudioContext,
    detachHtmlAudioElement,
    syncPlayheadDom,
    updateVisibleWindow,
  ]);

  const togglePlayTimeline = useCallback(() => {
    if (!hasLoadedRef.current) return;
    if (isPlaying) {
      segmentEndMsRef.current = null;
      setIsPlaying(false);
      return;
    }
    userManualScrollDuringPlayRef.current = false;
    const ctx = ensureAudioContext();
    if (ctx && ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    segmentEndMsRef.current = null;
    if (playheadRef.current >= audioEndMsRef.current) {
      seekPlayhead(0, true);
    }
    setIsPlaying(true);
  }, [isPlaying, ensureAudioContext, seekPlayhead]);

  const playFromStart = useCallback(() => {
    if (!hasLoadedRef.current) return;
    userManualScrollDuringPlayRef.current = false;
    const ctx = ensureAudioContext();
    if (ctx && ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    segmentEndMsRef.current = null;
    seekPlayhead(0, true);
    setIsPlaying(true);
  }, [ensureAudioContext, seekPlayhead]);

  const stopTimeline = useCallback(() => {
    segmentEndMsRef.current = null;
    userManualScrollDuringPlayRef.current = false;
    setIsPlaying(false);
    seekPlayhead(0, true);
  }, [seekPlayhead]);

  // Measure viewport width AND height for adaptive ruler ticks, HiDPI waveform & overview canvases (Splitter #4)
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    let lastW = Math.max(300, vp.clientWidth);
    let lastH = Math.max(1, vp.clientHeight);
    let lastOrigH = laneOriginalRef.current?.clientHeight ?? 0;
    let lastPrevH = lanePrevodRef.current?.clientHeight ?? 0;
    const updateSize = () => {
      const nextW = Math.max(300, vp.clientWidth);
      const nextH = Math.max(1, vp.clientHeight);
      const nextOrigH = laneOriginalRef.current?.clientHeight ?? 0;
      const nextPrevH = lanePrevodRef.current?.clientHeight ?? 0;
      if (nextW !== lastW) {
        lastW = nextW;
        setViewportWidth(nextW);
      }
      if (
        nextH !== lastH ||
        nextOrigH !== lastOrigH ||
        nextPrevH !== lastPrevH
      ) {
        lastH = nextH;
        lastOrigH = nextOrigH;
        lastPrevH = nextPrevH;
        setViewportHeight(nextH);
        setCanvasResizeTick((tick) => tick + 1);
      }
    };
    setViewportWidth(lastW);
    setViewportHeight(lastH);
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(updateSize);
      ro.observe(vp);
      if (laneOriginalRef.current) ro.observe(laneOriginalRef.current);
      if (lanePrevodRef.current) ro.observe(lanePrevodRef.current);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", updateSize);
    return () => window.removeEventListener("resize", updateSize);
  }, []);

  // Mouse-wheel zoom (disabled on empty startup state)
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const handleWheel = (e: WheelEvent) => {
      if (!hasLoadedRef.current) {
        return;
      }
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        return;
      }
      if (e.shiftKey) {
        e.preventDefault();
        vp.scrollLeft += e.deltaY;
        return;
      }
      if (e.deltaY === 0) {
        return;
      }
      e.preventDefault();
      const prevZoom = zoomPctRef.current;
      const nextZoom = computeWheelZoomPct(prevZoom, e.deltaY);
      if (nextZoom === prevZoom) {
        return;
      }
      const rect = vp.getBoundingClientRect();
      const cursorX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      if (!pendingZoomAnchorRef.current) {
        const currentContentWidth = Math.max(
          1,
          vp.clientWidth * (renderedZoomPctRef.current / 100),
        );
        const timeRatio = Math.max(
          0,
          Math.min(1, (vp.scrollLeft + cursorX) / currentContentWidth),
        );
        pendingZoomAnchorRef.current = { timeRatio, cursorX };
      } else {
        pendingZoomAnchorRef.current.cursorX = cursorX;
      }
      zoomPctRef.current = nextZoom;
      setZoomPct(nextZoom);
    };
    vp.addEventListener("wheel", handleWheel, { passive: false });
    return () => vp.removeEventListener("wheel", handleWheel);
  }, []);

  useLayoutEffect(() => {
    renderedZoomPctRef.current = zoomPct;
    const anchor = pendingZoomAnchorRef.current;
    const vp = viewportRef.current;
    if (!anchor || !vp) {
      pendingZoomAnchorRef.current = null;
      return;
    }
    pendingZoomAnchorRef.current = null;
    const newContentWidth = Math.max(1, vp.clientWidth * (zoomPct / 100));
    vp.scrollLeft = Math.max(
      0,
      anchor.timeRatio * newContentWidth - anchor.cursorX,
    );
    updateVisibleWindow();
  }, [zoomPct, updateVisibleWindow]);

  // Draw HiDPI Waveform Canvas for every audio clip block from real Rust peaks
  const drawWaveform = useCallback(() => {
    if (!hasAudioSource) return;

    for (const clip of effectiveClips) {
      const canvas = clipCanvasElsRef.current.get(clip.clipId);
      const parent = clipBlockElsRef.current.get(clip.clipId);
      if (!canvas || !parent) continue;

      const rect = parent.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));
      const dpr = window.devicePixelRatio || 1;
      const { backingWidth, backingHeight, scaleX, scaleY } =
        computeSafeCanvasSize(width, height, dpr);

      canvas.width = backingWidth;
      canvas.height = backingHeight;

      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const midY = height / 2;
      ctx.fillStyle = "rgba(56, 189, 248, 0.14)";
      ctx.fillRect(0, midY - 0.5, width, 1);

      const cached = peaksCacheRef.current.get(clip.audioPath);
      const peaks = cached?.peaks;
      if (!peaks || peaks.length === 0) {
        continue;
      }

      const clipDur =
        clip.durationMs > 0
          ? clip.durationMs
          : cached.durationMs > 0
            ? cached.durationMs
            : actualAudioDurationMs;
      const stepX = 3;
      const barW = 2;
      const maxHalf = Math.max(4, height * 0.41);
      let cueCursor = 0;

      for (let x = 2; x < width - 2; x += stepX) {
        const frac0 = x / width;
        const frac1 = (x + stepX) / width;
        const b0 = Math.max(0, Math.floor(frac0 * peaks.length));
        const b1 = Math.min(
          peaks.length,
          Math.max(b0 + 1, Math.floor(frac1 * peaks.length)),
        );

        let amp = 0;
        for (let b = b0; b < b1; b += 1) {
          if (peaks[b] > amp) {
            amp = peaks[b];
          }
        }

        const tMs = clip.timelineStartMs + frac0 * clipDur;
        while (cueCursor < cues.length && cues[cueCursor].endMs < tMs) {
          cueCursor += 1;
        }
        const inCue =
          cueCursor < cues.length && tMs >= cues[cueCursor].startMs;
        ctx.fillStyle =
          cues.length === 0 || inCue
            ? "rgba(56, 189, 248, 0.85)"
            : "rgba(56, 189, 248, 0.42)";

        const barH = Math.max(2, amp * maxHalf * 2);
        ctx.fillRect(x, midY - barH / 2, barW, barH);
      }
    }
  }, [hasAudioSource, effectiveClips, cues, actualAudioDurationMs, waveformVersion]);

  useEffect(() => {
    if (!hasAudioSource) return;
    const id = window.requestAnimationFrame(drawWaveform);
    return () => window.cancelAnimationFrame(id);
  }, [hasAudioSource, drawWaveform, zoomPct, viewportWidth, viewportHeight, canvasResizeTick]);

  useEffect(() => {
    if (!hasAudioSource || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      window.requestAnimationFrame(drawWaveform);
    });
    for (const el of clipBlockElsRef.current.values()) {
      ro.observe(el);
    }
    return () => ro.disconnect();
  }, [hasAudioSource, effectiveClips, drawWaveform]);

  // Global keyboard shortcuts (capture phase so Space/Shift+Space exclusively drives timeline transport)
  useEffect(() => {
    const handleKeyUp = (e: KeyboardEvent) => {
      const st = useAppStore.getState();
      if (
        shouldCaptureTimelineSpace({
          code: e.code,
          key: e.key,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          altKey: e.altKey,
          target: e.target,
          modalState: st,
        })
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const st = useAppStore.getState();
      if (isAnyModalOpen(st)) {
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      const keyLower = e.key.toLowerCase();
      const inEditable = isTextEntryElement(e.target);

      // Exclusive NLE-grade Space / Shift+Space capture (hardware + synthetic/on-screen keyboards)
      if (
        shouldCaptureTimelineSpace({
          code: e.code,
          key: e.key,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          altKey: e.altKey,
          target: e.target,
          modalState: st,
        })
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (
          document.activeElement instanceof HTMLElement &&
          !isTextEntryElement(document.activeElement)
        ) {
          document.activeElement.blur();
        }
        if (hasLoadedRef.current && !e.repeat) {
          if (e.shiftKey) {
            playFromStart();
          } else {
            togglePlayTimeline();
          }
        }
        return;
      }

      // Alt + 1 (Original transcript) / Alt + 2 (Prevod)
      if (
        e.altKey &&
        !mod &&
        !e.shiftKey &&
        (e.code === "Digit1" ||
          e.code === "Numpad1" ||
          e.key === "1" ||
          e.code === "Digit2" ||
          e.code === "Numpad2" ||
          e.key === "2")
      ) {
        e.preventDefault();
        const isOrig =
          e.code === "Digit1" || e.code === "Numpad1" || e.key === "1";
        const targetId = isOrig ? "textarea-original" : "textarea-prevod";

        if (activeCueIdRef.current === null && cuesRef.current.length > 0) {
          const fallbackCue =
            findCueForTime(cuesRef.current, playheadRef.current, true) ??
            cuesRef.current[0];
          if (fallbackCue) {
            activeCueIdRef.current = fallbackCue.id;
            setActiveCueId(fallbackCue.id);
            seekPlayhead(fallbackCue.startMs, false);
          }
        }

        const focusBox = () => {
          const el = document.getElementById(
            targetId,
          ) as HTMLTextAreaElement | null;
          if (el && !el.disabled) {
            el.focus();
            const len = el.value.length;
            el.setSelectionRange(len, len);
            return true;
          }
          return false;
        };

        if (!focusBox()) {
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
              focusBox();
            });
          });
        }
        return;
      }

      if (!hasLoadedRef.current) {
        return;
      }

      // Ctrl/Cmd+Z / Ctrl/Cmd+Y: Undo / Redo
      if (mod && !e.altKey && !inEditable) {
        if (keyLower === "z" && !e.shiftKey) {
          e.preventDefault();
          undoCueEdit();
          return;
        }
        if (keyLower === "y" || (keyLower === "z" && e.shiftKey)) {
          e.preventDefault();
          redoCueEdit();
          return;
        }
      }

      // C: Split segment under playhead marker
      if (
        !inEditable &&
        !mod &&
        !e.altKey &&
        !e.shiftKey &&
        (keyLower === "c" || e.code === "KeyC")
      ) {
        const ms = playheadRef.current;
        const cueUnderMarker = cuesRef.current.find(
          (c) =>
            ms >= c.startMs + MIN_SPLIT_MARGIN_MS &&
            ms <= c.endMs - MIN_SPLIT_MARGIN_MS,
        );
        if (cueUnderMarker) {
          e.preventDefault();
          splitCueAtMidpoint(cueUnderMarker.id, Math.round(ms));
        }
        return;
      }

      // ArrowLeft / ArrowRight (+ Shift): Step playhead by frame (40ms) or large jump (1000ms)
      if (
        !inEditable &&
        !mod &&
        !e.altKey &&
        (e.key === "ArrowLeft" || e.key === "ArrowRight")
      ) {
        e.preventDefault();
        const step = e.shiftKey ? LARGE_JUMP_MS : FRAME_STEP_MS;
        const delta = e.key === "ArrowRight" ? step : -step;
        segmentEndMsRef.current = null;
        seekPlayhead(playheadRef.current + delta, true);
        return;
      }

      // ArrowUp (Play next segment) / ArrowDown (Play previous segment)
      if (
        !inEditable &&
        !mod &&
        !e.altKey &&
        !e.shiftKey &&
        cuesRef.current.length > 0 &&
        (e.key === "ArrowUp" || e.key === "ArrowDown")
      ) {
        e.preventDefault();
        const list = cuesRef.current;
        const curIdx =
          activeCueIdRef.current !== null
            ? list.findIndex((c) => c.id === activeCueIdRef.current)
            : -1;
        let target: SubtitleCue | undefined;
        if (e.key === "ArrowUp") {
          target =
            curIdx !== -1
              ? list[Math.min(list.length - 1, curIdx + 1)]
              : (list.find((c) => c.startMs > playheadRef.current) ??
                list[list.length - 1]);
        } else {
          target =
            curIdx !== -1
              ? list[Math.max(0, curIdx - 1)]
              : ([...list]
                  .reverse()
                  .find((c) => c.startMs < playheadRef.current) ?? list[0]);
        }
        if (target) {
          const ctx = ensureAudioContext();
          if (ctx && ctx.state === "suspended") {
            void ctx.resume().catch(() => {});
          }
          playCueSegment(target);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    window.addEventListener("keyup", handleKeyUp, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
      window.removeEventListener("keyup", handleKeyUp, { capture: true });
    };
  }, [
    ensureAudioContext,
    togglePlayTimeline,
    playFromStart,
    undoCueEdit,
    redoCueEdit,
    splitCueAtMidpoint,
    playCueSegment,
    setActiveCueId,
    seekPlayhead,
  ]);

  const winStartMs = visibleWindow.startMs;
  const winEndMs =
    visibleWindow.endMs > visibleWindow.startMs
      ? Math.min(totalMs, visibleWindow.endMs)
      : totalMs;

  // Compute viewport-windowed adaptive ruler ticks & gridlines
  const rulerTicks = useMemo(() => {
    if (!hasLoadedProjectOrFile || totalMs <= 0 || winEndMs < winStartMs) {
      return [];
    }
    const contentWidthPx = viewportWidth * (zoomPct / 100);
    const pxPerSec = contentWidthPx / Math.max(0.1, totalMs / 1000);
    const majorSteps = [
      100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000,
      300000,
    ];
    const majorStepMs =
      majorSteps.find((step) => (step / 1000) * pxPerSec >= 64) ?? 300000;
    const minorStepMs =
      majorStepMs >= 5000 ? majorStepMs / 5 : majorStepMs / 2;

    const ticks: Array<{
      ms: number;
      pct: number;
      isMajor: boolean;
      label: string | null;
    }> = [];

    const firstTick = Math.max(
      0,
      Math.floor(winStartMs / minorStepMs) * minorStepMs,
    );
    for (let ms = firstTick; ms <= winEndMs; ms += minorStepMs) {
      const pct = (ms / totalMs) * 100;
      const isMajor = Math.round(ms) % majorStepMs === 0;
      ticks.push({
        ms,
        pct,
        isMajor,
        label: isMajor && ms < totalMs ? formatRulerTimestamp(ms) : null,
      });
    }
    return ticks;
  }, [
    hasLoadedProjectOrFile,
    viewportWidth,
    zoomPct,
    totalMs,
    winStartMs,
    winEndMs,
  ]);

  const visibleCueRange = useMemo(
    () => getVisibleCueRange(cues, winStartMs, winEndMs),
    [cues, winStartMs, winEndMs],
  );
  const visibleCueCount =
    visibleCueRange.endIndex - visibleCueRange.startIndex;
  const useDenseOverviewCanvas =
    hasLoadedProjectOrFile &&
    totalMs > 0 &&
    visibleCueCount > DENSE_TIMELINE_DOM_CLIP_LIMIT;

  const drawSubtitleOverviewCanvas = useCallback(
    (
      canvas: HTMLCanvasElement | null,
      kind: "original" | "prevod",
      cueList: SubtitleCue[],
      totMs: number,
      selCueId: number | null,
    ) => {
      if (!canvas || totMs <= 0) return;
      const parent = canvas.parentElement;
      if (!parent) return;

      const rect = parent.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));
      const dpr = window.devicePixelRatio || 1;
      const { backingWidth, backingHeight, scaleX, scaleY } =
        computeSafeCanvasSize(width, height, dpr);

      canvas.width = backingWidth;
      canvas.height = backingHeight;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const top = 7;
      const barH = Math.max(8, height - 14);
      const fillNormal =
        kind === "original"
          ? "rgba(129, 140, 248, 0.34)"
          : "rgba(52, 211, 153, 0.32)";
      const fillMissing = "rgba(148, 163, 184, 0.16)";
      const fillSelected =
        kind === "original"
          ? "rgba(165, 180, 252, 0.88)"
          : "rgba(110, 231, 183, 0.88)";

      for (let i = 0; i < cueList.length; i += 1) {
        const c = cueList[i];
        const x = (c.startMs / totMs) * width;
        const w = Math.max(1.5, ((c.endMs - c.startMs) / totMs) * width);
        if (c.id === selCueId) {
          ctx.fillStyle = fillSelected;
        } else if (kind === "prevod" && !c.translatedText.trim()) {
          ctx.fillStyle = fillMissing;
        } else {
          ctx.fillStyle = fillNormal;
        }
        ctx.fillRect(x, top, w, barH);
        if (c.warnings.includes("low_asr_confidence")) {
          ctx.fillStyle = "#f59e0b";
          ctx.fillRect(Math.max(x, x + w - 4), top, Math.min(4, Math.max(2, w)), 4);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!useDenseOverviewCanvas) return;
    const id = window.requestAnimationFrame(() => {
      if (!tracks.original.hidden) {
        drawSubtitleOverviewCanvas(
          origOverviewCanvasRef.current,
          "original",
          cues,
          totalMs,
          activeCueId,
        );
      }
      if (!tracks.prevod.hidden) {
        drawSubtitleOverviewCanvas(
          prevOverviewCanvasRef.current,
          "prevod",
          cues,
          totalMs,
          activeCueId,
        );
      }
    });
    return () => window.cancelAnimationFrame(id);
  }, [
    useDenseOverviewCanvas,
    cues,
    totalMs,
    zoomPct,
    viewportWidth,
    viewportHeight,
    canvasResizeTick,
    activeCueId,
    tracks.original.hidden,
    tracks.prevod.hidden,
    drawSubtitleOverviewCanvas,
  ]);

  const scrubFromClientX = (clientX: number) => {
    if (!hasLoadedProjectOrFile || totalMs <= 0) return;
    const contentEl = contentRef.current;
    if (!contentEl) return;
    userManualScrollDuringPlayRef.current = false;
    const rect = contentEl.getBoundingClientRect();
    const ratio = Math.max(
      0,
      Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)),
    );
    segmentEndMsRef.current = null;
    seekPlayhead(ratio * totalMs, true);
  };

  // Clip trim drag handlers
  const finalizeTrimDrag = useCallback(() => {
    const current = trimDragRef.current;
    if (!current) return;
    trimDragRef.current = null;
    setTrimDrag(null);
    const { cueId, previewStartMs, previewEndMs, origStartMs, origEndMs } =
      current;
    setActiveCueId(cueId);
    if (previewStartMs !== origStartMs || previewEndMs !== origEndMs) {
      updateCue(cueId, {
        startMs: previewStartMs,
        endMs: previewEndMs,
      });
    }
  }, [setActiveCueId, updateCue]);

  const applyTrimMove = useCallback(
    (clientX: number) => {
      const current = trimDragRef.current;
      const totMs = totalMsRef.current;
      if (!current || totMs <= 0) return;
      const dx = clientX - current.startClientX;
      const deltaMs = (dx / current.contentWidthPx) * totMs;
      if (current.edge === "start") {
        const nextStart = Math.max(
          0,
          Math.min(
            current.origEndMs - 200,
            Math.round(current.origStartMs + deltaMs),
          ),
        );
        const nextDrag = { ...current, previewStartMs: nextStart };
        trimDragRef.current = nextDrag;
        setTrimDrag(nextDrag);
      } else {
        const nextEnd = Math.min(
          totMs,
          Math.max(
            current.origStartMs + 200,
            Math.round(current.origEndMs + deltaMs),
          ),
        );
        const nextDrag = { ...current, previewEndMs: nextEnd };
        trimDragRef.current = nextDrag;
        setTrimDrag(nextDrag);
      }
    },
    [],
  );

  const isTrimDragging = trimDrag !== null;
  useEffect(() => {
    if (!isTrimDragging) return;
    const handleWindowMove = (ev: PointerEvent) => {
      applyTrimMove(ev.clientX);
    };
    const handleWindowEnd = () => {
      finalizeTrimDrag();
    };
    window.addEventListener("pointermove", handleWindowMove);
    window.addEventListener("pointerup", handleWindowEnd);
    window.addEventListener("pointercancel", handleWindowEnd);
    window.addEventListener("blur", handleWindowEnd);
    return () => {
      window.removeEventListener("pointermove", handleWindowMove);
      window.removeEventListener("pointerup", handleWindowEnd);
      window.removeEventListener("pointercancel", handleWindowEnd);
      window.removeEventListener("blur", handleWindowEnd);
    };
  }, [isTrimDragging, applyTrimMove, finalizeTrimDrag]);

  const beginTrimDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    cue: SubtitleCue,
    edge: "start" | "end",
    trackKind: "original" | "prevod",
  ) => {
    e.preventDefault();
    e.stopPropagation();
    if (typeof window !== "undefined") {
      window.getSelection()?.removeAllRanges();
    }
    if (!hasLoadedProjectOrFile || tracks[trackKind].locked) return;
    const contentEl = contentRef.current;
    if (!contentEl) return;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable; window listeners still finalize drag
    }
    const rect = contentEl.getBoundingClientRect();
    const nextDrag: TrimDragState = {
      cueId: cue.id,
      edge,
      startClientX: e.clientX,
      origStartMs: cue.startMs,
      origEndMs: cue.endMs,
      contentWidthPx: Math.max(1, rect.width),
      previewStartMs: cue.startMs,
      previewEndMs: cue.endMs,
    };
    trimDragRef.current = nextDrag;
    setTrimDrag(nextDrag);
  };

  const moveTrimDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!trimDragRef.current && !trimDrag) return;
    e.stopPropagation();
    applyTrimMove(e.clientX);
  };

  const endTrimDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!trimDragRef.current && !trimDrag) return;
    e.stopPropagation();
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore pointer capture release errors
    }
    finalizeTrimDrag();
  };

  const requestReorderClip = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx) return;
    if (cues.length > 0) {
      setPendingClipAction({ type: "reorder", fromIdx, toIdx });
      return;
    }
    reorderTimelineClips(fromIdx, toIdx);
  };

  const requestRemoveClip = (clip: TimelineAudioClip) => {
    if (cues.length > 0) {
      setPendingClipAction({
        type: "remove",
        clipId: clip.clipId,
        fileName: clip.audioFileName,
      });
      return;
    }
    removeTimelineClip(clip.clipId);
  };

  const confirmPendingClipAction = () => {
    if (!pendingClipAction) return;
    const action = pendingClipAction;
    setPendingClipAction(null);
    if (action.type === "reorder") {
      reorderTimelineClips(action.fromIdx, action.toIdx);
    } else {
      removeTimelineClip(action.clipId);
    }
  };

  const handleTimelineDragOver = (e: React.DragEvent<HTMLElement>) => {
    if (e.dataTransfer.types.includes(MEDIA_BIN_DRAG_MIME)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      if (!isMediaDropActive) {
        setIsMediaDropActive(true);
      }
    }
  };

  const handleTimelineDragLeave = (e: React.DragEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsMediaDropActive(false);
    }
  };

  const handleTimelineDrop = (e: React.DragEvent<HTMLElement>) => {
    setIsMediaDropActive(false);
    if (!e.dataTransfer.types.includes(MEDIA_BIN_DRAG_MIME)) {
      return;
    }
    e.preventDefault();
    const raw = e.dataTransfer.getData(MEDIA_BIN_DRAG_MIME);
    const jobIds = parseMediaBinDragPayload(raw);
    if (jobIds.length > 0) {
      addMediaToTimeline(jobIds);
    }
  };

  const renderClips = (kind: "original" | "prevod") => {
    if (!hasLoadedProjectOrFile || totalMs <= 0 || tracks[kind].hidden) {
      return null;
    }
    if (useDenseOverviewCanvas) {
      return (
        <canvas
          ref={
            kind === "original" ? origOverviewCanvasRef : prevOverviewCanvasRef
          }
          className="sub-overview-canvas"
        />
      );
    }

    const slice = cues.slice(
      visibleCueRange.startIndex,
      visibleCueRange.endIndex,
    );
    const inSliceIds = new Set(slice.map((c) => c.id));
    if (activeCue && !inSliceIds.has(activeCue.id)) {
      slice.push(activeCue);
      inSliceIds.add(activeCue.id);
    }
    if (trimDrag && !inSliceIds.has(trimDrag.cueId)) {
      const draggedCue = cueByIdMap.get(trimDrag.cueId);
      if (draggedCue) {
        slice.push(draggedCue);
      }
    }

    const contentWidthPx = viewportWidth * (zoomPct / 100);

    return slice.map((cue) => {
      const isThisCueTrimming = trimDrag?.cueId === cue.id;
      const startMs = isThisCueTrimming ? trimDrag.previewStartMs : cue.startMs;
      const endMs = isThisCueTrimming ? trimDrag.previewEndMs : cue.endMs;
      const leftPct = (startMs / totalMs) * 100;
      const widthPct = Math.max(0.05, ((endMs - startMs) / totalMs) * 100);
      const clipWidthPx = ((endMs - startMs) / totalMs) * contentWidthPx;
      const showTrimHandles =
        (clipWidthPx >= 26 || isThisCueTrimming) && !tracks[kind].locked;
      const showClipLabel = clipWidthPx >= 16;
      const isSelected = cue.id === activeCue?.id;
      const rawText =
        kind === "original" ? cue.sourceText : cue.translatedText;
      const displayText = rawText.trim() || (kind === "prevod" ? "—" : "");
      const isPlaceholder = !rawText.trim();
      const isFlagged = cue.warnings.includes("low_asr_confidence");

      return (
        <div
          key={`${kind}-${cue.id}`}
          data-clip-id={cue.id}
          data-track={kind}
          data-flagged={isFlagged ? "true" : undefined}
          className={`sub-clip ${kind}${isSelected ? " selected" : ""}${
            isThisCueTrimming ? " dragging" : ""
          }${isFlagged ? " flagged" : ""}`}
          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
          title={`#${cue.id} (${formatRulerSec(startMs)}–${formatRulerSec(endMs)})${
            isFlagged ? ` • ${lowConfLabel}` : ""
          }: ${rawText}`}
          onClick={(e) => {
            e.stopPropagation();
            setActiveCueId(cue.id);
            segmentEndMsRef.current = null;
            seekPlayhead(startMs, false);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            playCueSegment(cue);
          }}
        >
          {isFlagged && (
            <span
              className="clip-review-pip"
              aria-hidden="true"
              style={{
                position: "absolute",
                top: "2px",
                right: "2px",
                width: "4px",
                height: "4px",
                borderRadius: "1px",
                background: "#f59e0b",
                pointerEvents: "none",
                zIndex: 3,
              }}
            />
          )}
          {showTrimHandles && (
            <div
              className="clip-trim-handle left"
              onPointerDown={(e) => beginTrimDrag(e, cue, "start", kind)}
              onPointerMove={moveTrimDrag}
              onPointerUp={endTrimDrag}
              onPointerCancel={endTrimDrag}
            />
          )}
          {showClipLabel && (
            <>
              <span className="clip-id">#{cue.id}</span>
              <span
                className={`clip-text${isPlaceholder ? " placeholder" : ""}`}
              >
                {displayText}
              </span>
            </>
          )}
          {showTrimHandles && (
            <div
              className="clip-trim-handle right"
              onPointerDown={(e) => beginTrimDrag(e, cue, "end", kind)}
              onPointerMove={moveTrimDrag}
              onPointerUp={endTrimDrag}
              onPointerCancel={endTrimDrag}
            />
          )}
        </div>
      );
    });
  };

  const showHours = totalMs >= 3_600_000;

  const srcLangSub = (
    activeProject?.detectedLanguage ||
    activeProject?.options.sourceLanguage ||
    jobOptions.sourceLanguage ||
    "EN"
  ).toUpperCase();
  const dstLangSub =
    (activeProject?.options.targetLanguage || jobOptions.targetLanguage) ===
    "none"
      ? "—"
      : (
          activeProject?.options.targetLanguage ||
          jobOptions.targetLanguage ||
          "SR"
        ).toUpperCase();

  const isLastCue =
    Boolean(activeCue) &&
    cues.length > 0 &&
    activeCue?.id === cues[cues.length - 1]?.id;

  const isSingleClip = effectiveClips.length === 1;

  return (
    <section
      id="timeline-panel"
      className={`${hasLoadedProjectOrFile ? "" : "tl-empty"}${
        isMediaDropActive ? " tl-drop-active" : ""
      }`.trim() || undefined}
      aria-label="Timeline"
      onDragOver={handleTimelineDragOver}
      onDragLeave={handleTimelineDragLeave}
      onDrop={handleTimelineDrop}
    >
      <audio
        ref={audioRef}
        preload="none"
        onPlay={(e) => {
          if (!isPlayingRef.current || !allowHtmlAudioPlaybackRef.current) {
            detachHtmlAudioElement(e.currentTarget);
          }
        }}
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
          if (!allowHtmlAudioPlaybackRef.current) {
            return;
          }
          if (
            Number.isFinite(el.duration) &&
            el.duration > 0 &&
            effectiveClipsRef.current.length <= 1 &&
            !activeProject?.durationMs &&
            liveAudioDurationMs <= 0
          ) {
            setLiveAudioDurationMs(Math.round(el.duration * 1000));
          }
          applyPendingHtmlAudioSeek(el);
        }}
        onCanPlay={(e) => {
          applyPendingHtmlAudioSeek(e.currentTarget);
        }}
        onSeeked={(e) => {
          const el = e.currentTarget;
          if (!allowHtmlAudioPlaybackRef.current) {
            return;
          }
          if (pendingHtmlAudioSeekSecRef.current !== null) {
            const bounded =
              Number.isFinite(el.duration) && el.duration > 0
                ? Math.min(el.duration, pendingHtmlAudioSeekSecRef.current)
                : pendingHtmlAudioSeekSecRef.current;
            if (Math.abs(el.currentTime - bounded) <= 0.6) {
              pendingHtmlAudioSeekSecRef.current = null;
            }
          }
        }}
        onEnded={() => {
          const clips = effectiveClipsRef.current;
          const curIdx = activeHtmlClipIndexRef.current;
          if (
            isPlayingRef.current &&
            curIdx >= 0 &&
            curIdx + 1 < clips.length
          ) {
            const nextClip = clips[curIdx + 1];
            const segEnd = segmentEndMsRef.current;
            if (segEnd === null || nextClip.timelineStartMs < segEnd) {
              playheadRef.current = nextClip.timelineStartMs;
              syncPlayheadDom(nextClip.timelineStartMs);
              if (webAudioBufferCacheRef.current.has(nextClip.audioPath)) {
                detachHtmlAudioElement(audioRef.current);
                void startWebAudioAtGlobalMs(nextClip.timelineStartMs);
              } else {
                void startHtmlAudioForClip(curIdx + 1, 0);
              }
              return;
            }
          }
          segmentEndMsRef.current = null;
          detachHtmlAudioElement(audioRef.current);
          setIsPlaying(false);
        }}
        onError={(e) => {
          if (!allowHtmlAudioPlaybackRef.current) {
            return;
          }
          console.warn(
            "[WaveformTimeline] <audio> load error",
            e.currentTarget.error?.code,
            e.currentTarget.error?.message,
          );
        }}
        className="hidden"
      />

      {pendingClipAction && (
        <div className="tl-confirm-bar" role="alert">
          <span className="tl-confirm-text">
            {pendingClipAction.type === "reorder"
              ? lang === "en"
                ? "Changing clip order after transcription may misalign existing cues. Continue?"
                : "Promena redosleda klipova nakon transkripcije može poremetiti postojeće titlove. Nastaviti?"
              : lang === "en"
                ? `Remove "${pendingClipAction.fileName}" from this timeline sequence?`
                : `Ukloniti "${pendingClipAction.fileName}" iz ove timeline sekvence?`}
          </span>
          <div className="tl-confirm-actions">
            <button
              type="button"
              className="tl-confirm-btn danger"
              onClick={confirmPendingClipAction}
            >
              {lang === "en" ? "Confirm" : "Potvrdi"}
            </button>
            <button
              type="button"
              className="tl-confirm-btn"
              onClick={() => setPendingClipAction(null)}
            >
              {lang === "en" ? "Cancel" : "Otkaži"}
            </button>
          </div>
        </div>
      )}

      {/* 3-Group Toolbar Layout */}
      <div className="tl-toolbar">
        {/* Group 1: Transport & tabular timecode */}
        <div className="tl-transport">
          <button
            id="tl-btn-play"
            className={`tl-icon-btn${isPlaying ? " playing" : ""}`}
            type="button"
            disabled={!hasLoadedProjectOrFile}
            title={fmtTooltip(playPauseLabel, "playPause")}
            onClick={togglePlayTimeline}
          >
            {isPlaying ? (
              <svg
                id="tl-icon-pause"
                width="11"
                height="11"
                viewBox="0 0 24 24"
                fill="currentColor"
              >
                <rect x="6" y="4" width="4" height="16" rx="1" />
                <rect x="14" y="4" width="4" height="16" rx="1" />
              </svg>
            ) : (
              <svg
                id="tl-icon-play"
                width="11"
                height="11"
                viewBox="0 0 24 24"
                fill="currentColor"
              >
                <polygon points="6 4 20 12 6 20 6 4" />
              </svg>
            )}
          </button>

          <button
            id="tl-btn-stop"
            className="tl-icon-btn"
            type="button"
            disabled={!hasLoadedProjectOrFile}
            title={
              lang === "en"
                ? "Stop and return to start"
                : "Zaustavi i vrati na početak"
            }
            onClick={stopTimeline}
          >
            <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor">
              <rect x="4" y="4" width="16" height="16" rx="2" />
            </svg>
          </button>

          <div className="tl-timecode" id="tl-timecode">
            <span ref={timecodeCurRef} id="tl-tc-cur" className="tl-tc-cur">
              {hasLoadedProjectOrFile
                ? formatTimecode(playheadRef.current, showHours)
                : "00:00:00.00"}
            </span>
            <span className="tl-tc-sep">/</span>
            <span className="tl-tc-tot">
              {hasLoadedProjectOrFile
                ? formatTimecode(audioEndMs, showHours)
                : "00:00:00.00"}
            </span>
          </div>
        </div>

        {/* Group 2: Compact Cue Editing Controls */}
        <div className="tl-edit-controls">
          <button
            type="button"
            className="tl-icon-btn"
            disabled={!hasLoadedProjectOrFile || !canUndo}
            onClick={undoCueEdit}
            title={fmtTooltip(t.table.undo, "undo")}
          >
            <Undo2 size={12} />
          </button>
          <button
            type="button"
            className="tl-icon-btn"
            disabled={!hasLoadedProjectOrFile || !canRedo}
            onClick={redoCueEdit}
            title={fmtTooltip(t.table.redo, "redo")}
          >
            <Redo2 size={12} />
          </button>

          <span className="tl-sep" aria-hidden="true" />

          <button
            type="button"
            className="tl-icon-btn"
            disabled={
              !hasLoadedProjectOrFile || (!activeCue && !canSplitAtPlayhead)
            }
            onClick={() => {
              const hit = findCueForTime(cues, playheadRef.current, false);
              const markerCue =
                hit &&
                playheadRef.current >= hit.startMs + MIN_SPLIT_MARGIN_MS &&
                playheadRef.current <= hit.endMs - MIN_SPLIT_MARGIN_MS
                  ? hit
                  : null;
              if (markerCue) {
                splitCueAtMidpoint(
                  markerCue.id,
                  Math.round(playheadRef.current),
                );
              } else if (activeCue) {
                splitCueAtMidpoint(activeCue.id);
              }
            }}
            title={fmtTooltip(t.table.splitCue, "splitCue")}
          >
            <Scissors size={12} />
          </button>
          <button
            type="button"
            className="tl-icon-btn"
            disabled={!hasLoadedProjectOrFile || !activeCue || isLastCue}
            onClick={() => activeCue && mergeCueWithNext(activeCue.id)}
            title={fmtTooltip(t.table.mergeNext, "mergeCue")}
          >
            <Merge size={12} />
          </button>
          <button
            type="button"
            className="tl-icon-btn add"
            disabled={!hasLoadedProjectOrFile || !activeProject}
            onClick={addCueAtEnd}
            title={t.table.addCue}
          >
            <Plus size={12} />
          </button>
          <button
            type="button"
            className="tl-icon-btn danger"
            disabled={!hasLoadedProjectOrFile || !activeCue}
            onClick={() => activeCue && deleteCueById(activeCue.id)}
            title={fmtTooltip(t.table.deleteCue, "deleteCue")}
          >
            <Trash2 size={12} />
          </button>
        </div>

        {/* Group 3: Follow Playhead & Zoom Controls */}
        <div className="tl-zoom-controls">
          <button
            id="tl-btn-follow"
            type="button"
            className={`tl-follow-btn${followPlayhead ? " active" : ""}`}
            aria-pressed={followPlayhead}
            title={fmtTooltip(t.player.followPlayheadHint, "toggleFollowPlayhead")}
            onClick={() => {
              const next = !followPlayhead;
              if (next) {
                userManualScrollDuringPlayRef.current = false;
              }
              void updateConfig({ followPlayhead: next });
            }}
          >
            <span>{t.player.followPlayhead}</span>
          </button>

          <span className="tl-sep" aria-hidden="true" />

          <button
            id="tl-zoom-out"
            className="tl-zoom-btn"
            type="button"
            disabled={!hasLoadedProjectOrFile}
            title={
              lang === "en"
                ? "Zoom out (Mouse wheel down)"
                : "Umanji zoom (Točkić miša dole)"
            }
            onClick={() => setZoomPct((z) => computeButtonZoomPct(z, "out"))}
          >
            −
          </button>
          <input
            id="tl-zoom-slider"
            className="tl-zoom-slider"
            type="range"
            disabled={!hasLoadedProjectOrFile}
            min={MIN_TIMELINE_ZOOM_PCT}
            max={MAX_TIMELINE_ZOOM_PCT}
            step={25}
            value={zoomPct}
            onChange={(e) => setZoomPct(Number(e.target.value))}
            aria-label="Timeline zoom"
          />
          <span id="tl-zoom-label" className="tl-zoom-label">
            {zoomPct}%
          </span>
          <button
            id="tl-zoom-in"
            className="tl-zoom-btn"
            type="button"
            disabled={!hasLoadedProjectOrFile}
            title={
              lang === "en"
                ? "Zoom in (Mouse wheel up)"
                : "Uvećaj zoom (Točkić miša gore)"
            }
            onClick={() => setZoomPct((z) => computeButtonZoomPct(z, "in"))}
          >
            +
          </button>
        </div>
      </div>

      <div className="tl-body">
        {/* Left Sticky Track Headers */}
        <div className="tl-headers-col">
          <div className="tl-corner-cell">TIMELINE</div>

          {/* Track 1: MP3 / Audio */}
          <div className="tl-track-header mp3">
            <div className="tl-th-info">
              <span className="tl-th-icon" aria-hidden="true">
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <path d="M4 10v4" />
                  <path d="M8 6v12" />
                  <path d="M12 3v18" />
                  <path d="M16 8v8" />
                  <path d="M20 11v2" />
                </svg>
              </span>
              <div className="tl-th-text">
                <span className="tl-th-title">MP3</span>
                <span className="tl-th-sub">
                  {effectiveClips.length > 1
                    ? `${effectiveClips.length} clips`
                    : "Audio"}
                </span>
              </div>
            </div>

            <div className="tl-th-actions">
              <button
                type="button"
                className={`tl-micro-btn js-mute-btn${
                  tracks.mp3.muted ? " active-mute" : ""
                }`}
                data-track="mp3"
                title={lang === "en" ? "Mute" : "Utišaj (Mute)"}
                onClick={() =>
                  setTracks((prev) => ({
                    ...prev,
                    mp3: { ...prev.mp3, muted: !prev.mp3.muted },
                  }))
                }
              >
                M
              </button>
              <button
                type="button"
                className={`tl-micro-btn js-lock-btn${
                  tracks.mp3.locked ? " active-lock" : ""
                }`}
                data-track="mp3"
                title={lang === "en" ? "Lock track" : "Zaključaj traku"}
                onClick={() =>
                  setTracks((prev) => ({
                    ...prev,
                    mp3: { ...prev.mp3, locked: !prev.mp3.locked },
                  }))
                }
              >
                <svg
                  width="10"
                  height="10"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="4" y="11" width="16" height="10" rx="2" />
                  <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                </svg>
              </button>
            </div>
          </div>

          {/* Track 2: Original transcript (localized) */}
          <div className="tl-track-header original">
            <div className="tl-th-info">
              <span className="tl-th-icon" aria-hidden="true">
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <path d="M4 7h16" />
                  <path d="M4 12h12" />
                  <path d="M4 17h14" />
                </svg>
              </span>
              <div className="tl-th-text">
                <span className="tl-th-title">{t.editor.originalTitle}</span>
                <span className="tl-th-sub">{srcLangSub}</span>
              </div>
            </div>

            <div className="tl-th-actions">
              <button
                type="button"
                className={`tl-micro-btn js-vis-btn${
                  tracks.original.hidden ? " active-hidden" : ""
                }`}
                data-track="original"
                title={
                  lang === "en" ? "Hide / show track" : "Sakrij / prikaži traku"
                }
                onClick={() =>
                  setTracks((prev) => ({
                    ...prev,
                    original: {
                      ...prev.original,
                      hidden: !prev.original.hidden,
                    },
                  }))
                }
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
                  <circle cx="12" cy="12" r="2.5" />
                </svg>
              </button>
              <button
                type="button"
                className={`tl-micro-btn js-lock-btn${
                  tracks.original.locked ? " active-lock" : ""
                }`}
                data-track="original"
                title={lang === "en" ? "Lock track" : "Zaključaj traku"}
                onClick={() =>
                  setTracks((prev) => ({
                    ...prev,
                    original: {
                      ...prev.original,
                      locked: !prev.original.locked,
                    },
                  }))
                }
              >
                <svg
                  width="10"
                  height="10"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="4" y="11" width="16" height="10" rx="2" />
                  <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                </svg>
              </button>
            </div>
          </div>

          {/* Track 3: Prevod */}
          <div className="tl-track-header prevod">
            <div className="tl-th-info">
              <span className="tl-th-icon" aria-hidden="true">
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="3" y="5" width="18" height="14" rx="2" />
                  <path d="M7 13h4" />
                  <path d="M13 13h4" />
                  <path d="M7 16h10" />
                </svg>
              </span>
              <div className="tl-th-text">
                <span className="tl-th-title">{t.editor.translationTitle}</span>
                <span className="tl-th-sub">{dstLangSub}</span>
              </div>
            </div>

            <div className="tl-th-actions">
              <button
                type="button"
                className={`tl-micro-btn js-vis-btn${
                  tracks.prevod.hidden ? " active-hidden" : ""
                }`}
                data-track="prevod"
                title={
                  lang === "en" ? "Hide / show track" : "Sakrij / prikaži traku"
                }
                onClick={() =>
                  setTracks((prev) => ({
                    ...prev,
                    prevod: { ...prev.prevod, hidden: !prev.prevod.hidden },
                  }))
                }
              >
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
                  <circle cx="12" cy="12" r="2.5" />
                </svg>
              </button>
              <button
                type="button"
                className={`tl-micro-btn js-lock-btn${
                  tracks.prevod.locked ? " active-lock" : ""
                }`}
                data-track="prevod"
                title={lang === "en" ? "Lock track" : "Zaključaj traku"}
                onClick={() =>
                  setTracks((prev) => ({
                    ...prev,
                    prevod: { ...prev.prevod, locked: !prev.prevod.locked },
                  }))
                }
              >
                <svg
                  width="10"
                  height="10"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="4" y="11" width="16" height="10" rx="2" />
                  <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                </svg>
              </button>
            </div>
          </div>
        </div>

        {/* Right Scrollable Tracks Viewport */}
        <div
          ref={viewportRef}
          id="tl-viewport"
          className="tl-viewport"
          onScroll={() => {
            if (scrollWindowRafRef.current === null) {
              scrollWindowRafRef.current = window.requestAnimationFrame(() => {
                scrollWindowRafRef.current = null;
                updateVisibleWindow();
              });
            }
            if (ignoreNextScrollEventRef.current) {
              ignoreNextScrollEventRef.current = false;
              return;
            }
            if (isPlayingRef.current) {
              userManualScrollDuringPlayRef.current = true;
            }
          }}
        >
          <div
            ref={contentRef}
            id="tl-content"
            className="tl-content"
            style={{ width: hasLoadedProjectOrFile ? `${zoomPct}%` : "100%" }}
          >
            <div
              ref={rulerRef}
              id="tl-ruler"
              className={hasLoadedProjectOrFile ? undefined : "empty"}
              onPointerDown={(e) => {
                e.preventDefault();
                if (typeof window !== "undefined") {
                  window.getSelection()?.removeAllRanges();
                }
                if (!hasLoadedProjectOrFile) return;
                scrubbingRef.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                scrubFromClientX(e.clientX);
              }}
              onPointerMove={(e) => {
                if (!hasLoadedProjectOrFile) return;
                if (scrubbingRef.current) {
                  scrubFromClientX(e.clientX);
                }
              }}
              onPointerUp={(e) => {
                scrubbingRef.current = false;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
              onPointerCancel={(e) => {
                scrubbingRef.current = false;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
            >
              {hasLoadedProjectOrFile &&
                rulerTicks.map((tick) => (
                  <Fragment key={`t-${tick.ms}`}>
                    <div
                      className={`tl-tick ${tick.isMajor ? "major" : "minor"}`}
                      style={{ left: `${tick.pct}%` }}
                    />
                    {tick.label !== null && (
                      <span
                        className="tl-tick-label"
                        style={{ left: `${tick.pct}%` }}
                      >
                        {tick.label}
                      </span>
                    )}
                  </Fragment>
                ))}
            </div>

            <div id="tl-gridlines" className="tl-gridlines">
              {hasLoadedProjectOrFile &&
                rulerTicks
                  .filter((tick) => tick.isMajor && tick.ms > 0 && tick.ms < totalMs)
                  .map((tick) => (
                    <div
                      key={`g-${tick.ms}`}
                      className="tl-gridline"
                      style={{ left: `${tick.pct}%` }}
                    />
                  ))}
            </div>

            {/* Lane 1: MP3 / Magnetic Multi-Clip Audio */}
            <div
              id="lane-mp3"
              className={`tl-lane${tracks.mp3.muted ? " muted" : ""}${
                tracks.mp3.locked ? " locked" : ""
              }`}
              onPointerDown={(e) => {
                if (
                  (e.target as HTMLElement | null)?.closest(
                    ".tl-clip-remove-btn",
                  )
                ) {
                  return;
                }
                e.preventDefault();
                if (typeof window !== "undefined") {
                  window.getSelection()?.removeAllRanges();
                }
                if (!hasLoadedProjectOrFile || tracks.mp3.locked) return;
                scrubbingRef.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                scrubFromClientX(e.clientX);
              }}
              onPointerMove={(e) => {
                if (!hasLoadedProjectOrFile || tracks.mp3.locked) return;
                if (scrubbingRef.current) {
                  scrubFromClientX(e.clientX);
                }
              }}
              onPointerUp={(e) => {
                scrubbingRef.current = false;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
              onPointerCancel={(e) => {
                scrubbingRef.current = false;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
            >
              {hasAudioSource &&
                totalMs > 0 &&
                effectiveClips.map((clip, idx) => {
                  const clipDurMs =
                    clip.durationMs > 0
                      ? clip.durationMs
                      : Math.max(1000, actualAudioDurationMs / Math.max(1, effectiveClips.length));
                  const leftPct = Math.max(
                    0,
                    Math.min(100, (clip.timelineStartMs / totalMs) * 100),
                  );
                  const widthPct = Math.max(
                    1,
                    Math.min(100 - leftPct, (clipDurMs / totalMs) * 100),
                  );
                  const isClipDragging = draggedClipIdx === idx;
                  const isClipDropTarget =
                    dropTargetClipIdx === idx &&
                    draggedClipIdx !== null &&
                    draggedClipIdx !== idx;

                  return (
                    <div
                      key={clip.clipId}
                      ref={(el) => {
                        if (el) {
                          clipBlockElsRef.current.set(clip.clipId, el);
                        } else {
                          clipBlockElsRef.current.delete(clip.clipId);
                        }
                      }}
                      data-clip-index={idx}
                      data-clip-id={clip.clipId}
                      className={`mp3-clip tl-clip-block${
                        isClipDragging ? " dragging" : ""
                      }${isClipDropTarget ? " drop-target" : ""}`}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                      draggable={!tracks.mp3.locked && effectiveClips.length > 1}
                      tabIndex={tracks.mp3.locked ? -1 : 0}
                      onKeyDown={(e) => {
                        if (
                          !tracks.mp3.locked &&
                          (e.key === "Delete" || e.key === "Backspace")
                        ) {
                          e.preventDefault();
                          e.stopPropagation();
                          requestRemoveClip(clip);
                        }
                      }}
                      onDragStart={(e) => {
                        if (tracks.mp3.locked || effectiveClips.length <= 1) {
                          e.preventDefault();
                          return;
                        }
                        e.stopPropagation();
                        setDraggedClipIdx(idx);
                        e.dataTransfer.setData(
                          "application/x-easysrt-clip-reorder",
                          String(idx),
                        );
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onDragOver={(e) => {
                        if (draggedClipIdx !== null) {
                          e.preventDefault();
                          e.stopPropagation();
                          if (dropTargetClipIdx !== idx) {
                            setDropTargetClipIdx(idx);
                          }
                        }
                      }}
                      onDrop={(e) => {
                        if (draggedClipIdx !== null) {
                          e.preventDefault();
                          e.stopPropagation();
                          const from = draggedClipIdx;
                          setDraggedClipIdx(null);
                          setDropTargetClipIdx(null);
                          requestReorderClip(from, idx);
                        }
                      }}
                      onDragEnd={() => {
                        setDraggedClipIdx(null);
                        setDropTargetClipIdx(null);
                      }}
                    >
                      {idx > 0 && (
                        <span className="tl-clip-seam" aria-hidden="true" />
                      )}
                      <span
                        id={isSingleClip ? "mp3-clip-tag" : undefined}
                        className="mp3-clip-tag"
                        title={clip.audioPath}
                      >
                        {clip.audioFileName}
                      </span>
                      {!tracks.mp3.locked && activeProject && (
                        <button
                          type="button"
                          className="tl-clip-remove-btn"
                          title={
                            lang === "en"
                              ? "Remove clip from timeline"
                              : "Ukloni klip sa timeline-a"
                          }
                          aria-label={
                            lang === "en"
                              ? `Remove ${clip.audioFileName}`
                              : `Ukloni ${clip.audioFileName}`
                          }
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            requestRemoveClip(clip);
                          }}
                        >
                          ×
                        </button>
                      )}
                      <canvas
                        ref={(el) => {
                          if (el) {
                            clipCanvasElsRef.current.set(clip.clipId, el);
                          } else {
                            clipCanvasElsRef.current.delete(clip.clipId);
                          }
                        }}
                        id={isSingleClip ? "mp3-waveform" : undefined}
                        className="tl-clip-waveform"
                      />
                    </div>
                  );
                })}
            </div>

            {/* Lane 2: Original transcript */}
            <div
              ref={laneOriginalRef}
              id="lane-original"
              className={`tl-lane${tracks.original.hidden ? " hidden-track" : ""}${
                tracks.original.locked ? " locked" : ""
              }`}
              onPointerDown={(e) => {
                e.preventDefault();
                if (typeof window !== "undefined") {
                  window.getSelection()?.removeAllRanges();
                }
                if (!hasLoadedProjectOrFile) return;
                if (e.target !== e.currentTarget) return;
                scrubbingRef.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                scrubFromClientX(e.clientX);
              }}
              onPointerMove={(e) => {
                if (!hasLoadedProjectOrFile) return;
                if (scrubbingRef.current) {
                  scrubFromClientX(e.clientX);
                }
              }}
              onPointerUp={(e) => {
                scrubbingRef.current = false;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
              onPointerCancel={(e) => {
                scrubbingRef.current = false;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
            >
              {renderClips("original")}
            </div>

            {/* Lane 3: Prevod */}
            <div
              ref={lanePrevodRef}
              id="lane-prevod"
              className={`tl-lane${tracks.prevod.hidden ? " hidden-track" : ""}${
                tracks.prevod.locked ? " locked" : ""
              }`}
              onPointerDown={(e) => {
                e.preventDefault();
                if (typeof window !== "undefined") {
                  window.getSelection()?.removeAllRanges();
                }
                if (!hasLoadedProjectOrFile) return;
                if (e.target !== e.currentTarget) return;
                scrubbingRef.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                scrubFromClientX(e.clientX);
              }}
              onPointerMove={(e) => {
                if (!hasLoadedProjectOrFile) return;
                if (scrubbingRef.current) {
                  scrubFromClientX(e.clientX);
                }
              }}
              onPointerUp={(e) => {
                scrubbingRef.current = false;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
              onPointerCancel={(e) => {
                scrubbingRef.current = false;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
            >
              {renderClips("prevod")}
            </div>

            {/* Vertical Playhead (only rendered when a file/project is loaded) */}
            {hasLoadedProjectOrFile && (
              <div
                ref={playheadElRef}
                id="tl-playhead"
                style={{
                  left: `${
                    totalMs > 0
                      ? Math.max(
                          0,
                          Math.min(100, (playheadRef.current / totalMs) * 100),
                        )
                      : 0
                  }%`,
                }}
              />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
