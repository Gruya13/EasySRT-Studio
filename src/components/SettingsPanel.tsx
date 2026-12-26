import { useEffect, useMemo, useRef, useState } from "react";
import { getDictionary, normalizeUiLanguage } from "../i18n";
import {
  GLOSSARY_STARTER_PACKS,
  getGlossaryStarterPack,
  mergeGlossaryPackTerms,
} from "../lib/glossaryTemplates";
import {
  STUDIO_SHORTCUT_DEFINITIONS,
  UNBOUND_SHORTCUT,
  assignShortcutWithConflictResolution,
  formatShortcutForDisplay,
  recordShortcutFromEvent,
  resolveEffectiveShortcuts,
  validateShortcutCombo,
  type ShortcutActionId,
  type ShortcutGroup,
} from "../lib/shortcuts";
import {
  formatBytes,
  formatDurationShort,
  isTauriRuntime,
  normalizeTranslationStyle,
} from "../lib/subtitleUtils";
import {
  getTelemetrySamplePayloads,
  openDialogPreservingMaximize,
} from "../lib/tauri";
import {
  applyWorkspaceLayoutPreset,
  detectWorkspaceLayoutPreset,
  loadWorkspaceLayout,
  resetWorkspaceLayout,
  type WorkspaceLayoutPresetId,
  type WorkspaceLayoutState,
} from "../lib/workspaceLayout";
import {
  CLOUD_PROVIDER_KINDS,
  hasConfiguredProviderKey,
  isCloudTranslationProvider,
  isEffectiveCrashReportingEnabled,
  isSameLanguagePolish,
  useAppStore,
} from "../stores/appStore";
import {
  CURRENT_PRIVACY_CONSENT_VERSION,
  type AddressForm,
  type CatalogItemKind,
  type ExportFormat,
  type ModelPricingRate,
  type MultiClipExportMode,
  type ProviderModelOption,
  type SegmentPreset,
  type SerbianScript,
  type TelemetrySamplePayloads,
  type TranslationProviderKind,
  type TranslationStyle,
} from "../types/models";

type SettingsTabId =
  | "obrada"
  | "titlovi"
  | "modeli"
  | "izvoz"
  | "precice"
  | "opste"
  | "privatnost";

const FALLBACK_PROVIDER_NAMES: Record<TranslationProviderKind, string> = {
  localLlama: "Local Llama",
  deepSeek: "DeepSeek",
  openAi: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Gemini",
  openRouter: "OpenRouter",
  groq: "Groq",
  mistral: "Mistral",
  xai: "xAI",
  together: "Together",
  fireworks: "Fireworks",
  customOpenAi: "Custom OpenAI",
};

const FALLBACK_PROVIDER_MODELS: Partial<Record<TranslationProviderKind, string>> =
  {
    deepSeek: "deepseek-chat",
    openAi: "gpt-4.1-mini",
    anthropic: "claude-sonnet-4-5",
    gemini: "gemini-2.5-flash",
    openRouter: "google/gemini-2.5-flash",
    groq: "llama-3.3-70b-versatile",
    mistral: "mistral-medium-latest",
    xai: "grok-3-mini",
    together: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    fireworks: "accounts/fireworks/models/deepseek-v3",
    customOpenAi: "gpt-4o-mini",
  };

const KEY_PREFIX_RULES: Partial<Record<TranslationProviderKind, string>> = {
  deepSeek: "sk-",
  anthropic: "sk-ant-",
  groq: "gsk_",
  xai: "xai-",
  fireworks: "fw_",
  together: "tgp_v1_",
  gemini: "AIza",
};

const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  "playback",
  "navigation",
  "editing",
  "workflow",
];

function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /mac/i.test(navigator.platform || navigator.userAgent || "");
}

function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  if (amount < 1) return `$${amount.toFixed(3)}`;
  return `$${amount.toFixed(2)}`;
}

function formatTokenCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(Math.round(count));
}

function formatSyncTimestamp(iso: string | null | undefined, lang: "en" | "sr"): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return date.toLocaleString(lang === "sr" ? "sr-Latn-RS" : "en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

interface NumericFieldInputProps {
  id: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  isFloat?: boolean;
  onCommit: (nextValue: number) => void;
}

function NumericFieldInput({
  id,
  value,
  min,
  max,
  step = 1,
  isFloat = false,
  onCommit,
}: NumericFieldInputProps) {
  const [draft, setDraft] = useState(String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(String(value));
    }
  }, [value, focused]);

  const parseDraft = (raw: string): number | null => {
    const num = isFloat ? Number.parseFloat(raw) : Number.parseInt(raw, 10);
    return Number.isFinite(num) ? num : null;
  };

  const commitClamped = () => {
    setFocused(false);
    const parsed = parseDraft(draft);
    if (parsed === null) {
      setDraft(String(value));
      return;
    }
    const clamped = Math.max(min, Math.min(max, parsed));
    const normalized = isFloat ? Number(clamped.toFixed(1)) : Math.round(clamped);
    setDraft(String(normalized));
    if (normalized !== value) {
      onCommit(normalized);
    }
  };

  return (
    <input
      id={id}
      className="s-input mono-inp"
      type="number"
      min={min}
      max={max}
      step={step}
      value={draft}
      onFocus={() => setFocused(true)}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        const parsed = parseDraft(raw);
        if (parsed !== null && parsed >= min && parsed <= max) {
          const normalized = isFloat
            ? Number(parsed.toFixed(1))
            : Math.round(parsed);
          if (normalized !== value) {
            onCommit(normalized);
          }
        }
      }}
      onBlur={commitClamped}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          setDraft(String(value));
          setFocused(false);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

function getViewportSize() {
  if (typeof window === "undefined") {
    return { width: 1280, height: 800 };
  }
  return { width: window.innerWidth, height: window.innerHeight };
}

function dispatchWorkspaceLayoutChange(layout: WorkspaceLayoutState) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("easysrt:workspace-layout-change", { detail: layout }),
  );
}

const FLAT_CARD_STYLE: React.CSSProperties = {
  border: "1px solid rgba(255, 255, 255, 0.08)",
  borderRadius: "8px",
  background: "rgba(255, 255, 255, 0.02)",
  padding: "10px",
  display: "flex",
  flexDirection: "column",
  gap: "8px",
};

export function SettingsPanel() {
  const config = useAppStore((s) => s.config);
  const setupStatus = useAppStore((s) => s.setupStatus);
  const catalog = useAppStore((s) => s.catalog);
  const apiKeyStatus = useAppStore((s) => s.apiKeyStatus);
  const hasConfiguredCloudKey = useAppStore((s) => s.hasConfiguredCloudKey);
  const providerDescriptors = useAppStore((s) => s.providerDescriptors);
  const providerModelsCache = useAppStore((s) => s.providerModelsCache);
  const fetchingModelsProvider = useAppStore((s) => s.fetchingModelsProvider);
  const testingConnectionProvider = useAppStore(
    (s) => s.testingConnectionProvider,
  );
  const lastConnectionTest = useAppStore((s) => s.lastConnectionTest);
  const usageLedger = useAppStore((s) => s.usageLedger);
  const globalGlossaryStatus = useAppStore((s) => s.globalGlossaryStatus);
  const syncingGlobalGlossaries = useAppStore((s) => s.syncingGlobalGlossaries);
  const checkpoints = useAppStore((s) => s.checkpoints);
  const jobOptions = useAppStore((s) => s.jobOptions);
  const activeJobId = useAppStore((s) => s.activeJobId);
  const activeProject = useAppStore((s) => s.activeProject);
  const probeResults = useAppStore((s) => s.probeResults);
  const isRunningBatch = useAppStore((s) => s.isRunningBatch);

  const setJobOptions = useAppStore((s) => s.setJobOptions);
  const saveGlossaryProfile = useAppStore((s) => s.saveGlossaryProfile);
  const applyGlossaryProfile = useAppStore((s) => s.applyGlossaryProfile);
  const deleteGlossaryProfile = useAppStore((s) => s.deleteGlossaryProfile);
  const switchTranslationStyle = useAppStore((s) => s.switchTranslationStyle);
  const setEffectiveProvider = useAppStore((s) => s.setEffectiveProvider);
  const setSegmentPreset = useAppStore((s) => s.setSegmentPreset);
  const updateSegmentRules = useAppStore((s) => s.updateSegmentRules);
  const applyResegmentToActiveProject = useAppStore(
    (s) => s.applyResegmentToActiveProject,
  );
  const convertActiveProjectScript = useAppStore(
    (s) => s.convertActiveProjectScript,
  );
  const condenseActiveProjectCps = useAppStore(
    (s) => s.condenseActiveProjectCps,
  );
  const updateConfig = useAppStore((s) => s.updateConfig);
  const setUiLanguage = useAppStore((s) => s.setUiLanguage);
  const setSetupOpen = useAppStore((s) => s.setSetupOpen);
  const setUpdaterOpen = useAppStore((s) => s.setUpdaterOpen);
  const setBugReportOpen = useAppStore((s) => s.setBugReportOpen);
  const appVersion = useAppStore((s) => s.appVersion);
  const availableUpdateVersion = useAppStore(
    (s) => s.availableUpdateVersion,
  );
  const runImportCustomModel = useAppStore((s) => s.runImportCustomModel);
  const runSetApiKey = useAppStore((s) => s.runSetApiKey);
  const runClearApiKey = useAppStore((s) => s.runClearApiKey);
  const refreshProviderModels = useAppStore((s) => s.refreshProviderModels);
  const runTestProviderConnection = useAppStore(
    (s) => s.runTestProviderConnection,
  );
  const runResetUsageLedger = useAppStore((s) => s.runResetUsageLedger);
  const runSyncGlobalGlossaries = useAppStore((s) => s.runSyncGlobalGlossaries);
  const runExportSubtitles = useAppStore((s) => s.runExportSubtitles);
  const loadCheckpointIntoEditor = useAppStore(
    (s) => s.loadCheckpointIntoEditor,
  );
  const removeCheckpoint = useAppStore((s) => s.removeCheckpoint);

  const [activeTab, setActiveTab] = useState<SettingsTabId>("obrada");
  const [glossaryInput, setGlossaryInput] = useState("");
  const [glossaryExpanded, setGlossaryExpanded] = useState(false);
  const [profileNameInput, setProfileNameInput] = useState("");
  const [segFlash, setSegFlash] = useState(false);
  const [modelsDirDraft, setModelsDirDraft] = useState(
    config.modelsDirOverride ?? "",
  );
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [modelDraft, setModelDraft] = useState("");
  const [customBaseUrlDraft, setCustomBaseUrlDraft] = useState(
    config.translation.customBaseUrl,
  );
  const [exportDirDraft, setExportDirDraft] = useState(
    config.export.outputDir ?? "",
  );
  const [selectedCheckpointId, setSelectedCheckpointId] = useState<string>(
    checkpoints[0]?.jobId ?? "",
  );
  const [showPayloadInspector, setShowPayloadInspector] = useState(false);
  const [samplePayloads, setSamplePayloads] =
    useState<TelemetrySamplePayloads | null>(null);
  const [loadingPayloads, setLoadingPayloads] = useState(false);
  const [sampleTab, setSampleTab] = useState<"crash" | "metrics" | "training">(
    "metrics",
  );
  const [confirmResetUsage, setConfirmResetUsage] = useState(false);
  const [customInputRateDraft, setCustomInputRateDraft] = useState("");
  const [customCachedRateDraft, setCustomCachedRateDraft] = useState("");
  const [customOutputRateDraft, setCustomOutputRateDraft] = useState("");

  // Shortcuts tab state
  const [shortcutSearch, setShortcutSearch] = useState("");
  const [recordingActionId, setRecordingActionId] =
    useState<ShortcutActionId | null>(null);
  const [shortcutError, setShortcutError] = useState<string | null>(null);
  const [shortcutNotice, setShortcutNotice] = useState<string | null>(null);

  // Workspace layout preset state
  const [workspaceLayout, setWorkspaceLayout] = useState<WorkspaceLayoutState>(
    () => loadWorkspaceLayout(getViewportSize()),
  );

  const segFlashTimerRef = useRef<number | null>(null);
  const modelImportInputRef = useRef<HTMLInputElement | null>(null);
  const payloadPreRef = useRef<HTMLPreElement | null>(null);

  const lang = normalizeUiLanguage(config.uiLanguage);
  const t = getDictionary(lang);
  const isMac = useMemo(() => isMacPlatform(), []);

  const effectiveProvider: TranslationProviderKind =
    jobOptions.providerOverride ?? config.translation.provider;
  const isOnline = isCloudTranslationProvider(effectiveProvider);

  const configuredCloudProviders = useMemo(
    () =>
      CLOUD_PROVIDER_KINDS.filter((kind) =>
        hasConfiguredProviderKey(apiKeyStatus, kind),
      ),
    [apiKeyStatus],
  );

  const [lastOnlineProvider, setLastOnlineProvider] =
    useState<TranslationProviderKind>(
      isCloudTranslationProvider(effectiveProvider)
        ? effectiveProvider
        : "deepSeek",
    );

  useEffect(() => {
    if (isCloudTranslationProvider(effectiveProvider)) {
      setLastOnlineProvider(effectiveProvider);
    }
  }, [effectiveProvider]);

  const activeCloudProvider: TranslationProviderKind = isOnline
    ? effectiveProvider
    : lastOnlineProvider;

  const getProviderDescriptor = (id: TranslationProviderKind) =>
    providerDescriptors.find((d) => d.id === id) ?? null;

  const getProviderLabel = (id: TranslationProviderKind) =>
    getProviderDescriptor(id)?.displayName ?? FALLBACK_PROVIDER_NAMES[id] ?? id;

  const activeCloudDescriptor = getProviderDescriptor(activeCloudProvider);

  const resolveConfiguredModel = (
    provider: TranslationProviderKind,
  ): string => {
    const mapped = config.translation.providerModels?.[provider]?.trim();
    if (mapped) return mapped;
    if (provider === "deepSeek" && config.translation.deepseekModel.trim()) {
      return config.translation.deepseekModel.trim();
    }
    if (provider === "customOpenAi" && config.translation.customModel.trim()) {
      return config.translation.customModel.trim();
    }
    return (
      getProviderDescriptor(provider)?.defaultModel ??
      FALLBACK_PROVIDER_MODELS[provider] ??
      ""
    );
  };

  const activeCloudModel = resolveConfiguredModel(activeCloudProvider);

  useEffect(() => {
    setModelDraft(activeCloudModel);
    setCustomBaseUrlDraft(
      config.translation.customBaseUrl || "https://api.openai.com/v1",
    );
  }, [
    activeCloudProvider,
    activeCloudModel,
    config.translation.customBaseUrl,
  ]);

  const pricingKey = `${activeCloudProvider}:${activeCloudModel}`;
  const existingCustomRate =
    config.translation.customPricingPer1m?.[pricingKey] ?? null;

  useEffect(() => {
    if (existingCustomRate) {
      setCustomInputRateDraft(String(existingCustomRate.inputUsdPer1m));
      setCustomCachedRateDraft(
        existingCustomRate.cachedInputUsdPer1m !== undefined &&
          existingCustomRate.cachedInputUsdPer1m !== null
          ? String(existingCustomRate.cachedInputUsdPer1m)
          : "",
      );
      setCustomOutputRateDraft(String(existingCustomRate.outputUsdPer1m));
    } else {
      setCustomInputRateDraft("");
      setCustomCachedRateDraft("");
      setCustomOutputRateDraft("");
    }
  }, [pricingKey, existingCustomRate]);

  const mergedModelOptions = useMemo<ProviderModelOption[]>(() => {
    const curated = activeCloudDescriptor?.curatedModels ?? [];
    const cached = providerModelsCache[activeCloudProvider] ?? [];
    const seen = new Set<string>();
    const combined: ProviderModelOption[] = [];
    for (const opt of [...curated, ...cached]) {
      const id = opt.id.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      combined.push(opt);
    }
    return combined;
  }, [activeCloudDescriptor, providerModelsCache, activeCloudProvider]);

  const hasCurrentApiKey = hasConfiguredProviderKey(
    apiKeyStatus,
    activeCloudProvider,
  );

  const keyPrefixWarning = useMemo(() => {
    const trimmed = apiKeyInput.trim();
    const expected = KEY_PREFIX_RULES[activeCloudProvider];
    if (!trimmed || !expected || trimmed.startsWith(expected)) {
      return null;
    }
    return lang === "en"
      ? `${getProviderLabel(activeCloudProvider)} API keys normally start with ${expected} — verify you copied the secret key.`
      : `${getProviderLabel(activeCloudProvider)} API ključevi obično počinju sa ${expected} — proverite da ste kopirali pravi API ključ.`;
  }, [apiKeyInput, activeCloudProvider, lang, providerDescriptors]);

  const effectiveTranslationStyle: TranslationStyle =
    normalizeTranslationStyle(jobOptions.translationStyle);
  const splitOnSpeakerChange: boolean =
    jobOptions.segmentRules.splitOnSpeakerChange ??
    config.defaultSegmentRules.splitOnSpeakerChange ??
    true;
  const dialogueDashes: boolean = Boolean(
    jobOptions.segmentRules.dialogueDashes ??
      config.defaultSegmentRules.dialogueDashes ??
      true,
  );
  const glossaryProfiles = config.glossaryProfiles ?? [];
  const activeGlossaryProfile =
    glossaryProfiles.find(
      (p) => p.id === (config.activeGlossaryProfileId ?? null),
    ) ?? null;
  const isUpdatingActiveProfile = Boolean(
    activeGlossaryProfile &&
      profileNameInput.trim().toLowerCase() ===
        activeGlossaryProfile.name.trim().toLowerCase(),
  );

  useEffect(() => {
    setProfileNameInput(activeGlossaryProfile?.name ?? "");
  }, [activeGlossaryProfile?.id, activeGlossaryProfile?.name]);

  const activeProbe =
    (activeJobId ? probeResults[activeJobId] : null) ??
    (activeProject?.jobId ? probeResults[activeProject.jobId] : null) ??
    null;
  const detectedLanguage =
    activeProbe?.detectedLanguage ?? activeProject?.detectedLanguage ?? null;
  const showSameLangPolishAlert = isSameLanguagePolish(
    detectedLanguage,
    jobOptions.targetLanguage,
  );
  const matchedPack = activeProject?.matchedGlobalGlossaryPack ?? null;

  const probeSuggestedAddressLabel =
    (jobOptions.addressForm ?? "auto") === "auto" &&
    (activeProbe?.suggestedAddress === "politeVi" ||
      activeProbe?.suggestedAddress === "informalTi")
      ? activeProbe.suggestedAddress === "politeVi"
        ? "Vi"
        : "ti"
      : null;
  const multiClipExportMode: MultiClipExportMode =
    config.export.multiClipMode ?? "unified";

  const hasConsent =
    (config.privacyConsentVersion ?? 0) >= CURRENT_PRIVACY_CONSENT_VERSION;
  const effectiveCrash = isEffectiveCrashReportingEnabled(config);
  const effectiveMetrics =
    hasConsent && Boolean(config.shareAnonymousUsageMetrics);
  const effectiveTraining =
    hasConsent && Boolean(config.shareAnonymizedTranslationEdits);
  const needsUpgradeConfirmation = Boolean(
    config.hasCompletedSetup && !hasConsent,
  );

  const handleTogglePayloadInspector = () => {
    const nextOpen = !showPayloadInspector;
    setShowPayloadInspector(nextOpen);
    if (nextOpen && !samplePayloads && !loadingPayloads) {
      setLoadingPayloads(true);
      void getTelemetrySamplePayloads()
        .then((res) => setSamplePayloads(res))
        .catch(() => {})
        .finally(() => setLoadingPayloads(false));
    }
  };

  useEffect(() => {
    if (!showPayloadInspector || loadingPayloads) {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      payloadPreRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    });
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [showPayloadInspector, loadingPayloads]);

  useEffect(() => {
    setModelsDirDraft(config.modelsDirOverride ?? "");
  }, [config.modelsDirOverride]);

  useEffect(() => {
    setExportDirDraft(config.export.outputDir ?? "");
  }, [config.export.outputDir]);

  useEffect(() => {
    if (
      checkpoints.length > 0 &&
      !checkpoints.some((c) => c.jobId === selectedCheckpointId)
    ) {
      setSelectedCheckpointId(checkpoints[0].jobId);
    }
  }, [checkpoints, selectedCheckpointId]);

  useEffect(() => {
    return () => {
      if (segFlashTimerRef.current !== null) {
        window.clearTimeout(segFlashTimerRef.current);
      }
    };
  }, []);

  // Listen to layout changes emitted by splitters or double-click resets
  useEffect(() => {
    const onLayoutChange = (e: Event) => {
      const detail = (e as CustomEvent<WorkspaceLayoutState>).detail;
      if (detail && typeof detail === "object") {
        setWorkspaceLayout(detail);
      } else {
        setWorkspaceLayout(loadWorkspaceLayout(getViewportSize()));
      }
    };
    window.addEventListener("easysrt:workspace-layout-change", onLayoutChange);
    return () => {
      window.removeEventListener(
        "easysrt:workspace-layout-change",
        onLayoutChange,
      );
    };
  }, []);

  // Shortcut recording listener (physical KeyboardEvent.code, Serbian Cyrillic resilient)
  const shortcutOverrides = config.shortcuts ?? {};
  const effectiveShortcuts = useMemo(
    () => resolveEffectiveShortcuts(shortcutOverrides),
    [shortcutOverrides],
  );
  const shortcutOverrideCount = Object.keys(shortcutOverrides).length;

  useEffect(() => {
    if (!recordingActionId) return;
    const def = STUDIO_SHORTCUT_DEFINITIONS.find(
      (item) => item.id === recordingActionId,
    );
    if (!def) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.code === "Escape" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        setRecordingActionId(null);
        setShortcutError(null);
        return;
      }

      const recorded = recordShortcutFromEvent(e);
      if (!recorded) return;

      const validation = validateShortcutCombo(recorded, {
        disallowBareTypingKeys: def.allowInTextInput,
      });

      if (!validation.valid) {
        const displayCombo = formatShortcutForDisplay(recorded, isMac) || recorded;
        if (validation.reason === "reserved") {
          setShortcutError(
            t.shortcuts.errorReserved.replace("{combo}", displayCombo),
          );
        } else if (validation.reason === "bare_key_unsafe") {
          setShortcutError(t.shortcuts.errorBareUnsafe);
        } else {
          setShortcutError(displayCombo);
        }
        return;
      }

      const result = assignShortcutWithConflictResolution(
        shortcutOverrides,
        recordingActionId,
        validation.normalized,
      );
      void updateConfig({ shortcuts: result.updated });
      setRecordingActionId(null);
      setShortcutError(null);

      if (result.reassignedActionIds.length > 0) {
        const labels = result.reassignedActionIds
          .map((id) => t.shortcuts.actions[id])
          .join(", ");
        setShortcutNotice(
          t.shortcuts.reassignedNotice
            .replace(
              "{combo}",
              formatShortcutForDisplay(validation.normalized, isMac),
            )
            .replace("{actions}", labels),
        );
      } else {
        setShortcutNotice(null);
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [recordingActionId, shortcutOverrides, isMac, t.shortcuts, updateConfig]);

  const warningCount = useMemo(() => {
    if (!activeProject) return 0;
    const maxCps = jobOptions.segmentRules.maxCps;
    const maxChars = jobOptions.segmentRules.maxCharsPerLine;
    return activeProject.cues.filter(
      (cue) =>
        cue.cps > maxCps ||
        cue.warnings.length > 0 ||
        (cue.translatedText || cue.sourceText)
          .split("\n")
          .some((line) => [...line].length > maxChars),
    ).length;
  }, [
    activeProject,
    jobOptions.segmentRules.maxCps,
    jobOptions.segmentRules.maxCharsPerLine,
  ]);

  const catalogWhisperModels = useMemo(
    () => (catalog?.items ?? []).filter((i) => i.kind === "whisperModel"),
    [catalog],
  );
  const catalogLlmModels = useMemo(
    () => (catalog?.items ?? []).filter((i) => i.kind === "llmModel"),
    [catalog],
  );
  const installedComponentIds = useMemo(
    () =>
      new Set(
        (setupStatus?.components ?? [])
          .filter((c) => c.installed)
          .map((c) => c.id),
      ),
    [setupStatus],
  );
  const customWhisperModels = useMemo(
    () => config.customModels.filter((m) => m.kind === "whisperModel"),
    [config.customModels],
  );
  const customLlmModels = useMemo(
    () => config.customModels.filter((m) => m.kind === "llmModel"),
    [config.customModels],
  );

  const glossaryEntries = Object.entries(jobOptions.glossary);

  const parseGlossaryInputEntries = (raw: string): Array<[string, string]> => {
    const entries: Array<[string, string]> = [];
    for (const chunk of raw.split(/[\r\n,;]+/)) {
      const trimmed = chunk.trim();
      if (!trimmed) continue;
      const sepMatch = trimmed.match(/\s*(?:=>|->|=)\s*/);
      if (sepMatch && sepMatch.index !== undefined) {
        const key = trimmed.slice(0, sepMatch.index).trim();
        if (!key) continue;
        const val =
          trimmed.slice(sepMatch.index + sepMatch[0].length).trim() || key;
        entries.push([key, val]);
      } else {
        entries.push([trimmed, trimmed]);
      }
    }
    return entries;
  };

  const handleAddGlossaryTerm = () => {
    const parsed = parseGlossaryInputEntries(glossaryInput);
    if (parsed.length === 0) return;
    const next = { ...jobOptions.glossary };
    for (const [key, val] of parsed) {
      next[key] = val;
    }
    setJobOptions({ glossary: next });
    setGlossaryInput("");
  };

  const handleRemoveGlossaryTerm = (key: string) => {
    const next = { ...jobOptions.glossary };
    delete next[key];
    setJobOptions({ glossary: next });
  };

  const handleImportStarterPack = (packId: string) => {
    if (!packId) return;
    const pack = getGlossaryStarterPack(packId);
    if (!pack) return;
    const merged = mergeGlossaryPackTerms(jobOptions.glossary, pack);
    setJobOptions({ glossary: merged });
  };

  const handlePresetClick = (preset: SegmentPreset) => {
    setSegmentPreset(preset);
  };

  const handleApplySeg = async () => {
    await applyResegmentToActiveProject();
    setSegFlash(true);
    if (segFlashTimerRef.current !== null) {
      window.clearTimeout(segFlashTimerRef.current);
    }
    segFlashTimerRef.current = window.setTimeout(() => {
      setSegFlash(false);
    }, 2200);
  };

  const handleBrowseModelsDir = async () => {
    if (isTauriRuntime()) {
      try {
        const dir = await openDialogPreservingMaximize({
          directory: true,
          multiple: false,
        });
        if (typeof dir === "string" && dir) {
          setModelsDirDraft(dir);
          await updateConfig({ modelsDirOverride: dir });
        }
        return;
      } catch {
        // Ignore dialog cancel
      }
    }
  };

  const handleImportModelClick = async () => {
    if (isTauriRuntime()) {
      try {
        const selected = await openDialogPreservingMaximize({
          multiple: false,
          filters: [
            {
              name: "AI Models (.bin, .gguf)",
              extensions: ["bin", "gguf"],
            },
          ],
        });
        if (typeof selected === "string" && selected) {
          const kind: CatalogItemKind = selected.toLowerCase().endsWith(".bin")
            ? "whisperModel"
            : "llmModel";
          await runImportCustomModel(selected, kind, null);
        }
        return;
      } catch {
        // Fallback below
      }
    }
    modelImportInputRef.current?.click();
  };

  const handleBrowserModelImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const path = (file as File & { path?: string }).path || file.name;
    const kind: CatalogItemKind = path.toLowerCase().endsWith(".bin")
      ? "whisperModel"
      : "llmModel";
    void runImportCustomModel(path, kind, file.name);
    e.target.value = "";
  };

  const handleSaveApiKey = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) return;
    await runSetApiKey(activeCloudProvider, trimmed);
    setApiKeyInput("");
  };

  const commitProviderModel = (nextModelRaw: string) => {
    const trimmed = nextModelRaw.trim();
    if (!trimmed) {
      setModelDraft(activeCloudModel);
      return;
    }
    const nextProviderModels = {
      ...(config.translation.providerModels ?? {}),
      [activeCloudProvider]: trimmed,
    };
    const nextTranslation = {
      ...config.translation,
      providerModels: nextProviderModels,
      ...(activeCloudProvider === "deepSeek" ? { deepseekModel: trimmed } : {}),
      ...(activeCloudProvider === "customOpenAi"
        ? { customModel: trimmed }
        : {}),
    };
    void updateConfig({ translation: nextTranslation });
  };

  const commitCustomBaseUrl = () => {
    const trimmed = customBaseUrlDraft.trim();
    if (trimmed && trimmed !== config.translation.customBaseUrl) {
      void updateConfig({
        translation: {
          ...config.translation,
          customBaseUrl: trimmed,
        },
      });
    }
  };

  const handleSaveCustomRate = () => {
    const inRate = Number.parseFloat(customInputRateDraft);
    const outRate = Number.parseFloat(customOutputRateDraft);
    if (
      !Number.isFinite(inRate) ||
      inRate < 0 ||
      !Number.isFinite(outRate) ||
      outRate < 0
    ) {
      return;
    }
    const cachedRaw = customCachedRateDraft.trim();
    const cachedRate = cachedRaw ? Number.parseFloat(cachedRaw) : null;
    const nextRate: ModelPricingRate = {
      inputUsdPer1m: inRate,
      outputUsdPer1m: outRate,
      ...(cachedRate !== null && Number.isFinite(cachedRate) && cachedRate >= 0
        ? { cachedInputUsdPer1m: cachedRate }
        : {}),
    };
    void updateConfig({
      translation: {
        ...config.translation,
        customPricingPer1m: {
          ...(config.translation.customPricingPer1m ?? {}),
          [pricingKey]: nextRate,
        },
      },
    });
  };

  const handleClearCustomRate = () => {
    const nextMap = { ...(config.translation.customPricingPer1m ?? {}) };
    delete nextMap[pricingKey];
    void updateConfig({
      translation: {
        ...config.translation,
        customPricingPer1m: nextMap,
      },
    });
  };

  const handleToggleHeaderMode = (mode: "local" | "api") => {
    if (isRunningBatch) return;
    if (mode === "local") {
      void setEffectiveProvider("localLlama");
      return;
    }
    if (!hasConfiguredCloudKey) return;
    const target: TranslationProviderKind = hasConfiguredProviderKey(
      apiKeyStatus,
      lastOnlineProvider,
    )
      ? lastOnlineProvider
      : configuredCloudProviders[0] ?? "deepSeek";
    setLastOnlineProvider(target);
    void setEffectiveProvider(target);
  };

  const handleApplyLayoutPreset = (presetId: WorkspaceLayoutPresetId) => {
    const next = applyWorkspaceLayoutPreset(presetId, getViewportSize());
    setWorkspaceLayout(next);
    dispatchWorkspaceLayoutChange(next);
  };

  const handleResetLayout = () => {
    const next = resetWorkspaceLayout(getViewportSize());
    setWorkspaceLayout(next);
    dispatchWorkspaceLayoutChange(next);
  };

  const handleClearSingleShortcut = (actionId: ShortcutActionId) => {
    const result = assignShortcutWithConflictResolution(
      shortcutOverrides,
      actionId,
      UNBOUND_SHORTCUT,
    );
    void updateConfig({ shortcuts: result.updated });
    if (recordingActionId === actionId) {
      setRecordingActionId(null);
      setShortcutError(null);
    }
    setShortcutNotice(null);
  };

  const handleResetSingleShortcut = (actionId: ShortcutActionId) => {
    const def = STUDIO_SHORTCUT_DEFINITIONS.find((d) => d.id === actionId);
    if (!def) return;
    const result = assignShortcutWithConflictResolution(
      shortcutOverrides,
      actionId,
      def.defaultCombo,
    );
    void updateConfig({ shortcuts: result.updated });
    if (recordingActionId === actionId) {
      setRecordingActionId(null);
      setShortcutError(null);
    }
    setShortcutNotice(
      result.reassignedActionIds.length > 0
        ? t.shortcuts.reassignedNotice
            .replace("{combo}", formatShortcutForDisplay(def.defaultCombo, isMac))
            .replace(
              "{actions}",
              result.reassignedActionIds
                .map((id) => t.shortcuts.actions[id])
                .join(", "),
            )
        : null,
    );
  };

  const handleResetAllShortcuts = () => {
    void updateConfig({ shortcuts: {} });
    setRecordingActionId(null);
    setShortcutError(null);
    setShortcutNotice(null);
  };

  const toggleExportFormat = (fmt: ExportFormat) => {
    const current = config.export.formats;
    const exists = current.includes(fmt);
    if (exists && current.length <= 1) return;
    const nextFormats = exists
      ? current.filter((f) => f !== fmt)
      : [...current, fmt];
    void updateConfig({
      export: {
        ...config.export,
        formats: nextFormats,
      },
    });
  };

  const handleBrowseExportDir = async () => {
    if (isTauriRuntime()) {
      try {
        const dir = await openDialogPreservingMaximize({
          directory: true,
          multiple: false,
        });
        if (typeof dir === "string" && dir) {
          setExportDirDraft(dir);
          await updateConfig({
            export: {
              ...config.export,
              saveBesideAudio: false,
              outputDir: dir,
            },
          });
        }
      } catch {
        // Ignore dialog cancel
      }
    }
  };

  const gpuBannerLabel =
    setupStatus?.gpu.hasNvidia && setupStatus.gpu.gpuName
      ? `${setupStatus.gpu.gpuName} • ${setupStatus.gpu.vramMb} MB VRAM`
      : t.setup.noNvidiaGpu;

  const storageMode = (setupStatus?.storage.mode ?? "installed").toUpperCase();
  const storageDataDir = setupStatus?.storage.dataDir ?? "./data";

  const activeLayoutPreset = detectWorkspaceLayoutPreset(workspaceLayout);
  const connectionTestResult = lastConnectionTest[activeCloudProvider] ?? null;

  const tabs: Array<{ id: SettingsTabId; label: string; alertDot?: boolean }> = [
    { id: "obrada", label: t.settings.tabProcessing },
    { id: "titlovi", label: t.settings.tabSubtitles },
    { id: "modeli", label: lang === "en" ? "Models" : "Modeli" },
    { id: "izvoz", label: t.settings.tabExport },
    { id: "precice", label: t.settings.tabShortcuts },
    { id: "opste", label: lang === "en" ? "General" : "Opšte" },
    {
      id: "privatnost",
      label: t.settings.tabPrivacy,
      alertDot: needsUpgradeConfirmation,
    },
  ];

  const normalizedShortcutQuery = shortcutSearch.trim().toLowerCase();
  const filteredShortcutGroups = useMemo(() => {
    return SHORTCUT_GROUPS.map((group) => {
      const items = STUDIO_SHORTCUT_DEFINITIONS.filter((def) => {
        if (def.group !== group) return false;
        if (!normalizedShortcutQuery) return true;
        const actionLabel = t.shortcuts.actions[def.id].toLowerCase();
        const groupLabel = t.shortcuts.groups[group].toLowerCase();
        const displayCombo = formatShortcutForDisplay(
          effectiveShortcuts[def.id],
          isMac,
        ).toLowerCase();
        return (
          actionLabel.includes(normalizedShortcutQuery) ||
          groupLabel.includes(normalizedShortcutQuery) ||
          displayCombo.includes(normalizedShortcutQuery)
        );
      });
      return { group, items };
    }).filter((entry) => entry.items.length > 0);
  }, [normalizedShortcutQuery, t.shortcuts, effectiveShortcuts, isMac]);

  const usageTotalEntries =
    (usageLedger?.entryCount ?? 0) + (usageLedger?.archivedEntryCount ?? 0);

  return (
    <section
      id="settings-panel"
      aria-label={lang === "en" ? "Settings" : "Podešavanja"}
    >
      <header className="settings-head">
        <div
          className="settings-tabs"
          role="tablist"
          aria-label={
            lang === "en" ? "Settings categories" : "Kategorije podešavanja"
          }
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                className={`s-tab${active ? " active" : ""}`}
                type="button"
                role="tab"
                aria-selected={active}
                data-tab={tab.id}
                onClick={() => setActiveTab(tab.id)}
              >
                <span>{tab.label}</span>
                {tab.alertDot && (
                  <span className="s-tab-dot" aria-hidden="true" />
                )}
              </button>
            );
          })}
        </div>

        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            flexShrink: 0,
          }}
        >
          {/* UI-3: Lokalno | API Segmented Toggle */}
          <div
            id="settings-mode-toggle"
            className="s-seg"
            role="group"
            aria-label={lang === "en" ? "Engine mode" : "Režim obrade"}
            style={{ width: "auto", minWidth: "118px", height: "26px" }}
          >
            <button
              type="button"
              id="settings-mode-local-btn"
              className={`s-seg-btn${!isOnline ? " active-accent" : ""}`}
              style={{ padding: "0 8px", fontSize: "11px" }}
              disabled={isRunningBatch}
              aria-pressed={!isOnline}
              onClick={() => handleToggleHeaderMode("local")}
            >
              {t.settings.modeLocal}
            </button>
            <button
              type="button"
              id="settings-mode-api-btn"
              className={`s-seg-btn${isOnline ? " active-info" : ""}`}
              style={{
                padding: "0 8px",
                fontSize: "11px",
                opacity: !hasConfiguredCloudKey || isRunningBatch ? 0.5 : 1,
                cursor:
                  !hasConfiguredCloudKey || isRunningBatch
                    ? "not-allowed"
                    : "pointer",
              }}
              disabled={!hasConfiguredCloudKey || isRunningBatch}
              aria-pressed={isOnline}
              title={
                !hasConfiguredCloudKey
                  ? t.settings.apiModeRequiresKey
                  : `${getProviderLabel(effectiveProvider)} (${activeCloudModel})`
              }
              onClick={() => handleToggleHeaderMode("api")}
            >
              {t.settings.modeApi}
            </button>
          </div>

          {/* UI-5: Provider Quick-Picker when API active and 2+ keys configured */}
          {isOnline && configuredCloudProviders.length >= 2 && (
            <select
              id="settings-provider-quick-picker"
              className="s-select"
              aria-label={t.settings.providerQuickPickerLabel}
              disabled={isRunningBatch}
              value={effectiveProvider}
              style={{
                height: "26px",
                width: "auto",
                maxWidth: "130px",
                padding: "0 6px",
                fontSize: "11px",
              }}
              onChange={(e) => {
                const next = e.target.value as TranslationProviderKind;
                setLastOnlineProvider(next);
                void setEffectiveProvider(next);
              }}
            >
              {configuredCloudProviders.map((prov) => (
                <option key={prov} value={prov}>
                  {getProviderLabel(prov)}
                </option>
              ))}
            </select>
          )}
        </div>
      </header>

      <div className="settings-body">
        {/* TAB 1: OBRADA */}
        {activeTab === "obrada" && (
          <div id="pane-obrada" className="s-pane">
            <div className="s-grid-2">
              <div className="s-field">
                <label className="s-label" htmlFor="s-source-lang">
                  {t.workspace.sourceLanguage}
                </label>
                <select
                  id="s-source-lang"
                  className="s-select"
                  value={jobOptions.sourceLanguage}
                  onChange={(e) =>
                    setJobOptions({ sourceLanguage: e.target.value })
                  }
                >
                  <option value="auto">{t.languages.auto}</option>
                  <option value="en">{t.languages.en}</option>
                  <option value="sr">{t.languages.sr}</option>
                  <option value="de">{t.languages.de}</option>
                  <option value="es">{t.languages.es}</option>
                  <option value="fr">{t.languages.fr}</option>
                  <option value="ru">{t.languages.ru}</option>
                  <option value="it">{t.languages.it}</option>
                  <option value="el">{t.languages.el}</option>
                </select>
              </div>

              <div className="s-field">
                <label className="s-label" htmlFor="s-target-lang">
                  {t.workspace.targetLanguage}
                </label>
                <select
                  id="s-target-lang"
                  className="s-select"
                  value={jobOptions.targetLanguage}
                  onChange={(e) =>
                    setJobOptions({ targetLanguage: e.target.value })
                  }
                >
                  <option value="sr">{t.languages.sr}</option>
                  <option value="en">{t.languages.en}</option>
                  <option value="none">{t.languages.none}</option>
                </select>
              </div>
            </div>

            {/* BUG-2: SR -> SR Polish guard chip + 1-click Prevedi na EN */}
            {showSameLangPolishAlert && (
              <div
                id="s-same-lang-alert"
                role="status"
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  padding: "7px 10px",
                  borderRadius: "6px",
                  border: "1px solid rgba(245, 158, 11, 0.35)",
                  background: "rgba(245, 158, 11, 0.08)",
                  fontSize: "11px",
                  color: "#fde68a",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
                  <span
                    style={{
                      fontWeight: 700,
                      padding: "1px 6px",
                      borderRadius: "4px",
                      background: "rgba(245, 158, 11, 0.2)",
                      border: "1px solid rgba(245, 158, 11, 0.35)",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {t.workspace.sameLangPolishBadge
                      .replace("{src}", (detectedLanguage ?? "sr").toUpperCase())
                      .replace("{dst}", jobOptions.targetLanguage.toUpperCase())}
                  </span>
                  <span style={{ color: "rgba(254, 243, 199, 0.85)" }}>
                    {t.workspace.sameLangPolishHint}
                  </span>
                </div>
                <button
                  type="button"
                  id="s-btn-switch-to-en"
                  className="s-mini-btn compact amber"
                  onClick={() => setJobOptions({ targetLanguage: "en" })}
                >
                  {t.workspace.switchToEnBtn}
                </button>
              </div>
            )}

            <div className="s-grid-2">
              <div className="s-field">
                <span className="s-label">
                  {lang === "en" ? "Serbian Script" : "Srpsko pismo"}
                </span>
                <div
                  className="s-seg"
                  role="group"
                  aria-label={t.workspace.serbianScript}
                >
                  <button
                    type="button"
                    className={`s-seg-btn js-script-btn${
                      jobOptions.script === "latin" ? " active-accent" : ""
                    }`}
                    data-script="latin"
                    onClick={() => void convertActiveProjectScript("latin")}
                  >
                    {t.workspace.scriptLatin}
                  </button>
                  <button
                    type="button"
                    className={`s-seg-btn js-script-btn${
                      jobOptions.script === "cyrillic" ? " active-accent" : ""
                    }`}
                    data-script="cyrillic"
                    onClick={() => void convertActiveProjectScript("cyrillic")}
                  >
                    {t.workspace.scriptCyrillic}
                  </button>
                </div>
              </div>

              <div className="s-field">
                <span className="s-label">{t.workspace.translationStyle}</span>
                <div
                  className="s-seg"
                  role="group"
                  aria-label={t.workspace.translationStyle}
                >
                  <button
                    type="button"
                    className={`s-seg-btn js-translation-style-btn${
                      effectiveTranslationStyle === "natural"
                        ? " active-accent"
                        : ""
                    }`}
                    data-translation-style="natural"
                    aria-pressed={effectiveTranslationStyle === "natural"}
                    title={t.workspace.translationStyleNaturalHint}
                    onClick={() => switchTranslationStyle("natural")}
                  >
                    {t.workspace.translationStyleNatural}
                  </button>
                  <button
                    type="button"
                    className={`s-seg-btn js-translation-style-btn${
                      effectiveTranslationStyle === "formal"
                        ? " active-accent"
                        : ""
                    }`}
                    data-translation-style="formal"
                    aria-pressed={effectiveTranslationStyle === "formal"}
                    title={t.workspace.translationStyleFormalHint}
                    onClick={() => switchTranslationStyle("formal")}
                  >
                    {t.workspace.translationStyleFormal}
                  </button>
                </div>
              </div>
            </div>

            <div className="s-field">
              <div className="s-label-row">
                <span className="s-label">{t.workspace.addressForm}</span>
                {probeSuggestedAddressLabel && (
                  <span
                    className="s-probe-hint"
                    title={
                      lang === "en"
                        ? "Auto-detected from active media probe"
                        : "Automatski predloženo iz analize medija"
                    }
                  >
                    Probe: {probeSuggestedAddressLabel}
                  </span>
                )}
              </div>
              <div
                className="s-seg three"
                role="group"
                aria-label={t.workspace.addressForm}
              >
                {(
                  [
                    [
                      "auto",
                      t.workspace.addressFormAuto,
                      t.workspace.addressFormAutoHint,
                    ],
                    [
                      "politeVi",
                      t.workspace.addressFormVi,
                      t.workspace.addressFormViHint,
                    ],
                    [
                      "informalTi",
                      t.workspace.addressFormTi,
                      t.workspace.addressFormTiHint,
                    ],
                  ] as ReadonlyArray<[AddressForm, string, string]>
                ).map(([value, label, hint]) => {
                  const active = (jobOptions.addressForm ?? "auto") === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      className={`s-seg-btn js-address-form-btn${
                        active ? " active-accent" : ""
                      }`}
                      data-address-form={value}
                      aria-pressed={active}
                      title={hint}
                      onClick={() => setJobOptions({ addressForm: value })}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="s-toggle-grid">
              <label
                className="s-toggle-card compact"
                title={t.workspace.polishSerbianHint}
              >
                <span className="s-toggle-meta">
                  <span className="s-toggle-title">
                    {lang === "en" ? "LLM Polish" : "LLM poliranje"}
                  </span>
                  <span className="s-toggle-hint">
                    {lang === "sr" ? "Ekavski" : "Ekavian"}
                  </span>
                </span>
                <input
                  id="s-polish-sr"
                  type="checkbox"
                  checked={jobOptions.polishSerbian}
                  onChange={(e) =>
                    setJobOptions({ polishSerbian: e.target.checked })
                  }
                  hidden
                />
                <span className="s-switch" aria-hidden="true" />
              </label>

              <label
                className="s-toggle-card compact"
                title={t.workspace.splitOnSpeakerChangeHint}
              >
                <span className="s-toggle-meta">
                  <span className="s-toggle-title">
                    {lang === "en" ? "Split on speaker" : "Podela po govorniku"}
                  </span>
                </span>
                <input
                  id="s-split-speaker"
                  type="checkbox"
                  checked={splitOnSpeakerChange}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    updateSegmentRules({ splitOnSpeakerChange: enabled });
                    void updateConfig({
                      defaultSegmentRules: {
                        ...config.defaultSegmentRules,
                        splitOnSpeakerChange: enabled,
                      },
                    });
                  }}
                  hidden
                />
                <span className="s-switch" aria-hidden="true" />
              </label>

              <label
                className="s-toggle-card compact"
                title={t.workspace.correctSourceAsrHint}
              >
                <span className="s-toggle-meta">
                  <span className="s-toggle-title">
                    {t.workspace.correctSourceAsr}
                  </span>
                </span>
                <input
                  id="s-correct-asr"
                  type="checkbox"
                  checked={Boolean(jobOptions.correctSourceAsr)}
                  onChange={(e) =>
                    setJobOptions({ correctSourceAsr: e.target.checked })
                  }
                  hidden
                />
                <span className="s-switch" aria-hidden="true" />
              </label>

              <label
                className="s-toggle-card compact"
                title={t.workspace.removeFillersHint}
              >
                <span className="s-toggle-meta">
                  <span className="s-toggle-title">
                    {lang === "en" ? "Remove fillers" : "Bez poštapalica"}
                  </span>
                </span>
                <input
                  id="s-remove-fillers"
                  type="checkbox"
                  checked={jobOptions.removeFillers !== false}
                  onChange={(e) =>
                    setJobOptions({ removeFillers: e.target.checked })
                  }
                  hidden
                />
                <span className="s-switch" aria-hidden="true" />
              </label>

              <label
                className="s-toggle-card compact span-2"
                title={t.workspace.dialogueDashesHint}
              >
                <span className="s-toggle-meta">
                  <span className="s-toggle-title">
                    {t.workspace.dialogueDashes}
                  </span>
                  <span className="s-toggle-hint">
                    {t.workspace.dialogueDashesHint}
                  </span>
                </span>
                <input
                  id="s-dialogue-dashes"
                  type="checkbox"
                  checked={dialogueDashes}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    updateSegmentRules({ dialogueDashes: enabled });
                    void updateConfig({
                      defaultSegmentRules: {
                        ...config.defaultSegmentRules,
                        dialogueDashes: enabled,
                      },
                    });
                  }}
                  hidden
                />
                <span className="s-switch" aria-hidden="true" />
              </label>
            </div>

            <div className="s-glossary-box">
              <div className="s-glossary-top">
                <button
                  type="button"
                  id="s-glossary-toggle"
                  className="s-glossary-header-btn"
                  aria-expanded={glossaryExpanded}
                  onClick={() => setGlossaryExpanded((prev) => !prev)}
                >
                  <span className="s-glossary-chevron" aria-hidden="true">
                    {glossaryExpanded ? "▾" : "▸"}
                  </span>
                  <span className="s-label">
                    {t.workspace.glossarySharedTitle}
                  </span>
                  <span className="s-glossary-count">
                    {glossaryEntries.length === 1
                      ? t.workspace.glossaryOneTerm
                      : t.workspace.glossaryTermsCount.replace(
                          "{count}",
                          String(glossaryEntries.length),
                        )}
                  </span>
                </button>

                <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                  {matchedPack && (
                    <span
                      id="s-glossary-global-badge"
                      className="s-pill-green"
                      style={{ fontSize: "10px", padding: "1px 6px" }}
                      title={`v${matchedPack.packVersion}`}
                    >
                      {t.workspace.glossaryGlobalBadge
                        .replace(
                          "{name}",
                          lang === "sr"
                            ? matchedPack.packNameSr
                            : matchedPack.packNameEn,
                        )
                        .replace(
                          "{count}",
                          String(matchedPack.appliedTermCount),
                        )}
                    </span>
                  )}

                  {glossaryExpanded && glossaryEntries.length > 0 && (
                    <button
                      type="button"
                      className="s-mini-btn compact danger"
                      onClick={() => setJobOptions({ glossary: {} })}
                    >
                      {t.workspace.glossaryClear}
                    </button>
                  )}
                </div>
              </div>

              {glossaryExpanded && (
                <div className="s-glossary-drawer-body">
                  {/* Track B: Starter pack import + per-project global glossary toggle */}
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: "6px",
                    }}
                  >
                    <select
                      id="s-glossary-starter-select"
                      className="s-select"
                      aria-label={t.workspace.glossaryStarterPackPlaceholder}
                      title={t.workspace.glossaryStarterPackHint}
                      style={{ height: "26px", flex: "1 1 160px", minWidth: 0 }}
                      value=""
                      onChange={(e) => {
                        handleImportStarterPack(e.target.value);
                      }}
                    >
                      <option value="">
                        {t.workspace.glossaryStarterPackPlaceholder}
                      </option>
                      {GLOSSARY_STARTER_PACKS.map((pack) => (
                        <option key={pack.id} value={pack.id}>
                          {lang === "sr" ? pack.nameSr : pack.nameEn} (
                          {Object.keys(pack.terms).length})
                        </option>
                      ))}
                    </select>

                    <label
                      className="s-toggle-card compact"
                      style={{ flex: "1 1 180px", padding: "4px 8px" }}
                      title={t.workspace.glossaryGlobalToggleHint}
                    >
                      <span className="s-toggle-meta">
                        <span className="s-toggle-title" style={{ fontSize: "11px" }}>
                          {t.workspace.glossaryGlobalToggle}
                        </span>
                      </span>
                      <input
                        id="s-glossary-use-global"
                        type="checkbox"
                        checked={jobOptions.useGlobalDomainGlossary !== false}
                        onChange={(e) =>
                          setJobOptions({
                            useGlobalDomainGlossary: e.target.checked,
                          })
                        }
                        hidden
                      />
                      <span className="s-switch" aria-hidden="true" />
                    </label>
                  </div>

                  <div className="s-action-row" style={{ gap: "6px" }}>
                    <select
                      id="s-glossary-profile-select"
                      aria-label={t.workspace.glossaryProfileLabel}
                      className="s-select"
                      style={{ height: "26px", flex: "1 1 130px", minWidth: 0 }}
                      value={activeGlossaryProfile?.id ?? ""}
                      onChange={(e) => {
                        const nextId = e.target.value || null;
                        const selected =
                          glossaryProfiles.find((p) => p.id === nextId) ?? null;
                        setProfileNameInput(selected?.name ?? "");
                        void applyGlossaryProfile(nextId);
                      }}
                    >
                      <option value="">{t.workspace.glossaryProfileNone}</option>
                      {glossaryProfiles.map((profile) => (
                        <option key={profile.id} value={profile.id}>
                          {profile.name} ({Object.keys(profile.terms).length})
                        </option>
                      ))}
                    </select>
                    <input
                      id="s-glossary-profile-name"
                      aria-label={t.workspace.glossaryProfileNamePlaceholder}
                      className="s-input"
                      style={{ flex: "1 1 110px", minWidth: 0 }}
                      type="text"
                      value={profileNameInput}
                      onChange={(e) => setProfileNameInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && profileNameInput.trim()) {
                          e.preventDefault();
                          void saveGlossaryProfile(profileNameInput.trim());
                        }
                      }}
                      placeholder={t.workspace.glossaryProfileNamePlaceholder}
                    />
                    <button
                      id="s-glossary-profile-save"
                      type="button"
                      className="s-mini-btn compact accent"
                      disabled={!profileNameInput.trim()}
                      title={
                        isUpdatingActiveProfile
                          ? t.workspace.glossaryProfileUpdate
                          : t.workspace.glossaryProfileSave
                      }
                      onClick={() => {
                        const trimmed = profileNameInput.trim();
                        if (trimmed) {
                          void saveGlossaryProfile(trimmed);
                        }
                      }}
                    >
                      {isUpdatingActiveProfile
                        ? t.workspace.glossaryProfileUpdate
                        : t.workspace.glossaryProfileSave}
                    </button>
                    {activeGlossaryProfile && (
                      <button
                        id="s-glossary-profile-delete"
                        type="button"
                        className="s-mini-btn compact danger"
                        title={t.workspace.glossaryProfileDelete}
                        onClick={() => {
                          const deletingId = activeGlossaryProfile.id;
                          setProfileNameInput("");
                          void deleteGlossaryProfile(deletingId);
                        }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                  <div className="s-inline-add full">
                    <input
                      id="s-glossary-input"
                      className="s-input"
                      type="text"
                      value={glossaryInput}
                      onChange={(e) => setGlossaryInput(e.target.value)}
                      onPaste={(e) => {
                        const pasted = e.clipboardData.getData("text");
                        if (!/[\r\n]/.test(pasted)) return;
                        e.preventDefault();
                        const normalized = pasted
                          .split(/[\r\n]+/)
                          .map((line) => line.trim())
                          .filter(Boolean)
                          .join(", ");
                        if (!normalized) return;
                        const inputEl = e.currentTarget;
                        const start =
                          inputEl.selectionStart ?? glossaryInput.length;
                        const end =
                          inputEl.selectionEnd ?? glossaryInput.length;
                        setGlossaryInput(
                          glossaryInput.slice(0, start) +
                            normalized +
                            glossaryInput.slice(end),
                        );
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddGlossaryTerm();
                        }
                      }}
                      placeholder={t.workspace.glossaryInputPlaceholder}
                    />
                    <button
                      id="s-glossary-add"
                      className="s-mini-btn info compact"
                      type="button"
                      title={t.workspace.glossaryAddBtn}
                      onClick={handleAddGlossaryTerm}
                    >
                      +
                    </button>
                  </div>
                  <div id="s-glossary-chips" className="s-glossary-chips">
                    {glossaryEntries.map(([term, target]) => (
                      <span key={term} className="s-chip">
                        <span>
                          {term === target ? term : `${term} → ${target}`}
                        </span>
                        <button
                          type="button"
                          title={`Ukloni "${term}"`}
                          onClick={() => handleRemoveGlossaryTerm(term)}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: TITLOVI */}
        {activeTab === "titlovi" && (
          <div id="pane-titlovi" className="s-pane">
            <div className="s-field">
              <span className="s-label">
                {lang === "en" ? "Segmentation Preset" : "Profil segmentacije"}
              </span>
              <div
                className="s-seg three"
                role="group"
                aria-label={t.workspace.segmentPreset}
              >
                {(
                  [
                    ["standard", t.workspace.presetStandard],
                    ["reels", t.workspace.presetReels],
                    ["custom", lang === "en" ? "Custom" : "Prilagođeno"],
                  ] as const
                ).map(([presetKey, label]) => (
                  <button
                    key={presetKey}
                    type="button"
                    className={`s-seg-btn js-preset-btn${
                      jobOptions.segmentRules.preset === presetKey
                        ? " active-info"
                        : ""
                    }`}
                    data-preset={presetKey}
                    onClick={() => handlePresetClick(presetKey)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="s-grid-4">
              <div className="s-field">
                <label className="s-label" htmlFor="s-max-chars">
                  {lang === "en" ? "Max chars" : "Maks. znakova"}
                </label>
                <NumericFieldInput
                  id="s-max-chars"
                  min={10}
                  max={80}
                  value={jobOptions.segmentRules.maxCharsPerLine}
                  onCommit={(maxCharsPerLine) =>
                    updateSegmentRules({ maxCharsPerLine })
                  }
                />
              </div>

              <div className="s-field">
                <label className="s-label" htmlFor="s-max-lines">
                  {lang === "en" ? "Max lines" : "Maks. redova"}
                </label>
                <NumericFieldInput
                  id="s-max-lines"
                  min={1}
                  max={4}
                  value={jobOptions.segmentRules.maxLines}
                  onCommit={(maxLines) => updateSegmentRules({ maxLines })}
                />
              </div>

              <div className="s-field">
                <label className="s-label" htmlFor="s-max-cps">
                  {lang === "en" ? "Max CPS" : "Maks. CPS"}
                </label>
                <NumericFieldInput
                  id="s-max-cps"
                  min={8}
                  max={35}
                  value={jobOptions.segmentRules.maxCps}
                  onCommit={(maxCps) => updateSegmentRules({ maxCps })}
                />
              </div>

              <div className="s-field">
                <label className="s-label" htmlFor="s-max-dur">
                  {lang === "en" ? "Max dur. (s)" : "Maks. trajanje (s)"}
                </label>
                <NumericFieldInput
                  id="s-max-dur"
                  min={2}
                  max={15}
                  step={0.5}
                  isFloat
                  value={Number(
                    (jobOptions.segmentRules.maxDurationMs / 1000).toFixed(1),
                  )}
                  onCommit={(secs) =>
                    updateSegmentRules({
                      maxDurationMs: Math.round(secs * 1000),
                    })
                  }
                />
              </div>
            </div>

            {/* BUG-6: Auto-condense high CPS toggle */}
            <label
              className="s-toggle-card compact"
              title={t.workspace.autoCondenseHighCpsHint}
            >
              <span className="s-toggle-meta">
                <span className="s-toggle-title">
                  {t.workspace.autoCondenseHighCps}
                </span>
                <span className="s-toggle-hint">
                  {t.workspace.autoCondenseHighCpsHint}
                </span>
              </span>
              <input
                id="s-auto-condense-cps"
                type="checkbox"
                checked={Boolean(jobOptions.autoCondenseHighCps)}
                onChange={(e) =>
                  setJobOptions({ autoCondenseHighCps: e.target.checked })
                }
                hidden
              />
              <span className="s-switch" aria-hidden="true" />
            </label>

            <div className="s-action-row">
              <span
                id="s-seg-status"
                className="s-note"
                style={segFlash ? { color: "#6ee7b7" } : undefined}
              >
                {segFlash
                  ? lang === "en"
                    ? "✓ Segmentation rules applied to active project"
                    : "✓ Pravila segmentacije primenjena na aktivne titlove"
                  : lang === "en"
                    ? "Rules apply without re-transcribing"
                    : "Pravila se primenjuju bez ponovne transkripcije"}
              </span>

              <div className="s-action-btns">
                {warningCount > 0 && (
                  <button
                    type="button"
                    data-testid="btn-condense-cps"
                    disabled={isRunningBatch}
                    className="s-mini-btn amber"
                    onClick={condenseActiveProjectCps}
                    title={t.table.condenseCpsTitle}
                  >
                    {t.table.condenseCpsBtn} ({warningCount})
                  </button>
                )}

                <button
                  id="s-apply-seg"
                  className="s-mini-btn info"
                  type="button"
                  disabled={!activeProject}
                  onClick={() => void handleApplySeg()}
                >
                  {lang === "en" ? "Apply to subtitles" : "Primeni na titlove"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: MODELI (Offline lokalni modeli / 11-Provider Cloud API + Cost Ledger) */}
        {activeTab === "modeli" && (
          <div id="pane-modeli" className="s-pane">
            <div className="s-field">
              <span className="s-label">
                {lang === "en" ? "Active Mode" : "Aktivni režim (Mode)"}
              </span>
              <div
                className="s-seg"
                role="group"
                aria-label={
                  lang === "en" ? "Active Mode" : "Aktivni režim (Mode)"
                }
              >
                <button
                  type="button"
                  data-testid="mode-offline-btn"
                  className={`s-seg-btn${!isOnline ? " active-accent" : ""}`}
                  onClick={() => void setEffectiveProvider("localLlama")}
                >
                  {lang === "en"
                    ? "Offline (Local Models)"
                    : "Offline (Lokalni modeli)"}
                </button>
                <button
                  type="button"
                  data-testid="mode-online-btn"
                  className={`s-seg-btn${isOnline ? " active-info" : ""}`}
                  onClick={() => void setEffectiveProvider(lastOnlineProvider)}
                >
                  {lang === "en"
                    ? "Online (Cloud API)"
                    : "Online (Cloud API)"}
                </button>
              </div>
            </div>

            {!isOnline ? (
              <>
                <div
                  className={`s-gpu-banner${
                    setupStatus?.readyForOffline ? "" : " warn"
                  }`}
                >
                  <div className="s-gpu-left" title={gpuBannerLabel}>
                    <span className="s-gpu-dot" aria-hidden="true" />
                    <span>{gpuBannerLabel}</span>
                  </div>

                  <div className="s-action-btns">
                    <span
                      className={
                        setupStatus?.readyForOffline
                          ? "s-pill-green"
                          : "s-pill-amber"
                      }
                    >
                      {setupStatus?.readyForOffline
                        ? lang === "en"
                          ? "Ready"
                          : "Spremno"
                        : lang === "en"
                          ? "Setup needed"
                          : "Potrebni modeli"}
                    </span>
                    <button
                      type="button"
                      className="s-mini-btn compact info"
                      onClick={() => setSetupOpen(true)}
                    >
                      {lang === "en" ? "Manager" : "Instalacija"}
                    </button>
                  </div>
                </div>

                <div className="s-grid-2">
                  <div className="s-field">
                    <label className="s-label" htmlFor="s-whisper-model">
                      Whisper ASR model
                    </label>
                    <select
                      id="s-whisper-model"
                      className="s-select"
                      value={config.activeWhisperModelId ?? ""}
                      onChange={(e) =>
                        void updateConfig({
                          activeWhisperModelId: e.target.value || null,
                        })
                      }
                    >
                      <option value="">
                        {t.settings.autoSelectRecommended}
                      </option>
                      {catalogWhisperModels.map((m) => {
                        const isInstalled =
                          !setupStatus || installedComponentIds.has(m.id);
                        return (
                          <option
                            key={m.id}
                            value={m.id}
                            disabled={!isInstalled}
                          >
                            {m.name} ({formatBytes(m.sizeBytes)})
                            {!isInstalled
                              ? ` — ${t.settings.notInstalledTag}`
                              : ""}
                          </option>
                        );
                      })}
                      {customWhisperModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          [Custom] {m.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="s-field">
                    <label className="s-label" htmlFor="s-llm-model">
                      {lang === "en" ? "Local LLM Model" : "Lokalni LLM model"}
                    </label>
                    <select
                      id="s-llm-model"
                      className="s-select"
                      value={config.activeLlmModelId ?? ""}
                      onChange={(e) =>
                        void updateConfig({
                          activeLlmModelId: e.target.value || null,
                        })
                      }
                    >
                      <option value="">
                        {t.settings.autoSelectRecommended}
                      </option>
                      {catalogLlmModels.map((m) => {
                        const isInstalled =
                          !setupStatus || installedComponentIds.has(m.id);
                        return (
                          <option
                            key={m.id}
                            value={m.id}
                            disabled={!isInstalled}
                          >
                            {m.name} ({formatBytes(m.sizeBytes)})
                            {!isInstalled
                              ? ` — ${t.settings.notInstalledTag}`
                              : ""}
                          </option>
                        );
                      })}
                      {customLlmModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          [Custom] {m.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="s-field">
                  <label className="s-label" htmlFor="s-models-dir">
                    {lang === "en" ? "Models Folder" : "Folder za modele"}
                  </label>
                  <div className="s-input-group">
                    <input
                      id="s-models-dir"
                      className="s-input mono-inp"
                      type="text"
                      value={modelsDirDraft}
                      placeholder={setupStatus?.storage.modelsDir ?? "./models"}
                      onChange={(e) => setModelsDirDraft(e.target.value)}
                      onBlur={() =>
                        void updateConfig({
                          modelsDirOverride: modelsDirDraft.trim() || null,
                        })
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.currentTarget.blur();
                        }
                      }}
                    />
                    <button
                      id="s-btn-browse-models"
                      className="s-mini-btn"
                      type="button"
                      onClick={() => void handleBrowseModelsDir()}
                    >
                      {t.settings.browseFolder}
                    </button>
                    <button
                      id="s-btn-import-model"
                      className="s-mini-btn info"
                      type="button"
                      onClick={() => void handleImportModelClick()}
                    >
                      + {lang === "en" ? "Import" : "Uvezi"} .bin / .gguf
                    </button>
                    <input
                      ref={modelImportInputRef}
                      type="file"
                      accept=".bin,.gguf"
                      onChange={handleBrowserModelImport}
                      hidden
                    />
                  </div>
                </div>
              </>
            ) : (
              <>
                {/* 11-Provider Cloud Selector with green configured-key dots */}
                <div className="s-field">
                  <span className="s-label">{t.settings.cloudProviderLabel}</span>
                  <div
                    role="group"
                    aria-label={t.workspace.translationProvider}
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: "4px",
                    }}
                  >
                    {CLOUD_PROVIDER_KINDS.map((prov) => {
                      const active = activeCloudProvider === prov;
                      const hasKey = hasConfiguredProviderKey(
                        apiKeyStatus,
                        prov,
                      );
                      return (
                        <button
                          key={prov}
                          type="button"
                          data-provider={prov}
                          className={`s-mini-btn compact js-provider-btn${
                            active ? " info" : ""
                          }`}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "5px",
                            borderColor: active
                              ? "rgba(56, 189, 248, 0.55)"
                              : "rgba(255, 255, 255, 0.08)",
                          }}
                          onClick={() => {
                            setLastOnlineProvider(prov);
                            void setEffectiveProvider(prov);
                          }}
                        >
                          <span
                            aria-hidden="true"
                            style={{
                              width: "6px",
                              height: "6px",
                              borderRadius: "999px",
                              background: hasKey
                                ? "#10b981"
                                : "rgba(255, 255, 255, 0.18)",
                              flexShrink: 0,
                            }}
                          />
                          <span>{getProviderLabel(prov)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Per-provider API Key & Base URL (CustomOpenAi) */}
                <div className="s-grid-2">
                  <div className="s-field">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "6px",
                      }}
                    >
                      <label className="s-label" htmlFor="s-api-key">
                        {t.settings.apiKeyLabel} •{" "}
                        {getProviderLabel(activeCloudProvider)}
                      </label>
                      <span
                        id="api-key-badge"
                        className={
                          hasCurrentApiKey ? "s-pill-green" : "s-pill-muted"
                        }
                        style={{ padding: "0 6px", fontSize: "9.5px" }}
                      >
                        {hasCurrentApiKey
                          ? lang === "en"
                            ? "Saved"
                            : "Sačuvan"
                          : lang === "en"
                            ? "Not set"
                            : "Nije podešen"}
                      </span>
                    </div>
                    <div className="s-input-group">
                      <input
                        id="s-api-key"
                        className="s-input mono-inp"
                        type="password"
                        value={apiKeyInput}
                        onChange={(e) => setApiKeyInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void handleSaveApiKey();
                          }
                        }}
                        placeholder={
                          KEY_PREFIX_RULES[activeCloudProvider]
                            ? `${KEY_PREFIX_RULES[activeCloudProvider]}...`
                            : "sk-..."
                        }
                      />
                      <button
                        id="s-btn-save-key"
                        className="s-mini-btn accent"
                        type="button"
                        disabled={!apiKeyInput.trim()}
                        onClick={() => void handleSaveApiKey()}
                      >
                        {lang === "en" ? "Save" : "Sačuvaj"}
                      </button>
                      {hasCurrentApiKey && (
                        <button
                          type="button"
                          id="s-btn-clear-key"
                          className="s-mini-btn danger"
                          title={t.settings.clearKey}
                          onClick={() =>
                            void runClearApiKey(activeCloudProvider)
                          }
                        >
                          ×
                        </button>
                      )}
                    </div>
                    {keyPrefixWarning && (
                      <p
                        className="mt-1 text-[11px] text-amber-400"
                        role="note"
                      >
                        {keyPrefixWarning}
                      </p>
                    )}
                    {activeCloudDescriptor?.apiKeyUrl && (
                      <span
                        className="font-mono text-[10px]"
                        style={{ color: "rgba(148, 163, 184, 0.8)" }}
                      >
                        {t.settings.apiKeyUrlHint}{" "}
                        {activeCloudDescriptor.apiKeyUrl}
                      </span>
                    )}
                  </div>

                  {/* Per-provider Model Combobox + Refresh + Test */}
                  <div className="s-field">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "6px",
                      }}
                    >
                      <label className="s-label" htmlFor="s-cloud-model-input">
                        {t.settings.modelLabel}
                      </label>
                      {mergedModelOptions.length > 0 && (
                        <span
                          className="font-mono"
                          style={{
                            fontSize: "9.5px",
                            color: "rgba(148, 163, 184, 0.75)",
                          }}
                        >
                          {t.settings.modelsLoadedCount.replace(
                            "{count}",
                            String(mergedModelOptions.length),
                          )}
                        </span>
                      )}
                    </div>
                    <div className="s-input-group">
                      <input
                        id="s-cloud-model-input"
                        list={`s-models-list-${activeCloudProvider}`}
                        className="s-input mono-inp"
                        type="text"
                        value={modelDraft}
                        onChange={(e) => setModelDraft(e.target.value)}
                        onBlur={() => commitProviderModel(modelDraft)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.currentTarget.blur();
                          }
                        }}
                        placeholder={t.settings.modelCustomPlaceholder}
                      />
                      <datalist id={`s-models-list-${activeCloudProvider}`}>
                        {mergedModelOptions.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </datalist>
                      {mergedModelOptions.length > 0 && (
                        <select
                          aria-label={t.settings.modelLabel}
                          className="s-select"
                          style={{ maxWidth: "128px" }}
                          value={
                            mergedModelOptions.some(
                              (opt) => opt.id === modelDraft,
                            )
                              ? modelDraft
                              : ""
                          }
                          onChange={(e) => {
                            const val = e.target.value;
                            if (!val) return;
                            setModelDraft(val);
                            commitProviderModel(val);
                          }}
                        >
                          <option value="">▾</option>
                          {mergedModelOptions.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                              {opt.tier ? ` [${opt.tier}]` : ""}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  </div>
                </div>

                {activeCloudProvider === "customOpenAi" && (
                  <div className="s-field">
                    <label className="s-label" htmlFor="s-cloud-endpoint">
                      {t.settings.customBaseUrlLabel}
                    </label>
                    <input
                      id="s-cloud-endpoint"
                      className="s-input mono-inp"
                      type="text"
                      value={customBaseUrlDraft}
                      onChange={(e) => setCustomBaseUrlDraft(e.target.value)}
                      onBlur={commitCustomBaseUrl}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.currentTarget.blur();
                        }
                      }}
                      placeholder={t.settings.customEndpointPlaceholder}
                    />
                  </div>
                )}

                {/* Refresh models + Test connection actions */}
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: "6px",
                  }}
                >
                  <button
                    id="s-btn-refresh-models"
                    type="button"
                    className="s-mini-btn compact info"
                    disabled={
                      fetchingModelsProvider === activeCloudProvider ||
                      (!hasCurrentApiKey &&
                        (activeCloudDescriptor?.requiresApiKey ?? true))
                    }
                    onClick={() =>
                      void refreshProviderModels(activeCloudProvider)
                    }
                  >
                    {fetchingModelsProvider === activeCloudProvider
                      ? t.settings.refreshingModels
                      : t.settings.refreshModelsBtn}
                  </button>

                  <button
                    id="s-btn-test-connection"
                    type="button"
                    className="s-mini-btn compact accent"
                    disabled={
                      testingConnectionProvider === activeCloudProvider ||
                      (!hasCurrentApiKey &&
                        (activeCloudDescriptor?.requiresApiKey ?? true))
                    }
                    onClick={() =>
                      void runTestProviderConnection(
                        activeCloudProvider,
                        modelDraft.trim() || null,
                      )
                    }
                  >
                    {testingConnectionProvider === activeCloudProvider
                      ? t.settings.testingConnection
                      : t.settings.testConnectionBtn}
                  </button>

                  {connectionTestResult && (
                    <span
                      id="s-connection-test-status"
                      className={
                        connectionTestResult.ok ? "s-pill-green" : "s-pill-amber"
                      }
                      style={{
                        fontSize: "10.5px",
                        padding: "1px 8px",
                        color: connectionTestResult.ok ? "#6ee7b7" : "#fda4af",
                        borderColor: connectionTestResult.ok
                          ? "rgba(16, 185, 129, 0.35)"
                          : "rgba(244, 63, 94, 0.35)",
                        background: connectionTestResult.ok
                          ? "rgba(16, 185, 129, 0.1)"
                          : "rgba(244, 63, 94, 0.1)",
                      }}
                      title={connectionTestResult.error ?? undefined}
                    >
                      {connectionTestResult.ok
                        ? connectionTestResult.modelCount !== null &&
                          connectionTestResult.modelCount !== undefined
                          ? t.settings.connectionOkWithCount
                              .replace(
                                "{ms}",
                                String(connectionTestResult.latencyMs),
                              )
                              .replace(
                                "{count}",
                                String(connectionTestResult.modelCount),
                              )
                          : t.settings.connectionOk.replace(
                              "{ms}",
                              String(connectionTestResult.latencyMs),
                            )
                        : `${t.settings.connectionFailed}: ${
                            connectionTestResult.error ?? ""
                          }`}
                    </span>
                  )}
                </div>

                <div className="s-grid-2">
                  <div className="s-field">
                    <label className="s-label" htmlFor="s-batch-size">
                      {lang === "en"
                        ? "Cues per batch (batchSize)"
                        : "Titlova po paketu (batchSize)"}
                    </label>
                    <NumericFieldInput
                      id="s-batch-size"
                      min={1}
                      max={50}
                      value={config.translation.batchSize}
                      onCommit={(batchSize) =>
                        void updateConfig({
                          translation: {
                            ...config.translation,
                            batchSize,
                          },
                        })
                      }
                    />
                  </div>

                  <div className="s-field">
                    <label className="s-label" htmlFor="s-ctx-win">
                      {lang === "en"
                        ? "Context window (contextWindow)"
                        : "Kontekstni prozor (contextWindow)"}
                    </label>
                    <NumericFieldInput
                      id="s-ctx-win"
                      min={2048}
                      max={32768}
                      step={1024}
                      value={config.translation.contextWindow}
                      onCommit={(contextWindow) =>
                        void updateConfig({
                          translation: {
                            ...config.translation,
                            contextWindow,
                          },
                        })
                      }
                    />
                  </div>
                </div>

                {apiKeyStatus.storageBackend === "memory-session" && (
                  <div
                    id="s-keyring-session-banner"
                    className="s-keyring-banner"
                    role="status"
                  >
                    <div className="s-keyring-banner-title">
                      {t.settings.memorySessionBannerTitle}
                    </div>
                    <div className="s-keyring-banner-hint">
                      {t.settings.memorySessionBannerHint}
                    </div>
                  </div>
                )}

                {(apiKeyStatus.storageBackend !== "keyring" ||
                  Boolean(config.allowLocalEncryptedVault)) && (
                  <label className="s-toggle-card">
                    <span className="s-toggle-meta">
                      <span className="s-toggle-title">
                        {t.settings.allowLocalVault}
                      </span>
                      <span className="s-toggle-hint">
                        {t.settings.allowLocalVaultHint}
                      </span>
                    </span>
                    <input
                      id="s-allow-local-vault"
                      type="checkbox"
                      checked={Boolean(config.allowLocalEncryptedVault)}
                      onChange={(e) =>
                        void updateConfig({
                          allowLocalEncryptedVault: e.target.checked,
                        })
                      }
                      hidden
                    />
                    <span className="s-switch" aria-hidden="true" />
                  </label>
                )}

                {/* Flat API Usage & Cost Card */}
                <div id="s-usage-cost-card" style={FLAT_CARD_STYLE}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                    }}
                  >
                    <span className="s-label">{t.settings.usageCardTitle}</span>
                    <div style={{ display: "inline-flex", gap: "6px" }}>
                      {confirmResetUsage ? (
                        <>
                          <button
                            id="s-btn-confirm-reset-usage"
                            type="button"
                            className="s-mini-btn compact danger"
                            onClick={() => {
                              setConfirmResetUsage(false);
                              void runResetUsageLedger();
                            }}
                          >
                            {t.settings.usageResetConfirm}
                          </button>
                          <button
                            type="button"
                            className="s-mini-btn compact"
                            onClick={() => setConfirmResetUsage(false)}
                          >
                            {t.settings.usageResetCancel}
                          </button>
                        </>
                      ) : (
                        <button
                          id="s-btn-reset-usage"
                          type="button"
                          className="s-mini-btn compact danger"
                          disabled={usageTotalEntries === 0}
                          onClick={() => setConfirmResetUsage(true)}
                        >
                          {t.settings.usageResetBtn}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 4 KPI tiles */}
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
                      gap: "6px",
                    }}
                  >
                    {[
                      {
                        label: t.settings.usageToday,
                        value: formatUsd(usageLedger?.today.estimatedCostUsd ?? 0),
                        sub: `${formatTokenCount(
                          (usageLedger?.today.inputTokens ?? 0) +
                            (usageLedger?.today.outputTokens ?? 0),
                        )} tok • ${t.settings.usageJobsCount.replace(
                          "{count}",
                          String(usageLedger?.today.jobCount ?? 0),
                        )}`,
                      },
                      {
                        label: t.settings.usageMonth,
                        value: formatUsd(usageLedger?.month.estimatedCostUsd ?? 0),
                        sub: `${formatTokenCount(
                          (usageLedger?.month.inputTokens ?? 0) +
                            (usageLedger?.month.outputTokens ?? 0),
                        )} tok • ${t.settings.usageJobsCount.replace(
                          "{count}",
                          String(usageLedger?.month.jobCount ?? 0),
                        )}`,
                      },
                      {
                        label: t.settings.usageAllTime,
                        value: formatUsd(
                          usageLedger?.allTime.estimatedCostUsd ?? 0,
                        ),
                        sub: `${formatTokenCount(
                          (usageLedger?.allTime.inputTokens ?? 0) +
                            (usageLedger?.allTime.outputTokens ?? 0),
                        )} tok • ${t.settings.usageJobsCount.replace(
                          "{count}",
                          String(usageLedger?.allTime.jobCount ?? 0),
                        )}`,
                      },
                      {
                        label: t.settings.usageAvg10Min,
                        value:
                          usageLedger?.avgCostPer10MinUsd !== null &&
                          usageLedger?.avgCostPer10MinUsd !== undefined
                            ? formatUsd(usageLedger.avgCostPer10MinUsd)
                            : "—",
                        sub: formatDurationShort(
                          usageLedger?.allTime.audioDurationMs ?? 0,
                        ),
                      },
                    ].map((tile) => (
                      <div
                        key={tile.label}
                        style={{
                          border: "1px solid rgba(255, 255, 255, 0.08)",
                          borderRadius: "6px",
                          padding: "6px 8px",
                          background: "rgba(6, 7, 10, 0.5)",
                        }}
                      >
                        <div
                          style={{
                            fontSize: "9.5px",
                            color: "rgba(148, 163, 184, 0.85)",
                          }}
                        >
                          {tile.label}
                        </div>
                        <div
                          className="font-mono"
                          style={{
                            fontSize: "13px",
                            fontWeight: 600,
                            color: "#e2e8f0",
                          }}
                        >
                          {tile.value}
                        </div>
                        <div
                          className="font-mono"
                          style={{
                            fontSize: "9.5px",
                            color: "rgba(148, 163, 184, 0.65)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {tile.sub}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Provider / Model Breakdown Table */}
                  {usageLedger && usageLedger.byProviderModel.length > 0 ? (
                    <div style={{ overflowX: "auto" }}>
                      <table
                        style={{
                          width: "100%",
                          borderCollapse: "collapse",
                          fontSize: "11px",
                        }}
                      >
                        <thead>
                          <tr
                            style={{
                              borderBottom:
                                "1px solid rgba(255, 255, 255, 0.08)",
                              color: "rgba(148, 163, 184, 0.8)",
                              textAlign: "left",
                            }}
                          >
                            <th style={{ padding: "4px 6px", fontWeight: 500 }}>
                              {t.settings.usageColProviderModel}
                            </th>
                            <th
                              style={{
                                padding: "4px 6px",
                                fontWeight: 500,
                                textAlign: "right",
                              }}
                            >
                              {t.settings.usageColJobs}
                            </th>
                            <th
                              style={{
                                padding: "4px 6px",
                                fontWeight: 500,
                                textAlign: "right",
                              }}
                            >
                              {t.settings.usageColTokens}
                            </th>
                            <th
                              style={{
                                padding: "4px 6px",
                                fontWeight: 500,
                                textAlign: "right",
                              }}
                            >
                              {t.settings.usageColCost}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {usageLedger.byProviderModel.map((row) => (
                            <tr
                              key={`${row.provider}:${row.model}`}
                              style={{
                                borderBottom:
                                  "1px solid rgba(255, 255, 255, 0.04)",
                              }}
                            >
                              <td
                                className="font-mono"
                                style={{ padding: "4px 6px", color: "#cbd5e1" }}
                              >
                                {getProviderLabel(row.provider)} / {row.model}
                              </td>
                              <td
                                className="font-mono"
                                style={{
                                  padding: "4px 6px",
                                  textAlign: "right",
                                  color: "#94a3b8",
                                }}
                              >
                                {row.jobCount}
                              </td>
                              <td
                                className="font-mono"
                                style={{
                                  padding: "4px 6px",
                                  textAlign: "right",
                                  color: "#94a3b8",
                                }}
                              >
                                {formatTokenCount(row.inputTokens)} /{" "}
                                {formatTokenCount(row.outputTokens)}
                              </td>
                              <td
                                className="font-mono"
                                style={{
                                  padding: "4px 6px",
                                  textAlign: "right",
                                  color: row.pricingKnown
                                    ? "#6ee7b7"
                                    : "#fbbf24",
                                }}
                              >
                                {row.pricingKnown
                                  ? formatUsd(row.estimatedCostUsd)
                                  : t.settings.usageUnpriced}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <span className="s-note">{t.settings.usageEmpty}</span>
                  )}

                  {/* Custom $/1M rate inputs for active provider:model */}
                  <div
                    style={{
                      borderTop: "1px solid rgba(255, 255, 255, 0.06)",
                      paddingTop: "8px",
                      display: "flex",
                      flexDirection: "column",
                      gap: "6px",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "6px",
                      }}
                    >
                      <span
                        className="s-label"
                        style={{ fontSize: "10px", opacity: 0.85 }}
                      >
                        {t.settings.usageCustomPricingTitle} •{" "}
                        <code className="font-mono">{pricingKey}</code>
                      </span>
                      {existingCustomRate && (
                        <span className="s-pill-green" style={{ fontSize: "9.5px" }}>
                          {t.settings.usageCustomRateActive}
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: "6px",
                      }}
                    >
                      <input
                        id="s-rate-input"
                        type="number"
                        step="0.01"
                        min="0"
                        className="s-input mono-inp"
                        style={{ flex: "1 1 80px", minWidth: "70px" }}
                        placeholder={t.settings.usageInputRateLabel}
                        aria-label={t.settings.usageInputRateLabel}
                        value={customInputRateDraft}
                        onChange={(e) => setCustomInputRateDraft(e.target.value)}
                      />
                      <input
                        id="s-rate-cached"
                        type="number"
                        step="0.01"
                        min="0"
                        className="s-input mono-inp"
                        style={{ flex: "1 1 80px", minWidth: "70px" }}
                        placeholder={t.settings.usageCachedRateLabel}
                        aria-label={t.settings.usageCachedRateLabel}
                        value={customCachedRateDraft}
                        onChange={(e) =>
                          setCustomCachedRateDraft(e.target.value)
                        }
                      />
                      <input
                        id="s-rate-output"
                        type="number"
                        step="0.01"
                        min="0"
                        className="s-input mono-inp"
                        style={{ flex: "1 1 80px", minWidth: "70px" }}
                        placeholder={t.settings.usageOutputRateLabel}
                        aria-label={t.settings.usageOutputRateLabel}
                        value={customOutputRateDraft}
                        onChange={(e) =>
                          setCustomOutputRateDraft(e.target.value)
                        }
                      />
                      <button
                        id="s-btn-save-rate"
                        type="button"
                        className="s-mini-btn compact accent"
                        disabled={
                          !customInputRateDraft.trim() ||
                          !customOutputRateDraft.trim()
                        }
                        onClick={handleSaveCustomRate}
                      >
                        {t.settings.usageSaveRateBtn}
                      </button>
                      {existingCustomRate && (
                        <button
                          id="s-btn-clear-rate"
                          type="button"
                          className="s-mini-btn compact danger"
                          onClick={handleClearCustomRate}
                        >
                          {t.settings.usageClearRateBtn}
                        </button>
                      )}
                    </div>
                  </div>

                  <span className="s-note" style={{ fontSize: "10px" }}>
                    {t.settings.usageLocalNote}
                  </span>
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 4: IZVOZ */}
        {activeTab === "izvoz" && (
          <div id="pane-izvoz" className="s-pane">
            <div className="s-field">
              <span className="s-label">{t.export.formatsLabel}</span>
              <div className="s-grid-3">
                {(
                  [
                    ["srt", ".SRT (SubRip)"],
                    ["vtt", ".VTT (WebVTT)"],
                    ["txt", ".TXT (Transkript)"],
                  ] as const
                ).map(([fmt, label]) => {
                  const active = config.export.formats.includes(fmt);
                  return (
                    <button
                      key={fmt}
                      type="button"
                      className={`s-check-chip js-export-fmt${
                        active ? " active" : ""
                      }`}
                      data-fmt={fmt}
                      onClick={() => toggleExportFormat(fmt)}
                    >
                      <span>{label}</span>
                      <span className="s-check-box">✓</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="s-field">
              <span className="s-label">{t.export.multiClipModeLabel}</span>
              <div
                className="s-seg"
                role="group"
                aria-label={t.export.multiClipModeLabel}
              >
                <button
                  type="button"
                  className={`s-seg-btn js-exp-multiclip-btn${
                    multiClipExportMode === "unified" ? " active-info" : ""
                  }`}
                  data-multiclip-mode="unified"
                  onClick={() =>
                    void updateConfig({
                      export: {
                        ...config.export,
                        multiClipMode: "unified",
                      },
                    })
                  }
                >
                  {t.export.multiClipUnified}
                </button>
                <button
                  type="button"
                  className={`s-seg-btn js-exp-multiclip-btn${
                    multiClipExportMode === "splitPerClip"
                      ? " active-info"
                      : ""
                  }`}
                  data-multiclip-mode="splitPerClip"
                  onClick={() =>
                    void updateConfig({
                      export: {
                        ...config.export,
                        multiClipMode: "splitPerClip",
                      },
                    })
                  }
                >
                  {t.export.multiClipSplit}
                </button>
              </div>
            </div>

            <div className="s-grid-2">
              <label className="s-toggle-card tall">
                <span className="s-toggle-meta">
                  <span className="s-toggle-title">
                    {lang === "en"
                      ? "Include source .SRT"
                      : "Izvezi i izvorni .SRT"}
                  </span>
                </span>
                <input
                  id="s-exp-source"
                  type="checkbox"
                  checked={config.export.includeSourceSrt}
                  onChange={(e) =>
                    void updateConfig({
                      export: {
                        ...config.export,
                        includeSourceSrt: e.target.checked,
                      },
                    })
                  }
                  hidden
                />
                <span className="s-switch" aria-hidden="true" />
              </label>

              <label className="s-toggle-card tall">
                <span className="s-toggle-meta">
                  <span className="s-toggle-title">
                    {lang === "en" ? "UTF-8 with BOM" : "UTF-8 sa BOM-om"}
                  </span>
                </span>
                <input
                  id="s-exp-bom"
                  type="checkbox"
                  checked={config.export.utf8Bom}
                  onChange={(e) =>
                    void updateConfig({
                      export: {
                        ...config.export,
                        utf8Bom: e.target.checked,
                      },
                    })
                  }
                  hidden
                />
                <span className="s-switch" aria-hidden="true" />
              </label>
            </div>

            <div className="s-grid-2">
              <div className="s-field">
                <span className="s-label">{t.export.locationLabel}</span>
                <div
                  className="s-seg"
                  role="group"
                  aria-label={t.export.locationLabel}
                >
                  <button
                    type="button"
                    className={`s-seg-btn js-exp-loc-btn${
                      config.export.saveBesideAudio ? " active-info" : ""
                    }`}
                    data-loc="beside"
                    onClick={() =>
                      void updateConfig({
                        export: { ...config.export, saveBesideAudio: true },
                      })
                    }
                  >
                    {t.export.saveBesideAudio}
                  </button>
                  <button
                    type="button"
                    className={`s-seg-btn js-exp-loc-btn${
                      !config.export.saveBesideAudio ? " active-info" : ""
                    }`}
                    data-loc="custom"
                    onClick={() =>
                      void updateConfig({
                        export: { ...config.export, saveBesideAudio: false },
                      })
                    }
                  >
                    {t.export.customFolder}
                  </button>
                </div>
              </div>

              <div className="s-field">
                <label className="s-label" htmlFor="s-exp-folder">
                  {lang === "en" ? "Output Folder" : "Izlazni folder"}
                </label>
                <div className="s-input-group">
                  <input
                    id="s-exp-folder"
                    className="s-input mono-inp"
                    type="text"
                    disabled={config.export.saveBesideAudio}
                    value={exportDirDraft}
                    placeholder="./exports"
                    onChange={(e) => setExportDirDraft(e.target.value)}
                    onBlur={() =>
                      void updateConfig({
                        export: {
                          ...config.export,
                          outputDir: exportDirDraft.trim() || null,
                        },
                      })
                    }
                  />
                  {!config.export.saveBesideAudio && (
                    <button
                      type="button"
                      className="s-mini-btn"
                      onClick={() => void handleBrowseExportDir()}
                    >
                      ...
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="s-action-row">
              <span className="s-note">
                {activeProject
                  ? `${activeProject.audioFileName} • ${activeProject.cues.length} ${t.queue.cuesCount}`
                  : t.table.noProject}
              </span>
              <button
                id="s-btn-export-now"
                type="button"
                className="s-mini-btn accent"
                disabled={!activeProject || activeProject.cues.length === 0}
                onClick={() => void runExportSubtitles(config.export)}
              >
                {lang === "en" ? "Export Now" : "Izvezi sada"}
              </button>
            </div>
          </div>
        )}

        {/* TAB 5: PREČICE (UI-10 Interactive 22-Action Shortcut Recorder) */}
        {activeTab === "precice" && (
          <div id="pane-precice" className="s-pane">
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: "6px",
              }}
            >
              <input
                id="s-shortcuts-search"
                type="search"
                className="s-input"
                style={{ flex: "1 1 180px", minWidth: 0 }}
                placeholder={t.shortcuts.searchPlaceholder}
                value={shortcutSearch}
                onChange={(e) => setShortcutSearch(e.target.value)}
              />
              <button
                id="s-shortcuts-reset-all"
                type="button"
                className="s-mini-btn compact danger"
                disabled={shortcutOverrideCount === 0}
                onClick={handleResetAllShortcuts}
              >
                {t.shortcuts.resetAllBtn}
              </button>
            </div>

            <span className="s-note" style={{ fontSize: "10.5px" }}>
              {t.shortcuts.physicalCodeNote}
            </span>

            {shortcutError && (
              <div
                id="s-shortcut-error"
                role="alert"
                style={{
                  padding: "6px 10px",
                  borderRadius: "6px",
                  border: "1px solid rgba(244, 63, 94, 0.35)",
                  background: "rgba(244, 63, 94, 0.1)",
                  color: "#fda4af",
                  fontSize: "11px",
                }}
              >
                {shortcutError}
              </div>
            )}

            {shortcutNotice && (
              <div
                id="s-shortcut-notice"
                role="status"
                style={{
                  padding: "6px 10px",
                  borderRadius: "6px",
                  border: "1px solid rgba(245, 158, 11, 0.35)",
                  background: "rgba(245, 158, 11, 0.1)",
                  color: "#fde68a",
                  fontSize: "11px",
                }}
              >
                {shortcutNotice}
              </div>
            )}

            {filteredShortcutGroups.length === 0 ? (
              <span className="s-note">{t.shortcuts.emptySearch}</span>
            ) : (
              filteredShortcutGroups.map(({ group, items }) => (
                <div key={group} style={FLAT_CARD_STYLE}>
                  <span className="s-label" style={{ fontSize: "10px" }}>
                    {t.shortcuts.groups[group]}
                  </span>
                  <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    {items.map((def) => {
                      const combo = effectiveShortcuts[def.id];
                      const isRecording = recordingActionId === def.id;
                      const isUnbound = combo === UNBOUND_SHORTCUT;
                      const isOverridden = combo !== def.defaultCombo;
                      const displayLabel = isUnbound
                        ? t.shortcuts.unbound
                        : formatShortcutForDisplay(combo, isMac);

                      return (
                        <div
                          key={def.id}
                          data-shortcut-action={def.id}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "8px",
                            padding: "4px 6px",
                            borderRadius: "6px",
                            background: isRecording
                              ? "rgba(56, 189, 248, 0.1)"
                              : "transparent",
                            border: isRecording
                              ? "1px solid rgba(56, 189, 248, 0.45)"
                              : "1px solid transparent",
                          }}
                        >
                          <span
                            style={{
                              fontSize: "11.5px",
                              color: isOverridden ? "#f8fafc" : "#cbd5e1",
                              minWidth: 0,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {t.shortcuts.actions[def.id]}
                          </span>

                          <div
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "4px",
                              flexShrink: 0,
                            }}
                          >
                            <button
                              type="button"
                              className={`s-mini-btn compact font-mono${
                                isRecording ? " info" : ""
                              }`}
                              style={{
                                minWidth: "96px",
                                justifyContent: "center",
                                opacity: isUnbound && !isRecording ? 0.6 : 1,
                              }}
                              aria-pressed={isRecording}
                              onClick={() => {
                                setShortcutError(null);
                                setRecordingActionId(
                                  isRecording ? null : def.id,
                                );
                              }}
                            >
                              {isRecording
                                ? t.shortcuts.recordHint
                                : displayLabel}
                            </button>

                            <button
                              type="button"
                              className="s-mini-btn compact"
                              title={t.shortcuts.clearOneTitle}
                              aria-label={`${t.shortcuts.clearOneTitle}: ${t.shortcuts.actions[def.id]}`}
                              disabled={isUnbound}
                              onClick={() => handleClearSingleShortcut(def.id)}
                            >
                              ×
                            </button>

                            {isOverridden && (
                              <button
                                type="button"
                                className="s-mini-btn compact"
                                title={t.shortcuts.resetOneTitle}
                                aria-label={`${t.shortcuts.resetOneTitle}: ${t.shortcuts.actions[def.id]}`}
                                onClick={() =>
                                  handleResetSingleShortcut(def.id)
                                }
                              >
                                ↺
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* TAB 6: OPŠTE */}
        {activeTab === "opste" && (
          <div id="pane-opste" className="s-pane">
            <div className="s-grid-2">
              <div className="s-field">
                <span className="s-label">{t.topBar.languageSwitch}</span>
                <div
                  className="s-seg"
                  role="group"
                  aria-label={t.topBar.languageSwitch}
                >
                  <button
                    type="button"
                    className={`s-seg-btn js-ui-lang-btn${
                      lang === "en" ? " active-info" : ""
                    }`}
                    data-lang="en"
                    onClick={() => void setUiLanguage("en")}
                  >
                    English
                  </button>
                  <button
                    type="button"
                    className={`s-seg-btn js-ui-lang-btn${
                      lang === "sr" ? " active-info" : ""
                    }`}
                    data-lang="sr"
                    onClick={() => void setUiLanguage("sr")}
                  >
                    Srpski
                  </button>
                </div>
              </div>

              <div className="s-field">
                <span className="s-label">
                  {lang === "en" ? "Default Script" : "Podrazumevano pismo"}
                </span>
                <div
                  className="s-seg"
                  role="group"
                  aria-label={t.settings.defaultScriptLabel}
                >
                  <button
                    type="button"
                    className={`s-seg-btn js-def-script-btn${
                      config.defaultScript === "latin" ? " active-accent" : ""
                    }`}
                    data-def-script="latin"
                    onClick={() =>
                      void updateConfig({
                        defaultScript: "latin" as SerbianScript,
                      })
                    }
                  >
                    {t.workspace.scriptLatin}
                  </button>
                  <button
                    type="button"
                    className={`s-seg-btn js-def-script-btn${
                      config.defaultScript === "cyrillic"
                        ? " active-accent"
                        : ""
                    }`}
                    data-def-script="cyrillic"
                    onClick={() =>
                      void updateConfig({
                        defaultScript: "cyrillic" as SerbianScript,
                      })
                    }
                  >
                    {t.workspace.scriptCyrillic}
                  </button>
                </div>
              </div>
            </div>

            {/* UI-9: Workspace Layout 3-way preset selector + Reset Default */}
            <div className="s-field">
              <div className="s-label-row">
                <span className="s-label">{t.settings.layoutSectionTitle}</span>
                <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                  {activeLayoutPreset === "custom" && (
                    <span
                      style={{
                        fontSize: "10px",
                        color: "rgba(148, 163, 184, 0.8)",
                      }}
                    >
                      {t.settings.layoutPresetCustom}
                    </span>
                  )}
                  <button
                    id="s-btn-reset-layout"
                    type="button"
                    className="s-mini-btn compact"
                    onClick={handleResetLayout}
                  >
                    {t.settings.layoutResetBtn}
                  </button>
                </div>
              </div>
              <div
                className="s-seg three"
                role="group"
                aria-label={t.settings.layoutSectionTitle}
              >
                {(
                  [
                    ["balanced", t.settings.layoutPresetBalanced],
                    ["editorFocus", t.settings.layoutPresetEditorFocus],
                    ["timelineFocus", t.settings.layoutPresetTimelineFocus],
                  ] as const
                ).map(([presetId, label]) => (
                  <button
                    key={presetId}
                    type="button"
                    data-layout-preset={presetId}
                    className={`s-seg-btn${
                      activeLayoutPreset === presetId ? " active-info" : ""
                    }`}
                    aria-pressed={activeLayoutPreset === presetId}
                    onClick={() => handleApplyLayoutPreset(presetId)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="s-field">
              <span className="s-label">{t.setup.storageMode}</span>
              <div className="s-readonly-box" title={storageDataDir}>
                <span className="s-readonly-path">
                  {storageMode} • {storageDataDir}
                </span>
                <span
                  className="s-pill-green"
                  style={{ padding: "0 6px", fontSize: "9.5px" }}
                >
                  {lang === "en" ? "Active" : "Aktivan"}
                </span>
              </div>
            </div>

            <div className="s-grid-2">
              <label className="s-toggle-card compact">
                <span className="s-toggle-meta">
                  <span className="s-toggle-title">
                    {t.settings.autoCheckpoints}
                  </span>
                </span>
                <input
                  id="s-auto-cp"
                  type="checkbox"
                  checked={config.autoCheckpoints !== false}
                  onChange={(e) =>
                    void updateConfig({ autoCheckpoints: e.target.checked })
                  }
                  hidden
                />
                <span className="s-switch" aria-hidden="true" />
              </label>

              <label
                className="s-toggle-card compact"
                title={t.settings.autoProbeOnImportHint}
              >
                <span className="s-toggle-meta">
                  <span className="s-toggle-title">
                    {t.settings.autoProbeOnImport}
                  </span>
                </span>
                <input
                  id="s-auto-probe"
                  type="checkbox"
                  checked={config.autoProbeOnImport !== false}
                  onChange={(e) =>
                    void updateConfig({
                      autoProbeOnImport: e.target.checked,
                    })
                  }
                  hidden
                />
                <span className="s-switch" aria-hidden="true" />
              </label>
            </div>

            {checkpoints.length > 0 && (
              <div className="s-action-row">
                <select
                  aria-label={t.workspace.checkpointsTitle}
                  className="s-select"
                  style={{ height: "26px", flex: 1, minWidth: 0 }}
                  value={selectedCheckpointId}
                  onChange={(e) => setSelectedCheckpointId(e.target.value)}
                >
                  {checkpoints.map((cp) => (
                    <option key={cp.jobId} value={cp.jobId}>
                      {cp.audioFileName} ({cp.cues.length} {t.queue.cuesCount} •{" "}
                      {formatDurationShort(cp.durationMs)})
                    </option>
                  ))}
                </select>
                <div className="s-action-btns">
                  <button
                    type="button"
                    className="s-mini-btn compact accent"
                    disabled={!selectedCheckpointId}
                    onClick={() =>
                      selectedCheckpointId &&
                      void loadCheckpointIntoEditor(selectedCheckpointId)
                    }
                  >
                    {t.workspace.loadCheckpoint}
                  </button>
                  <button
                    type="button"
                    className="s-mini-btn compact danger"
                    disabled={!selectedCheckpointId}
                    title={t.workspace.deleteCheckpoint}
                    onClick={() =>
                      selectedCheckpointId &&
                      void removeCheckpoint(selectedCheckpointId)
                    }
                  >
                    ×
                  </button>
                </div>
              </div>
            )}

            <div className="s-action-row">
              <span id="s-update-status" className="s-note">
                {availableUpdateVersion
                  ? lang === "en"
                    ? `Updates • EasySRT Studio v${appVersion} → v${availableUpdateVersion} available`
                    : `Ažuriranja • EasySRT Studio v${appVersion} → dostupna v${availableUpdateVersion}`
                  : lang === "en"
                    ? `Updates • EasySRT Studio v${appVersion}`
                    : `Ažuriranja • EasySRT Studio v${appVersion}`}
              </span>
              <button
                id="s-btn-check-updates"
                className="s-mini-btn compact info"
                type="button"
                onClick={() => setUpdaterOpen(true)}
              >
                {t.updater.checkBtn}
              </button>
            </div>

            <div className="s-action-row">
              <span id="s-bug-report-status" className="s-note">
                {t.settings.bugReportRowLabel}
              </span>
              <button
                id="s-btn-report-bug"
                className="s-mini-btn compact info"
                type="button"
                onClick={() => setBugReportOpen(true)}
              >
                {t.settings.bugReportRowBtn}
              </button>
            </div>
          </div>
        )}

        {/* TAB 7: PRIVATNOST (BUG-8 versionless copy + Track B Global Glossary Sync) */}
        {activeTab === "privatnost" && (
          <div id="pane-privatnost" className="s-pane">
            {needsUpgradeConfirmation && (
              <div
                id="s-privacy-upgrade-banner"
                className="s-keyring-banner"
                role="status"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="s-keyring-banner-title">
                    {t.privacy.upgradeBannerTitle}
                  </div>
                  <button
                    type="button"
                    id="s-btn-confirm-privacy"
                    className="s-mini-btn compact accent"
                    onClick={() =>
                      void updateConfig({
                        privacyConsentVersion: CURRENT_PRIVACY_CONSENT_VERSION,
                        autoSendCrashReports: effectiveCrash,
                        shareAnonymousUsageMetrics: effectiveMetrics,
                        shareAnonymizedTranslationEdits: effectiveTraining,
                      })
                    }
                  >
                    {t.privacy.upgradeConfirmBtn}
                  </button>
                </div>
                <div className="s-keyring-banner-hint">
                  {t.privacy.upgradeBannerBody}
                </div>
              </div>
            )}

            {/* Track B: Global Domain Glossaries Read-Only Sync */}
            <div id="s-global-glossaries-card" style={FLAT_CARD_STYLE}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                }}
              >
                <span className="s-label">
                  {t.privacy.globalGlossariesCount.replace(
                    "{count}",
                    String(globalGlossaryStatus?.cachedPackCount ?? 0),
                  )}
                </span>
                <button
                  id="s-btn-sync-glossaries"
                  type="button"
                  className="s-mini-btn compact info"
                  disabled={syncingGlobalGlossaries}
                  onClick={() => void runSyncGlobalGlossaries(true)}
                >
                  {syncingGlobalGlossaries
                    ? t.privacy.globalGlossariesSyncing
                    : t.privacy.globalGlossariesSyncNow}
                </button>
              </div>

              <label className="s-toggle-card">
                <span className="s-toggle-meta">
                  <span className="s-toggle-title">
                    {t.privacy.globalGlossariesToggle}
                  </span>
                  <span className="s-toggle-hint">
                    {t.privacy.globalGlossariesToggleHint}
                  </span>
                </span>
                <input
                  id="s-auto-sync-glossaries"
                  type="checkbox"
                  checked={config.autoSyncGlobalGlossaries !== false}
                  onChange={(e) =>
                    void updateConfig({
                      autoSyncGlobalGlossaries: e.target.checked,
                    })
                  }
                  hidden
                />
                <span className="s-switch" aria-hidden="true" />
              </label>

              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "6px",
                }}
              >
                <span className="s-note" style={{ fontSize: "10.5px" }}>
                  {globalGlossaryStatus?.lastSyncedAt
                    ? t.privacy.globalGlossariesLastSync.replace(
                        "{time}",
                        formatSyncTimestamp(
                          globalGlossaryStatus.lastSyncedAt,
                          lang,
                        ),
                      )
                    : t.privacy.globalGlossariesNeverSynced}
                </span>

                {globalGlossaryStatus &&
                  globalGlossaryStatus.packs.length > 0 && (
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: "4px",
                      }}
                    >
                      {globalGlossaryStatus.packs.map((pack) => (
                        <span
                          key={pack.id}
                          style={{
                            fontSize: "9.5px",
                            padding: "1px 6px",
                            borderRadius: "4px",
                            border: "1px solid rgba(255, 255, 255, 0.1)",
                            color: "#cbd5e1",
                            background: "rgba(255, 255, 255, 0.03)",
                          }}
                          title={`v${pack.version}`}
                        >
                          {lang === "sr" ? pack.nameSr : pack.nameEn} (
                          {pack.termCount})
                        </span>
                      ))}
                    </div>
                  )}
              </div>
            </div>

            <div className="s-glossary-box s-privacy-stack">
              <div className="s-glossary-top">
                <span className="s-label">{t.privacy.sectionTitle}</span>
                <button
                  id="s-btn-inspect-payload"
                  type="button"
                  className="s-mini-btn compact info"
                  onClick={handleTogglePayloadInspector}
                >
                  {showPayloadInspector
                    ? t.privacy.hidePayloadBtn
                    : t.privacy.inspectPayloadBtn}
                </button>
              </div>
              <p className="s-privacy-copy">{t.privacy.offlineGuarantee}</p>

              {samplePayloads?.telemetryDisabledByEnv && (
                <div
                  id="s-privacy-env-killswitch"
                  className="s-env-killswitch"
                  role="status"
                >
                  {t.privacy.envDisabledNotice}
                </div>
              )}

              <label className="s-toggle-card">
                <span className="s-toggle-meta">
                  <span className="s-toggle-title">
                    {t.privacy.autoSendCrashReports}
                  </span>
                  <span className="s-toggle-hint">
                    {t.privacy.autoSendCrashReportsHint}
                  </span>
                </span>
                <input
                  id="s-auto-crash-reports"
                  type="checkbox"
                  checked={effectiveCrash}
                  onChange={(e) =>
                    void updateConfig({
                      privacyConsentVersion: CURRENT_PRIVACY_CONSENT_VERSION,
                      autoSendCrashReports: e.target.checked,
                      shareAnonymousUsageMetrics: effectiveMetrics,
                      shareAnonymizedTranslationEdits: effectiveTraining,
                    })
                  }
                  hidden
                />
                <span className="s-switch" aria-hidden="true" />
              </label>

              <label className="s-toggle-card">
                <span className="s-toggle-meta">
                  <span className="s-toggle-title">
                    {t.privacy.shareAnonymousUsageMetrics}
                  </span>
                  <span className="s-toggle-hint">
                    {t.privacy.shareAnonymousUsageMetricsHint}
                  </span>
                </span>
                <input
                  id="s-share-usage-metrics"
                  type="checkbox"
                  checked={effectiveMetrics}
                  onChange={(e) =>
                    void updateConfig({
                      privacyConsentVersion: CURRENT_PRIVACY_CONSENT_VERSION,
                      autoSendCrashReports: effectiveCrash,
                      shareAnonymousUsageMetrics: e.target.checked,
                      shareAnonymizedTranslationEdits: effectiveTraining,
                    })
                  }
                  hidden
                />
                <span className="s-switch" aria-hidden="true" />
              </label>

              <label className="s-toggle-card">
                <span className="s-toggle-meta">
                  <span className="s-toggle-title">
                    {t.privacy.shareAnonymizedTranslationEdits}
                  </span>
                  <span className="s-toggle-hint">
                    {t.privacy.shareAnonymizedTranslationEditsHint}
                  </span>
                </span>
                <input
                  id="s-share-training-edits"
                  type="checkbox"
                  checked={effectiveTraining}
                  onChange={(e) =>
                    void updateConfig({
                      privacyConsentVersion: CURRENT_PRIVACY_CONSENT_VERSION,
                      autoSendCrashReports: effectiveCrash,
                      shareAnonymousUsageMetrics: effectiveMetrics,
                      shareAnonymizedTranslationEdits: e.target.checked,
                    })
                  }
                  hidden
                />
                <span className="s-switch" aria-hidden="true" />
              </label>

              <label className="s-toggle-card">
                <span className="s-toggle-meta">
                  <span className="s-toggle-title">
                    {t.privacy.autoCheckUpdates}
                  </span>
                  <span className="s-toggle-hint">
                    {t.privacy.autoCheckUpdatesHint}
                  </span>
                </span>
                <input
                  id="s-auto-check-updates"
                  type="checkbox"
                  checked={config.autoCheckUpdates !== false}
                  onChange={(e) =>
                    void updateConfig({
                      autoCheckUpdates: e.target.checked,
                    })
                  }
                  hidden
                />
                <span className="s-switch" aria-hidden="true" />
              </label>

              {showPayloadInspector && (
                <div className="s-payload-inspector">
                  {loadingPayloads ? (
                    <div className="text-[11px] text-slate-400">
                      {t.privacy.loadingPayload}
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap gap-1">
                        {(
                          [
                            ["crash", t.privacy.sampleCrashTab],
                            ["metrics", t.privacy.sampleMetricsTab],
                            ["training", t.privacy.sampleTrainingTab],
                          ] as const
                        ).map(([tabKey, label]) => (
                          <button
                            key={tabKey}
                            type="button"
                            className={`s-mini-btn compact${
                              sampleTab === tabKey ? " info" : ""
                            }`}
                            onClick={() => setSampleTab(tabKey)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <pre ref={payloadPreRef} className="s-payload-pre">
                        {JSON.stringify(
                          sampleTab === "crash"
                            ? samplePayloads?.crashReport
                            : sampleTab === "training"
                              ? samplePayloads?.trainingPair
                              : samplePayloads?.jobAndEditMetrics,
                          null,
                          2,
                        )}
                      </pre>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
