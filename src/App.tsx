import { Bug } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { BugReportModal } from "./components/BugReportModal";
import { DualEditorBand } from "./components/DualEditorBand";
import { ExportModal } from "./components/ExportModal";
import { FilesPanel } from "./components/FilesPanel";
import { OnlineConfirmModal } from "./components/OnlineConfirmModal";
import { ResizeHandle } from "./components/ResizeHandle";
import { SettingsPanel } from "./components/SettingsPanel";
import { SetupWizard } from "./components/SetupWizard";
import { TopBar } from "./components/TopBar";
import { UpdaterModal } from "./components/UpdaterModal";
import { WaveformTimeline } from "./components/WaveformTimeline";
import { normalizeUiLanguage } from "./i18n";
import {
  matchesStudioAction,
  STUDIO_SHORTCUT_DEFINITIONS,
} from "./lib/shortcuts";
import {
  clampColSplitPct,
  clampTimelineHeightPx,
  clampTopRowPct,
  clampWorkspaceLayout,
  DEFAULT_WORKSPACE_LAYOUT,
  getMaxTimelinePx,
  loadWorkspaceLayout,
  MIN_COL_PX,
  MIN_TIMELINE_PX,
  saveWorkspaceLayout,
  type WorkspaceLayoutState,
  type WorkspaceViewport,
} from "./lib/workspaceLayout";
import { useAppStore } from "./stores/appStore";

const SHELL_CHROME_HEIGHT_PX = 68;
const SPLITTER_TRACK_PX = 8;
const HORIZONTAL_PADDING_PX = 24;

function readWorkspaceViewport(canvasEl: HTMLElement | null): WorkspaceViewport {
  const width =
    canvasEl && canvasEl.clientWidth > 0
      ? canvasEl.clientWidth
      : typeof window !== "undefined"
        ? window.innerWidth
        : 1280;
  const height =
    canvasEl && canvasEl.clientHeight > 0
      ? canvasEl.clientHeight
      : typeof window !== "undefined"
        ? Math.max(400, window.innerHeight - SHELL_CHROME_HEIGHT_PX)
        : 800;
  return { width, height };
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (target.isContentEditable) {
    return true;
  }
  return Boolean(target.closest('[contenteditable="true"]'));
}

function focusEditorTextarea(): void {
  const candidates = ["textarea-prevod", "textarea-original"];
  for (const id of candidates) {
    const el = document.getElementById(id) as HTMLTextAreaElement | null;
    if (el && !el.disabled) {
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
      return;
    }
  }
}

function focusSearchInput(): void {
  const el =
    document.getElementById("files-search-input") ??
    document.getElementById("cue-search-input") ??
    document.querySelector<HTMLInputElement>('input[type="search"]');
  if (el instanceof HTMLInputElement && !el.disabled) {
    el.focus();
    el.select();
  }
}

export function App() {
  const initApp = useAppStore((s) => s.initApp);
  const config = useAppStore((s) => s.config);
  const setBugReportOpen = useAppStore((s) => s.setBugReportOpen);
  const lang = normalizeUiLanguage(config.uiLanguage);

  const canvasRef = useRef<HTMLElement | null>(null);
  const [layout, setLayout] = useState<WorkspaceLayoutState>(() =>
    loadWorkspaceLayout(readWorkspaceViewport(null)),
  );
  const layoutRef = useRef<WorkspaceLayoutState>(layout);
  layoutRef.current = layout;

  const dragSnapshotRef = useRef<WorkspaceLayoutState | null>(null);

  const commitLayout = useCallback((next: WorkspaceLayoutState) => {
    const vp = readWorkspaceViewport(canvasRef.current);
    const clamped = clampWorkspaceLayout(next, vp);
    layoutRef.current = clamped;
    setLayout(clamped);
    saveWorkspaceLayout(clamped);
  }, []);

  const updateLayoutLive = useCallback((next: WorkspaceLayoutState) => {
    const vp = readWorkspaceViewport(canvasRef.current);
    const clamped = clampWorkspaceLayout(next, vp);
    layoutRef.current = clamped;
    setLayout(clamped);
  }, []);

  const handleDragStart = useCallback(() => {
    dragSnapshotRef.current = layoutRef.current;
  }, []);

  const handleDragEnd = useCallback(() => {
    dragSnapshotRef.current = null;
    saveWorkspaceLayout(layoutRef.current);
  }, []);

  useEffect(() => {
    void initApp();
  }, [initApp]);

  // Re-clamp layout against real measured #canvas bounds on mount and viewport resize
  useEffect(() => {
    const reclamp = () => {
      const vp = readWorkspaceViewport(canvasRef.current);
      setLayout((prev) => {
        const clamped = clampWorkspaceLayout(prev, vp);
        if (
          clamped.topSplitPct === prev.topSplitPct &&
          clamped.editorSplitPct === prev.editorSplitPct &&
          clamped.topRowPct === prev.topRowPct &&
          clamped.timelineHeightPx === prev.timelineHeightPx
        ) {
          return prev;
        }
        layoutRef.current = clamped;
        return clamped;
      });
    };
    reclamp();
    window.addEventListener("resize", reclamp);
    return () => window.removeEventListener("resize", reclamp);
  }, []);

  // Listen for live preset/reset updates dispatched by SettingsPanel -> General
  useEffect(() => {
    const handleExternalLayoutChange = (event: Event) => {
      const vp = readWorkspaceViewport(canvasRef.current);
      const customEvent = event as CustomEvent<
        Partial<WorkspaceLayoutState> | undefined
      >;
      const next = customEvent.detail
        ? clampWorkspaceLayout(customEvent.detail, vp)
        : loadWorkspaceLayout(vp);
      layoutRef.current = next;
      setLayout(next);
    };
    window.addEventListener(
      "easysrt:workspace-layout-change",
      handleExternalLayoutChange,
    );
    return () => {
      window.removeEventListener(
        "easysrt:workspace-layout-change",
        handleExternalLayoutChange,
      );
    };
  }, []);

  // Global keyboard shortcut dispatcher (physical e.code resilient to Serbian Cyrillic)
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) {
        return;
      }
      const activeEl = document.activeElement;
      if (
        activeEl instanceof HTMLElement &&
        activeEl.closest('[data-shortcut-recorder="true"]')
      ) {
        return;
      }

      const state = useAppStore.getState();
      const inEditable = isEditableElement(e.target);

      for (const def of STUDIO_SHORTCUT_DEFINITIONS) {
        if (
          !matchesStudioAction(def.id, e, state.config.shortcuts, inEditable)
        ) {
          continue;
        }

        switch (def.id) {
          case "playPause": {
            const playBtn = document.getElementById("tl-btn-play");
            if (playBtn instanceof HTMLButtonElement && !playBtn.disabled) {
              e.preventDefault();
              playBtn.click();
              return;
            }
            break;
          }
          case "prevFlaggedCue": {
            if (state.flaggedCueIds.length > 0) {
              e.preventDefault();
              state.prevFlaggedCue();
              return;
            }
            break;
          }
          case "nextFlaggedCue": {
            if (state.flaggedCueIds.length > 0) {
              e.preventDefault();
              state.nextFlaggedCue();
              return;
            }
            break;
          }
          case "focusEditor": {
            e.preventDefault();
            focusEditorTextarea();
            return;
          }
          case "focusSearch": {
            e.preventDefault();
            focusSearchInput();
            return;
          }
          case "splitCue": {
            if (state.activeCueId !== null) {
              e.preventDefault();
              state.splitCueAtMidpoint(state.activeCueId);
              return;
            }
            break;
          }
          case "mergeCue": {
            if (state.activeCueId !== null) {
              e.preventDefault();
              state.mergeCueWithNext(state.activeCueId);
              return;
            }
            break;
          }
          case "deleteCue": {
            if (state.activeCueId !== null) {
              e.preventDefault();
              state.deleteCueById(state.activeCueId);
              return;
            }
            break;
          }
          case "markCueReviewed": {
            if (state.activeCueId !== null) {
              e.preventDefault();
              state.markCueReviewed(state.activeCueId);
              return;
            }
            break;
          }
          case "undo": {
            if (state.canUndo) {
              e.preventDefault();
              state.undoCueEdit();
              return;
            }
            break;
          }
          case "redo": {
            if (state.canRedo) {
              e.preventDefault();
              state.redoCueEdit();
              return;
            }
            break;
          }
          case "toggleFollowPlayhead": {
            e.preventDefault();
            void state.updateConfig({
              followPlayhead: !(state.config.followPlayhead !== false),
            });
            return;
          }
          case "fitCps": {
            if (
              !state.isRunningBatch &&
              state.activeProject &&
              state.activeProject.cues.length > 0
            ) {
              e.preventDefault();
              void state.condenseActiveProjectCps();
              return;
            }
            break;
          }
          case "translateProject": {
            if (
              !state.isRunningBatch &&
              state.activeProject &&
              state.activeProject.cues.length > 0
            ) {
              e.preventDefault();
              void state.translateActiveProject();
              return;
            }
            break;
          }
          case "saveProject": {
            if (state.activeProject) {
              e.preventDefault();
              void state.flushPendingCheckpoint();
              return;
            }
            break;
          }
          case "exportSubtitles": {
            if (state.activeProject && state.activeProject.cues.length > 0) {
              e.preventDefault();
              state.setExportOpen(true);
              return;
            }
            break;
          }
          case "stepBack":
          case "stepForward":
          case "jumpBack":
          case "jumpForward":
          case "prevCue":
          case "nextCue":
            // Handled by WaveformTimeline transport listener
            break;
        }
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

  const vpNow = readWorkspaceViewport(canvasRef.current);
  const maxTimelinePx = getMaxTimelinePx(vpNow.height);

  const canvasStyle: CSSProperties = {
    gridTemplateRows: `minmax(0, ${layout.topRowPct}fr) ${SPLITTER_TRACK_PX}px minmax(0, ${100 - layout.topRowPct}fr) ${SPLITTER_TRACK_PX}px ${layout.timelineHeightPx}px`,
  };

  const stageStyle: CSSProperties = {
    gridTemplateColumns: `minmax(0, ${layout.topSplitPct}fr) ${SPLITTER_TRACK_PX}px minmax(0, ${100 - layout.topSplitPct}fr)`,
  };

  const editorWrapStyle = {
    "--editor-split-ratio": String(layout.editorSplitPct / 100),
  } as CSSProperties;

  const editorOverlayHandleStyle: CSSProperties = {
    left: `calc(12px + (100% - ${HORIZONTAL_PADDING_PX + SPLITTER_TRACK_PX}px) * ${layout.editorSplitPct / 100})`,
  };

  const colInnerWidth = (vp: WorkspaceViewport) =>
    Math.max(1, vp.width - HORIZONTAL_PADDING_PX - SPLITTER_TRACK_PX);

  const rowAvailableHeight = (vp: WorkspaceViewport, timelinePx: number) =>
    Math.max(1, vp.height - timelinePx - SPLITTER_TRACK_PX * 2);

  return (
    <div className="window-shell">
      <TopBar />

      <main id="canvas" ref={canvasRef} style={canvasStyle}>
        <div id="canvas-stage" style={stageStyle}>
          <FilesPanel />
          <ResizeHandle
            id="splitter-top-cols"
            orientation="vertical"
            ariaLabel={
              lang === "en"
                ? "Resize files and settings panels"
                : "Promeni širinu panela fajlova i podešavanja"
            }
            valueNow={layout.topSplitPct}
            valueMin={Math.round((MIN_COL_PX / Math.max(1, vpNow.width)) * 100)}
            valueMax={Math.round(
              100 - (MIN_COL_PX / Math.max(1, vpNow.width)) * 100,
            )}
            onDragStart={handleDragStart}
            onDragMove={(deltaPx) => {
              const start = dragSnapshotRef.current ?? layoutRef.current;
              const vp = readWorkspaceViewport(canvasRef.current);
              const nextPct =
                start.topSplitPct + (deltaPx / colInnerWidth(vp)) * 100;
              updateLayoutLive({
                ...start,
                topSplitPct: clampColSplitPct(nextPct, vp.width),
              });
            }}
            onDragEnd={handleDragEnd}
            onStepPx={(stepPx) => {
              const vp = readWorkspaceViewport(canvasRef.current);
              const cur = layoutRef.current;
              const nextPct =
                cur.topSplitPct + (stepPx / colInnerWidth(vp)) * 100;
              commitLayout({
                ...cur,
                topSplitPct: clampColSplitPct(nextPct, vp.width),
              });
            }}
            onReset={() =>
              commitLayout({
                ...layoutRef.current,
                topSplitPct: DEFAULT_WORKSPACE_LAYOUT.topSplitPct,
              })
            }
          />
          <SettingsPanel />
        </div>

        <ResizeHandle
          id="splitter-top-editor"
          orientation="horizontal"
          className="resize-handle-row"
          ariaLabel={
            lang === "en"
              ? "Resize top panels and subtitle editor"
              : "Promeni visinu gornjih panela i editora titlova"
          }
          valueNow={layout.topRowPct}
          valueMin={20}
          valueMax={80}
          onDragStart={handleDragStart}
          onDragMove={(deltaPx) => {
            const start = dragSnapshotRef.current ?? layoutRef.current;
            const vp = readWorkspaceViewport(canvasRef.current);
            const avail = rowAvailableHeight(vp, start.timelineHeightPx);
            const nextPct = start.topRowPct + (deltaPx / avail) * 100;
            updateLayoutLive({
              ...start,
              topRowPct: clampTopRowPct(
                nextPct,
                vp.height,
                start.timelineHeightPx,
              ),
            });
          }}
          onDragEnd={handleDragEnd}
          onStepPx={(stepPx) => {
            const vp = readWorkspaceViewport(canvasRef.current);
            const cur = layoutRef.current;
            const avail = rowAvailableHeight(vp, cur.timelineHeightPx);
            const nextPct = cur.topRowPct + (stepPx / avail) * 100;
            commitLayout({
              ...cur,
              topRowPct: clampTopRowPct(
                nextPct,
                vp.height,
                cur.timelineHeightPx,
              ),
            });
          }}
          onReset={() =>
            commitLayout({
              ...layoutRef.current,
              topRowPct: DEFAULT_WORKSPACE_LAYOUT.topRowPct,
            })
          }
        />

        <div className="editor-band-wrap" style={editorWrapStyle}>
          <DualEditorBand />
          <ResizeHandle
            id="splitter-editor-cols"
            orientation="vertical"
            className="resize-handle-overlay"
            style={editorOverlayHandleStyle}
            ariaLabel={
              lang === "en"
                ? "Resize original and translation editors"
                : "Promeni širinu originala i prevoda"
            }
            valueNow={layout.editorSplitPct}
            valueMin={Math.round((MIN_COL_PX / Math.max(1, vpNow.width)) * 100)}
            valueMax={Math.round(
              100 - (MIN_COL_PX / Math.max(1, vpNow.width)) * 100,
            )}
            onDragStart={handleDragStart}
            onDragMove={(deltaPx) => {
              const start = dragSnapshotRef.current ?? layoutRef.current;
              const vp = readWorkspaceViewport(canvasRef.current);
              const nextPct =
                start.editorSplitPct + (deltaPx / colInnerWidth(vp)) * 100;
              updateLayoutLive({
                ...start,
                editorSplitPct: clampColSplitPct(nextPct, vp.width),
              });
            }}
            onDragEnd={handleDragEnd}
            onStepPx={(stepPx) => {
              const vp = readWorkspaceViewport(canvasRef.current);
              const cur = layoutRef.current;
              const nextPct =
                cur.editorSplitPct + (stepPx / colInnerWidth(vp)) * 100;
              commitLayout({
                ...cur,
                editorSplitPct: clampColSplitPct(nextPct, vp.width),
              });
            }}
            onReset={() =>
              commitLayout({
                ...layoutRef.current,
                editorSplitPct: DEFAULT_WORKSPACE_LAYOUT.editorSplitPct,
              })
            }
          />
        </div>

        <ResizeHandle
          id="splitter-editor-timeline"
          orientation="horizontal"
          className="resize-handle-row"
          ariaLabel={
            lang === "en"
              ? "Resize timeline height"
              : "Promeni visinu vremenske linije"
          }
          valueNow={layout.timelineHeightPx}
          valueMin={MIN_TIMELINE_PX}
          valueMax={maxTimelinePx}
          onDragStart={handleDragStart}
          onDragMove={(deltaPx) => {
            const start = dragSnapshotRef.current ?? layoutRef.current;
            const vp = readWorkspaceViewport(canvasRef.current);
            const nextHeight = clampTimelineHeightPx(
              start.timelineHeightPx - deltaPx,
              vp.height,
            );
            updateLayoutLive({
              ...start,
              timelineHeightPx: nextHeight,
              topRowPct: clampTopRowPct(start.topRowPct, vp.height, nextHeight),
            });
          }}
          onDragEnd={handleDragEnd}
          onStepPx={(stepPx) => {
            const vp = readWorkspaceViewport(canvasRef.current);
            const cur = layoutRef.current;
            const nextHeight = clampTimelineHeightPx(
              cur.timelineHeightPx - stepPx,
              vp.height,
            );
            commitLayout({
              ...cur,
              timelineHeightPx: nextHeight,
              topRowPct: clampTopRowPct(cur.topRowPct, vp.height, nextHeight),
            });
          }}
          onReset={() =>
            commitLayout({
              ...layoutRef.current,
              timelineHeightPx: DEFAULT_WORKSPACE_LAYOUT.timelineHeightPx,
            })
          }
        />

        <WaveformTimeline />
      </main>

      <footer id="footer">
        <span className="footer-text">
          <span>
            {lang === "en"
              ? "Free tool crafted & maintained by"
              : "Besplatni alat koji izrađuje i održava"}
          </span>
          <strong className="footer-brand">IG-Systems</strong>
          <span className="footer-sep" aria-hidden="true">
            •
          </span>
          <span className="footer-year">© 2026</span>
          <span className="footer-sep" aria-hidden="true">
            •
          </span>
          <button
            id="footer-bug-btn"
            type="button"
            className="footer-bug-btn"
            onClick={() => setBugReportOpen(true)}
            title={
              lang === "en"
                ? "Report a bug or suggest a change"
                : "Prijavi bug ili predloži izmenu"
            }
            aria-label={
              lang === "en"
                ? "Report a bug or suggest a change"
                : "Prijavi bug ili predloži izmenu"
            }
          >
            <Bug size={13} aria-hidden="true" />
          </button>
        </span>
      </footer>

      {/* Modals */}
      <SetupWizard />
      <ExportModal />
      <OnlineConfirmModal />
      <UpdaterModal />
      <BugReportModal />
    </div>
  );
}

export default App;
