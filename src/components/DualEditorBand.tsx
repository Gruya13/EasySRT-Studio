import { AlertTriangle, Check, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getDictionary, normalizeUiLanguage } from "../i18n";
import {
  formatShortcutForDisplay,
  resolveEffectiveShortcuts,
} from "../lib/shortcuts";
import {
  extractGlossaryLearningSuggestion,
  formatTimestampSrt,
  normalizeTranslationStyle,
  type GlossaryLearningSuggestion,
} from "../lib/subtitleUtils";
import {
  EDITOR_SOURCE_FONT_DEFAULT,
  EDITOR_SOURCE_FONT_MAX,
  EDITOR_SOURCE_FONT_MIN,
  EDITOR_TRANSLATED_FONT_DEFAULT,
  EDITOR_TRANSLATED_FONT_MAX,
  EDITOR_TRANSLATED_FONT_MIN,
  clampEditorFontSize,
  getFlaggedCueIds,
  getTranslationStyleCacheStatus,
  normalizeAddressForm,
  useAppStore,
} from "../stores/appStore";
import type { AddressForm, TranslationStyle } from "../types/models";

function readEditorText(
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

function appendShortcutHint(base: string, formatted: string): string {
  return formatted ? `${base} (${formatted})` : base;
}

interface DraftSessionSnapshot {
  cueKey: string;
  jobId: string | null;
  cueId: number | null;
  sourceText: string;
  translatedText: string;
  origDraft: string;
  prevDraft: string;
}

export function DualEditorBand() {
  const config = useAppStore((s) => s.config);
  const activeProject = useAppStore((s) => s.activeProject);
  const activeCueId = useAppStore((s) => s.activeCueId);
  const jobOptions = useAppStore((s) => s.jobOptions);
  const isRunningBatch = useAppStore((s) => s.isRunningBatch);
  const probeResults = useAppStore((s) => s.probeResults);

  const updateCue = useAppStore((s) => s.updateCue);
  const setJobOptions = useAppStore((s) => s.setJobOptions);
  const switchTranslationStyle = useAppStore((s) => s.switchTranslationStyle);
  const setEditorFontSize = useAppStore((s) => s.setEditorFontSize);
  const translateActiveProject = useAppStore((s) => s.translateActiveProject);
  const polishActiveProject = useAppStore((s) => s.polishActiveProject);
  const condenseActiveProjectCps = useAppStore(
    (s) => s.condenseActiveProjectCps,
  );
  const prevFlaggedCue = useAppStore((s) => s.prevFlaggedCue);
  const nextFlaggedCue = useAppStore((s) => s.nextFlaggedCue);
  const markCueReviewed = useAppStore((s) => s.markCueReviewed);
  const addGlossaryTermToActiveProject = useAppStore(
    (s) => s.addGlossaryTermToActiveProject,
  );

  const lang = normalizeUiLanguage(config.uiLanguage);
  const t = getDictionary(lang);
  const editorDict = t.editor as unknown as Record<string, unknown>;
  const isMac =
    typeof navigator !== "undefined" &&
    /mac/i.test(navigator.platform || navigator.userAgent || "");
  const effectiveShortcuts = useMemo(
    () => resolveEffectiveShortcuts(config.shortcuts),
    [config.shortcuts],
  );

  const sourceFontSize = clampEditorFontSize(
    "source",
    config.editorSourceFontSize ?? EDITOR_SOURCE_FONT_DEFAULT,
  );
  const translatedFontSize = clampEditorFontSize(
    "translated",
    config.editorTranslatedFontSize ?? EDITOR_TRANSLATED_FONT_DEFAULT,
  );

  const sourceFontSizeRef = useRef(sourceFontSize);
  sourceFontSizeRef.current = sourceFontSize;
  const translatedFontSizeRef = useRef(translatedFontSize);
  translatedFontSizeRef.current = translatedFontSize;

  const cuesList = activeProject?.cues;
  const cueByIdMap = useMemo(() => {
    const map = new Map<number, NonNullable<typeof cuesList>[number]>();
    if (!cuesList) return map;
    for (const c of cuesList) {
      map.set(c.id, c);
    }
    return map;
  }, [cuesList]);

  const activeCue = useMemo(() => {
    if (!cuesList || cuesList.length === 0 || activeCueId === null) {
      return null;
    }
    return cueByIdMap.get(activeCueId) ?? null;
  }, [cuesList, cueByIdMap, activeCueId]);

  const activeStyle: TranslationStyle = normalizeTranslationStyle(
    activeProject?.options.translationStyle ?? jobOptions.translationStyle,
  );
  const styleCache = useMemo(
    () => getTranslationStyleCacheStatus(activeProject),
    [activeProject],
  );

  const cueKey = `${activeProject?.jobId ?? ""}:${activeCue?.id ?? ""}`;
  const sourceKey = `${cueKey}:${activeCue?.sourceText ?? ""}`;
  const transKey = `${cueKey}:${activeCue?.translatedText ?? ""}`;

  const [origDraft, setOrigDraft] = useState(activeCue?.sourceText ?? "");
  const [prevDraft, setPrevDraft] = useState(activeCue?.translatedText ?? "");
  const [origSavedFlash, setOrigSavedFlash] = useState(false);
  const [prevSavedFlash, setPrevSavedFlash] = useState(false);
  const [glossarySuggestion, setGlossarySuggestion] =
    useState<GlossaryLearningSuggestion | null>(null);
  const [isAddingGlossary, setIsAddingGlossary] = useState(false);

  const origCardRef = useRef<HTMLElement | null>(null);
  const prevCardRef = useRef<HTMLElement | null>(null);
  const origStageRef = useRef<HTMLDivElement | null>(null);
  const prevStageRef = useRef<HTMLDivElement | null>(null);
  const origTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const prevTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const origFlashTimerRef = useRef<number | null>(null);
  const prevFlashTimerRef = useRef<number | null>(null);

  const draftSessionRef = useRef<DraftSessionSnapshot>({
    cueKey,
    jobId: activeProject?.jobId ?? null,
    cueId: activeCue?.id ?? null,
    sourceText: activeCue?.sourceText ?? "",
    translatedText: activeCue?.translatedText ?? "",
    origDraft: activeCue?.sourceText ?? "",
    prevDraft: activeCue?.translatedText ?? "",
  });

  const lastSyncedSourceKeyRef = useRef(sourceKey);
  const lastSyncedTransKeyRef = useRef(transKey);

  const commitPendingDraftSession = useCallback(() => {
    const snap = draftSessionRef.current;
    if (snap.cueId === null || !snap.jobId) return;
    const currentProjectJobId =
      useAppStore.getState().activeProject?.jobId ?? null;
    if (currentProjectJobId !== snap.jobId) return;

    const patch: { sourceText?: string; translatedText?: string } = {};
    if (snap.origDraft !== snap.sourceText) {
      patch.sourceText = snap.origDraft;
    }
    if (snap.prevDraft !== snap.translatedText) {
      patch.translatedText = snap.prevDraft;
    }
    if (patch.sourceText !== undefined || patch.translatedText !== undefined) {
      snap.sourceText = snap.origDraft;
      snap.translatedText = snap.prevDraft;
      useAppStore.getState().updateCue(snap.cueId, patch);
    }
  }, []);

  // Zero-loss draft auto-commit on cue switch (BUG-M3) + external sync (undo/style/script)
  useLayoutEffect(() => {
    const snap = draftSessionRef.current;
    const cueChanged = snap.cueKey !== cueKey;

    if (cueChanged) {
      commitPendingDraftSession();
      const nextSource = activeCue?.sourceText ?? "";
      const nextTranslated = activeCue?.translatedText ?? "";
      draftSessionRef.current = {
        cueKey,
        jobId: activeProject?.jobId ?? null,
        cueId: activeCue?.id ?? null,
        sourceText: nextSource,
        translatedText: nextTranslated,
        origDraft: nextSource,
        prevDraft: nextTranslated,
      };
      lastSyncedSourceKeyRef.current = sourceKey;
      lastSyncedTransKeyRef.current = transKey;
      setOrigDraft(nextSource);
      setPrevDraft(nextTranslated);
      setOrigSavedFlash(false);
      setPrevSavedFlash(false);
      return;
    }

    if (sourceKey !== lastSyncedSourceKeyRef.current) {
      const nextSource = activeCue?.sourceText ?? "";
      lastSyncedSourceKeyRef.current = sourceKey;
      draftSessionRef.current.sourceText = nextSource;
      draftSessionRef.current.origDraft = nextSource;
      setOrigDraft(nextSource);
    }

    if (transKey !== lastSyncedTransKeyRef.current) {
      const nextTranslated = activeCue?.translatedText ?? "";
      lastSyncedTransKeyRef.current = transKey;
      draftSessionRef.current.translatedText = nextTranslated;
      draftSessionRef.current.prevDraft = nextTranslated;
      setPrevDraft(nextTranslated);
    }
  }, [
    cueKey,
    sourceKey,
    transKey,
    activeProject?.jobId,
    activeCue?.id,
    activeCue?.sourceText,
    activeCue?.translatedText,
    commitPendingDraftSession,
  ]);

  // Commit any unsaved draft on unmount and clear flash timers
  useEffect(() => {
    return () => {
      commitPendingDraftSession();
      if (origFlashTimerRef.current !== null) {
        window.clearTimeout(origFlashTimerRef.current);
      }
      if (prevFlashTimerRef.current !== null) {
        window.clearTimeout(prevFlashTimerRef.current);
      }
    };
  }, [commitPendingDraftSession]);

  // Auto-size centered cinema textareas to content height (clamped to stage height with overflow scroll only when needed)
  const resizeTextarea = useCallback(
    (
      textarea: HTMLTextAreaElement | null,
      stage: HTMLDivElement | null,
    ) => {
      if (!textarea) return;
      const cs = window.getComputedStyle(textarea);
      const fontSize = Number.parseFloat(cs.fontSize) || 19;
      const lineHeight =
        Number.parseFloat(cs.lineHeight) || Math.ceil(fontSize * 1.42);
      const padY =
        (Number.parseFloat(cs.paddingTop) || 0) +
        (Number.parseFloat(cs.paddingBottom) || 0);
      const minHeight = Math.ceil(lineHeight + padY + 2);
      const stageHeight = stage
        ? Math.max(minHeight, stage.clientHeight - 20)
        : 160;

      textarea.style.overflowX = "hidden";
      textarea.style.overflowY = "hidden";

      if (textarea.disabled || textarea.value.length === 0) {
        textarea.style.height = `${Math.min(stageHeight, minHeight)}px`;
        textarea.classList.remove("has-overflow");
        return;
      }

      textarea.style.height = "0px";
      const rawScrollHeight = textarea.scrollHeight;
      const needsScroll = rawScrollHeight > stageHeight;
      const targetHeight = needsScroll
        ? stageHeight
        : Math.min(stageHeight, Math.max(minHeight, rawScrollHeight + 2));
      textarea.style.height = `${targetHeight}px`;
      textarea.style.overflowY = needsScroll ? "auto" : "hidden";
      textarea.classList.toggle("has-overflow", needsScroll);
    },
    [],
  );

  const hasAnyCues = Boolean(cuesList && cuesList.length > 0);
  const hasActiveCue = Boolean(activeCue);

  useLayoutEffect(() => {
    resizeTextarea(origTextareaRef.current, origStageRef.current);
  }, [origDraft, sourceFontSize, activeCue?.id, hasActiveCue, hasAnyCues, resizeTextarea]);

  useLayoutEffect(() => {
    resizeTextarea(prevTextareaRef.current, prevStageRef.current);
  }, [prevDraft, translatedFontSize, activeCue?.id, hasActiveCue, hasAnyCues, resizeTextarea]);

  useEffect(() => {
    const stages = [origStageRef.current, prevStageRef.current].filter(
      (el): el is HTMLDivElement => el !== null,
    );
    if (stages.length === 0) return;

    const handleResize = () => {
      resizeTextarea(origTextareaRef.current, origStageRef.current);
      resizeTextarea(prevTextareaRef.current, prevStageRef.current);
    };

    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(handleResize);
      for (const stage of stages) {
        ro.observe(stage);
      }
      return () => ro.disconnect();
    }
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [resizeTextarea]);

  // Ctrl/Cmd + MouseWheel font-size zoom per editor card (Workstream 4)
  useEffect(() => {
    const origEl = origCardRef.current;
    const prevEl = prevCardRef.current;

    const handleOrigWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.deltaY === 0) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 1 : -1;
      void setEditorFontSize("source", sourceFontSizeRef.current + delta);
    };

    const handlePrevWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.deltaY === 0) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 1 : -1;
      void setEditorFontSize(
        "translated",
        translatedFontSizeRef.current + delta,
      );
    };

    origEl?.addEventListener("wheel", handleOrigWheel, { passive: false });
    prevEl?.addEventListener("wheel", handlePrevWheel, { passive: false });
    return () => {
      origEl?.removeEventListener("wheel", handleOrigWheel);
      prevEl?.removeEventListener("wheel", handlePrevWheel);
    };
  }, [setEditorFontSize]);

  const origDirty = Boolean(activeCue && origDraft !== activeCue.sourceText);
  const prevDirty = Boolean(
    activeCue && prevDraft !== activeCue.translatedText,
  );

  // Clear stale glossary suggestion when switching projects
  useEffect(() => {
    setGlossarySuggestion(null);
  }, [activeProject?.jobId]);

  const maybeSuggestGlossaryTerm = useCallback(
    (beforeText: string, afterText: string) => {
      const existingGlossary = {
        ...jobOptions.glossary,
        ...(activeProject?.options.glossary ?? {}),
      };
      const suggestion = extractGlossaryLearningSuggestion(
        beforeText,
        afterText,
        existingGlossary,
      );
      if (suggestion) {
        setGlossarySuggestion(suggestion);
      }
    },
    [jobOptions.glossary, activeProject?.options.glossary],
  );

  const saveOriginal = () => {
    if (!activeCue || !origDirty) return;
    const beforeText = activeCue.sourceText;
    const afterText = origDraft;
    draftSessionRef.current.sourceText = afterText;
    draftSessionRef.current.origDraft = afterText;
    updateCue(activeCue.id, { sourceText: afterText });
    maybeSuggestGlossaryTerm(beforeText, afterText);
    setOrigSavedFlash(true);
    if (origFlashTimerRef.current !== null) {
      window.clearTimeout(origFlashTimerRef.current);
    }
    origFlashTimerRef.current = window.setTimeout(() => {
      setOrigSavedFlash(false);
    }, 2000);
  };

  const revertOriginal = () => {
    if (!activeCue) return;
    draftSessionRef.current.origDraft = activeCue.sourceText;
    setOrigDraft(activeCue.sourceText);
    setOrigSavedFlash(false);
  };

  const savePrevod = () => {
    if (!activeCue || !prevDirty) return;
    const beforeText = activeCue.translatedText;
    const afterText = prevDraft;
    draftSessionRef.current.translatedText = afterText;
    draftSessionRef.current.prevDraft = afterText;
    updateCue(activeCue.id, { translatedText: afterText });
    maybeSuggestGlossaryTerm(beforeText, afterText);
    setPrevSavedFlash(true);
    if (prevFlashTimerRef.current !== null) {
      window.clearTimeout(prevFlashTimerRef.current);
    }
    prevFlashTimerRef.current = window.setTimeout(() => {
      setPrevSavedFlash(false);
    }, 2000);
  };

  const revertPrevod = () => {
    if (!activeCue) return;
    draftSessionRef.current.prevDraft = activeCue.translatedText;
    setPrevDraft(activeCue.translatedText);
    setPrevSavedFlash(false);
  };

  const handleStyleSwitch = (nextStyle: TranslationStyle) => {
    if (prevDirty) {
      savePrevod();
    }
    switchTranslationStyle(nextStyle);
  };

  const calcMetrics = (text: string) => {
    const chars = Array.from(text.replace(/\r?\n/g, "")).length;
    const durSec = activeCue
      ? Math.max(0.2, (activeCue.endMs - activeCue.startMs) / 1000)
      : 1;
    const cps = activeCue ? chars / durSec : 0;
    const maxCps = jobOptions.segmentRules.maxCps;
    const maxTotalChars =
      jobOptions.segmentRules.maxCharsPerLine *
      jobOptions.segmentRules.maxLines;

    let color = "#6f7a8d";
    if (activeCue) {
      if (cps > maxCps + 4) {
        color = "#fb7185";
      } else if (cps > maxCps || chars > maxTotalChars) {
        color = "#fbbf24";
      }
    }

    return {
      label: `${chars} ${lang === "en" ? "ch." : "zn."} • ${cps.toFixed(1)} CPS`,
      color,
    };
  };

  const origMetrics = calcMetrics(origDraft);
  const prevMetrics = calcMetrics(prevDraft);

  const clipMeta = activeCue
    ? `#${activeCue.id} • ${formatTimestampSrt(activeCue.startMs)} → ${formatTimestampSrt(activeCue.endMs)}`
    : t.editor.noCueSelected;

  const srcLangLabel = (
    activeProject?.detectedLanguage ||
    activeProject?.options.sourceLanguage ||
    jobOptions.sourceLanguage ||
    "AUTO"
  ).toUpperCase();

  const dstLangRaw =
    activeProject?.options.targetLanguage || jobOptions.targetLanguage || "SR";
  const dstLangLabel =
    dstLangRaw === "none" ? "—" : dstLangRaw.toUpperCase();

  const hasCues = Boolean(activeProject && activeProject.cues.length > 0);
  const hasAnyWarnings = Boolean(
    activeProject?.cues.some(
      (c) => c.warnings.length > 0 || c.cps > jobOptions.segmentRules.maxCps,
    ),
  );
  const showUncachedStyleBadge =
    hasCues &&
    !styleCache[activeStyle] &&
    (styleCache.natural || styleCache.formal);

  const flaggedCueIds = useMemo(
    () => getFlaggedCueIds(activeProject),
    [activeProject],
  );
  const activeCueLowConfidence = Boolean(
    activeCue && activeCue.warnings.includes("low_asr_confidence"),
  );
  const activeCueSuspectWords = activeCue?.lowConfidenceWords ?? [];
  const activeAddressForm: AddressForm = normalizeAddressForm(
    jobOptions.addressForm,
  );
  const activeProbeAddress = activeProject
    ? probeResults[activeProject.jobId]?.suggestedAddress
    : null;
  const autoAddressLabel =
    activeProbeAddress === "politeVi"
      ? `${readEditorText(editorDict, "addressAutoShort", "Auto", "Auto", lang)} (Vi)`
      : activeProbeAddress === "informalTi"
        ? `${readEditorText(editorDict, "addressAutoShort", "Auto", "Auto", lang)} (ti)`
        : readEditorText(editorDict, "addressAutoShort", "Auto", "Auto", lang);

  const reviewPillText = readEditorText(
    editorDict,
    "reviewPill",
    "Review: {count}",
    "Proveri: {count}",
    lang,
  ).replace("{count}", String(flaggedCueIds.length));

  const prevFlaggedTooltip = appendShortcutHint(
    readEditorText(
      editorDict,
      "reviewPrevTooltip",
      "Previous flagged cue",
      "Prethodni označeni titl",
      lang,
    ),
    formatShortcutForDisplay(effectiveShortcuts.prevFlaggedCue, isMac),
  );
  const nextFlaggedTooltip = appendShortcutHint(
    readEditorText(
      editorDict,
      "reviewNextTooltip",
      "Next flagged cue",
      "Sledeći označeni titl",
      lang,
    ),
    formatShortcutForDisplay(effectiveShortcuts.nextFlaggedCue, isMac),
  );
  const markOkTooltip = appendShortcutHint(
    readEditorText(
      editorDict,
      "markOkTooltip",
      "Clear low-confidence ASR warning for this cue",
      "Ukloni upozorenje niske ASR pouzdanosti za ovaj titl",
      lang,
    ),
    formatShortcutForDisplay(effectiveShortcuts.markCueReviewed, isMac),
  );
  const translateTooltip = appendShortcutHint(
    lang === "en" ? "Translate active project" : "Prevedi aktivni projekat",
    formatShortcutForDisplay(effectiveShortcuts.translateProject, isMac),
  );
  const fitCpsTooltip = appendShortcutHint(
    t.table.condenseCpsTitle,
    formatShortcutForDisplay(effectiveShortcuts.fitCps, isMac),
  );
  const saveEditTooltip = appendShortcutHint(
    t.editor.saveEdit,
    formatShortcutForDisplay(effectiveShortcuts.saveProject, isMac),
  );

  const handleConfirmGlossarySuggestion = async () => {
    if (!glossarySuggestion || isAddingGlossary) return;
    setIsAddingGlossary(true);
    try {
      await addGlossaryTermToActiveProject(
        glossarySuggestion.sourceTerm,
        glossarySuggestion.targetTerm,
      );
      setGlossarySuggestion(null);
    } finally {
      setIsAddingGlossary(false);
    }
  };

  return (
    <section id="editor-band" aria-label={t.table.title}>
      {/* Left Card: Original transcript (Indigo accent #818cf8) */}
      <article
        ref={origCardRef}
        id="card-original"
        className="editor-card original"
        style={{ minWidth: 0 }}
      >
        <header className="editor-card-head" style={{ flexWrap: "wrap", rowGap: "4px" }}>
          <div className="ec-head-left" style={{ minWidth: 0 }}>
            <span className="ec-icon" aria-hidden="true">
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
            <span className="ec-title">{t.editor.originalTitle}</span>
            <span className="ec-lang-pill">{srcLangLabel}</span>
            <span id="orig-clip-meta" className="ec-clip-meta">
              {clipMeta}
            </span>
          </div>

          <div className="ec-head-right" style={{ flexWrap: "wrap" }}>
            {flaggedCueIds.length > 0 && (
              <div
                className="ec-review-pill"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "2px",
                  height: "22px",
                  padding: "0 4px 0 6px",
                  borderRadius: "5px",
                  border: "1px solid rgba(245, 158, 11, 0.45)",
                  background: "rgba(245, 158, 11, 0.12)",
                  color: "#fbbf24",
                  fontSize: "10.5px",
                  fontWeight: 600,
                  whiteSpace: "nowrap",
                }}
              >
                <AlertTriangle size={11} style={{ marginRight: "2px" }} />
                <span>{reviewPillText}</span>
                <button
                  id="btn-prev-flagged"
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => prevFlaggedCue()}
                  title={prevFlaggedTooltip}
                  aria-label={prevFlaggedTooltip}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: "16px",
                    height: "16px",
                    border: "none",
                    borderRadius: "3px",
                    background: "transparent",
                    color: "#fde68a",
                    cursor: "pointer",
                  }}
                >
                  <ChevronLeft size={12} />
                </button>
                <button
                  id="btn-next-flagged"
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => nextFlaggedCue()}
                  title={nextFlaggedTooltip}
                  aria-label={nextFlaggedTooltip}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: "16px",
                    height: "16px",
                    border: "none",
                    borderRadius: "3px",
                    background: "transparent",
                    color: "#fde68a",
                    cursor: "pointer",
                  }}
                >
                  <ChevronRight size={12} />
                </button>
              </div>
            )}

            <div
              className="ec-font-stepper"
              role="group"
              aria-label={t.editor.fontSizeHint}
              title={t.editor.fontSizeHint}
            >
              <button
                id="btn-orig-font-dec"
                type="button"
                className="ec-font-btn"
                disabled={sourceFontSize <= EDITOR_SOURCE_FONT_MIN}
                aria-label={t.editor.fontSizeDecrease}
                onClick={() =>
                  void setEditorFontSize("source", sourceFontSize - 1)
                }
              >
                A−
              </button>
              <span className="ec-font-val">{sourceFontSize}</span>
              <button
                id="btn-orig-font-inc"
                type="button"
                className="ec-font-btn"
                disabled={sourceFontSize >= EDITOR_SOURCE_FONT_MAX}
                aria-label={t.editor.fontSizeIncrease}
                onClick={() =>
                  void setEditorFontSize("source", sourceFontSize + 1)
                }
              >
                A+
              </button>
            </div>

            <span
              id="orig-save-status"
              className={`ec-save-status${origDirty ? " dirty" : ""}${
                !origDirty && origSavedFlash ? " saved-flash orig" : ""
              }`}
            >
              {origDirty
                ? t.editor.unsaved
                : origSavedFlash
                  ? t.editor.savedCheck
                  : t.editor.saved}
            </span>
          </div>
        </header>

        <div
          ref={origStageRef}
          className={`editor-card-body cinema-stage${activeCue ? " interactive" : ""}`}
          onClick={(e) => {
            if (e.target !== origTextareaRef.current && activeCue) {
              origTextareaRef.current?.focus();
            }
          }}
        >
          {(activeCueLowConfidence || activeCueSuspectWords.length > 0) &&
            activeCue && (
              <div
                className="ec-low-conf-banner"
                onClick={(e) => e.stopPropagation()}
                style={{
                  display: "flex",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "6px",
                  maxWidth: "100%",
                  marginBottom: "6px",
                  padding: "3px 8px",
                  borderRadius: "5px",
                  border: "1px solid rgba(245, 158, 11, 0.36)",
                  background: "rgba(245, 158, 11, 0.1)",
                  color: "#fde68a",
                  fontSize: "10.5px",
                }}
              >
                <AlertTriangle size={11} style={{ color: "#f59e0b", flexShrink: 0 }} />
                {activeCueSuspectWords.length > 0 && (
                  <span style={{ fontWeight: 500 }}>
                    {readEditorText(
                      editorDict,
                      "suspectWordsLabel",
                      "Low confidence:",
                      "Niska pouzdanost:",
                      lang,
                    )}{" "}
                    <span style={{ color: "#fbbf24", fontWeight: 600 }}>
                      {activeCueSuspectWords.join(", ")}
                    </span>
                  </span>
                )}
                <button
                  id="btn-mark-cue-ok"
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => markCueReviewed(activeCue.id)}
                  title={markOkTooltip}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "3px",
                    height: "18px",
                    padding: "0 6px",
                    borderRadius: "4px",
                    border: "1px solid rgba(16, 185, 129, 0.45)",
                    background: "rgba(16, 185, 129, 0.16)",
                    color: "#6ee7b7",
                    fontSize: "10px",
                    fontWeight: 600,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    marginLeft: "auto",
                  }}
                >
                  <Check size={10} />
                  <span>
                    {readEditorText(
                      editorDict,
                      "markOk",
                      "Mark OK",
                      "Potvrdi OK",
                      lang,
                    )}
                  </span>
                </button>
              </div>
            )}

          <textarea
            ref={origTextareaRef}
            id="textarea-original"
            className="editor-textarea cinema-textarea"
            rows={1}
            spellCheck={false}
            disabled={!activeCue}
            style={{ fontSize: `${sourceFontSize}px` }}
            aria-label={t.editor.originalTitle}
            placeholder={activeCue || hasCues ? "" : t.editor.selectOrAddCue}
            value={origDraft}
            onChange={(e) => {
              const nextVal = e.target.value;
              draftSessionRef.current.origDraft = nextVal;
              setOrigDraft(nextVal);
              if (origSavedFlash) setOrigSavedFlash(false);
            }}
            onBlur={() => {
              if (origDirty) {
                saveOriginal();
              }
            }}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                saveOriginal();
                return;
              }
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                saveOriginal();
                e.currentTarget.blur();
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
          />
        </div>

        <footer className="editor-card-foot">
          <span
            id="orig-metrics"
            className="ec-metrics"
            style={{ color: origMetrics.color }}
          >
            {origMetrics.label}
          </span>
          <div className="ec-actions">
            <button
              id="btn-revert-original"
              className="ec-btn-ghost"
              type="button"
              disabled={!origDirty}
              onMouseDown={(e) => e.preventDefault()}
              onClick={revertOriginal}
            >
              {t.editor.revert}
            </button>
            <button
              id="btn-save-original"
              className="ec-btn-save orig"
              type="button"
              disabled={!origDirty}
              title={saveEditTooltip}
              onMouseDown={(e) => e.preventDefault()}
              onClick={saveOriginal}
            >
              {t.editor.saveEdit}
            </button>
          </div>
        </footer>
      </article>

      {/* Right Card: Prevod (Emerald accent #10b981) */}
      <article
        ref={prevCardRef}
        id="card-prevod"
        className="editor-card prevod"
        style={{ minWidth: 0 }}
      >
        <header className="editor-card-head" style={{ flexWrap: "wrap", rowGap: "4px" }}>
          <div className="ec-head-left" style={{ minWidth: 0 }}>
            <span className="ec-icon" aria-hidden="true">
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
            <span className="ec-title">{t.editor.translationTitle}</span>
            <span className="ec-lang-pill">{dstLangLabel}</span>
            <span id="prev-clip-meta" className="ec-clip-meta">
              {clipMeta}
            </span>
          </div>

          <div className="ec-head-right" style={{ flexWrap: "wrap" }}>
            <div
              className="ec-style-seg"
              role="group"
              aria-label={t.workspace.translationStyle}
            >
              <button
                id="btn-style-natural"
                type="button"
                className={`ec-style-btn${activeStyle === "natural" ? " active" : ""}`}
                disabled={isRunningBatch}
                aria-pressed={activeStyle === "natural"}
                title={t.workspace.translationStyleNaturalHint}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleStyleSwitch("natural")}
              >
                {t.editor.styleNaturalShort}
                {styleCache.natural ? " ✓" : ""}
              </button>
              <button
                id="btn-style-formal"
                type="button"
                className={`ec-style-btn${activeStyle === "formal" ? " active" : ""}`}
                disabled={isRunningBatch}
                aria-pressed={activeStyle === "formal"}
                title={t.workspace.translationStyleFormalHint}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleStyleSwitch("formal")}
              >
                {t.editor.styleFormalShort}
                {styleCache.formal ? " ✓" : ""}
              </button>
            </div>

            <div
              className="ec-style-seg ec-address-seg"
              role="group"
              aria-label={t.workspace.addressForm}
            >
              {(
                [
                  ["auto", autoAddressLabel, t.workspace.addressFormAutoHint],
                  [
                    "politeVi",
                    readEditorText(editorDict, "addressViShort", "Vi", "Vi", lang),
                    t.workspace.addressFormViHint,
                  ],
                  [
                    "informalTi",
                    readEditorText(editorDict, "addressTiShort", "ti", "ti", lang),
                    t.workspace.addressFormTiHint,
                  ],
                ] as const
              ).map(([value, label, tooltip]) => (
                <button
                  key={value}
                  id={`btn-address-${value}`}
                  type="button"
                  className={`ec-style-btn${activeAddressForm === value ? " active" : ""}`}
                  disabled={isRunningBatch}
                  aria-pressed={activeAddressForm === value}
                  title={tooltip}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setJobOptions({ addressForm: value })}
                >
                  {label}
                </button>
              ))}
            </div>

            <div
              className="ec-font-stepper"
              role="group"
              aria-label={t.editor.fontSizeHint}
              title={t.editor.fontSizeHint}
            >
              <button
                id="btn-prev-font-dec"
                type="button"
                className="ec-font-btn"
                disabled={translatedFontSize <= EDITOR_TRANSLATED_FONT_MIN}
                aria-label={t.editor.fontSizeDecrease}
                onClick={() =>
                  void setEditorFontSize("translated", translatedFontSize - 1)
                }
              >
                A−
              </button>
              <span className="ec-font-val">{translatedFontSize}</span>
              <button
                id="btn-prev-font-inc"
                type="button"
                className="ec-font-btn"
                disabled={translatedFontSize >= EDITOR_TRANSLATED_FONT_MAX}
                aria-label={t.editor.fontSizeIncrease}
                onClick={() =>
                  void setEditorFontSize("translated", translatedFontSize + 1)
                }
              >
                A+
              </button>
            </div>

            <span
              id="prev-save-status"
              className={`ec-save-status${prevDirty ? " dirty" : ""}${
                !prevDirty && prevSavedFlash ? " saved-flash prev" : ""
              }`}
            >
              {prevDirty
                ? t.editor.unsaved
                : prevSavedFlash
                  ? t.editor.savedCheck
                  : t.editor.saved}
            </span>
          </div>
        </header>

        <div
          ref={prevStageRef}
          className={`editor-card-body cinema-stage${activeCue ? " interactive" : ""}`}
          onClick={(e) => {
            if (e.target !== prevTextareaRef.current && activeCue) {
              prevTextareaRef.current?.focus();
            }
          }}
        >
          {showUncachedStyleBadge && (
            <button
              id="btn-translate-uncached-style"
              type="button"
              className="ec-style-uncached-badge"
              disabled={!hasCues || isRunningBatch}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                void translateActiveProject();
              }}
            >
              <span>
                {activeStyle === "formal"
                  ? t.editor.styleFormalNotGenerated
                  : t.editor.styleNaturalNotGenerated}
              </span>
            </button>
          )}

          <textarea
            ref={prevTextareaRef}
            id="textarea-prevod"
            className="editor-textarea cinema-textarea"
            rows={1}
            spellCheck={false}
            disabled={!activeCue}
            style={{ fontSize: `${translatedFontSize}px` }}
            aria-label={t.editor.translationTitle}
            placeholder={activeCue || hasCues ? "" : t.editor.selectOrAddCue}
            value={prevDraft}
            onChange={(e) => {
              const nextVal = e.target.value;
              draftSessionRef.current.prevDraft = nextVal;
              setPrevDraft(nextVal);
              if (prevSavedFlash) setPrevSavedFlash(false);
            }}
            onBlur={() => {
              if (prevDirty) {
                savePrevod();
              }
            }}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                savePrevod();
                return;
              }
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                savePrevod();
                e.currentTarget.blur();
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
          />
          {glossarySuggestion && (
            <div
              className="ec-glossary-suggest-pill"
              onClick={(e) => e.stopPropagation()}
              style={{
                display: "inline-flex",
                alignItems: "center",
                flexWrap: "wrap",
                gap: "6px",
                marginTop: "6px",
                padding: "3px 8px",
                borderRadius: "6px",
                border: "1px solid rgba(56, 189, 248, 0.38)",
                background: "rgba(12, 24, 38, 0.92)",
                color: "#e2e8f0",
                fontSize: "10.5px",
              }}
            >
              <span style={{ color: "#7dd3fc", fontWeight: 600 }}>
                {readEditorText(
                  editorDict,
                  "glossarySuggestPrefix",
                  "+ Glossary:",
                  "+ Pojmovnik:",
                  lang,
                )}
              </span>
              <span style={{ fontWeight: 500 }}>
                &ldquo;{glossarySuggestion.sourceTerm}&rdquo; → &ldquo;
                {glossarySuggestion.targetTerm}&rdquo;
              </span>
              <button
                id="btn-glossary-suggest-add"
                type="button"
                disabled={isAddingGlossary}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void handleConfirmGlossarySuggestion()}
                style={{
                  height: "18px",
                  padding: "0 7px",
                  borderRadius: "4px",
                  border: "1px solid rgba(16, 185, 129, 0.45)",
                  background: "rgba(16, 185, 129, 0.16)",
                  color: "#6ee7b7",
                  fontSize: "10px",
                  fontWeight: 600,
                  cursor: isAddingGlossary ? "not-allowed" : "pointer",
                }}
              >
                {readEditorText(
                  editorDict,
                  "glossarySuggestAdd",
                  "Add",
                  "Dodaj",
                  lang,
                )}
              </button>
              <button
                id="btn-glossary-suggest-dismiss"
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setGlossarySuggestion(null)}
                title={readEditorText(
                  editorDict,
                  "glossarySuggestDismiss",
                  "Dismiss suggestion",
                  "Odbaci predlog",
                  lang,
                )}
                aria-label={readEditorText(
                  editorDict,
                  "glossarySuggestDismiss",
                  "Dismiss suggestion",
                  "Odbaci predlog",
                  lang,
                )}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: "16px",
                  height: "16px",
                  borderRadius: "3px",
                  border: "none",
                  background: "transparent",
                  color: "#94a3b8",
                  cursor: "pointer",
                }}
              >
                <X size={11} />
              </button>
            </div>
          )}
        </div>

        <footer className="editor-card-foot" style={{ flexWrap: "wrap", rowGap: "4px" }}>
          <span
            id="prev-metrics"
            className="ec-metrics"
            style={{ color: prevMetrics.color }}
          >
            {prevMetrics.label}
          </span>

          <div className="ec-actions" style={{ flexWrap: "wrap" }}>
            <div className="ec-ai-group">
              <button
                type="button"
                className="ec-ai-btn"
                disabled={!hasCues || isRunningBatch}
                onClick={translateActiveProject}
                title={translateTooltip}
              >
                {lang === "en" ? "Translate" : "Prevedi"}
              </button>
              <button
                type="button"
                className="ec-ai-btn polish"
                disabled={!hasCues || isRunningBatch}
                onClick={polishActiveProject}
                title={
                  lang === "en"
                    ? "Polish Serbian subtitles"
                    : "Poliraj srpski prevod"
                }
              >
                {lang === "en" ? "Polish" : "Poliraj"}
              </button>
              <button
                type="button"
                className="ec-ai-btn cps"
                disabled={!hasCues || isRunningBatch}
                onClick={condenseActiveProjectCps}
                title={fitCpsTooltip}
                style={
                  hasAnyWarnings
                    ? {
                        borderColor: "rgba(245, 158, 11, 0.58)",
                        boxShadow: "0 0 8px rgba(245, 158, 11, 0.22)",
                      }
                    : undefined
                }
              >
                {lang === "en" ? "Fit CPS" : "Sažmi CPS"}
              </button>
            </div>

            <div className="ec-foot-divider" aria-hidden="true" />

            <button
              id="btn-revert-prevod"
              className="ec-btn-ghost"
              type="button"
              disabled={!prevDirty}
              onMouseDown={(e) => e.preventDefault()}
              onClick={revertPrevod}
            >
              {t.editor.revert}
            </button>
            <button
              id="btn-save-prevod"
              className="ec-btn-save prev"
              type="button"
              disabled={!prevDirty}
              title={saveEditTooltip}
              onMouseDown={(e) => e.preventDefault()}
              onClick={savePrevod}
            >
              {t.editor.saveEdit}
            </button>
          </div>
        </footer>
      </article>
    </section>
  );
}
