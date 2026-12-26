/**
 * Canonical 1:1 shared contract with `src-tauri/src/models.rs`.
 * All Rust structs and enums use `#[serde(rename_all = "camelCase")]`.
 */

export type StorageMode = "installed";

export interface StoragePaths {
  mode: StorageMode;
  rootDir: string;
  binDir: string;
  modelsDir: string;
  dataDir: string;
  configPath: string;
}

export type VramTier = "cpuOnly" | "vram4Gb" | "vram8Gb" | "vram12GbPlus";

export interface GpuInfo {
  hasNvidia: boolean;
  gpuName: string | null;
  vramMb: number;
  recommendedTier: VramTier;
  driverVersion?: string | null;
  cudaSupported?: boolean;
  cudaStatusNote?: string | null;
}

export type CatalogItemKind =
  | "ffmpeg"
  | "cudaRuntime"
  | "whisperBin"
  | "llamaBin"
  | "vadModel"
  | "whisperModel"
  | "llmModel";

export type ArchiveType = "zip" | "tarGz" | "raw";

export interface CatalogItem {
  id: string;
  name: string;
  kind: CatalogItemKind;
  platform: string;
  version: string;
  url: string;
  sha256: string | null;
  sizeBytes: number;
  vramTier: VramTier | null;
  targetSubdir: string;
  executableName: string | null;
  archiveType: ArchiveType;
  description: string;
  required: boolean;
}

export interface CatalogManifest {
  schemaVersion: number;
  updatedAt: string;
  items: CatalogItem[];
}

export interface InstalledComponentStatus {
  id: string;
  installed: boolean;
  path: string | null;
  sizeBytes: number;
}

export interface SetupStatus {
  platform: string;
  gpu: GpuInfo;
  storage: StoragePaths;
  components: InstalledComponentStatus[];
  coreRuntimeReady: boolean;
  hasLlmModel: boolean;
  readyForOffline: boolean;
  missingRequired: string[];
}

export interface DownloadProgressEvent {
  itemId: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  stage: string;
  message: string;
}

export type SegmentPreset = "standard" | "reels" | "custom";

export interface SegmentRules {
  preset: SegmentPreset;
  maxCharsPerLine: number;
  maxLines: number;
  minDurationMs: number;
  maxDurationMs: number;
  maxCps: number;
  splitOnSpeakerChange?: boolean;
  dialogueDashes?: boolean;
}

export type SerbianScript = "latin" | "cyrillic";

export type TranslationStyle = "natural" | "formal";

export type AddressForm = "auto" | "politeVi" | "informalTi";

export type TranslationProviderKind =
  | "localLlama"
  | "deepSeek"
  | "openAi"
  | "anthropic"
  | "gemini"
  | "openRouter"
  | "groq"
  | "mistral"
  | "xai"
  | "together"
  | "fireworks"
  | "customOpenAi";

export interface ModelPricingRate {
  inputUsdPer1m: number;
  cachedInputUsdPer1m?: number | null;
  outputUsdPer1m: number;
}

export interface ProviderModelOption {
  id: string;
  label: string;
  tier?: string | null;
  contextWindow?: number | null;
  pricing?: ModelPricingRate | null;
  isCurated?: boolean;
}

export interface ProviderDescriptorDto {
  id: TranslationProviderKind;
  displayName: string;
  wireProtocol: string;
  defaultBaseUrl?: string | null;
  defaultModel?: string | null;
  requiresApiKey: boolean;
  supportsModelDiscovery: boolean;
  apiKeyUrl?: string | null;
  curatedModels: ProviderModelOption[];
}

export interface ProviderConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  modelCount?: number | null;
  error?: string | null;
}

export interface TokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reportedCostUsd?: number | null;
}

export interface ProjectUsageSummary {
  provider: TranslationProviderKind;
  model: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  pricingKnown: boolean;
}

export interface UsageLedgerEntry {
  id: string;
  timestampEpochMs: number;
  jobId: string;
  provider: TranslationProviderKind;
  model: string;
  audioDurationMs: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  pricingKnown: boolean;
}

export interface UsageTotals {
  jobCount: number;
  audioDurationMs: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  unpricedJobCount: number;
}

export interface UsageBreakdownRow {
  provider: TranslationProviderKind;
  model: string;
  jobCount: number;
  audioDurationMs: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  pricingKnown: boolean;
}

export interface UsageLedgerSummary {
  today: UsageTotals;
  month: UsageTotals;
  allTime: UsageTotals;
  avgCostPer10MinUsd?: number | null;
  byProviderModel: UsageBreakdownRow[];
  entryCount: number;
  archivedEntryCount: number;
}

export interface MatchedGlossaryPackMeta {
  packId: string;
  packNameEn: string;
  packNameSr: string;
  packVersion: string;
  appliedTermCount: number;
}

export interface GlobalGlossaryPackSummary {
  id: string;
  nameEn: string;
  nameSr: string;
  version: string;
  keywords: string[];
  sha256: string;
  termCount: number;
}

export interface GlobalGlossarySyncStatus {
  enabled: boolean;
  cachedPackCount: number;
  lastSyncedAt: string | null;
  packs: GlobalGlossaryPackSummary[];
}

export interface CustomModelEntry {
  id: string;
  name: string;
  kind: CatalogItemKind;
  path: string;
  sizeBytes: number;
}

export interface TranslationConfig {
  provider: TranslationProviderKind;
  deepseekModel: string;
  customBaseUrl: string;
  customModel: string;
  providerModels?: Partial<Record<TranslationProviderKind, string>>;
  customPricingPer1m?: Record<string, ModelPricingRate>;
  batchSize: number;
  contextWindow: number;
}

export type ExportFormat = "srt" | "vtt" | "txt";

export type MultiClipExportMode = "unified" | "splitPerClip";

export interface ExportOptions {
  outputDir: string | null;
  saveBesideAudio: boolean;
  includeSourceSrt: boolean;
  formats: ExportFormat[];
  utf8Bom: boolean;
  multiClipMode?: MultiClipExportMode;
}

export const CURRENT_PRIVACY_CONSENT_VERSION = 1;

export interface GlossaryProfile {
  id: string;
  name: string;
  terms: Record<string, string>;
}

export interface AppConfig {
  uiLanguage: string;
  modelsDirOverride: string | null;
  activeWhisperModelId: string | null;
  activeLlmModelId: string | null;
  customModels: CustomModelEntry[];
  translation: TranslationConfig;
  defaultSegmentRules: SegmentRules;
  defaultScript: SerbianScript;
  export: ExportOptions;
  hasCompletedSetup: boolean;
  privacyConsentVersion?: number;
  autoSendCrashReports?: boolean;
  shareAnonymousUsageMetrics?: boolean;
  shareAnonymizedTranslationEdits?: boolean;
  autoCheckUpdates?: boolean;
  lastUpdateCheckEpochSec?: number;
  telemetryCohortSalt?: string;
  telemetryCohortMonth?: string;
  editorSourceFontSize?: number;
  editorTranslatedFontSize?: number;
  autoProbeOnImport?: boolean;
  autoCheckpoints?: boolean;
  followPlayhead?: boolean;
  allowLocalEncryptedVault?: boolean;
  glossaryProfiles?: GlossaryProfile[];
  activeGlossaryProfileId?: string | null;
  shortcuts?: Record<string, string>;
  autoSyncGlobalGlossaries?: boolean;
}

export interface UpdateCheckResult {
  checked: boolean;
  skippedReason: string | null;
  updateAvailable: boolean;
  currentVersion: string;
  latestVersion: string | null;
  releaseNotes: string | null;
  releaseDate: string | null;
  lastUpdateCheckEpochSec: number;
}

export interface TelemetrySamplePayloads {
  crashReport: unknown;
  jobAndEditMetrics: unknown;
  trainingPair: unknown;
  telemetryDisabledByEnv: boolean;
}

export interface TimedWord {
  startMs: number;
  endMs: number;
  text: string;
  probability: number;
  speakerChange?: boolean;
}

export interface SubtitleCue {
  id: number;
  startMs: number;
  endMs: number;
  sourceText: string;
  translatedText: string;
  translatedVariants?: Partial<Record<TranslationStyle, string>>;
  cps: number;
  warnings: string[];
  asrConfidence?: number | null;
  lowConfidenceWords?: string[];
}

export interface JobOptions {
  sourceLanguage: string;
  targetLanguage: string;
  script: SerbianScript;
  segmentRules: SegmentRules;
  glossary: Record<string, string>;
  polishSerbian: boolean;
  correctSourceAsr?: boolean;
  translationStyle?: TranslationStyle;
  addressForm?: AddressForm;
  removeFillers?: boolean;
  autoCondenseHighCps?: boolean;
  useGlobalDomainGlossary?: boolean;
  providerOverride: TranslationProviderKind | null;
}

export type JobPhase =
  | "queued"
  | "convertingAudio"
  | "transcribing"
  | "segmenting"
  | "translating"
  | "polishing"
  | "completed"
  | "cancelled"
  | "failed";

export interface TimelineAudioClip {
  clipId: string;
  audioPath: string;
  audioFileName: string;
  timelineStartMs: number;
  durationMs: number;
  gapBeforeMs: number;
}

export interface SubtitleProject {
  jobId: string;
  audioPath: string;
  audioFileName: string;
  durationMs: number;
  detectedLanguage: string | null;
  options: JobOptions;
  words: TimedWord[];
  cues: SubtitleCue[];
  phase: JobPhase;
  completedTranslationBatches: number;
  completedTranslationStyle?: TranslationStyle | null;
  topicContext?: string | null;
  timelineClips?: TimelineAudioClip[];
  lastUsage?: ProjectUsageSummary | null;
  matchedGlobalGlossaryPack?: MatchedGlossaryPackMeta | null;
  errorMessage: string | null;
  updatedAt: string;
}

export interface JobProgressEvent {
  jobId: string;
  phase: JobPhase;
  percent: number;
  detail: string;
}

export interface ExportResult {
  writtenFiles: string[];
}

export interface ApiKeyStatus {
  hasDeepSeekKey: boolean;
  hasCustomApiKey: boolean;
  providerKeys?: Partial<Record<TranslationProviderKind, boolean>>;
  storageBackend: string;
}

export interface WaveformPreviewData {
  canonicalPath: string;
  durationMs: number;
  peaks: number[];
}

export interface PlaybackMediaSource {
  streamUrl: string;
  mimeType: string;
  byteLength: number;
  canUseWebAudio: boolean;
}

export type MediaProbeStage =
  | "acoustic"
  | "asr"
  | "topic"
  | "completed"
  | "cancelled"
  | "failed";

export interface MediaProbeResult {
  jobId: string;
  audioPath: string;
  stage: MediaProbeStage;
  durationMs: number | null;
  speechRatio: number | null;
  estimatedSpeakers: number | null;
  detectedLanguage: string | null;
  topic: string | null;
  suggestedStyle: TranslationStyle | null;
  suggestedAddress?: AddressForm | null;
  error: string | null;
}

export interface BugReportRequest {
  title: string;
  description: string;
  steps: string | null;
  contact: string | null;
  includeDiagnostics: boolean;
}

export interface CrashReportRequest {
  crashKind: string;
  message: string;
  stackTrace: string | null;
  source: string | null;
}

export interface ReportSubmitResult {
  sent: boolean;
  deduplicated: boolean;
  issueNumber: number | null;
  issueUrl: string | null;
  savedLocalPath: string | null;
  error: string | null;
}

export interface DiagnosticsPreview {
  appVersion: string;
  platform: string;
  osInfo: string;
  gpuSummary: string;
  installedComponents: string[];
  logExcerpt: string;
  telemetryEndpoint: string | null;
}
