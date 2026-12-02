import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { getDictionary, normalizeUiLanguage } from "../i18n";
import {
  compareSemver,
  formatBytes,
  isTauriRuntime,
} from "../lib/subtitleUtils";
import {
  APP_UPDATE_PROGRESS_EVENT,
  installAppUpdate,
  type AppUpdateProgressEvent,
} from "../lib/tauri";
import { toSafeExternalHttpsUrl } from "../lib/urlSafety";
import { useAppStore } from "../stores/appStore";
import type { UpdateCheckResult } from "../types/models";

const GITHUB_RELEASES_URL = "https://github.com/Gruya13/EasySRT-Studio/releases";

export function UpdaterModal() {
  const isOpen = useAppStore((s) => s.isUpdaterOpen);
  const setUpdaterOpen = useAppStore((s) => s.setUpdaterOpen);
  const config = useAppStore((s) => s.config);
  const appVersion = useAppStore((s) => s.appVersion);
  const setAvailableUpdateVersion = useAppStore(
    (s) => s.setAvailableUpdateVersion,
  );
  const checkAppUpdate = useAppStore((s) => s.checkAppUpdate);

  const [checking, setChecking] = useState(false);
  const [checkedOnce, setCheckedOnce] = useState(false);
  const [ipcResult, setIpcResult] = useState<UpdateCheckResult | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadedBytes, setDownloadedBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [readyToRestart, setReadyToRestart] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleCheckUpdates = useCallback(async () => {
    setChecking(true);
    setErrorMessage(null);

    try {
      const latestIpc = await checkAppUpdate(true);
      setIpcResult(latestIpc);
      setCheckedOnce(true);

      const ipcVersion = latestIpc?.latestVersion?.replace(/^v/i, "") ?? null;
      const ipcHasUpdate = Boolean(
        latestIpc?.updateAvailable &&
          ipcVersion &&
          compareSemver(ipcVersion, appVersion) > 0,
      );

      if (ipcHasUpdate && ipcVersion) {
        setAvailableUpdateVersion(ipcVersion);
      } else {
        setAvailableUpdateVersion(null);
      }
    } catch (err) {
      setIpcResult(null);
      setCheckedOnce(true);
      setAvailableUpdateVersion(null);
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
    }
  }, [appVersion, checkAppUpdate, setAvailableUpdateVersion]);

  useEffect(() => {
    if (isOpen) {
      void handleCheckUpdates();
    }
  }, [isOpen, handleCheckUpdates]);

  if (!isOpen) {
    return null;
  }

  const lang = normalizeUiLanguage(config.uiLanguage);
  const t = getDictionary(lang);

  const ipcLatestVersion = ipcResult?.latestVersion?.replace(/^v/i, "") ?? null;
  const hasAvailableUpdate = Boolean(
    ipcResult?.updateAvailable &&
      ipcLatestVersion &&
      compareSemver(ipcLatestVersion, appVersion) > 0,
  );
  const isUpToDate = Boolean(
    !hasAvailableUpdate && checkedOnce && !errorMessage,
  );

  const handleDownloadAndInstall = async () => {
    if (!hasAvailableUpdate) {
      return;
    }
    setDownloading(true);
    setErrorMessage(null);
    setDownloadedBytes(0);
    setTotalBytes(0);
    let accumulated = 0;
    let unlisten: UnlistenFn | null = null;
    try {
      if (isTauriRuntime()) {
        unlisten = await listen<AppUpdateProgressEvent>(
          APP_UPDATE_PROGRESS_EVENT,
          (ev) => {
            const payload = ev.payload;
            if (payload.event === "started") {
              setTotalBytes(payload.contentLength ?? 0);
              accumulated = 0;
              setDownloadedBytes(0);
            } else if (payload.event === "progress") {
              if (typeof payload.downloadedBytes === "number") {
                accumulated = payload.downloadedBytes;
              } else if (typeof payload.chunkLength === "number") {
                accumulated += payload.chunkLength;
              }
              if (typeof payload.contentLength === "number") {
                setTotalBytes(payload.contentLength);
              }
              setDownloadedBytes(accumulated);
            } else if (payload.event === "finished") {
              setReadyToRestart(true);
            }
          },
        );
      }
      const installed = await installAppUpdate();
      if (installed) {
        setReadyToRestart(true);
        if (isTauriRuntime()) {
          await relaunch();
        }
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      if (unlisten) {
        unlisten();
      }
      setDownloading(false);
    }
  };

  const handleRelaunch = async () => {
    if (isTauriRuntime()) {
      await relaunch();
    }
  };

  const percent =
    totalBytes > 0
      ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
      : 0;
  const displayLatestVersion = ipcLatestVersion;
  const releaseNotes = ipcResult?.releaseNotes || "";
  const safeTagReleaseUrl = displayLatestVersion
    ? toSafeExternalHttpsUrl(
        `${GITHUB_RELEASES_URL}/tag/v${encodeURIComponent(displayLatestVersion)}`,
      )
    : null;
  const safeLatestReleaseUrl =
    safeTagReleaseUrl ?? toSafeExternalHttpsUrl(GITHUB_RELEASES_URL);
  const latestReleaseLabel = checking
    ? "..."
    : displayLatestVersion
      ? `v${displayLatestVersion}`
      : t.updater.noReleaseYet;

  return (
    <div className="studio-modal-backdrop">
      <div
        role="dialog"
        aria-modal="true"
        className="studio-modal glow-emerald w-full max-w-md"
      >
        {/* Header */}
        <div className="studio-modal-head">
          <div className="flex items-center gap-3">
            <div className="studio-modal-icon emerald">
              <RefreshCw className="h-5 w-5" />
            </div>
            <div>
              <h3 className="studio-modal-title">{t.updater.title}</h3>
              <p className="studio-modal-subtitle">{t.updater.subtitle}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setUpdaterOpen(false)}
            className="studio-modal-close"
            aria-label={t.updater.close}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="studio-modal-body space-y-3.5 text-xs">
          <div className="studio-modal-card flex items-center justify-between px-3.5 py-2.5">
            <span className="text-slate-400">{t.updater.currentVersion}</span>
            <span className="font-mono font-bold text-emerald-300">
              v{appVersion}
            </span>
          </div>

          <div className="studio-modal-card flex items-center justify-between px-3.5 py-2.5">
            <span className="text-slate-400">{t.updater.latestRelease}</span>
            {safeLatestReleaseUrl ? (
              <a
                href={safeLatestReleaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 font-mono font-semibold text-cyan-300 hover:underline"
              >
                <span>{latestReleaseLabel}</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            ) : (
              <span className="font-mono font-semibold text-slate-300">
                {latestReleaseLabel}
              </span>
            )}
          </div>

          {isUpToDate && (
            <div className="studio-modal-alert emerald flex items-center gap-2 p-3">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span className="font-medium">{t.updater.upToDate}</span>
            </div>
          )}

          {errorMessage && (
            <div className="studio-modal-alert amber p-3 font-mono text-[11px]">
              {errorMessage}
            </div>
          )}

          {hasAvailableUpdate && (
            <div className="studio-modal-alert cyan space-y-3 p-3.5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 font-bold text-cyan-300">
                  <Sparkles className="h-4 w-4" />
                  <span>
                    {t.updater.updateAvailable}: v{displayLatestVersion}
                  </span>
                </span>
              </div>

              {releaseNotes && (
                <div className="space-y-1">
                  <div className="text-[11px] font-semibold text-slate-400">
                    {t.updater.releaseNotes}:
                  </div>
                  <div className="studio-modal-card max-h-32 overflow-y-auto whitespace-pre-wrap p-2.5 text-[11px] text-slate-300">
                    {releaseNotes}
                  </div>
                </div>
              )}

              {isTauriRuntime() ? (
                <>
                  {downloading && (
                    <div className="space-y-1">
                      <div className="flex justify-between font-mono text-[11px] text-cyan-300">
                        <span>{t.updater.downloading}</span>
                        <span>
                          {percent}% ({formatBytes(downloadedBytes)}
                          {totalBytes ? ` / ${formatBytes(totalBytes)}` : ""})
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-cyan-400 transition-all"
                          style={{ width: `${Math.max(5, percent)}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {readyToRestart ? (
                    <button
                      type="button"
                      onClick={() => void handleRelaunch()}
                      className="studio-modal-btn-primary w-full justify-center py-2.5"
                    >
                      <RotateCcw className="h-4 w-4" />
                      <span>{t.updater.relaunchNow}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={downloading}
                      onClick={() => void handleDownloadAndInstall()}
                      className="studio-modal-btn-primary w-full justify-center py-2.5"
                    >
                      {downloading ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Download className="h-4 w-4" />
                      )}
                      <span>{t.updater.downloadAndInstall}</span>
                    </button>
                  )}
                </>
              ) : (
                safeLatestReleaseUrl && (
                  <a
                    href={safeLatestReleaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="studio-modal-btn-primary w-full justify-center py-2.5"
                  >
                    <ExternalLink className="h-4 w-4" />
                    <span>{t.updater.openOnGitHub}</span>
                  </a>
                )
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="studio-modal-foot justify-between">
          <button
            type="button"
            onClick={() => setUpdaterOpen(false)}
            className="studio-modal-btn-ghost"
          >
            {t.updater.close}
          </button>

          <button
            type="button"
            disabled={checking || downloading}
            onClick={() => void handleCheckUpdates()}
            className="studio-modal-btn-info"
          >
            {checking ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{t.updater.checking}</span>
              </>
            ) : (
              <>
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{t.updater.checkBtn}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
