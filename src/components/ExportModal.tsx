import {
  AlertTriangle,
  CheckCircle2,
  FileDown,
  FolderOpen,
  Loader2,
  ShieldCheck,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { getDictionary, normalizeUiLanguage } from "../i18n";
import { isTauriRuntime } from "../lib/subtitleUtils";
import {
  getProjectModifiedCueCount,
  openDialogPreservingMaximize,
} from "../lib/tauri";
import { useAppStore } from "../stores/appStore";
import {
  CURRENT_PRIVACY_CONSENT_VERSION,
  type ExportFormat,
  type ExportOptions,
  type MultiClipExportMode,
} from "../types/models";

export function ExportModal() {
  const isOpen = useAppStore((s) => s.isExportOpen);
  const setExportOpen = useAppStore((s) => s.setExportOpen);
  const config = useAppStore((s) => s.config);
  const activeProject = useAppStore((s) => s.activeProject);
  const isRunningBatch = useAppStore((s) => s.isRunningBatch);
  const runExportSubtitles = useAppStore((s) => s.runExportSubtitles);
  const condenseActiveProjectCps = useAppStore(
    (s) => s.condenseActiveProjectCps,
  );

  const [options, setOptions] = useState<ExportOptions>(config.export);
  const [exporting, setExporting] = useState(false);
  const [fittingCps, setFittingCps] = useState(false);
  const [writtenFiles, setWrittenFiles] = useState<string[]>([]);
  const [modifiedCueCount, setModifiedCueCount] = useState<number>(0);
  const [skipTrainingDonation, setSkipTrainingDonation] = useState(false);

  const canDonateTrainingPairs =
    (config.privacyConsentVersion ?? 0) >= CURRENT_PRIVACY_CONSENT_VERSION &&
    config.shareAnonymizedTranslationEdits === true;

  useEffect(() => {
    if (isOpen) {
      setOptions(config.export);
      setWrittenFiles([]);
      setSkipTrainingDonation(false);
    }
  }, [isOpen, config.export]);

  useEffect(() => {
    if (!isOpen || !activeProject || !canDonateTrainingPairs) {
      setModifiedCueCount(0);
      return;
    }
    let cancelled = false;
    void getProjectModifiedCueCount(activeProject.jobId)
      .then((count) => {
        if (!cancelled) {
          setModifiedCueCount(
            typeof count === "number" && Number.isFinite(count)
              ? Math.max(0, Math.floor(count))
              : 0,
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setModifiedCueCount(0);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, activeProject?.jobId, canDonateTrainingPairs]);

  if (!isOpen || !activeProject) {
    return null;
  }

  const lang = normalizeUiLanguage(config.uiLanguage);
  const t = getDictionary(lang);
  const timelineClipCount = activeProject.timelineClips?.length ?? 0;
  const hasMultipleClips = timelineClipCount > 1;
  const multiClipMode: MultiClipExportMode =
    options.multiClipMode ?? "unified";
  const maxCps =
    activeProject.options.segmentRules.maxCps ||
    config.defaultSegmentRules.maxCps ||
    17;
  const highCpsCount = activeProject.cues.filter(
    (cue) =>
      cue.warnings.includes("high_cps") ||
      cue.warnings.includes("critical_cps"),
  ).length;

  const handleFitCps = async () => {
    setFittingCps(true);
    try {
      await condenseActiveProjectCps();
    } finally {
      setFittingCps(false);
    }
  };

  const toggleFormat = (fmt: ExportFormat) => {
    const exists = options.formats.includes(fmt);
    const nextFormats = exists
      ? options.formats.filter((f) => f !== fmt)
      : [...options.formats, fmt];
    if (nextFormats.length === 0) {
      return;
    }
    setOptions({ ...options, formats: nextFormats });
  };

  const handleChooseFolder = async () => {
    if (isTauriRuntime()) {
      try {
        const dir = await openDialogPreservingMaximize({
          directory: true,
          multiple: false,
        });
        if (typeof dir === "string" && dir) {
          setOptions({
            ...options,
            saveBesideAudio: false,
            outputDir: dir,
          });
        }
      } catch {
        // Ignore dialog cancel
      }
    }
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const res = await runExportSubtitles(
        options,
        canDonateTrainingPairs && modifiedCueCount > 0
          ? skipTrainingDonation
          : undefined,
      );
      if (res) {
        setWrittenFiles(res.writtenFiles);
        if (res.writtenFiles.length > 0) {
          setExportOpen(false);
        }
      }
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="studio-modal-backdrop">
      <div
        role="dialog"
        aria-modal="true"
        className="studio-modal glow-cyan w-full max-w-lg"
      >
        {/* Header */}
        <div className="studio-modal-head">
          <div className="flex items-center gap-3">
            <div className="studio-modal-icon cyan">
              <FileDown className="h-5 w-5" />
            </div>
            <div>
              <h3 className="studio-modal-title">{t.export.title}</h3>
              <p className="studio-modal-subtitle">{t.export.subtitle}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setExportOpen(false)}
            className="studio-modal-close"
            aria-label={t.export.close}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="studio-modal-body space-y-4 text-xs">
          {/* Formats */}
          <div className="space-y-2">
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
              {t.export.formatsLabel}
            </label>
            <div className="space-y-1.5">
              {(
                [
                  ["srt", t.export.formatSrt],
                  ["vtt", t.export.formatVtt],
                  ["txt", t.export.formatTxt],
                ] as const
              ).map(([fmt, label]) => (
                <label
                  key={fmt}
                  className={`studio-modal-card flex cursor-pointer items-center gap-2.5 p-2.5 transition ${
                    options.formats.includes(fmt)
                      ? "active-cyan text-slate-100"
                      : "text-slate-400"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={options.formats.includes(fmt)}
                    onChange={() => toggleFormat(fmt)}
                    className="h-4 w-4 rounded border-slate-700 bg-slate-900 text-cyan-500"
                  />
                  <span className="font-medium">{label}</span>
                </label>
              ))}
            </div>
          </div>

          {/* Multi-clip mode when sequence has >1 clip */}
          {hasMultipleClips && (
            <div className="space-y-2 border-t border-white/[0.06] pt-3">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  {t.export.multiClipModeLabel}
                </label>
                <span className="font-mono text-[10px] text-cyan-300">
                  {timelineClipCount}{" "}
                  {lang === "en" ? "clips" : "klipova"}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setOptions({
                      ...options,
                      multiClipMode: "unified",
                    })
                  }
                  className={`studio-modal-seg-btn ${
                    multiClipMode === "unified" ? "active-cyan" : ""
                  }`}
                >
                  {t.export.multiClipUnified}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setOptions({
                      ...options,
                      multiClipMode: "splitPerClip",
                    })
                  }
                  className={`studio-modal-seg-btn ${
                    multiClipMode === "splitPerClip" ? "active-cyan" : ""
                  }`}
                >
                  {t.export.multiClipSplit}
                </button>
              </div>
            </div>
          )}

          {/* Options: includeSourceSrt & utf8Bom */}
          <div className="space-y-2 border-t border-white/[0.06] pt-3">
            <label className="flex cursor-pointer items-center gap-2.5 text-slate-200">
              <input
                type="checkbox"
                checked={options.includeSourceSrt}
                onChange={(e) =>
                  setOptions({
                    ...options,
                    includeSourceSrt: e.target.checked,
                  })
                }
                className="h-4 w-4 rounded border-slate-700 bg-slate-900 text-emerald-500"
              />
              <span className="font-medium">{t.export.includeSourceSrt}</span>
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 text-slate-200">
              <input
                type="checkbox"
                checked={options.utf8Bom}
                onChange={(e) =>
                  setOptions({
                    ...options,
                    utf8Bom: e.target.checked,
                  })
                }
                className="h-4 w-4 rounded border-slate-700 bg-slate-900 text-emerald-500"
              />
              <span className="font-medium">{t.export.utf8Bom}</span>
            </label>
          </div>

          {/* Output Location */}
          <div className="space-y-2 border-t border-white/[0.06] pt-3">
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
              {t.export.locationLabel}
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() =>
                  setOptions({ ...options, saveBesideAudio: true })
                }
                className={`studio-modal-seg-btn ${
                  options.saveBesideAudio ? "active-emerald" : ""
                }`}
              >
                {t.export.saveBesideAudio}
              </button>

              <button
                type="button"
                onClick={() =>
                  setOptions({ ...options, saveBesideAudio: false })
                }
                className={`studio-modal-seg-btn ${
                  !options.saveBesideAudio ? "active-emerald" : ""
                }`}
              >
                {t.export.customFolder}
              </button>
            </div>

            {!options.saveBesideAudio && (
              <div className="flex gap-2 pt-1">
                <input
                  type="text"
                  value={options.outputDir ?? ""}
                  onChange={(e) =>
                    setOptions({
                      ...options,
                      outputDir: e.target.value || null,
                    })
                  }
                  placeholder="C:/Subtitles"
                  className="studio-modal-input flex-1 px-3 py-1.5 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={() => void handleChooseFolder()}
                  className="studio-modal-btn-ghost inline-flex items-center gap-1.5"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span>{t.export.chooseFolder}</span>
                </button>
              </div>
            )}
          </div>

          {/* BUG-6 Non-blocking High-CPS warning banner */}
          {highCpsCount > 0 && (
            <div
              data-testid="export-high-cps-banner"
              className="studio-modal-alert amber flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-[11px]"
              role="status"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                <span>
                  {lang === "en"
                    ? `${highCpsCount} ${highCpsCount === 1 ? "cue exceeds" : "cues exceed"} ${maxCps} CPS — Fit CPS before export`
                    : `${highCpsCount} ${highCpsCount === 1 ? "titl prelazi" : "titlova prelazi"} ${maxCps} CPS — skratite CPS pre izvoza`}
                </span>
              </div>
              <button
                type="button"
                data-testid="export-fit-cps-btn"
                disabled={fittingCps || exporting || isRunningBatch}
                onClick={() => void handleFitCps()}
                className="s-mini-btn amber compact shrink-0"
              >
                {fittingCps ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>
                      {lang === "en" ? "Fitting..." : "Skraćujem..."}
                    </span>
                  </>
                ) : (
                  <span>{lang === "en" ? "Fit CPS" : "Skrati CPS"}</span>
                )}
              </button>
            </div>
          )}

          {/* Written Files Result */}
          {writtenFiles.length > 0 && (
            <div className="studio-modal-alert emerald space-y-1.5 p-3">
              <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
                <CheckCircle2 className="h-4 w-4" />
                <span>{t.export.exportSuccess}</span>
              </div>
              <ul className="space-y-1 font-mono text-[11px] text-slate-300">
                {writtenFiles.map((file) => (
                  <li key={file} className="truncate">
                    • {file}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Level 3 Zero-Click Notice */}
          {canDonateTrainingPairs && modifiedCueCount > 0 && (
            <div
              data-testid="export-training-notice"
              className="studio-modal-card flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11px] text-slate-300"
            >
              <div className="flex min-w-0 items-center gap-2">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                <span
                  className={
                    skipTrainingDonation
                      ? "text-slate-500 line-through"
                      : "text-slate-300"
                  }
                >
                  {t.export.trainingDonationNotice.replace(
                    "{count}",
                    String(modifiedCueCount),
                  )}
                </span>
              </div>
              <button
                type="button"
                data-testid="export-skip-donation-pill"
                onClick={() => setSkipTrainingDonation((prev) => !prev)}
                className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[10px] font-semibold transition ${
                  skipTrainingDonation
                    ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                    : "border-white/10 bg-white/[0.04] text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
                }`}
              >
                {skipTrainingDonation
                  ? t.export.skippedForThisExport
                  : t.export.skipForThisExport}
              </button>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="studio-modal-foot justify-end">
          <button
            type="button"
            onClick={() => setExportOpen(false)}
            className="studio-modal-btn-ghost"
          >
            {t.export.close}
          </button>

          <button
            type="button"
            disabled={exporting || options.formats.length === 0}
            onClick={() => void handleExport()}
            className="studio-modal-btn-primary"
          >
            {exporting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>{t.export.exporting}</span>
              </>
            ) : (
              <>
                <FileDown className="h-4 w-4" />
                <span>{t.export.exportNow}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
