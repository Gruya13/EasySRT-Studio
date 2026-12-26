import { Cloud, ShieldAlert, X } from "lucide-react";
import { useState } from "react";
import { getDictionary, normalizeUiLanguage } from "../i18n";
import { useAppStore } from "../stores/appStore";
import type { TranslationProviderKind } from "../types/models";

interface FallbackProviderMeta {
  displayName: string;
  defaultBaseUrl: string | null;
  defaultModel: string | null;
}

const FALLBACK_CLOUD_PROVIDER_META: Record<
  Exclude<TranslationProviderKind, "localLlama">,
  FallbackProviderMeta
> = {
  deepSeek: {
    displayName: "DeepSeek",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
  },
  openAi: {
    displayName: "OpenAI",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1-mini",
  },
  anthropic: {
    displayName: "Anthropic (Claude)",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-4-5",
  },
  gemini: {
    displayName: "Google Gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-flash",
  },
  openRouter: {
    displayName: "OpenRouter",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "google/gemini-2.5-flash",
  },
  groq: {
    displayName: "Groq",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "llama-3.3-70b-versatile",
  },
  mistral: {
    displayName: "Mistral",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    defaultModel: "mistral-medium-latest",
  },
  xai: {
    displayName: "xAI (Grok)",
    defaultBaseUrl: "https://api.x.ai/v1",
    defaultModel: "grok-3-mini",
  },
  together: {
    displayName: "Together AI",
    defaultBaseUrl: "https://api.together.xyz/v1",
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
  },
  fireworks: {
    displayName: "Fireworks AI",
    defaultBaseUrl: "https://api.fireworks.ai/inference/v1",
    defaultModel: "accounts/fireworks/models/deepseek-v3",
  },
  customOpenAi: {
    displayName: "Custom OpenAI-Compatible",
    defaultBaseUrl: null,
    defaultModel: null,
  },
};

function resolveHostLabel(rawUrl: string | null | undefined): string {
  const trimmed = rawUrl?.trim();
  if (!trimmed) {
    return "custom-endpoint";
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.host || trimmed;
  } catch {
    return trimmed.replace(/^https?:\/\//i, "").replace(/\/.*$/, "") || trimmed;
  }
}

export function OnlineConfirmModal() {
  const config = useAppStore((s) => s.config);
  const providerDescriptors = useAppStore((s) => s.providerDescriptors);
  const onlineConfirm = useAppStore((s) => s.onlineConfirm);
  const closeOnlineConfirm = useAppStore((s) => s.closeOnlineConfirm);
  const confirmOnlineAction = useAppStore((s) => s.confirmOnlineAction);

  const [rememberForSession, setRememberForSession] = useState(true);

  if (!onlineConfirm.open) {
    return null;
  }

  const lang = normalizeUiLanguage(config.uiLanguage);
  const t = getDictionary(lang);

  const provider = onlineConfirm.provider;
  const descriptor = providerDescriptors.find((d) => d.id === provider);
  const fallback =
    provider !== "localLlama"
      ? FALLBACK_CLOUD_PROVIDER_META[provider]
      : undefined;

  const displayName =
    descriptor?.displayName ?? fallback?.displayName ?? provider;
  const rawBaseUrl =
    provider === "customOpenAi"
      ? config.translation.customBaseUrl?.trim() ||
        descriptor?.defaultBaseUrl ||
        ""
      : (descriptor?.defaultBaseUrl ?? fallback?.defaultBaseUrl ?? "");
  const resolvedHost = resolveHostLabel(rawBaseUrl);

  const configuredModel =
    config.translation.providerModels?.[provider]?.trim() ||
    (provider === "deepSeek"
      ? config.translation.deepseekModel?.trim()
      : provider === "customOpenAi"
        ? config.translation.customModel?.trim()
        : "") ||
    descriptor?.defaultModel ||
    fallback?.defaultModel ||
    "custom-model";

  const endpointDescription = `${displayName} • ${resolvedHost} (${configuredModel})`;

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

          <div
            data-testid="online-confirm-endpoint"
            className="studio-modal-alert amber flex items-center gap-2.5 p-3 font-mono text-xs font-semibold"
          >
            <Cloud className="h-4 w-4 shrink-0 text-amber-400" />
            <span className="truncate" title={endpointDescription}>
              {endpointDescription}
            </span>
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
