import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  AddressForm,
  ApiKeyStatus,
  AppConfig,
  BugReportRequest,
  CatalogItemKind,
  CatalogManifest,
  CrashReportRequest,
  CustomModelEntry,
  DiagnosticsPreview,
  DownloadProgressEvent,
  ExportOptions,
  ExportResult,
  GlobalGlossarySyncStatus,
  InstalledComponentStatus,
  JobOptions,
  JobProgressEvent,
  MediaProbeResult,
  PlaybackMediaSource,
  ProviderConnectionTestResult,
  ProviderDescriptorDto,
  ProviderModelOption,
  ReportSubmitResult,
  SegmentRules,
  SerbianScript,
  SetupStatus,
  SubtitleCue,
  SubtitleProject,
  TelemetrySamplePayloads,
  TimelineAudioClip,
  TranslationProviderKind,
  UpdateCheckResult,
  UsageLedgerSummary,
  WaveformPreviewData,
} from "../types/models.ts";
import { browserFallback } from "./browserFallback.ts";
import { isTauriRuntime } from "./subtitleUtils.ts";

export const DOWNLOAD_PROGRESS_EVENT = "download-progress" as const;
export const JOB_PROGRESS_EVENT = "job-progress" as const;
export const PROBE_PROGRESS_EVENT = "probe-progress" as const;
export const APP_UPDATE_PROGRESS_EVENT = "app-update-progress" as const;

export interface AppUpdateProgressEvent {
  event: "started" | "progress" | "finished";
  contentLength?: number | null;
  chunkLength?: number;
  downloadedBytes?: number;
}

// ---------------------------------------------------------------------------
// Setup & Catalog Commands
// ---------------------------------------------------------------------------

export function getSetupStatus(): Promise<SetupStatus> {
  if (!isTauriRuntime()) {
    return browserFallback.getSetupStatus();
  }
  return invoke<SetupStatus>("get_setup_status");
}

export function getCatalog(): Promise<CatalogManifest> {
  if (!isTauriRuntime()) {
    return browserFallback.getCatalog();
  }
  return invoke<CatalogManifest>("get_catalog");
}

export function installComponent(
  itemId: string,
): Promise<InstalledComponentStatus> {
  if (!isTauriRuntime()) {
    return browserFallback.installComponent(itemId);
  }
  return invoke<InstalledComponentStatus>("install_component", { itemId });
}

export function installCoreRuntime(): Promise<SetupStatus> {
  if (!isTauriRuntime()) {
    return browserFallback.installCoreRuntime();
  }
  return invoke<SetupStatus>("install_core_runtime");
}

export function installRecommendedBundle(): Promise<SetupStatus> {
  if (!isTauriRuntime()) {
    return browserFallback.installRecommendedBundle();
  }
  return invoke<SetupStatus>("install_recommended_bundle");
}

export function importCustomModel(
  sourcePath: string,
  kind: CatalogItemKind,
  name?: string | null,
): Promise<CustomModelEntry> {
  if (!isTauriRuntime()) {
    return browserFallback.importCustomModel(sourcePath, kind, name);
  }
  return invoke<CustomModelEntry>("import_custom_model", {
    sourcePath,
    kind,
    name: name ?? null,
  });
}

export function deleteModel(modelId: string): Promise<void> {
  if (!isTauriRuntime()) {
    return browserFallback.deleteModel(modelId);
  }
  return invoke<void>("delete_model", { modelId });
}

// ---------------------------------------------------------------------------
// Config & API Key Commands
// ---------------------------------------------------------------------------

export function getConfig(): Promise<AppConfig> {
  if (!isTauriRuntime()) {
    return browserFallback.getConfig();
  }
  return invoke<AppConfig>("get_config");
}

export function saveConfig(config: AppConfig): Promise<AppConfig> {
  if (!isTauriRuntime()) {
    return browserFallback.saveConfig(config);
  }
  return invoke<AppConfig>("save_config", { config });
}

export function getApiKeyStatus(): Promise<ApiKeyStatus> {
  if (!isTauriRuntime()) {
    return browserFallback.getApiKeyStatus();
  }
  return invoke<ApiKeyStatus>("get_api_key_status");
}

export function setApiKey(
  provider: TranslationProviderKind,
  apiKey: string,
): Promise<ApiKeyStatus> {
  if (!isTauriRuntime()) {
    return browserFallback.setApiKey(provider, apiKey);
  }
  return invoke<ApiKeyStatus>("set_api_key", { provider, apiKey });
}

export function clearApiKey(
  provider: TranslationProviderKind,
): Promise<ApiKeyStatus> {
  if (!isTauriRuntime()) {
    return browserFallback.clearApiKey(provider);
  }
  return invoke<ApiKeyStatus>("clear_api_key", { provider });
}

// ---------------------------------------------------------------------------
// Checkpoint Commands
// ---------------------------------------------------------------------------

export function listCheckpoints(): Promise<SubtitleProject[]> {
  if (!isTauriRuntime()) {
    return browserFallback.listCheckpoints();
  }
  return invoke<SubtitleProject[]>("list_checkpoints");
}

export function loadCheckpoint(jobId: string): Promise<SubtitleProject> {
  if (!isTauriRuntime()) {
    return browserFallback.loadCheckpoint(jobId);
  }
  return invoke<SubtitleProject>("load_checkpoint", { jobId });
}

export function saveProjectCheckpoint(project: SubtitleProject): Promise<void> {
  if (!isTauriRuntime()) {
    return browserFallback.saveProjectCheckpoint(project);
  }
  return invoke<void>("save_project_checkpoint", { project });
}

export function deleteCheckpoint(jobId: string): Promise<void> {
  if (!isTauriRuntime()) {
    return browserFallback.deleteCheckpoint(jobId);
  }
  return invoke<void>("delete_checkpoint", { jobId });
}

// ---------------------------------------------------------------------------
// Pipeline Commands
// ---------------------------------------------------------------------------

export function transcribeAudio(
  audioPath: string,
  options: JobOptions,
  jobId?: string | null,
  topicContext?: string | null,
  timelineClips?: TimelineAudioClip[] | null,
  suggestedAddress?: AddressForm | null,
): Promise<SubtitleProject> {
  if (!isTauriRuntime()) {
    return browserFallback.transcribeAudio(
      audioPath,
      options,
      jobId,
      topicContext,
      timelineClips,
      suggestedAddress,
    );
  }
  return invoke<SubtitleProject>("transcribe_audio", {
    audioPath,
    options,
    jobId: jobId ?? null,
    topicContext: topicContext ?? null,
    timelineClips: timelineClips ?? null,
    suggestedAddress: suggestedAddress ?? null,
  });
}

export function resegmentProject(
  project: SubtitleProject,
  rules: SegmentRules,
): Promise<SubtitleProject> {
  if (!isTauriRuntime()) {
    return browserFallback.resegmentProject(project, rules);
  }
  return invoke<SubtitleProject>("resegment_project", { project, rules });
}

export function translateProject(
  project: SubtitleProject,
  suggestedAddress?: AddressForm | null,
): Promise<SubtitleProject> {
  if (!isTauriRuntime()) {
    return browserFallback.translateProject(project, suggestedAddress);
  }
  return invoke<SubtitleProject>("translate_project", {
    project,
    suggestedAddress: suggestedAddress ?? null,
  });
}

export function polishProject(
  project: SubtitleProject,
): Promise<SubtitleProject> {
  if (!isTauriRuntime()) {
    return browserFallback.polishProject(project);
  }
  return invoke<SubtitleProject>("polish_project", { project });
}

export function condenseProjectCps(
  project: SubtitleProject,
): Promise<SubtitleProject> {
  if (!isTauriRuntime()) {
    return browserFallback.condenseProjectCps(project);
  }
  return invoke<SubtitleProject>("condense_project_cps", { project });
}

export function runFullPipeline(
  audioPath: string,
  options: JobOptions,
  jobId?: string | null,
  topicContext?: string | null,
  timelineClips?: TimelineAudioClip[] | null,
  suggestedAddress?: AddressForm | null,
): Promise<SubtitleProject> {
  if (!isTauriRuntime()) {
    return browserFallback.runFullPipeline(
      audioPath,
      options,
      jobId,
      topicContext,
      timelineClips,
      suggestedAddress,
    );
  }
  return invoke<SubtitleProject>("run_full_pipeline", {
    audioPath,
    options,
    jobId: jobId ?? null,
    topicContext: topicContext ?? null,
    timelineClips: timelineClips ?? null,
    suggestedAddress: suggestedAddress ?? null,
  });
}

export function runLocalLlmBatch(
  projects: SubtitleProject[],
): Promise<SubtitleProject[]> {
  if (!isTauriRuntime()) {
    return browserFallback.runLocalLlmBatch(projects);
  }
  return invoke<SubtitleProject[]>("run_local_llm_batch", { projects });
}

export function cancelJob(jobId: string): Promise<void> {
  if (!isTauriRuntime()) {
    return browserFallback.cancelJob(jobId);
  }
  return invoke<void>("cancel_job", { jobId });
}

export function importSubtitleFile(
  subtitlePath: string,
  options: JobOptions,
): Promise<SubtitleProject> {
  if (!isTauriRuntime()) {
    return browserFallback.importSubtitleFile(subtitlePath, options);
  }
  return invoke<SubtitleProject>("import_subtitle_file", {
    subtitlePath,
    options,
  });
}

export async function tryLoadCompanionSubtitles(
  audioPath: string,
  options: JobOptions,
): Promise<SubtitleProject | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<SubtitleProject | null>("try_load_companion_subtitles", {
    audioPath,
    options,
  });
}

// ---------------------------------------------------------------------------
// Script Conversion & Export Commands
// ---------------------------------------------------------------------------

export function convertCuesScript(
  cues: SubtitleCue[],
  targetScript: SerbianScript,
): Promise<SubtitleCue[]> {
  if (!isTauriRuntime()) {
    return browserFallback.convertCuesScript(cues, targetScript);
  }
  return invoke<SubtitleCue[]>("convert_cues_script", { cues, targetScript });
}

export function exportSubtitles(
  project: SubtitleProject,
  options: ExportOptions,
  skipTrainingDonation?: boolean,
): Promise<ExportResult> {
  if (!isTauriRuntime()) {
    return browserFallback.exportSubtitles(
      project,
      options,
      skipTrainingDonation,
    );
  }
  return invoke<ExportResult>("export_subtitles", {
    project,
    options,
    skipTrainingDonation: skipTrainingDonation ?? null,
  });
}

export async function readAudioPlaybackBytes(
  audioPath: string,
): Promise<ArrayBuffer> {
  if (!isTauriRuntime()) {
    return browserFallback.readAudioPlaybackBytes(audioPath);
  }
  const raw = await invoke<ArrayBuffer | number[]>(
    "read_audio_playback_bytes",
    { audioPath },
  );
  if (raw instanceof ArrayBuffer) {
    return raw;
  }
  return new Uint8Array(raw).buffer;
}

export function prepareAudioPlaybackUrl(
  audioPath: string,
): Promise<PlaybackMediaSource> {
  if (!isTauriRuntime()) {
    return browserFallback.prepareAudioPlaybackUrl(audioPath);
  }
  return invoke<PlaybackMediaSource>("prepare_audio_playback_url", {
    audioPath,
  });
}

export function prepareAudioWaveform(
  audioPath: string,
  targetBuckets?: number,
): Promise<WaveformPreviewData> {
  if (!isTauriRuntime()) {
    return browserFallback.prepareAudioWaveform(audioPath, targetBuckets);
  }
  return invoke<WaveformPreviewData>("prepare_audio_waveform", {
    audioPath,
    targetBuckets: targetBuckets ?? null,
  });
}

export function probeMediaFile(
  jobId: string,
  audioPath: string,
): Promise<MediaProbeResult> {
  if (!isTauriRuntime()) {
    return browserFallback.probeMediaFile(jobId, audioPath);
  }
  return invoke<MediaProbeResult>("probe_media_file", { jobId, audioPath });
}

export function cancelMediaProbe(jobId?: string | null): Promise<boolean> {
  if (!isTauriRuntime()) {
    return browserFallback.cancelMediaProbe(jobId);
  }
  return invoke<boolean>("cancel_media_probe", { jobId: jobId ?? null });
}

export async function setWindowMaximized(
  maximized?: boolean | null,
): Promise<boolean> {
  if (!isTauriRuntime()) {
    return Boolean(maximized);
  }
  return invoke<boolean>("set_window_maximized", {
    maximized: maximized ?? null,
  });
}

export async function openDialogPreservingMaximize(
  options: Parameters<typeof open>[0],
): Promise<Awaited<ReturnType<typeof open>>> {
  try {
    return await open(options);
  } finally {
    if (isTauriRuntime()) {
      void setWindowMaximized(true).catch(() => {});
      setTimeout(() => {
        void setWindowMaximized(true).catch(() => {});
      }, 120);
    }
  }
}

// ---------------------------------------------------------------------------
// Diagnostics, Bug Reports & Crash Telemetry Commands
// ---------------------------------------------------------------------------

export function collectDiagnosticsPreview(): Promise<DiagnosticsPreview> {
  if (!isTauriRuntime()) {
    return browserFallback.collectDiagnosticsPreview();
  }
  return invoke<DiagnosticsPreview>("collect_diagnostics_preview");
}

export function submitBugReport(
  request: BugReportRequest,
): Promise<ReportSubmitResult> {
  if (!isTauriRuntime()) {
    return browserFallback.submitBugReport(request);
  }
  return invoke<ReportSubmitResult>("submit_bug_report", { request });
}

export function submitCrashReport(
  request: CrashReportRequest,
): Promise<ReportSubmitResult> {
  if (!isTauriRuntime()) {
    return browserFallback.submitCrashReport(request);
  }
  return invoke<ReportSubmitResult>("submit_crash_report", { request });
}

export function flushPendingCrashReports(): Promise<number> {
  if (!isTauriRuntime()) {
    return browserFallback.flushPendingCrashReports();
  }
  return invoke<number>("flush_pending_crash_reports");
}

export function saveDiagnosticsLocal(): Promise<string> {
  if (!isTauriRuntime()) {
    return browserFallback.saveDiagnosticsLocal();
  }
  return invoke<string>("save_diagnostics_local");
}

// ---------------------------------------------------------------------------
// Auto-Updater & Privacy-First Telemetry Commands
// ---------------------------------------------------------------------------

export function checkAppUpdate(force: boolean): Promise<UpdateCheckResult> {
  if (!isTauriRuntime()) {
    return browserFallback.checkAppUpdate(force);
  }
  return invoke<UpdateCheckResult>("check_app_update", { force });
}

export function installAppUpdate(): Promise<boolean> {
  if (!isTauriRuntime()) {
    return browserFallback.installAppUpdate();
  }
  return invoke<boolean>("install_app_update");
}

export function getTelemetrySamplePayloads(): Promise<TelemetrySamplePayloads> {
  if (!isTauriRuntime()) {
    return browserFallback.getTelemetrySamplePayloads();
  }
  return invoke<TelemetrySamplePayloads>("get_telemetry_sample_payloads");
}

export function getProjectModifiedCueCount(jobId: string): Promise<number> {
  if (!isTauriRuntime()) {
    return browserFallback.getProjectModifiedCueCount(jobId);
  }
  return invoke<number>("get_project_modified_cue_count", { jobId });
}

// ---------------------------------------------------------------------------
// Multi-Provider AI Registry, Usage Ledger & Global Glossaries (v0.6.0)
// ---------------------------------------------------------------------------

export function listProviderDescriptors(): Promise<ProviderDescriptorDto[]> {
  if (!isTauriRuntime()) {
    return browserFallback.listProviderDescriptors();
  }
  return invoke<ProviderDescriptorDto[]>("list_provider_descriptors");
}

export function fetchProviderModels(
  provider: TranslationProviderKind,
): Promise<ProviderModelOption[]> {
  if (!isTauriRuntime()) {
    return browserFallback.fetchProviderModels(provider);
  }
  return invoke<ProviderModelOption[]>("fetch_provider_models", { provider });
}

export function testProviderConnection(
  provider: TranslationProviderKind,
  modelOverride?: string | null,
): Promise<ProviderConnectionTestResult> {
  if (!isTauriRuntime()) {
    return browserFallback.testProviderConnection(provider, modelOverride);
  }
  return invoke<ProviderConnectionTestResult>("test_provider_connection", {
    provider,
    modelOverride: modelOverride ?? null,
  });
}

export function getUsageLedgerSummary(): Promise<UsageLedgerSummary> {
  if (!isTauriRuntime()) {
    return browserFallback.getUsageLedgerSummary();
  }
  return invoke<UsageLedgerSummary>("get_usage_ledger_summary");
}

export function resetUsageLedger(): Promise<void> {
  if (!isTauriRuntime()) {
    return browserFallback.resetUsageLedger();
  }
  return invoke<void>("reset_usage_ledger");
}

export function getGlobalGlossaryStatus(): Promise<GlobalGlossarySyncStatus> {
  if (!isTauriRuntime()) {
    return browserFallback.getGlobalGlossaryStatus();
  }
  return invoke<GlobalGlossarySyncStatus>("get_global_glossary_status");
}

export function syncGlobalGlossaries(
  force: boolean,
): Promise<GlobalGlossarySyncStatus> {
  if (!isTauriRuntime()) {
    return browserFallback.syncGlobalGlossaries(force);
  }
  return invoke<GlobalGlossarySyncStatus>("sync_global_glossaries", { force });
}

// ---------------------------------------------------------------------------
// Event Subscriptions
// ---------------------------------------------------------------------------

export function onDownloadProgress(
  handler: (event: DownloadProgressEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return browserFallback.onDownloadProgress(handler);
  }
  return listen<DownloadProgressEvent>(DOWNLOAD_PROGRESS_EVENT, (event) => {
    handler(event.payload);
  });
}

export function onJobProgress(
  handler: (event: JobProgressEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return browserFallback.onJobProgress(handler);
  }
  return listen<JobProgressEvent>(JOB_PROGRESS_EVENT, (event) => {
    handler(event.payload);
  });
}

export function onProbeProgress(
  handler: (event: MediaProbeResult) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return browserFallback.onProbeProgress(handler);
  }
  return listen<MediaProbeResult>(PROBE_PROGRESS_EVENT, (event) => {
    handler(event.payload);
  });
}
