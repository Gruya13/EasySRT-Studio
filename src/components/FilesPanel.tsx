import { getCurrentWindow } from "@tauri-apps/api/window";
import { AlertTriangle, Download, GripVertical, Plus, RotateCw, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getDictionary, normalizeUiLanguage } from "../i18n";
import { formatDurationShort, isTauriRuntime } from "../lib/subtitleUtils";
import { openDialogPreservingMaximize } from "../lib/tauri";
import {
  MEDIA_BIN_DRAG_MIME,
  getEffectiveTimelineClips,
  isSubtitleOnlyPath,
  serializeMediaBinDragPayload,
} from "../lib/timelineUtils";
import {
  getFlaggedCueIds,
  isSameLanguagePolish,
  useAppStore,
  type BatchQueueItem,
} from "../stores/appStore";
import type { JobPhase, ProjectUsageSummary } from "../types/models";

const SUPPORTED_EXTENSIONS = [
  "mp3",
  "wav",
  "m4a",
  "flac",
  "ogg",
  "aac",
  "opus",
  "mp4",
  "mkv",
  "webm",
  "srt",
  "vtt",
];

function isSubtitleFileName(nameOrPath: string): boolean {
  return /\.(srt|vtt)$/i.test(nameOrPath.trim());
}

function getFileFormatLabel(fileName: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(fileName.trim());
  return match ? match[1].toUpperCase() : "MEDIA";
}

function isProcessingPhase(phase: JobPhase): boolean {
  return (
    phase === "convertingAudio" ||
    phase === "transcribing" ||
    phase === "segmenting" ||
    phase === "translating" ||
    phase === "polishing"
  );
}

function readBrowserFileText(file: File): Promise<string> {
  if (typeof file.text === "function") {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () =>
      reject(reader.error ?? new Error("Failed to read file"));
    reader.readAsText(file, "utf-8");
  });
}

type RowVisualStatus = "done" | "processing" | "queued" | "failed" | "cancelled";
type QueueFilterStatus = "all" | "done" | "pending" | "failed";

function readQueueText(
  section: Record<string, unknown>,
  key: string,
  fallbackEn: string,
  fallbackSr: string,
  lang: "en" | "sr",
): string {
  const val = section[key];
  if (typeof val === "string" && val.length > 0) {
    return val;
  }
  return lang === "en" ? fallbackEn : fallbackSr;
}

function formatTokenCount(totalTokens: number): string {
  if (totalTokens >= 1_000_000) {
    return `${(totalTokens / 1_000_000).toFixed(1)}M`;
  }
  if (totalTokens >= 1_000) {
    return `${(totalTokens / 1_000).toFixed(1)}k`;
  }
  return String(totalTokens);
}

function formatCostPillText(
  usage: ProjectUsageSummary,
  localLabel: string,
  unpricedLabel: string,
): string {
  if (usage.provider === "localLlama") {
    return localLabel;
  }
  const totalTok = usage.inputTokens + usage.outputTokens;
  const tokStr = `${formatTokenCount(totalTok)} tok`;
  if (!usage.pricingKnown) {
    return `— • ${unpricedLabel} • ${tokStr}`;
  }
  const usd = usage.estimatedCostUsd;
  const usdStr =
    usd <= 0
      ? "$0"
      : usd < 0.001
        ? `~$${usd.toFixed(4)}`
        : usd < 1
          ? `~$${usd.toFixed(3)}`
          : `~$${usd.toFixed(2)}`;
  return `${usdStr} • ${tokStr}`;
}

function toRowStatus(phase: JobPhase): RowVisualStatus {
  if (phase === "completed") return "done";
  if (isProcessingPhase(phase)) return "processing";
  if (phase === "failed") return "failed";
  if (phase === "cancelled") return "cancelled";
  return "queued";
}

function naturalCompareFileName(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

export function FilesPanel() {
  const config = useAppStore((s) => s.config);
  const jobOptions = useAppStore((s) => s.jobOptions);
  const workflowMode = useAppStore((s) => s.workflowMode);
  const batchQueue = useAppStore((s) => s.batchQueue);
  const activeJobId = useAppStore((s) => s.activeJobId);
  const activeProject = useAppStore((s) => s.activeProject);
  const isRunningBatch = useAppStore((s) => s.isRunningBatch);
  const probeResults = useAppStore((s) => s.probeResults);

  const setWorkflowMode = useAppStore((s) => s.setWorkflowMode);
  const setJobOptions = useAppStore((s) => s.setJobOptions);
  const enqueueAudioFiles = useAppStore((s) => s.enqueueAudioFiles);
  const addMediaToTimeline = useAppStore((s) => s.addMediaToTimeline);
  const importSubtitleFromPath = useAppStore((s) => s.importSubtitleFromPath);
  const importSubtitleFromText = useAppStore((s) => s.importSubtitleFromText);
  const selectQueueItem = useAppStore((s) => s.selectQueueItem);
  const removeQueueItem = useAppStore((s) => s.removeQueueItem);
  const clearCompletedQueueItems = useAppStore(
    (s) => s.clearCompletedQueueItems,
  );
  const reprocessQueueItem = useAppStore((s) => s.reprocessQueueItem);
  const setExportOpen = useAppStore((s) => s.setExportOpen);
  const startBatchPipeline = useAppStore((s) => s.startBatchPipeline);
  const runTimelineSequence = useAppStore((s) => s.runTimelineSequence);
  const stopProcessingQueue = useAppStore((s) => s.stopProcessingQueue);

  const [isDragging, setIsDragging] = useState(false);
  const [selectedJobIds, setSelectedJobIds] = useState<string[]>([]);
  const [lastAnchorJobId, setLastAnchorJobId] = useState<string | null>(null);
  const [filterQuery, setFilterQuery] = useState("");
  const [filterStatus, setFilterStatus] = useState<QueueFilterStatus>("all");
  const filePickerRef = useRef<HTMLInputElement | null>(null);

  const lang = normalizeUiLanguage(config.uiLanguage);
  const t = getDictionary(lang);
  const queueDict = t.queue as unknown as Record<string, unknown>;

  const displayRows: BatchQueueItem[] = useMemo(() => {
    if (batchQueue.length > 0) {
      return batchQueue;
    }
    if (activeProject) {
      return [
        {
          jobId: activeProject.jobId,
          audioPath: activeProject.audioPath,
          audioFileName: activeProject.audioFileName,
          phase: activeProject.phase,
          percent: activeProject.phase === "completed" ? 100 : 0,
          detail: activeProject.phase,
          project: activeProject,
          errorMessage: activeProject.errorMessage,
        },
      ];
    }
    return [];
  }, [batchQueue, activeProject]);

  // Prune stale selection IDs when rows are removed
  useEffect(() => {
    const validIds = new Set(displayRows.map((r) => r.jobId));
    setSelectedJobIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [displayRows]);

  const doneCount = useMemo(
    () => displayRows.filter((r) => r.phase === "completed").length,
    [displayRows],
  );

  const showFilterBar = displayRows.length >= 4;

  const filteredRows = useMemo(() => {
    if (!showFilterBar) {
      return displayRows;
    }
    const q = filterQuery.trim().toLowerCase();
    return displayRows.filter((item) => {
      const status = toRowStatus(item.phase);
      if (filterStatus === "done" && status !== "done") return false;
      if (
        filterStatus === "pending" &&
        status !== "queued" &&
        status !== "processing"
      ) {
        return false;
      }
      if (
        filterStatus === "failed" &&
        status !== "failed" &&
        status !== "cancelled"
      ) {
        return false;
      }
      if (q) {
        const hay = `${item.audioFileName} ${item.project?.topicContext ?? ""} ${probeResults[item.jobId]?.topic ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [showFilterBar, displayRows, filterQuery, filterStatus, probeResults]);

  const activeTimelineClips = useMemo(
    () => getEffectiveTimelineClips(activeProject),
    [activeProject],
  );

  const selectedAudioJobIds = useMemo(() => {
    const rowById = new Map(displayRows.map((r) => [r.jobId, r]));
    return selectedJobIds
      .map((id) => rowById.get(id))
      .filter(
        (item): item is BatchQueueItem =>
          Boolean(item) && !isSubtitleOnlyPath(item!.audioPath),
      )
      .sort((a, b) => naturalCompareFileName(a.audioFileName, b.audioFileName))
      .map((item) => item.jobId);
  }, [displayRows, selectedJobIds]);

  const handleSelectedPaths = (paths: string[]) => {
    const audioPaths: string[] = [];
    for (const path of paths) {
      if (!path) continue;
      if (isSubtitleFileName(path)) {
        void importSubtitleFromPath(path);
      } else {
        audioPaths.push(path);
      }
    }
    if (audioPaths.length > 0) {
      enqueueAudioFiles(audioPaths);
    }
  };

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }
    let unlisten: (() => void) | null = null;
    let active = true;

    void getCurrentWindow()
      .onDragDropEvent((event) => {
        if (!active) return;
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setIsDragging(true);
        } else if (payload.type === "drop") {
          setIsDragging(false);
          if (Array.isArray(payload.paths) && payload.paths.length > 0) {
            handleSelectedPaths(payload.paths);
          }
        } else {
          setIsDragging(false);
        }
      })
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => {
        // Ignore if drag-drop listener is unavailable
      });

    return () => {
      active = false;
      if (unlisten) {
        unlisten();
      }
    };
  }, []);

  const handleAddFilesClick = async () => {
    if (isTauriRuntime()) {
      try {
        const selected = await openDialogPreservingMaximize({
          multiple: true,
          filters: [
            {
              name: "Media & Subtitles",
              extensions: SUPPORTED_EXTENSIONS,
            },
          ],
        });
        if (Array.isArray(selected) && selected.length > 0) {
          handleSelectedPaths(selected);
        } else if (typeof selected === "string" && selected) {
          handleSelectedPaths([selected]);
        }
        return;
      } catch {
        // Fallback to hidden file input
      }
    }
    filePickerRef.current?.click();
  };

  const handleBrowserFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) {
      return;
    }
    const audioPaths: string[] = [];
    for (const file of Array.from(files)) {
      if (isSubtitleFileName(file.name)) {
        void readBrowserFileText(file).then((text) => {
          importSubtitleFromText(file.name, text);
        });
      } else {
        audioPaths.push(file.name);
      }
    }
    if (audioPaths.length > 0) {
      enqueueAudioFiles(audioPaths);
    }
    e.target.value = "";
  };

  const handleDrop = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    setIsDragging(false);
    // Ignore internal Media Bin drag payloads dropped back on FilesPanel
    if (e.dataTransfer.types.includes(MEDIA_BIN_DRAG_MIME)) {
      return;
    }
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) {
      return;
    }

    const audioPaths: string[] = [];
    for (const file of files) {
      const nativePath = (file as File & { path?: string }).path;
      const targetName = nativePath || file.name;
      if (!targetName) continue;

      if (isSubtitleFileName(targetName)) {
        if (isTauriRuntime() && nativePath) {
          void importSubtitleFromPath(nativePath);
        } else {
          void readBrowserFileText(file).then((text) => {
            importSubtitleFromText(file.name, text);
          });
        }
      } else {
        audioPaths.push(targetName);
      }
    }

    if (audioPaths.length > 0) {
      enqueueAudioFiles(audioPaths);
    }
  };

  const handleStopBatch = () => {
    void stopProcessingQueue();
  };

  const handleRowClick = (
    e: React.MouseEvent<HTMLDivElement>,
    item: BatchQueueItem,
  ) => {
    const isCtrl = e.ctrlKey || e.metaKey;
    const isShift = e.shiftKey;

    if (isShift && lastAnchorJobId) {
      const anchorIdx = displayRows.findIndex(
        (r) => r.jobId === lastAnchorJobId,
      );
      const targetIdx = displayRows.findIndex((r) => r.jobId === item.jobId);
      if (anchorIdx !== -1 && targetIdx !== -1) {
        const start = Math.min(anchorIdx, targetIdx);
        const end = Math.max(anchorIdx, targetIdx);
        const rangeIds = displayRows.slice(start, end + 1).map((r) => r.jobId);
        setSelectedJobIds(rangeIds);
        return;
      }
    }

    if (isCtrl) {
      setSelectedJobIds((prev) =>
        prev.includes(item.jobId)
          ? prev.filter((id) => id !== item.jobId)
          : [...prev, item.jobId],
      );
      setLastAnchorJobId(item.jobId);
      return;
    }

    setSelectedJobIds([item.jobId]);
    setLastAnchorJobId(item.jobId);

    // Clicking a completed project opens it directly on the timeline & editor
    if (item.project && item.project.cues.length > 0) {
      selectQueueItem(item.jobId);
    }
  };

  const handleRowDragStart = (
    e: React.DragEvent<HTMLDivElement>,
    item: BatchQueueItem,
  ) => {
    if (isSubtitleOnlyPath(item.audioPath)) {
      e.preventDefault();
      return;
    }
    const useMultiSelection =
      selectedJobIds.includes(item.jobId) && selectedAudioJobIds.length > 1;
    const dragIds = useMultiSelection ? selectedAudioJobIds : [item.jobId];
    const payload = serializeMediaBinDragPayload(dragIds);
    e.dataTransfer.setData(MEDIA_BIN_DRAG_MIME, payload);
    e.dataTransfer.setData("text/plain", dragIds.join(","));
    e.dataTransfer.effectAllowed = "copyMove";
  };

  const renderStatusIcon = (status: RowVisualStatus) => {
    if (status === "done") {
      return (
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
          <polyline points="22 4 12 14.01 9 11.01" />
        </svg>
      );
    }
    if (status === "processing") {
      return (
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
        >
          <path d="M4 10v4" />
          <path d="M8 6v12" />
          <path d="M12 3v18" />
          <path d="M16 8v8" />
          <path d="M20 11v2" />
        </svg>
      );
    }
    if (status === "failed") {
      return (
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="12" cy="12" r="9" />
          <line x1="12" y1="8" x2="12" y2="12" />
          <line x1="12" y1="16" x2="12.01" y2="16" />
        </svg>
      );
    }
    return (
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
        <circle cx="12" cy="12" r="9" />
        <polyline points="12 7 12 12 15 14" />
      </svg>
    );
  };

  const renderBadgeText = (item: BatchQueueItem, status: RowVisualStatus) => {
    if (status === "done") {
      return lang === "en" ? "Completed" : "Završeno";
    }
    if (status === "processing") {
      const pct = Math.round(item.percent);
      const phaseLabel =
        item.phase === "convertingAudio"
          ? "Audio"
          : item.phase === "transcribing"
            ? "Whisper"
            : item.phase === "translating"
              ? lang === "en"
                ? "Translating"
                : "Prevod"
              : item.phase === "polishing"
                ? lang === "en"
                  ? "Polishing"
                  : "Poliranje"
                : lang === "en"
                  ? "Processing"
                  : "Obrada";
      return `${phaseLabel} ${pct}%`;
    }
    if (status === "failed") {
      return lang === "en" ? "Failed" : "Greška";
    }
    if (status === "cancelled") {
      return lang === "en" ? "Cancelled" : "Prekinuto";
    }
    return lang === "en" ? "Queued" : "Na čekanju";
  };

  const showAddressHint =
    (jobOptions.addressForm ?? "auto") === "auto";

  return (
    <section
      id="files-panel"
      aria-label={lang === "sr" ? "Media Bin" : "Media Bin"}
      className={isDragging ? "dragover" : undefined}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(MEDIA_BIN_DRAG_MIME)) {
          return;
        }
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
    >
      <header className="files-head mb-header">
        <div className="ec-head-left">
          <span className="files-head-icon" aria-hidden="true">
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
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="8" y1="13" x2="16" y2="13" />
              <line x1="8" y1="17" x2="13" y2="17" />
            </svg>
          </span>
          <span className="ec-title">
            {lang === "en" ? "Media Bin" : "Medijska korpa"}
          </span>
          <span
            id="files-summary"
            className="files-summary-pill mb-count-pill"
          >
            {doneCount}/{displayRows.length}{" "}
            {lang === "en" ? "done" : "završeno"}
          </span>
        </div>

        <div className="files-head-actions">
          <div
            className="mb-mode-switch"
            role="group"
            aria-label={
              lang === "en" ? "Processing workflow" : "Režim obrade"
            }
          >
            <button
              type="button"
              className={`mb-mode-btn${
                workflowMode === "sequence" ? " active" : ""
              }`}
              disabled={isRunningBatch}
              onClick={() => setWorkflowMode("sequence")}
              title={
                lang === "en"
                  ? "Assemble clips onto timeline and process as one continuous sequence"
                  : "Složi klipove na timeline i obradi kao jednu neprekidnu sekvencu"
              }
            >
              {lang === "en" ? "Sequence" : "Sekvenca"}
            </button>
            <button
              type="button"
              className={`mb-mode-btn${
                workflowMode === "batch" ? " active" : ""
              }`}
              disabled={isRunningBatch}
              onClick={() => setWorkflowMode("batch")}
              title={
                lang === "en"
                  ? "Process each file independently as separate subtitles"
                  : "Obradi svaki fajl zasebno kao odvojeni titl"
              }
            >
              {lang === "en" ? "Batch" : "Paketno"}
            </button>
          </div>

          {selectedAudioJobIds.length > 1 && (
            <button
              type="button"
              className="mb-add-selected-btn"
              onClick={() => addMediaToTimeline(selectedAudioJobIds)}
              title={
                lang === "en"
                  ? "Add selected clips to timeline sequence"
                  : "Dodaj izabrane klipove na timeline sekvencu"
              }
            >
              <Plus size={11} />
              <span>
                {lang === "en"
                  ? `Timeline (${selectedAudioJobIds.length})`
                  : `Timeline (${selectedAudioJobIds.length})`}
              </span>
            </button>
          )}

          {isRunningBatch ? (
            <button
              id="btn-stop-batch"
              className="files-stop-btn"
              type="button"
              onClick={handleStopBatch}
              title={t.queue.cancel}
            >
              ■ {lang === "en" ? "Stop" : "Prekini"}
            </button>
          ) : workflowMode === "sequence" ? (
            <button
              id="btn-start-sequence"
              className="files-run-btn"
              type="button"
              disabled={activeTimelineClips.length === 0}
              onClick={() => void runTimelineSequence("full")}
              title={
                lang === "en"
                  ? "Transcribe & translate assembled timeline sequence"
                  : "Transkribuj i prevedi složenu timeline sekvencu"
              }
            >
              ▶ {lang === "en" ? "Run Sequence" : "Pokreni sekvencu"}
            </button>
          ) : (
            <button
              id="btn-start-batch"
              className="files-run-btn"
              type="button"
              disabled={displayRows.length === 0}
              onClick={() => void startBatchPipeline("full")}
              title={t.workspace.oneClickPipeline}
            >
              ▶ {lang === "en" ? "Run Batch" : "Pokreni paket"}
            </button>
          )}

          <button
            id="btn-add-file"
            className="files-add-btn"
            type="button"
            onClick={(e) => {
              const btn = e.currentTarget;
              btn.blur();
              void handleAddFilesClick().finally(() => {
                btn.blur();
              });
            }}
          >
            {lang === "en" ? "+ Add Media" : "+ Dodaj medije"}
          </button>

          <input
            ref={filePickerRef}
            id="file-picker"
            type="file"
            multiple
            accept=".mp3,.wav,.m4a,.flac,.ogg,.aac,.opus,.mp4,.mkv,.webm,.srt,.vtt"
            onChange={handleBrowserFileChange}
            hidden
          />
        </div>
      </header>

      {showFilterBar && (
        <div
          className="files-filter-bar"
          style={{
            display: "flex",
            alignItems: "center",
            gap: "6px",
            height: "28px",
            minHeight: "28px",
            padding: "0 10px",
            borderBottom: "1px solid rgba(255, 255, 255, 0.06)",
            background: "rgba(9, 12, 20, 0.9)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "4px",
              flex: 1,
              minWidth: 0,
              height: "20px",
              padding: "0 6px",
              borderRadius: "4px",
              border: "1px solid rgba(255, 255, 255, 0.08)",
              background: "rgba(255, 255, 255, 0.03)",
            }}
          >
            <Search size={10} style={{ color: "#64748b", flexShrink: 0 }} />
            <input
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder={readQueueText(
                queueDict,
                "searchPlaceholder",
                "Filter files...",
                "Filtriraj fajlove...",
                lang,
              )}
              style={{
                flex: 1,
                minWidth: 0,
                background: "transparent",
                border: "none",
                outline: "none",
                color: "#e2e8f0",
                fontSize: "10.5px",
              }}
            />
          </div>
          <div
            role="group"
            style={{ display: "inline-flex", alignItems: "center", gap: "2px", flexShrink: 0 }}
          >
            {(
              [
                ["all", "filterAll", "All", "Svi"],
                ["done", "filterDone", "Done", "Završeni"],
                ["pending", "filterPending", "Pending", "Na čekanju"],
                ["failed", "filterFailed", "Errors", "Greške"],
              ] as const
            ).map(([value, key, enLabel, srLabel]) => {
              const active = filterStatus === value;
              return (
                <button
                  key={value}
                  type="button"
                  onClick={() => setFilterStatus(value)}
                  style={{
                    height: "20px",
                    padding: "0 6px",
                    borderRadius: "4px",
                    border: active
                      ? "1px solid rgba(56, 189, 248, 0.45)"
                      : "1px solid transparent",
                    background: active
                      ? "rgba(56, 189, 248, 0.14)"
                      : "transparent",
                    color: active ? "#7dd3fc" : "#94a3b8",
                    fontSize: "10px",
                    fontWeight: active ? 600 : 500,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  {readQueueText(queueDict, key, enLabel, srLabel, lang)}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="files-clear-done-btn"
            disabled={doneCount === 0 || isRunningBatch}
            onClick={() => clearCompletedQueueItems()}
            title={readQueueText(
              queueDict,
              "clearCompleted",
              "Remove completed",
              "Ukloni završene",
              lang,
            )}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              height: "20px",
              padding: "0 7px",
              borderRadius: "4px",
              border: "1px solid rgba(255, 255, 255, 0.1)",
              background: "rgba(255, 255, 255, 0.04)",
              color: doneCount === 0 || isRunningBatch ? "#475569" : "#cbd5e1",
              fontSize: "10px",
              fontWeight: 500,
              cursor: doneCount === 0 || isRunningBatch ? "not-allowed" : "pointer",
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            <Trash2 size={10} />
            <span>
              {readQueueText(
                queueDict,
                "clearCompleted",
                "Remove completed",
                "Ukloni završene",
                lang,
              )}
            </span>
          </button>
        </div>
      )}

      <div id="files-list" className="files-list">
        {displayRows.length === 0 ? (
          <div
            className="files-empty"
            onClick={() => void handleAddFilesClick()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                void handleAddFilesClick();
              }
            }}
          >
            <span>{t.workspace.dropTitle}</span>
            <span style={{ fontSize: "10.5px", color: "#5f6a7e" }}>
              MP3, WAV, M4A, FLAC, OGG, MP4, MKV, WEBM, .SRT, .VTT
            </span>
          </div>
        ) : filteredRows.length === 0 ? (
          <div
            className="files-empty"
            style={{ cursor: "default", padding: "18px 12px" }}
          >
            <span style={{ fontSize: "11px", color: "#94a3b8" }}>
              {readQueueText(
                queueDict,
                "noFilterMatches",
                "No files match the current filter.",
                "Nema fajlova koji odgovaraju filteru.",
                lang,
              )}
            </span>
          </div>
        ) : (
          filteredRows.map((item) => {
            const status = toRowStatus(item.phase);
            const isActiveOnTimeline =
              item.jobId === activeJobId ||
              (!activeJobId && activeProject?.jobId === item.jobId);
            const isMultiSelected = selectedJobIds.includes(item.jobId);
            const isSelected = isMultiSelected || isActiveOnTimeline;
            const isAudioRow = !isSubtitleOnlyPath(item.audioPath);
            const probe = probeResults[item.jobId];
            const format = getFileFormatLabel(item.audioFileName);
            const effectiveDurationMs =
              item.project && item.project.durationMs > 0
                ? item.project.durationMs
                : (probe?.durationMs ?? 0);
            const duration =
              effectiveDurationMs > 0
                ? formatDurationShort(effectiveDurationMs)
                : "--:--";
            const cuesCount = item.project?.cues.length ?? null;
            const metaParts = [format, duration];
            if (status === "done" && cuesCount !== null) {
              metaParts.push(`${cuesCount} ${t.queue.cuesCount}`);
            }
            const probeActive =
              probe &&
              (probe.stage === "acoustic" ||
                probe.stage === "asr" ||
                probe.stage === "topic");
            const probeTopic =
              probe?.topic?.trim() || item.project?.topicContext?.trim() || "";
            const probeLang =
              probe?.detectedLanguage?.trim() ||
              item.project?.detectedLanguage?.trim() ||
              "";
            const effectiveTargetLang = (
              item.project?.options.targetLanguage ??
              jobOptions.targetLanguage ??
              ""
            )
              .trim()
              .toLowerCase();
            const isSameLangPolishRow = isSameLanguagePolish(
              probeLang,
              effectiveTargetLang,
            );
            const sameLangCode = (probeLang || effectiveTargetLang || "SR").toUpperCase();
            const flaggedCount = getFlaggedCueIds(item.project ?? null).length;
            const lastUsage = item.project?.lastUsage ?? null;
            const probeAddr =
              showAddressHint &&
              (probe?.suggestedAddress === "politeVi" ||
                probe?.suggestedAddress === "informalTi")
                ? probe.suggestedAddress
                : null;
            const showProbePills = Boolean(
              probe &&
                probe.stage !== "cancelled" &&
                probe.stage !== "failed" &&
                (probeActive ||
                  probe.estimatedSpeakers !== null ||
                  probeLang ||
                  probeTopic ||
                  probeAddr),
            );
            const localCostLabel = readQueueText(
              queueDict,
              "localCostBadge",
              "Local • $0",
              "Lokalno • $0",
              lang,
            );
            const unpricedLabel = readQueueText(
              queueDict,
              "unpricedCostBadge",
              "Unpriced",
              "Bez cene",
              lang,
            );
            const reviewTooltipTemplate = readQueueText(
              queueDict,
              "reviewCountTooltip",
              "{count} cue(s) flagged with low ASR confidence",
              "{count} titl(ova) označeno sa niskom ASR pouzdanošću",
              lang,
            );
            const sameLangBadgeTemplate = readQueueText(
              queueDict,
              "sameLangPolishBadge",
              "{lang} → {lang} • Polish",
              "{lang} → {lang} • Poliranje",
              lang,
            );

            return (
              <div
                key={item.jobId}
                data-file-id={item.jobId}
                draggable={isAudioRow}
                onDragStart={(e) => handleRowDragStart(e, item)}
                className={`file-row ${status}${isSelected ? " selected" : ""}${
                  isMultiSelected ? " mb-multi-selected" : ""
                }`}
                style={{
                  position: "relative",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "stretch",
                  gap: "4px",
                }}
                onClick={(e) => handleRowClick(e, item)}
                onDoubleClick={() => {
                  if (isAudioRow) {
                    addMediaToTimeline([item.jobId]);
                  } else if (item.project) {
                    selectQueueItem(item.jobId);
                  }
                }}
              >
                {/* Line 1: drag grip, status icon, filename, status pill */}
                <div
                  className="file-row-line1"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "7px",
                    minWidth: 0,
                  }}
                >
                  {isAudioRow && (
                    <span
                      className="mb-drag-handle"
                      aria-hidden="true"
                      title={
                        lang === "en"
                          ? "Drag onto timeline"
                          : "Prevuci na timeline"
                      }
                    >
                      <GripVertical size={12} />
                    </span>
                  )}

                  <span className="file-status-icon">
                    {renderStatusIcon(status)}
                  </span>

                  <div
                    className="file-name"
                    title={item.audioPath || item.audioFileName}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {item.audioFileName}
                  </div>

                  <span className={`file-badge ${status}`} style={{ flexShrink: 0 }}>
                    {renderBadgeText(item, status)}
                  </span>
                </div>

                {/* Line 2: meta + wrapped probe pills + SR->SR guard + right-aligned cost & review pills */}
                <div
                  className="file-row-line2"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: "6px",
                    paddingLeft: isAudioRow ? "38px" : "22px",
                    minWidth: 0,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: "5px",
                      minWidth: 0,
                      flex: "1 1 160px",
                    }}
                  >
                    <span className="file-meta-line">
                      {metaParts.join(" • ")}
                    </span>

                    {showProbePills && (
                      <div className="file-probe-pills mb-probe-strip" style={{ marginTop: 0 }}>
                        {probe?.estimatedSpeakers !== null &&
                          probe?.estimatedSpeakers !== undefined &&
                          probe.estimatedSpeakers > 0 && (
                            <span className="file-probe-pill speakers">
                              {probe.estimatedSpeakers === 1
                                ? t.probe.oneSpeaker
                                : `${probe.estimatedSpeakers} ${t.probe.speakers}`}
                            </span>
                          )}
                        {probeLang && (
                          <span className="file-probe-pill lang">
                            {probeLang.toUpperCase()}
                          </span>
                        )}
                        {probeAddr && (
                          <span
                            className="file-probe-pill address"
                            title={
                              probeAddr === "politeVi"
                                ? lang === "en"
                                  ? "Detected polite register (Vi)"
                                  : "Prepoznat persirajući registar (Vi)"
                                : lang === "en"
                                  ? "Detected informal register (ti)"
                                  : "Prepoznat neformalan registar (ti)"
                            }
                          >
                            {probeAddr === "politeVi" ? "Vi" : "ti"}
                          </span>
                        )}
                        {probeTopic && (
                          <span
                            className="file-probe-pill topic"
                            title={`${t.probe.topicLabel}: ${probeTopic}`}
                          >
                            {probeTopic}
                          </span>
                        )}
                        {probeActive && (
                          <span className="file-probe-pill analyzing">
                            {t.probe.analyzing}
                          </span>
                        )}
                      </div>
                    )}

                    {isSameLangPolishRow && (
                      <span
                        className="file-same-lang-guard"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "5px",
                          padding: "1px 6px",
                          borderRadius: "4px",
                          border: "1px solid rgba(245, 158, 11, 0.42)",
                          background: "rgba(245, 158, 11, 0.12)",
                          color: "#fbbf24",
                          fontSize: "10px",
                          fontWeight: 600,
                          whiteSpace: "nowrap",
                        }}
                      >
                        <span>
                          {sameLangBadgeTemplate.replace(/\{lang\}/g, sameLangCode)}
                        </span>
                        {effectiveTargetLang !== "en" && (
                          <button
                            type="button"
                            disabled={isRunningBatch}
                            onClick={(e) => {
                              e.stopPropagation();
                              setJobOptions({ targetLanguage: "en" });
                            }}
                            title={readQueueText(
                              queueDict,
                              "switchToEnTooltip",
                              "Switch target language to English instead of same-language polishing",
                              "Prebaci ciljni jezik na engleski umesto poliranja istog jezika",
                              lang,
                            )}
                            style={{
                              padding: "0 5px",
                              height: "15px",
                              borderRadius: "3px",
                              border: "1px solid rgba(56, 189, 248, 0.45)",
                              background: "rgba(56, 189, 248, 0.16)",
                              color: "#7dd3fc",
                              fontSize: "9.5px",
                              fontWeight: 600,
                              cursor: isRunningBatch ? "not-allowed" : "pointer",
                              lineHeight: "13px",
                            }}
                          >
                            {readQueueText(
                              queueDict,
                              "switchToEnBtn",
                              "Translate to EN",
                              "Prevedi na EN",
                              lang,
                            )}
                          </button>
                        )}
                      </span>
                    )}
                  </div>

                  {(flaggedCount > 0 || lastUsage) && (
                    <div
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "5px",
                        marginLeft: "auto",
                        flexShrink: 0,
                      }}
                    >
                      {flaggedCount > 0 && (
                        <button
                          type="button"
                          className="file-review-pill"
                          title={reviewTooltipTemplate.replace(
                            "{count}",
                            String(flaggedCount),
                          )}
                          onClick={(e) => {
                            e.stopPropagation();
                            selectQueueItem(item.jobId);
                            useAppStore.getState().nextFlaggedCue();
                          }}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "3px",
                            height: "17px",
                            padding: "0 5px",
                            borderRadius: "4px",
                            border: "1px solid rgba(245, 158, 11, 0.42)",
                            background: "rgba(245, 158, 11, 0.12)",
                            color: "#fbbf24",
                            fontSize: "10px",
                            fontWeight: 600,
                            cursor: "pointer",
                            whiteSpace: "nowrap",
                          }}
                        >
                          <AlertTriangle size={9} />
                          <span>{flaggedCount}</span>
                        </button>
                      )}
                      {lastUsage && (
                        <span
                          className="file-cost-pill"
                          title={`${lastUsage.provider} • ${lastUsage.model}`}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            height: "17px",
                            padding: "0 6px",
                            borderRadius: "4px",
                            border: "1px solid rgba(255, 255, 255, 0.08)",
                            background:
                              lastUsage.provider === "localLlama"
                                ? "rgba(16, 185, 129, 0.1)"
                                : "rgba(56, 189, 248, 0.08)",
                            color:
                              lastUsage.provider === "localLlama"
                                ? "#6ee7b7"
                                : lastUsage.pricingKnown
                                  ? "#93c5fd"
                                  : "#94a3b8",
                            fontSize: "10px",
                            fontWeight: 500,
                            fontVariantNumeric: "tabular-nums",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {formatCostPillText(
                            lastUsage,
                            localCostLabel,
                            unpricedLabel,
                          )}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {status === "processing" && (
                  <div
                    className="file-inline-progress"
                    style={{ marginLeft: isAudioRow ? "38px" : "22px" }}
                  >
                    <div
                      className="file-inline-progress-fill"
                      style={{
                        width: `${Math.min(100, Math.max(6, item.percent))}%`,
                      }}
                    />
                  </div>
                )}

                {item.errorMessage && (
                  <div
                    className="file-error-line"
                    title={item.errorMessage}
                    style={{ paddingLeft: isAudioRow ? "38px" : "22px" }}
                  >
                    {item.errorMessage}
                  </div>
                )}

                {/* Solid-backed floating hover action toolbar */}
                <div
                  className="file-hover-actions"
                  style={{
                    position: "absolute",
                    top: "6px",
                    right: "8px",
                    zIndex: 4,
                    padding: "2px 4px",
                    borderRadius: "6px",
                    background: "rgba(9, 13, 22, 0.96)",
                    border: "1px solid rgba(255, 255, 255, 0.12)",
                  }}
                >
                  {isAudioRow && (
                    <button
                      type="button"
                      className="file-action-btn mb-row-tl-btn"
                      title={
                        lang === "en"
                          ? "Add to timeline sequence"
                          : "Dodaj na timeline sekvencu"
                      }
                      aria-label={
                        lang === "en"
                          ? "Add to timeline"
                          : "Dodaj na timeline"
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        addMediaToTimeline([item.jobId]);
                      }}
                    >
                      <Plus size={11} />
                      <span>Timeline</span>
                    </button>
                  )}
                  {item.project && item.project.cues.length > 0 && (
                    <button
                      type="button"
                      className="file-action-btn export"
                      title={
                        lang === "en" ? "Export subtitles" : "Izvoz titla"
                      }
                      aria-label={
                        lang === "en" ? "Export subtitles" : "Izvoz titla"
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        selectQueueItem(item.jobId);
                        setExportOpen(true);
                      }}
                    >
                      <Download size={11} />
                      <span>{lang === "en" ? "Export" : "Izvoz"}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="file-action-btn reprocess"
                    disabled={isRunningBatch}
                    title={
                      lang === "en" ? "Re-process file" : "Ponovna obrada"
                    }
                    aria-label={
                      lang === "en" ? "Re-process file" : "Ponovna obrada"
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      reprocessQueueItem(item.jobId);
                    }}
                  >
                    <RotateCw size={11} />
                    <span>{lang === "en" ? "Reprocess" : "Ponovi"}</span>
                  </button>
                  <button
                    type="button"
                    className="file-remove-btn"
                    title={t.queue.remove}
                    onClick={(e) => {
                      e.stopPropagation();
                      removeQueueItem(item.jobId);
                    }}
                  >
                    ×
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
