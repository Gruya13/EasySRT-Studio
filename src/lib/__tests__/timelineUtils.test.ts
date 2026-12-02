// @ts-ignore Node built-in strict assert without @types/node
import assert from "node:assert/strict";
// @ts-ignore Node built-in test runner without @types/node
import { describe, it } from "node:test";
import {
  DENSE_TIMELINE_DOM_CLIP_LIMIT,
  MAX_CANVAS_BACKING_WIDTH,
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
  recomputeMagneticClips,
  reorderMagneticClips,
  resolveTimelineMediaState,
  serializeMediaBinDragPayload,
  shouldCaptureTimelineSpace,
  shouldDecodeIntoWebAudio,
} from "../timelineUtils.ts";

describe("timelineUtils", () => {
  it("zooms smoothly up to 2000% on wheel up and down to 100% on wheel down", () => {
    let zoom = MIN_TIMELINE_ZOOM_PCT;
    assert.equal(zoom, 100);

    for (let i = 0; i < 60; i += 1) {
      zoom = computeWheelZoomPct(zoom, -100);
      assert.equal(zoom % 25, 0);
    }
    assert.equal(zoom, MAX_TIMELINE_ZOOM_PCT);
    assert.equal(MAX_TIMELINE_ZOOM_PCT, 2000);
    assert.equal(computeWheelZoomPct(MAX_TIMELINE_ZOOM_PCT, -120), 2000);

    for (let i = 0; i < 60; i += 1) {
      zoom = computeWheelZoomPct(zoom, 100);
      assert.equal(zoom % 25, 0);
    }
    assert.equal(zoom, MIN_TIMELINE_ZOOM_PCT);
    assert.equal(computeWheelZoomPct(MIN_TIMELINE_ZOOM_PCT, 120), 100);
    assert.equal(computeWheelZoomPct(350, 0), 350);
  });

  it("steps cleanly between 100% and 2000% for toolbar +/- buttons", () => {
    assert.equal(computeButtonZoomPct(100, "out"), 100);
    assert.equal(computeButtonZoomPct(100, "in"), 125);
    assert.equal(computeButtonZoomPct(400, "in"), 450);
    assert.equal(computeButtonZoomPct(400, "out"), 375);
    assert.equal(computeButtonZoomPct(450, "out"), 400);
    assert.equal(computeButtonZoomPct(1000, "in"), 1100);
    assert.equal(computeButtonZoomPct(1100, "out"), 1000);
    assert.equal(computeButtonZoomPct(2000, "in"), 2000);
  });

  it("clamps canvas backing width to 16384px at 2000% zoom and scales X accordingly", () => {
    const sized = computeSafeCanvasSize(28000, 58, 2);
    assert.equal(sized.backingWidth, MAX_CANVAS_BACKING_WIDTH);
    assert.equal(sized.backingHeight, 116);
    assert.equal(sized.scaleX, 16384 / 28000);
    assert.equal(sized.scaleY, 2);

    const normal = computeSafeCanvasSize(1000, 58, 2);
    assert.equal(normal.backingWidth, 2000);
    assert.equal(normal.scaleX, 2);
  });

  it("formats ruler timestamps with tenths for high-zoom sub-second ticks", () => {
    assert.equal(formatRulerTimestamp(0), "00:00");
    assert.equal(formatRulerTimestamp(200), "00:00.2");
    assert.equal(formatRulerTimestamp(1500), "00:01.5");
    assert.equal(formatRulerTimestamp(65000), "01:05");
    assert.equal(formatRulerTimestamp(3661500), "1:01:01.5");
  });

  it("resolves timeline media state across empty startup, queued audio, completed project, and standalone SRT/VTT", () => {
    // 1. Empty startup (nothing loaded)
    assert.deepEqual(
      resolveTimelineMediaState({
        activeProject: null,
        selectedQueueItem: null,
      }),
      {
        hasLoadedProjectOrFile: false,
        hasAudioSource: false,
        audioPath: null,
        audioFileName: null,
        isSubtitleOnly: false,
      },
    );

    // 2. Queued audio/video file before ASR (both with null activeProject and placeholder cues: [])
    assert.deepEqual(
      resolveTimelineMediaState({
        activeProject: null,
        selectedQueueItem: {
          audioPath: "/media/interview_ep1.webm",
          audioFileName: "interview_ep1.webm",
        },
      }),
      {
        hasLoadedProjectOrFile: true,
        hasAudioSource: true,
        audioPath: "/media/interview_ep1.webm",
        audioFileName: "interview_ep1.webm",
        isSubtitleOnly: false,
      },
    );
    assert.deepEqual(
      resolveTimelineMediaState({
        activeProject: {
          audioPath: "/media/interview_ep1.mp3",
          audioFileName: "interview_ep1.mp3",
          cues: [],
        },
        selectedQueueItem: {
          audioPath: "/media/interview_ep1.mp3",
          audioFileName: "interview_ep1.mp3",
        },
      }),
      {
        hasLoadedProjectOrFile: true,
        hasAudioSource: true,
        audioPath: "/media/interview_ep1.mp3",
        audioFileName: "interview_ep1.mp3",
        isSubtitleOnly: false,
      },
    );

    // 3. Completed audio + subtitle project
    assert.deepEqual(
      resolveTimelineMediaState({
        activeProject: {
          audioPath: "C:\\Studio\\Podcast_Ep14.mp4",
          audioFileName: "Podcast_Ep14.mp4",
          cues: [
            {
              id: 1,
              startMs: 500,
              endMs: 3200,
              sourceText: "Hello world",
              translatedText: "Zdravo svete",
              cps: 4.4,
              warnings: [],
            },
          ],
        },
        selectedQueueItem: null,
      }),
      {
        hasLoadedProjectOrFile: true,
        hasAudioSource: true,
        audioPath: "C:\\Studio\\Podcast_Ep14.mp4",
        audioFileName: "Podcast_Ep14.mp4",
        isSubtitleOnly: false,
      },
    );

    // 4. Standalone imported .srt / .vtt without companion audio
    assert.deepEqual(
      resolveTimelineMediaState({
        activeProject: {
          audioPath: "/subs/movie_subtitles.srt",
          audioFileName: "movie_subtitles.srt",
          cues: [
            {
              id: 1,
              startMs: 1000,
              endMs: 4000,
              sourceText: "Imported subtitle",
              translatedText: "",
              cps: 5.7,
              warnings: [],
            },
          ],
        },
        selectedQueueItem: null,
      }),
      {
        hasLoadedProjectOrFile: true,
        hasAudioSource: false,
        audioPath: null,
        audioFileName: null,
        isSubtitleOnly: true,
      },
    );

    assert.deepEqual(
      resolveTimelineMediaState({
        activeProject: {
          audioPath: "captions.VTT",
          audioFileName: "captions.VTT",
          cues: [],
        },
        selectedQueueItem: null,
      }),
      {
        hasLoadedProjectOrFile: true,
        hasAudioSource: false,
        audioPath: null,
        audioFileName: null,
        isSubtitleOnly: true,
      },
    );
  });

  it("infers MIME types from RIFF/ID3/OggS/fLaC magic headers and falls back to extensions", () => {
    const wavBytes = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
    ]);
    // Transcoded WAV payload from an .mp4 or .mkv path must resolve to audio/wav
    assert.equal(inferAudioMimeType("/tmp/video.mp4", wavBytes.buffer), "audio/wav");
    assert.equal(inferAudioMimeType("/tmp/clip.mkv", wavBytes), "audio/wav");

    const id3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x04]);
    assert.equal(inferAudioMimeType("unknown.bin", id3Bytes), "audio/mpeg");

    const oggBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53]);
    assert.equal(inferAudioMimeType("voice.opus", oggBytes), "audio/ogg");

    const flacBytes = new Uint8Array([0x66, 0x4c, 0x61, 0x43]);
    assert.equal(inferAudioMimeType("track.dat", flacBytes), "audio/flac");

    // Extension fallbacks
    assert.equal(inferAudioMimeType("/a/b/speech.MP3"), "audio/mpeg");
    assert.equal(inferAudioMimeType("/a/b/speech.wav"), "audio/wav");
    assert.equal(inferAudioMimeType("/a/b/podcast.m4a"), "audio/mp4");
    assert.equal(inferAudioMimeType("/a/b/clip.aac"), "audio/aac");
    assert.equal(inferAudioMimeType("/a/b/clip.webm"), "audio/webm");
  });

  it("captures Space transport exclusively outside text entry fields and yields to modals (V05-L1)", () => {
    const closedModals = {
      isSettingsOpen: false,
      isExportOpen: false,
      isSetupOpen: false,
      isUpdaterOpen: false,
      isCheckpointsOpen: false,
      isBugReportOpen: false,
      onlineConfirm: { open: false },
    };

    assert.equal(isAnyModalOpen(closedModals), false);
    assert.equal(
      isAnyModalOpen({ ...closedModals, onlineConfirm: { open: true } }),
      true,
    );

    // Focused <button> / checkbox / range slider are NOT text-entry elements -> Space must trigger transport
    assert.equal(isTextEntryElement({ tagName: "BUTTON" }), false);
    assert.equal(
      isTextEntryElement({ tagName: "INPUT", type: "checkbox" }),
      false,
    );
    assert.equal(
      isTextEntryElement({ tagName: "INPUT", type: "range" }),
      false,
    );
    assert.equal(isTextEntryElement({ tagName: "TEXTAREA" }), true);
    assert.equal(
      isTextEntryElement({ tagName: "INPUT", type: "text" }),
      true,
    );
    assert.equal(isTextEntryElement({ isContentEditable: true }), true);

    assert.equal(
      shouldCaptureTimelineSpace({
        code: "Space",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: { tagName: "BUTTON" },
        modalState: closedModals,
      }),
      true,
    );

    assert.equal(
      shouldCaptureTimelineSpace({
        code: "Space",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: { tagName: "TEXTAREA" },
        modalState: closedModals,
      }),
      false,
    );

    assert.equal(
      shouldCaptureTimelineSpace({
        code: "Space",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: { tagName: "BUTTON" },
        modalState: { ...closedModals, onlineConfirm: { open: true } },
      }),
      false,
    );

    // Win11 QA: synthetic/on-screen/SendKeys keyboards may omit e.code (""/"Unidentified") while sending key: " "
    assert.equal(
      shouldCaptureTimelineSpace({
        code: "",
        key: " ",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: { tagName: "BUTTON" },
        modalState: closedModals,
      }),
      true,
    );
    assert.equal(
      shouldCaptureTimelineSpace({
        code: "Unidentified",
        key: " ",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: { tagName: "INPUT", type: "text" },
        modalState: closedModals,
      }),
      false,
    );
  });

  it("holds nearest preceding cue across breathing gaps and pages viewport during Follow Playhead", () => {
    const cues = [
      {
        id: 1,
        startMs: 500,
        endMs: 2000,
        sourceText: "First",
        translatedText: "Prvi",
        cps: 5,
        warnings: [],
      },
      {
        id: 2,
        startMs: 2500,
        endMs: 4000,
        sourceText: "Second",
        translatedText: "Drugi",
        cps: 5,
        warnings: [],
      },
    ];

    assert.equal(findCueForTime(cues, 2200, false), null);
    assert.equal(findCueForTime(cues, 2200, true)?.id, 1);
    assert.equal(findCueForTime(cues, 100, true)?.id, 1);

    assert.equal(
      computeFollowPlayheadScrollLeft({
        playheadMs: 1000,
        totalMs: 10000,
        contentWidthPx: 4000,
        viewportWidthPx: 1000,
        currentScrollLeft: 0,
      }),
      null,
    );

    const scrolled = computeFollowPlayheadScrollLeft({
      playheadMs: 3000,
      totalMs: 10000,
      contentWidthPx: 4000,
      viewportWidthPx: 1000,
      currentScrollLeft: 0,
    });
    assert.equal(scrolled, 1050);
  });

  it("clears navigator.mediaSession playbackState and all action handlers cleanly (V05-L1)", () => {
    const clearedActions: string[] = [];
    const mockSession = {
      playbackState: "playing",
      metadata: { title: "clip.mp3" },
      setActionHandler(action: string, handler: unknown) {
        if (handler === null) {
          clearedActions.push(action);
        }
      },
    };

    clearMediaSession(mockSession);
    assert.equal(mockSession.playbackState, "none");
    assert.equal(mockSession.metadata, null);
    assert.ok(clearedActions.includes("play"));
    assert.ok(clearedActions.includes("pause"));
    assert.ok(clearedActions.includes("stop"));
  });

  it("gates eager Web Audio decodeAudioData by safe duration (15 min) and byte size (24 MiB)", () => {
    // Normal short clip -> eager decode enabled
    assert.equal(
      shouldDecodeIntoWebAudio({
        durationMs: 2 * 60 * 1000,
        byteLength: 2 * 1024 * 1024,
      }),
      true,
    );
    // Exact upper boundaries -> allowed
    assert.equal(
      shouldDecodeIntoWebAudio({
        durationMs: 15 * 60 * 1000,
        byteLength: 24 * 1024 * 1024,
      }),
      true,
    );
    // 55-minute / 50.37 MiB podcast (Derek Vilis prevod.mp3) -> stream via <audio>
    assert.equal(
      shouldDecodeIntoWebAudio({
        durationMs: 3_292_969,
        byteLength: 52_820_842,
      }),
      false,
    );
    // Short high-bitrate WAV > 24 MiB -> stream via <audio>
    assert.equal(
      shouldDecodeIntoWebAudio({
        durationMs: 5 * 60 * 1000,
        byteLength: 30 * 1024 * 1024,
      }),
      false,
    );
    // Long low-bitrate MP3 <= 24 MiB (> 15 min) -> stream via <audio>
    assert.equal(
      shouldDecodeIntoWebAudio({
        durationMs: 40 * 60 * 1000,
        byteLength: 18 * 1024 * 1024,
      }),
      false,
    );
    // Empty or invalid byteLength -> false
    assert.equal(
      shouldDecodeIntoWebAudio({ durationMs: 60_000, byteLength: 0 }),
      false,
    );
  });

  it("binary-searches 1500+ cues in findCueForTime and slices viewport windows accurately", () => {
    const denseCues = Array.from({ length: 1500 }, (_, i) => ({
      id: i + 1,
      startMs: i * 2000 + 100,
      endMs: i * 2000 + 1800,
      sourceText: `Cue ${i + 1}`,
      translatedText: `Titl ${i + 1}`,
      cps: 10,
      warnings: [],
    }));

    assert.equal(findCueForTime(denseCues, 50, false), null);
    assert.equal(findCueForTime(denseCues, 50, true)?.id, 1);
    assert.equal(findCueForTime(denseCues, 100, false)?.id, 1);
    assert.equal(findCueForTime(denseCues, 1800, false)?.id, 1);
    // Mid-cue hit near cue #901 (start 1,800,100)
    assert.equal(findCueForTime(denseCues, 1_800_900, false)?.id, 901);
    // Inter-cue breathing gap after cue #901 (end 1,801,800 -> start 1,802,100)
    assert.equal(findCueForTime(denseCues, 1_801_950, false), null);
    assert.equal(findCueForTime(denseCues, 1_801_950, true)?.id, 901);
    // Past last cue
    assert.equal(findCueForTime(denseCues, 4_000_000, false), null);
    assert.equal(findCueForTime(denseCues, 4_000_000, true)?.id, 1500);

    // Viewport quantization keeps identical window across small scroll steps
    const winA = computeVisibleTimeWindow({
      scrollLeft: 400,
      viewportWidthPx: 1000,
      contentWidthPx: 20_000,
      totalMs: 3_000_000,
    });
    const winB = computeVisibleTimeWindow({
      scrollLeft: 480,
      viewportWidthPx: 1000,
      contentWidthPx: 20_000,
      totalMs: 3_000_000,
    });
    assert.deepEqual(winA, winB);

    const range = getVisibleCueRange(denseCues, 1_000_000, 1_100_000);
    assert.ok(range.endIndex - range.startIndex < DENSE_TIMELINE_DOM_CLIP_LIMIT);
    assert.ok(denseCues[range.startIndex].endMs >= 1_000_000);
    assert.ok(denseCues[range.endIndex - 1].startMs <= 1_100_000);
    assert.deepEqual(getVisibleCueRange([], 0, 10_000), {
      startIndex: 0,
      endIndex: 0,
    });
  });

  it("recomputes magnetic clips, wraps legacy single-file projects, reorders, and resolves clip time", () => {
    // 1. Legacy single-file audio project wraps transparently as 1-clip sequence
    const legacyClips = getEffectiveTimelineClips({
      jobId: "job-legacy",
      audioPath: "/media/part1.mp3",
      audioFileName: "part1.mp3",
      durationMs: 12000,
    });
    assert.equal(legacyClips.length, 1);
    assert.equal(legacyClips[0].timelineStartMs, 0);
    assert.equal(legacyClips[0].durationMs, 12000);
    assert.equal(legacyClips[0].audioFileName, "part1.mp3");

    // Standalone .srt returns []
    assert.deepEqual(
      getEffectiveTimelineClips({
        jobId: "job-srt",
        audioPath: "/subs/movie.srt",
        audioFileName: "movie.srt",
        durationMs: 9000,
      }),
      [],
    );

    // 2. Magnetic offset recomputation across multi-clip sequence with optional gap
    const recomputed = recomputeMagneticClips([
      {
        clipId: "c1",
        audioPath: "/m/01.mp3",
        audioFileName: "01.mp3",
        timelineStartMs: 999,
        durationMs: 10000,
        gapBeforeMs: 0,
      },
      {
        clipId: "c2",
        audioPath: "/m/02.mp3",
        audioFileName: "02.mp3",
        timelineStartMs: 0,
        durationMs: 15000,
        gapBeforeMs: 0,
      },
      {
        clipId: "c3",
        audioPath: "/m/03.mp3",
        audioFileName: "03.mp3",
        timelineStartMs: 0,
        durationMs: 5000,
        gapBeforeMs: 500,
      },
    ]);
    assert.deepEqual(
      recomputed.map((c) => [c.clipId, c.timelineStartMs, c.durationMs]),
      [
        ["c1", 0, 10000],
        ["c2", 10000, 15000],
        ["c3", 25500, 5000],
      ],
    );
    assert.equal(getTimelineClipsTotalDurationMs(recomputed), 30500);

    // 3. findClipForTime resolves boundaries, local offsets, and silence gaps
    assert.equal(findClipForTime(recomputed, 0)?.clip.clipId, "c1");
    assert.equal(findClipForTime(recomputed, 9999)?.localMs, 9999);
    assert.deepEqual(
      (() => {
        const m = findClipForTime(recomputed, 10000);
        return m ? [m.clip.clipId, m.index, m.localMs] : null;
      })(),
      ["c2", 1, 0],
    );
    assert.equal(findClipForTime(recomputed, 25200), null);
    assert.equal(findClipForTime(recomputed, 25500)?.clip.clipId, "c3");
    assert.equal(findClipForTime(recomputed, 30500)?.clip.clipId, "c3");

    // 4. reorderMagneticClips moves clips cleanly and recalculates timelineStartMs
    const reordered = reorderMagneticClips(recomputed, 2, 0);
    assert.deepEqual(
      reordered.map((c) => [c.clipId, c.timelineStartMs]),
      [
        ["c3", 500],
        ["c1", 5500],
        ["c2", 15500],
      ],
    );

    // Drag payload roundtrip
    assert.equal(MEDIA_BIN_DRAG_MIME, "application/x-easysrt-clips");
    const serialized = serializeMediaBinDragPayload(["job-1", "job-2"]);
    assert.deepEqual(parseMediaBinDragPayload(serialized), ["job-1", "job-2"]);
    assert.deepEqual(parseMediaBinDragPayload("invalid-json"), []);
  });
});
