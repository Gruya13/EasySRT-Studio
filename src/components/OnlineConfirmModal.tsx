import { Cloud, ShieldAlert, X } from "lucide-react";
import { useState } from "react";
import { getDictionary, normalizeUiLanguage } from "../i18n";
import { useAppStore } from "../stores/appStore";

export function OnlineConfirmModal() {
  const config = useAppStore((s) => s.config);
  const onlineConfirm = useAppStore((s) => s.onlineConfirm);
  const closeOnlineConfirm = useAppStore((s) => s.closeOnlineConfirm);
  const confirmOnlineAction = useAppStore((s) => s.confirmOnlineAction);

  const [rememberForSession, setRememberForSession] = useState(true);

  if (!onlineConfirm.open) {
    return null;
  }

  const lang = normalizeUiLanguage(config.uiLanguage);
  const t = getDictionary(lang);

  const endpointDescription =
    onlineConfirm.provider === "deepSeek"
      ? `DeepSeek API (${config.translation.deepseekModel || "deepseek-chat"})`
      : `${config.translation.customBaseUrl || "Custom OpenAI API"} (${
          config.translation.customModel || "custom-model"
        })`;

  return (
    <div className="studio-modal-backdrop">
      <div
        role="dialog"
        aria-modal="true"
        className="studio-modal glow-amber w-full max-w-lg"
      >
        {/* Header */}
        <div className="studio-modal-head">
          <div className="flex items-center gap-3">
            <div className="studio-modal-icon amber h-10 w-10">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div>
              <h3 className="studio-modal-title">{t.onlineConfirm.title}</h3>
              <span className="font-mono text-[11px] text-amber-300">
                {onlineConfirm.actionLabel}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={closeOnlineConfirm}
            className="studio-modal-close"
            aria-label={t.onlineConfirm.cancel}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="studio-modal-body space-y-4 text-xs">
          <p className="leading-relaxed text-slate-300">
            {t.onlineConfirm.description}
          </p>

          <div className="studio-modal-alert amber flex items-center gap-2.5 p-3 font-mono text-xs font-semibold">
            <Cloud className="h-4 w-4 shrink-0 text-amber-400" />
            <span className="truncate">{endpointDescription}</span>
          </div>

          <div className="studio-modal-card p-3 text-slate-400">
            {t.onlineConfirm.privacyNote}
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 pt-1 text-slate-200">
            <input
              type="checkbox"
              checked={rememberForSession}
              onChange={(e) => setRememberForSession(e.target.checked)}
              className="h-4 w-4 rounded border-slate-700 bg-slate-900 text-amber-500 focus:ring-amber-500"
            />
            <span className="font-medium">
              {t.onlineConfirm.rememberSession}
            </span>
          </label>
        </div>

        {/* Footer */}
        <div className="studio-modal-foot justify-end">
          <button
            type="button"
            onClick={closeOnlineConfirm}
            className="studio-modal-btn-ghost"
          >
            {t.onlineConfirm.cancel}
          </button>
          <button
            type="button"
            onClick={() => confirmOnlineAction(rememberForSession)}
            className="studio-modal-btn-amber"
          >
            {t.onlineConfirm.confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
