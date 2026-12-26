//! Canonical 1:1 shared contract with `src/types/models.ts`.
//! All structs and enums use `#[serde(rename_all = "camelCase")]`.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const EVENT_DOWNLOAD_PROGRESS: &str = "download-progress";
pub const EVENT_JOB_PROGRESS: &str = "job-progress";
pub const EVENT_PROBE_PROGRESS: &str = "probe-progress";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StorageMode {
    Installed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoragePaths {
    pub mode: StorageMode,
    pub root_dir: String,
    pub bin_dir: String,
    pub models_dir: String,
    pub data_dir: String,
    pub config_path: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VramTier {
    CpuOnly,
    Vram4Gb,
    Vram8Gb,
    Vram12GbPlus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuInfo {
    pub has_nvidia: bool,
    pub gpu_name: Option<String>,
    pub vram_mb: u64,
    pub recommended_tier: VramTier,
    #[serde(default)]
    pub driver_version: Option<String>,
    #[serde(default)]
    pub cuda_supported: bool,
    #[serde(default)]
    pub cuda_status_note: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CatalogItemKind {
    Ffmpeg,
    CudaRuntime,
    WhisperBin,
    LlamaBin,
    VadModel,
    WhisperModel,
    LlmModel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ArchiveType {
    Zip,
    TarGz,
    Raw,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogItem {
    pub id: String,
    pub name: String,
    pub kind: CatalogItemKind,
    pub platform: String,
    pub version: String,
    pub url: String,
    pub sha256: Option<String>,
    pub size_bytes: u64,
    pub vram_tier: Option<VramTier>,
    pub target_subdir: String,
    pub executable_name: Option<String>,
    pub archive_type: ArchiveType,
    pub description: String,
    pub required: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogManifest {
    pub schema_version: u32,
    pub updated_at: String,
    pub items: Vec<CatalogItem>,
}

impl Default for CatalogManifest {
    fn default() -> Self {
        Self {
            schema_version: 1,
            updated_at: String::new(),
            items: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledComponentStatus {
    pub id: String,
    pub installed: bool,
    pub path: Option<String>,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupStatus {
    pub platform: String,
    pub gpu: GpuInfo,
    pub storage: StoragePaths,
    pub components: Vec<InstalledComponentStatus>,
    pub core_runtime_ready: bool,
    pub has_llm_model: bool,
    pub ready_for_offline: bool,
    pub missing_required: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgressEvent {
    pub item_id: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
    pub stage: String,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum SegmentPreset {
    #[default]
    Standard,
    Reels,
    Custom,
}

fn default_split_on_speaker_change() -> bool {
    true
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentRules {
    pub preset: SegmentPreset,
    pub max_chars_per_line: u32,
    pub max_lines: u32,
    pub min_duration_ms: u64,
    pub max_duration_ms: u64,
    pub max_cps: f64,
    #[serde(default = "default_split_on_speaker_change")]
    pub split_on_speaker_change: bool,
    #[serde(default = "default_true")]
    pub dialogue_dashes: bool,
}

impl Default for SegmentRules {
    fn default() -> Self {
        Self {
            preset: SegmentPreset::Standard,
            max_chars_per_line: 42,
            max_lines: 2,
            min_duration_ms: 1000,
            max_duration_ms: 7000,
            max_cps: 17.0,
            split_on_speaker_change: default_split_on_speaker_change(),
            dialogue_dashes: true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum SerbianScript {
    #[default]
    Latin,
    Cyrillic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum TranslationStyle {
    #[default]
    Natural,
    Formal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum AddressForm {
    #[default]
    Auto,
    PoliteVi,
    InformalTi,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, Default,
)]
#[serde(rename_all = "camelCase")]
pub enum TranslationProviderKind {
    #[default]
    LocalLlama,
    DeepSeek,
    OpenAi,
    Anthropic,
    Gemini,
    OpenRouter,
    Groq,
    Mistral,
    Xai,
    Together,
    Fireworks,
    CustomOpenAi,
}

impl TranslationProviderKind {
    /// All 11 cloud providers in canonical display order (excludes `LocalLlama`).
    pub const CLOUD_PROVIDERS: [TranslationProviderKind; 11] = [
        Self::DeepSeek,
        Self::OpenAi,
        Self::Anthropic,
        Self::Gemini,
        Self::OpenRouter,
        Self::Groq,
        Self::Mistral,
        Self::Xai,
        Self::Together,
        Self::Fireworks,
        Self::CustomOpenAi,
    ];
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelPricingRate {
    pub input_usd_per_1m: f64,
    #[serde(default)]
    pub cached_input_usd_per_1m: Option<f64>,
    pub output_usd_per_1m: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelOption {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub tier: Option<String>, // "fast" | "balanced" | "flagship"
    #[serde(default)]
    pub context_window: Option<u32>,
    #[serde(default)]
    pub pricing: Option<ModelPricingRate>,
    #[serde(default)]
    pub is_curated: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDescriptorDto {
    pub id: TranslationProviderKind,
    pub display_name: String,
    pub wire_protocol: String, // "openAiChatCompletions" | "anthropicMessages"
    #[serde(default)]
    pub default_base_url: Option<String>,
    #[serde(default)]
    pub default_model: Option<String>,
    pub requires_api_key: bool,
    pub supports_model_discovery: bool,
    #[serde(default)]
    pub api_key_url: Option<String>,
    #[serde(default)]
    pub curated_models: Vec<ProviderModelOption>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConnectionTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    #[serde(default)]
    pub model_count: Option<usize>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenUsage {
    pub input_tokens: u64,
    #[serde(default)]
    pub cached_input_tokens: u64,
    pub output_tokens: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reported_cost_usd: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectUsageSummary {
    pub provider: TranslationProviderKind,
    pub model: String,
    pub input_tokens: u64,
    #[serde(default)]
    pub cached_input_tokens: u64,
    pub output_tokens: u64,
    pub estimated_cost_usd: f64,
    pub pricing_known: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageLedgerEntry {
    pub id: String,
    pub timestamp_epoch_ms: u64,
    pub job_id: String,
    pub provider: TranslationProviderKind,
    pub model: String,
    pub audio_duration_ms: u64,
    pub input_tokens: u64,
    #[serde(default)]
    pub cached_input_tokens: u64,
    pub output_tokens: u64,
    pub estimated_cost_usd: f64,
    pub pricing_known: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageTotals {
    pub job_count: u64,
    pub audio_duration_ms: u64,
    pub input_tokens: u64,
    #[serde(default)]
    pub cached_input_tokens: u64,
    pub output_tokens: u64,
    pub estimated_cost_usd: f64,
    pub unpriced_job_count: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageBreakdownRow {
    pub provider: TranslationProviderKind,
    pub model: String,
    pub job_count: u64,
    pub audio_duration_ms: u64,
    pub input_tokens: u64,
    #[serde(default)]
    pub cached_input_tokens: u64,
    pub output_tokens: u64,
    pub estimated_cost_usd: f64,
    pub pricing_known: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageLedgerSummary {
    pub today: UsageTotals,
    pub month: UsageTotals,
    pub all_time: UsageTotals,
    #[serde(default)]
    pub avg_cost_per_10_min_usd: Option<f64>,
    #[serde(default)]
    pub by_provider_model: Vec<UsageBreakdownRow>,
    pub entry_count: usize,
    pub archived_entry_count: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchedGlossaryPackMeta {
    pub pack_id: String,
    pub pack_name_en: String,
    pub pack_name_sr: String,
    pub pack_version: String,
    pub applied_term_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalGlossaryPackSummary {
    pub id: String,
    pub name_en: String,
    pub name_sr: String,
    pub version: String,
    #[serde(default)]
    pub keywords: Vec<String>,
    pub sha256: String,
    pub term_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalGlossarySyncStatus {
    pub enabled: bool,
    pub cached_pack_count: usize,
    pub last_synced_at: Option<String>,
    pub packs: Vec<GlobalGlossaryPackSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomModelEntry {
    pub id: String,
    pub name: String,
    pub kind: CatalogItemKind,
    pub path: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationConfig {
    pub provider: TranslationProviderKind,
    pub deepseek_model: String,
    pub custom_base_url: String,
    pub custom_model: String,
    #[serde(default)]
    pub provider_models: BTreeMap<TranslationProviderKind, String>,
    #[serde(default)]
    pub custom_pricing_per_1m: BTreeMap<String, ModelPricingRate>,
    pub batch_size: u32,
    pub context_window: u32,
}

impl Default for TranslationConfig {
    fn default() -> Self {
        Self {
            provider: TranslationProviderKind::LocalLlama,
            deepseek_model: "deepseek-chat".to_string(),
            custom_base_url: String::new(),
            custom_model: String::new(),
            provider_models: BTreeMap::new(),
            custom_pricing_per_1m: BTreeMap::new(),
            batch_size: 25,
            context_window: 4096,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportFormat {
    Srt,
    Vtt,
    Txt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum MultiClipExportMode {
    #[default]
    Unified,
    SplitPerClip,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    pub output_dir: Option<String>,
    pub save_beside_audio: bool,
    pub include_source_srt: bool,
    pub formats: Vec<ExportFormat>,
    pub utf8_bom: bool,
    #[serde(default)]
    pub multi_clip_mode: MultiClipExportMode,
}

impl Default for ExportOptions {
    fn default() -> Self {
        Self {
            output_dir: None,
            save_beside_audio: true,
            include_source_srt: false,
            formats: vec![ExportFormat::Srt],
            utf8_bom: false,
            multi_clip_mode: MultiClipExportMode::default(),
        }
    }
}

pub const CURRENT_PRIVACY_CONSENT_VERSION: u32 = 1;

fn default_auto_send_crash_reports() -> bool {
    false
}

fn default_auto_check_updates() -> bool {
    true
}

fn default_editor_source_font_size() -> u32 {
    19
}

fn default_editor_translated_font_size() -> u32 {
    22
}

fn default_auto_probe_on_import() -> bool {
    true
}

fn default_auto_checkpoints() -> bool {
    true
}

fn default_follow_playhead() -> bool {
    true
}

fn default_remove_fillers() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlossaryProfile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub terms: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub ui_language: String,
    pub models_dir_override: Option<String>,
    pub active_whisper_model_id: Option<String>,
    pub active_llm_model_id: Option<String>,
    pub custom_models: Vec<CustomModelEntry>,
    pub translation: TranslationConfig,
    pub default_segment_rules: SegmentRules,
    pub default_script: SerbianScript,
    pub export: ExportOptions,
    pub has_completed_setup: bool,
    #[serde(default)]
    pub privacy_consent_version: u32,
    #[serde(default = "default_auto_send_crash_reports")]
    pub auto_send_crash_reports: bool,
    #[serde(default)]
    pub share_anonymous_usage_metrics: bool,
    #[serde(default)]
    pub share_anonymized_translation_edits: bool,
    #[serde(default = "default_auto_check_updates")]
    pub auto_check_updates: bool,
    #[serde(default)]
    pub last_update_check_epoch_sec: u64,
    #[serde(default)]
    pub telemetry_cohort_salt: String,
    #[serde(default)]
    pub telemetry_cohort_month: String,
    #[serde(default = "default_editor_source_font_size")]
    pub editor_source_font_size: u32,
    #[serde(default = "default_editor_translated_font_size")]
    pub editor_translated_font_size: u32,
    #[serde(default = "default_auto_probe_on_import")]
    pub auto_probe_on_import: bool,
    #[serde(default = "default_auto_checkpoints")]
    pub auto_checkpoints: bool,
    #[serde(default = "default_follow_playhead")]
    pub follow_playhead: bool,
    #[serde(default)]
    pub allow_local_encrypted_vault: bool,
    #[serde(default)]
    pub glossary_profiles: Vec<GlossaryProfile>,
    #[serde(default)]
    pub active_glossary_profile_id: Option<String>,
    #[serde(default)]
    pub shortcuts: BTreeMap<String, String>,
    #[serde(default = "default_true")]
    pub auto_sync_global_glossaries: bool,
}

impl AppConfig {
    pub fn has_valid_privacy_consent(&self) -> bool {
        self.privacy_consent_version >= CURRENT_PRIVACY_CONSENT_VERSION
    }

    pub fn can_send_crash_reports(&self) -> bool {
        self.has_valid_privacy_consent() && self.auto_send_crash_reports
    }

    pub fn can_share_usage_metrics(&self) -> bool {
        self.has_valid_privacy_consent() && self.share_anonymous_usage_metrics
    }

    pub fn can_share_translation_edits(&self) -> bool {
        self.has_valid_privacy_consent() && self.share_anonymized_translation_edits
    }
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            ui_language: "en".to_string(),
            models_dir_override: None,
            active_whisper_model_id: None,
            active_llm_model_id: None,
            custom_models: Vec::new(),
            translation: TranslationConfig::default(),
            default_segment_rules: SegmentRules::default(),
            default_script: SerbianScript::Latin,
            export: ExportOptions::default(),
            has_completed_setup: false,
            privacy_consent_version: 0,
            auto_send_crash_reports: default_auto_send_crash_reports(),
            share_anonymous_usage_metrics: false,
            share_anonymized_translation_edits: false,
            auto_check_updates: default_auto_check_updates(),
            last_update_check_epoch_sec: 0,
            telemetry_cohort_salt: String::new(),
            telemetry_cohort_month: String::new(),
            editor_source_font_size: default_editor_source_font_size(),
            editor_translated_font_size: default_editor_translated_font_size(),
            auto_probe_on_import: default_auto_probe_on_import(),
            auto_checkpoints: default_auto_checkpoints(),
            follow_playhead: default_follow_playhead(),
            allow_local_encrypted_vault: false,
            glossary_profiles: Vec::new(),
            active_glossary_profile_id: None,
            shortcuts: BTreeMap::new(),
            auto_sync_global_glossaries: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimedWord {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
    #[serde(default)]
    pub probability: f64,
    #[serde(default)]
    pub speaker_change: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleCue {
    pub id: u32,
    pub start_ms: u64,
    pub end_ms: u64,
    pub source_text: String,
    pub translated_text: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub translated_variants: BTreeMap<TranslationStyle, String>,
    pub cps: f64,
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asr_confidence: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub low_confidence_words: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobOptions {
    pub source_language: String,
    pub target_language: String,
    pub script: SerbianScript,
    pub segment_rules: SegmentRules,
    pub glossary: BTreeMap<String, String>,
    pub polish_serbian: bool,
    #[serde(default)]
    pub correct_source_asr: bool,
    #[serde(default)]
    pub translation_style: TranslationStyle,
    #[serde(default)]
    pub address_form: AddressForm,
    #[serde(default = "default_remove_fillers")]
    pub remove_fillers: bool,
    #[serde(default)]
    pub auto_condense_high_cps: bool,
    #[serde(default = "default_true")]
    pub use_global_domain_glossary: bool,
    pub provider_override: Option<TranslationProviderKind>,
}

impl Default for JobOptions {
    fn default() -> Self {
        Self {
            source_language: "auto".to_string(),
            target_language: "sr".to_string(),
            script: SerbianScript::Latin,
            segment_rules: SegmentRules::default(),
            glossary: BTreeMap::new(),
            polish_serbian: true,
            correct_source_asr: false,
            translation_style: TranslationStyle::default(),
            address_form: AddressForm::default(),
            remove_fillers: default_remove_fillers(),
            auto_condense_high_cps: false,
            use_global_domain_glossary: true,
            provider_override: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum JobPhase {
    Queued,
    ConvertingAudio,
    Transcribing,
    Segmenting,
    Translating,
    Polishing,
    Completed,
    Cancelled,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineAudioClip {
    pub clip_id: String,
    pub audio_path: String,
    pub audio_file_name: String,
    pub timeline_start_ms: u64,
    pub duration_ms: u64,
    #[serde(default)]
    pub gap_before_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleProject {
    pub job_id: String,
    pub audio_path: String,
    pub audio_file_name: String,
    pub duration_ms: u64,
    pub detected_language: Option<String>,
    pub options: JobOptions,
    pub words: Vec<TimedWord>,
    pub cues: Vec<SubtitleCue>,
    pub phase: JobPhase,
    pub completed_translation_batches: u32,
    #[serde(default)]
    pub topic_context: Option<String>,
    #[serde(default)]
    pub completed_translation_style: Option<TranslationStyle>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub timeline_clips: Vec<TimelineAudioClip>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_usage: Option<ProjectUsageSummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub matched_global_glossary_pack: Option<MatchedGlossaryPackMeta>,
    pub error_message: Option<String>,
    pub updated_at: String,
}

/// Returns the effective clip sequence for `project`, synthesizing a 1-clip entry from
/// `audio_path` / `audio_file_name` / `duration_ms` for legacy single-file checkpoints.
pub fn effective_timeline_clips(project: &SubtitleProject) -> Vec<TimelineAudioClip> {
    if !project.timeline_clips.is_empty() {
        return project.timeline_clips.clone();
    }
    if project.audio_path.trim().is_empty() {
        return Vec::new();
    }
    let audio_file_name = if !project.audio_file_name.trim().is_empty() {
        project.audio_file_name.clone()
    } else {
        std::path::Path::new(&project.audio_path)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("audio")
            .to_string()
    };
    vec![TimelineAudioClip {
        clip_id: format!("{}-clip-0", project.job_id),
        audio_path: project.audio_path.clone(),
        audio_file_name,
        timeline_start_ms: 0,
        duration_ms: project.duration_ms,
        gap_before_ms: 0,
    }]
}

/// Recomputes each clip's `timeline_start_ms` magnetically (`prev_end_ms + clip.gap_before_ms`).
pub fn recompute_magnetic_clip_offsets(clips: &mut [TimelineAudioClip]) {
    let mut cursor_ms = 0u64;
    for clip in clips.iter_mut() {
        cursor_ms = cursor_ms.saturating_add(clip.gap_before_ms);
        clip.timeline_start_ms = cursor_ms;
        cursor_ms = cursor_ms.saturating_add(clip.duration_ms);
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobProgressEvent {
    pub job_id: String,
    pub phase: JobPhase,
    pub percent: f64,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub written_files: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyStatus {
    pub has_deep_seek_key: bool,
    pub has_custom_api_key: bool,
    #[serde(default)]
    pub provider_keys: BTreeMap<TranslationProviderKind, bool>,
    pub storage_backend: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveformPreviewData {
    pub canonical_path: String,
    pub duration_ms: u64,
    pub peaks: Vec<f32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackMediaSource {
    pub stream_url: String,
    pub mime_type: String,
    pub byte_length: u64,
    pub can_use_web_audio: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaProbeResult {
    pub job_id: String,
    pub audio_path: String,
    pub stage: String,
    pub duration_ms: Option<u64>,
    pub speech_ratio: Option<f64>,
    pub estimated_speakers: Option<u32>,
    pub detected_language: Option<String>,
    pub topic: Option<String>,
    pub suggested_style: Option<TranslationStyle>,
    #[serde(default)]
    pub suggested_address: Option<AddressForm>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BugReportRequest {
    pub title: String,
    pub description: String,
    #[serde(default)]
    pub steps: Option<String>,
    #[serde(default)]
    pub contact: Option<String>,
    #[serde(default)]
    pub include_diagnostics: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashReportRequest {
    pub crash_kind: String,
    pub message: String,
    #[serde(default)]
    pub stack_trace: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportSubmitResult {
    pub sent: bool,
    pub deduplicated: bool,
    pub issue_number: Option<u64>,
    pub issue_url: Option<String>,
    pub saved_local_path: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsPreview {
    pub app_version: String,
    pub platform: String,
    pub os_info: String,
    pub gpu_summary: String,
    pub installed_components: Vec<String>,
    pub log_excerpt: String,
    pub telemetry_endpoint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobMetricsPayload {
    pub app_version: String,
    pub os: String,
    pub gpu_tier: String,
    pub whisper_backend: String,
    pub whisper_model_id: String,
    pub llm_provider: String,
    pub llm_model_id: String,
    pub audio_duration_ms: u64,
    pub whisper_elapsed_ms: u64,
    pub diarizer_elapsed_ms: u64,
    pub llm_elapsed_ms: u64,
    pub asr_rtf: f64,
    pub llm_rtf: f64,
    pub oom_cpu_fallback: bool,
    pub batch_subdivision_retries: u32,
    pub cue_count: u32,
    pub source_lang: String,
    pub target_lang: String,
    pub translation_style: String,
    pub address_form: String,
    pub preset: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub checked: bool,
    pub skipped_reason: Option<String>,
    pub update_available: bool,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub release_notes: Option<String>,
    pub release_date: Option<String>,
    pub last_update_check_epoch_sec: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetrySamplePayloads {
    pub crash_report: serde_json::Value,
    pub job_and_edit_metrics: serde_json::Value,
    pub training_pair: serde_json::Value,
    pub telemetry_disabled_by_env: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn enum_camel_case_serialization_matches_ts_contract() {
        assert_eq!(serde_json::to_value(StorageMode::Installed).unwrap(), json!("installed"));

        assert_eq!(serde_json::to_value(VramTier::CpuOnly).unwrap(), json!("cpuOnly"));
        assert_eq!(serde_json::to_value(VramTier::Vram4Gb).unwrap(), json!("vram4Gb"));
        assert_eq!(serde_json::to_value(VramTier::Vram8Gb).unwrap(), json!("vram8Gb"));
        assert_eq!(serde_json::to_value(VramTier::Vram12GbPlus).unwrap(), json!("vram12GbPlus"));

        assert_eq!(serde_json::to_value(CatalogItemKind::Ffmpeg).unwrap(), json!("ffmpeg"));
        assert_eq!(serde_json::to_value(CatalogItemKind::CudaRuntime).unwrap(), json!("cudaRuntime"));
        assert_eq!(serde_json::to_value(CatalogItemKind::WhisperBin).unwrap(), json!("whisperBin"));
        assert_eq!(serde_json::to_value(CatalogItemKind::LlamaBin).unwrap(), json!("llamaBin"));
        assert_eq!(serde_json::to_value(CatalogItemKind::VadModel).unwrap(), json!("vadModel"));
        assert_eq!(serde_json::to_value(CatalogItemKind::WhisperModel).unwrap(), json!("whisperModel"));
        assert_eq!(serde_json::to_value(CatalogItemKind::LlmModel).unwrap(), json!("llmModel"));

        assert_eq!(serde_json::to_value(ArchiveType::Zip).unwrap(), json!("zip"));
        assert_eq!(serde_json::to_value(ArchiveType::TarGz).unwrap(), json!("tarGz"));
        assert_eq!(serde_json::to_value(ArchiveType::Raw).unwrap(), json!("raw"));

        assert_eq!(serde_json::to_value(SegmentPreset::Standard).unwrap(), json!("standard"));
        assert_eq!(serde_json::to_value(SegmentPreset::Reels).unwrap(), json!("reels"));
        assert_eq!(serde_json::to_value(SegmentPreset::Custom).unwrap(), json!("custom"));

        assert_eq!(serde_json::to_value(SerbianScript::Latin).unwrap(), json!("latin"));
        assert_eq!(serde_json::to_value(SerbianScript::Cyrillic).unwrap(), json!("cyrillic"));

        assert_eq!(TranslationStyle::default(), TranslationStyle::Natural);
        assert_eq!(serde_json::to_value(TranslationStyle::Natural).unwrap(), json!("natural"));
        assert_eq!(serde_json::to_value(TranslationStyle::Formal).unwrap(), json!("formal"));
        assert_eq!(
            serde_json::from_value::<TranslationStyle>(json!("natural")).unwrap(),
            TranslationStyle::Natural
        );
        assert_eq!(
            serde_json::from_value::<TranslationStyle>(json!("formal")).unwrap(),
            TranslationStyle::Formal
        );

        assert_eq!(serde_json::to_value(TranslationProviderKind::LocalLlama).unwrap(), json!("localLlama"));
        assert_eq!(serde_json::to_value(TranslationProviderKind::DeepSeek).unwrap(), json!("deepSeek"));
        assert_eq!(serde_json::to_value(TranslationProviderKind::OpenAi).unwrap(), json!("openAi"));
        assert_eq!(serde_json::to_value(TranslationProviderKind::Anthropic).unwrap(), json!("anthropic"));
        assert_eq!(serde_json::to_value(TranslationProviderKind::Gemini).unwrap(), json!("gemini"));
        assert_eq!(serde_json::to_value(TranslationProviderKind::OpenRouter).unwrap(), json!("openRouter"));
        assert_eq!(serde_json::to_value(TranslationProviderKind::Groq).unwrap(), json!("groq"));
        assert_eq!(serde_json::to_value(TranslationProviderKind::Mistral).unwrap(), json!("mistral"));
        assert_eq!(serde_json::to_value(TranslationProviderKind::Xai).unwrap(), json!("xai"));
        assert_eq!(serde_json::to_value(TranslationProviderKind::Together).unwrap(), json!("together"));
        assert_eq!(serde_json::to_value(TranslationProviderKind::Fireworks).unwrap(), json!("fireworks"));
        assert_eq!(serde_json::to_value(TranslationProviderKind::CustomOpenAi).unwrap(), json!("customOpenAi"));
        assert_eq!(TranslationProviderKind::CLOUD_PROVIDERS.len(), 11);
        assert!(!TranslationProviderKind::CLOUD_PROVIDERS.contains(&TranslationProviderKind::LocalLlama));

        assert_eq!(serde_json::to_value(ExportFormat::Srt).unwrap(), json!("srt"));
        assert_eq!(serde_json::to_value(ExportFormat::Vtt).unwrap(), json!("vtt"));
        assert_eq!(serde_json::to_value(ExportFormat::Txt).unwrap(), json!("txt"));

        assert_eq!(serde_json::to_value(JobPhase::Queued).unwrap(), json!("queued"));
        assert_eq!(serde_json::to_value(JobPhase::ConvertingAudio).unwrap(), json!("convertingAudio"));
        assert_eq!(serde_json::to_value(JobPhase::Transcribing).unwrap(), json!("transcribing"));
        assert_eq!(serde_json::to_value(JobPhase::Segmenting).unwrap(), json!("segmenting"));
        assert_eq!(serde_json::to_value(JobPhase::Translating).unwrap(), json!("translating"));
        assert_eq!(serde_json::to_value(JobPhase::Polishing).unwrap(), json!("polishing"));
        assert_eq!(serde_json::to_value(JobPhase::Completed).unwrap(), json!("completed"));
        assert_eq!(serde_json::to_value(JobPhase::Cancelled).unwrap(), json!("cancelled"));
        assert_eq!(serde_json::to_value(JobPhase::Failed).unwrap(), json!("failed"));
    }

    #[test]
    fn key_field_names_match_ts_contract() {
        let cfg = serde_json::to_value(TranslationConfig::default()).unwrap();
        assert!(cfg.get("deepseekModel").is_some());
        assert!(cfg.get("customBaseUrl").is_some());
        assert!(cfg.get("customModel").is_some());
        assert!(cfg.get("batchSize").is_some());
        assert!(cfg.get("contextWindow").is_some());

        let mut provider_keys = BTreeMap::new();
        provider_keys.insert(TranslationProviderKind::DeepSeek, true);
        provider_keys.insert(TranslationProviderKind::CustomOpenAi, false);
        let keys = serde_json::to_value(ApiKeyStatus {
            has_deep_seek_key: true,
            has_custom_api_key: false,
            provider_keys,
            storage_backend: "keyring".to_string(),
        })
        .unwrap();
        assert!(keys.get("hasDeepSeekKey").is_some());
        assert!(keys.get("hasCustomApiKey").is_some());
        assert!(keys.get("providerKeys").is_some());
        assert!(keys.get("storageBackend").is_some());

        let opts = serde_json::to_value(JobOptions::default()).unwrap();
        assert_eq!(opts.get("correctSourceAsr"), Some(&json!(false)));
        assert_eq!(opts.get("translationStyle"), Some(&json!("natural")));
        assert_eq!(
            opts.get("segmentRules")
                .and_then(|r| r.get("splitOnSpeakerChange")),
            Some(&json!(true))
        );

        // Legacy TimedWord JSON without `speakerChange` must deserialize with false and round-trip camelCase
        let legacy_word_json = json!({
            "startMs": 100,
            "endMs": 450,
            "text": "Zdravo",
            "probability": 0.98
        });
        let legacy_word: TimedWord = serde_json::from_value(legacy_word_json).unwrap();
        assert!(!legacy_word.speaker_change);
        assert_eq!(
            serde_json::to_value(&legacy_word).unwrap().get("speakerChange"),
            Some(&json!(false))
        );
        let turn_word: TimedWord = serde_json::from_value(json!({
            "startMs": 700,
            "endMs": 1050,
            "text": "Dobro",
            "probability": 0.97,
            "speakerChange": true
        }))
        .unwrap();
        assert!(turn_word.speaker_change);
        assert_eq!(
            serde_json::to_value(&turn_word).unwrap().get("speakerChange"),
            Some(&json!(true))
        );

        // Legacy SegmentRules JSON without `splitOnSpeakerChange` must deserialize with true and round-trip camelCase
        let legacy_rules_json = json!({
            "preset": "standard",
            "maxCharsPerLine": 42,
            "maxLines": 2,
            "minDurationMs": 1000,
            "maxDurationMs": 7000,
            "maxCps": 17.0
        });
        let legacy_rules: SegmentRules = serde_json::from_value(legacy_rules_json.clone()).unwrap();
        assert!(legacy_rules.split_on_speaker_change);
        assert_eq!(
            serde_json::to_value(&legacy_rules)
                .unwrap()
                .get("splitOnSpeakerChange"),
            Some(&json!(true))
        );
        let disabled_rules: SegmentRules = serde_json::from_value(json!({
            "preset": "reels",
            "maxCharsPerLine": 20,
            "maxLines": 1,
            "minDurationMs": 600,
            "maxDurationMs": 3500,
            "maxCps": 18.0,
            "splitOnSpeakerChange": false
        }))
        .unwrap();
        assert!(!disabled_rules.split_on_speaker_change);
        assert_eq!(
            serde_json::to_value(&disabled_rules)
                .unwrap()
                .get("splitOnSpeakerChange"),
            Some(&json!(false))
        );

        // Legacy JobOptions JSON omitting `correctSourceAsr`, `translationStyle`, and `segmentRules.splitOnSpeakerChange`
        let legacy_json = json!({
            "sourceLanguage": "en",
            "targetLanguage": "sr",
            "script": "latin",
            "segmentRules": legacy_rules_json,
            "glossary": {},
            "polishSerbian": true,
            "providerOverride": null
        });
        let deserialized: JobOptions = serde_json::from_value(legacy_json).unwrap();
        assert!(!deserialized.correct_source_asr);
        assert_eq!(deserialized.translation_style, TranslationStyle::Natural);
        assert!(deserialized.segment_rules.split_on_speaker_change);
        let roundtrip_opts = serde_json::to_value(&deserialized).unwrap();
        assert_eq!(roundtrip_opts.get("translationStyle"), Some(&json!("natural")));
        assert_eq!(
            roundtrip_opts
                .get("segmentRules")
                .and_then(|r| r.get("splitOnSpeakerChange")),
            Some(&json!(true))
        );

        let formal_opts = JobOptions {
            translation_style: TranslationStyle::Formal,
            segment_rules: disabled_rules,
            ..JobOptions::default()
        };
        let formal_val = serde_json::to_value(&formal_opts).unwrap();
        assert_eq!(formal_val.get("translationStyle"), Some(&json!("formal")));
        assert_eq!(
            serde_json::from_value::<JobOptions>(formal_val).unwrap(),
            formal_opts
        );

        // Legacy AppConfig JSON without `autoSendCrashReports` or `privacyConsentVersion`
        // must deserialize with both disabled (`false` / `0`) for GDPR explicit opt-in compliance
        let legacy_cfg_json = json!({
            "uiLanguage": "sr",
            "modelsDirOverride": null,
            "activeWhisperModelId": null,
            "activeLlmModelId": null,
            "customModels": [],
            "translation": TranslationConfig::default(),
            "defaultSegmentRules": SegmentRules::default(),
            "defaultScript": "latin",
            "export": ExportOptions::default(),
            "hasCompletedSetup": true
        });
        let legacy_cfg: AppConfig = serde_json::from_value(legacy_cfg_json).unwrap();
        assert_eq!(legacy_cfg.privacy_consent_version, 0);
        assert!(!legacy_cfg.auto_send_crash_reports);
        assert!(!legacy_cfg.share_anonymous_usage_metrics);
        assert!(!legacy_cfg.share_anonymized_translation_edits);
        assert!(legacy_cfg.auto_check_updates);
        assert_eq!(legacy_cfg.last_update_check_epoch_sec, 0);
        assert!(!legacy_cfg.can_send_crash_reports());
        assert!(!legacy_cfg.can_share_usage_metrics());
        assert!(!legacy_cfg.can_share_translation_edits());
        let cfg_val = serde_json::to_value(&legacy_cfg).unwrap();
        assert_eq!(cfg_val.get("privacyConsentVersion"), Some(&json!(0)));
        assert_eq!(cfg_val.get("autoSendCrashReports"), Some(&json!(false)));
        assert_eq!(cfg_val.get("shareAnonymousUsageMetrics"), Some(&json!(false)));
        assert_eq!(cfg_val.get("shareAnonymizedTranslationEdits"), Some(&json!(false)));
        assert_eq!(cfg_val.get("autoCheckUpdates"), Some(&json!(true)));
        assert_eq!(cfg_val.get("lastUpdateCheckEpochSec"), Some(&json!(0)));

        // v0.4.0 upgrader with autoSendCrashReports: true but privacyConsentVersion: 0
        // MUST NOT be allowed to send crash reports until confirming consent in v0.5.0
        let v040_upgrader_cfg: AppConfig = serde_json::from_value(json!({
            "uiLanguage": "en",
            "modelsDirOverride": null,
            "activeWhisperModelId": null,
            "activeLlmModelId": null,
            "customModels": [],
            "translation": TranslationConfig::default(),
            "defaultSegmentRules": SegmentRules::default(),
            "defaultScript": "latin",
            "export": ExportOptions::default(),
            "hasCompletedSetup": true,
            "autoSendCrashReports": true
        }))
        .unwrap();
        assert!(v040_upgrader_cfg.auto_send_crash_reports);
        assert_eq!(v040_upgrader_cfg.privacy_consent_version, 0);
        assert!(!v040_upgrader_cfg.can_send_crash_reports());

        let mut consented_cfg = v040_upgrader_cfg;
        consented_cfg.privacy_consent_version = CURRENT_PRIVACY_CONSENT_VERSION;
        consented_cfg.share_anonymous_usage_metrics = true;
        consented_cfg.share_anonymized_translation_edits = true;
        assert!(consented_cfg.can_send_crash_reports());
        assert!(consented_cfg.can_share_usage_metrics());
        assert!(consented_cfg.can_share_translation_edits());

        // Legacy GpuInfo JSON without new CUDA fields must deserialize cleanly
        let legacy_gpu_json = json!({
            "hasNvidia": true,
            "gpuName": "NVIDIA GeForce RTX 4060",
            "vramMb": 8188,
            "recommendedTier": "vram8Gb"
        });
        let legacy_gpu: GpuInfo = serde_json::from_value(legacy_gpu_json).unwrap();
        assert_eq!(legacy_gpu.driver_version, None);
        assert!(!legacy_gpu.cuda_supported);
        assert_eq!(legacy_gpu.cuda_status_note, None);

        let bug_req = serde_json::to_value(BugReportRequest {
            title: "Crash on export".to_string(),
            description: "Export failed".to_string(),
            steps: Some("1. Click export".to_string()),
            contact: None,
            include_diagnostics: true,
        })
        .unwrap();
        assert_eq!(bug_req.get("includeDiagnostics"), Some(&json!(true)));

        let crash_req = serde_json::to_value(CrashReportRequest {
            crash_kind: "react_error".to_string(),
            message: "Boom".to_string(),
            stack_trace: Some("at App".to_string()),
            source: Some("ErrorBoundary".to_string()),
        })
        .unwrap();
        assert_eq!(crash_req.get("crashKind"), Some(&json!("react_error")));
        assert_eq!(crash_req.get("stackTrace"), Some(&json!("at App")));

        let submit_res = serde_json::to_value(ReportSubmitResult {
            sent: true,
            deduplicated: false,
            issue_number: Some(42),
            issue_url: Some("https://github.com/Gruya13/EasySRT-Studio/issues/42".to_string()),
            saved_local_path: None,
            error: None,
        })
        .unwrap();
        assert_eq!(submit_res.get("issueNumber"), Some(&json!(42)));
        assert!(submit_res.get("issueUrl").is_some());
        assert!(submit_res.get("savedLocalPath").is_some());

        let preview = serde_json::to_value(DiagnosticsPreview {
            app_version: "0.3.0".to_string(),
            platform: "windows-x64".to_string(),
            os_info: "windows / x86_64".to_string(),
            gpu_summary: "RTX 4060".to_string(),
            installed_components: vec!["ffmpeg-win-x64".to_string()],
            log_excerpt: "ok".to_string(),
            telemetry_endpoint: None,
        })
        .unwrap();
        assert_eq!(preview.get("appVersion"), Some(&json!("0.3.0")));
        assert!(preview.get("osInfo").is_some());
        assert!(preview.get("gpuSummary").is_some());
        assert!(preview.get("installedComponents").is_some());
        assert!(preview.get("logExcerpt").is_some());
        assert!(preview.get("telemetryEndpoint").is_some());
    }

    #[test]
    fn v040_models_preserve_backward_compat_and_camel_case_roundtrip() {
        assert_eq!(EVENT_PROBE_PROGRESS, "probe-progress");
        assert!(TranslationStyle::Natural < TranslationStyle::Formal);

        // 1. Legacy AppConfig without v0.4.0 fields must deserialize with exact defaults
        let legacy_cfg_json = json!({
            "uiLanguage": "sr",
            "modelsDirOverride": null,
            "activeWhisperModelId": null,
            "activeLlmModelId": null,
            "customModels": [],
            "translation": TranslationConfig::default(),
            "defaultSegmentRules": SegmentRules::default(),
            "defaultScript": "latin",
            "export": ExportOptions::default(),
            "hasCompletedSetup": true
        });
        let legacy_cfg: AppConfig = serde_json::from_value(legacy_cfg_json).unwrap();
        assert_eq!(legacy_cfg.editor_source_font_size, 19);
        assert_eq!(legacy_cfg.editor_translated_font_size, 22);
        assert!(legacy_cfg.auto_probe_on_import);
        assert!(legacy_cfg.auto_checkpoints);
        assert!(legacy_cfg.follow_playhead);
        assert!(!legacy_cfg.allow_local_encrypted_vault);

        let cfg_val = serde_json::to_value(&legacy_cfg).unwrap();
        assert_eq!(cfg_val.get("editorSourceFontSize"), Some(&json!(19)));
        assert_eq!(cfg_val.get("editorTranslatedFontSize"), Some(&json!(22)));
        assert_eq!(cfg_val.get("autoProbeOnImport"), Some(&json!(true)));
        assert_eq!(cfg_val.get("autoCheckpoints"), Some(&json!(true)));
        assert_eq!(cfg_val.get("followPlayhead"), Some(&json!(true)));
        assert_eq!(cfg_val.get("allowLocalEncryptedVault"), Some(&json!(false)));

        // 2. Legacy SubtitleProject checkpoint (v0.3.x) without removeFillers, translatedVariants,
        //    topicContext, or completedTranslationStyle
        let legacy_project_json = json!({
            "jobId": "legacy-job-01",
            "audioPath": "/tmp/episode.mp3",
            "audioFileName": "episode.mp3",
            "durationMs": 5000,
            "detectedLanguage": "en",
            "options": {
                "sourceLanguage": "en",
                "targetLanguage": "sr",
                "script": "latin",
                "segmentRules": {
                    "preset": "standard",
                    "maxCharsPerLine": 42,
                    "maxLines": 2,
                    "minDurationMs": 1000,
                    "maxDurationMs": 7000,
                    "maxCps": 17.0
                },
                "glossary": {},
                "polishSerbian": true,
                "providerOverride": null
            },
            "words": [],
            "cues": [
                {
                    "id": 1,
                    "startMs": 0,
                    "endMs": 2000,
                    "sourceText": "Hello world.",
                    "translatedText": "Zdravo svete.",
                    "cps": 6.5,
                    "warnings": []
                }
            ],
            "phase": "completed",
            "completedTranslationBatches": 1,
            "errorMessage": null,
            "updatedAt": "2026-11-22T12:00:00Z"
        });
        let legacy_project: SubtitleProject = serde_json::from_value(legacy_project_json).unwrap();
        assert!(legacy_project.options.remove_fillers);
        assert_eq!(legacy_project.options.address_form, AddressForm::Auto);
        assert_eq!(legacy_project.topic_context, None);
        assert_eq!(legacy_project.completed_translation_style, None);
        assert!(legacy_project.cues[0].translated_variants.is_empty());

        // Empty `translatedVariants` must be omitted on serialization
        let empty_cue_val = serde_json::to_value(&legacy_project.cues[0]).unwrap();
        assert!(empty_cue_val.get("translatedVariants").is_none());

        // Populated `translatedVariants`, `topicContext`, `completedTranslationStyle` round-trip cleanly
        let mut v040_project = legacy_project;
        v040_project.topic_context = Some("Tehnološki podkast o AI".to_string());
        v040_project.completed_translation_style = Some(TranslationStyle::Formal);
        v040_project.options.remove_fillers = false;
        v040_project.cues[0]
            .translated_variants
            .insert(TranslationStyle::Natural, "Ćao svima.".to_string());
        v040_project.cues[0]
            .translated_variants
            .insert(TranslationStyle::Formal, "Pozdrav svima.".to_string());

        let v040_val = serde_json::to_value(&v040_project).unwrap();
        assert_eq!(
            v040_val.get("topicContext"),
            Some(&json!("Tehnološki podkast o AI"))
        );
        assert_eq!(
            v040_val.get("completedTranslationStyle"),
            Some(&json!("formal"))
        );
        assert_eq!(
            v040_val["options"].get("removeFillers"),
            Some(&json!(false))
        );
        assert_eq!(
            v040_val["cues"][0]["translatedVariants"].get("natural"),
            Some(&json!("Ćao svima."))
        );
        assert_eq!(
            v040_val["cues"][0]["translatedVariants"].get("formal"),
            Some(&json!("Pozdrav svima."))
        );
        let roundtripped: SubtitleProject = serde_json::from_value(v040_val).unwrap();
        assert_eq!(roundtripped, v040_project);

        // 3. WaveformPreviewData & MediaProbeResult camelCase contract
        let wf = WaveformPreviewData {
            canonical_path: "/home/user/clip.mp3".to_string(),
            duration_ms: 12_345,
            peaks: vec![0.0, 0.5, 1.0],
        };
        let wf_val = serde_json::to_value(&wf).unwrap();
        assert_eq!(
            wf_val.get("canonicalPath"),
            Some(&json!("/home/user/clip.mp3"))
        );
        assert_eq!(wf_val.get("durationMs"), Some(&json!(12_345)));
        assert_eq!(wf_val.get("peaks"), Some(&json!([0.0, 0.5, 1.0])));
        assert_eq!(
            serde_json::from_value::<WaveformPreviewData>(wf_val).unwrap(),
            wf
        );

        let probe = MediaProbeResult {
            job_id: "job-probe-1".to_string(),
            audio_path: "/home/user/clip.mp3".to_string(),
            stage: "completed".to_string(),
            duration_ms: Some(90_000),
            speech_ratio: Some(0.84),
            estimated_speakers: Some(2),
            detected_language: Some("en".to_string()),
            topic: Some("AI engineering interview".to_string()),
            suggested_style: Some(TranslationStyle::Natural),
            suggested_address: Some(AddressForm::PoliteVi),
            error: None,
        };
        let probe_val = serde_json::to_value(&probe).unwrap();
        assert_eq!(probe_val.get("suggestedAddress"), Some(&json!("politeVi")));
        assert_eq!(probe_val.get("jobId"), Some(&json!("job-probe-1")));
        assert_eq!(
            probe_val.get("audioPath"),
            Some(&json!("/home/user/clip.mp3"))
        );
        assert_eq!(probe_val.get("stage"), Some(&json!("completed")));
        assert_eq!(probe_val.get("durationMs"), Some(&json!(90_000)));
        assert_eq!(probe_val.get("speechRatio"), Some(&json!(0.84)));
        assert_eq!(probe_val.get("estimatedSpeakers"), Some(&json!(2)));
        assert_eq!(probe_val.get("detectedLanguage"), Some(&json!("en")));
        assert_eq!(
            probe_val.get("topic"),
            Some(&json!("AI engineering interview"))
        );
        assert_eq!(probe_val.get("suggestedStyle"), Some(&json!("natural")));
        assert!(probe_val.get("error").is_some());
        assert_eq!(
            serde_json::from_value::<MediaProbeResult>(probe_val).unwrap(),
            probe
        );

        let playback_src = PlaybackMediaSource {
            stream_url: "http://127.0.0.1:41234/media/tok/id".to_string(),
            mime_type: "audio/mpeg".to_string(),
            byte_length: 52_687_916,
            can_use_web_audio: false,
        };
        let playback_val = serde_json::to_value(&playback_src).unwrap();
        assert_eq!(
            playback_val.get("streamUrl"),
            Some(&json!("http://127.0.0.1:41234/media/tok/id"))
        );
        assert_eq!(playback_val.get("mimeType"), Some(&json!("audio/mpeg")));
        assert_eq!(playback_val.get("byteLength"), Some(&json!(52_687_916)));
        assert_eq!(playback_val.get("canUseWebAudio"), Some(&json!(false)));
        assert_eq!(
            serde_json::from_value::<PlaybackMediaSource>(playback_val).unwrap(),
            playback_src
        );
    }

    #[test]
    fn v060_multiclip_and_dialogue_dashes_contracts_and_legacy_compat() {
        // 1. SegmentRules.dialogue_dashes defaults to true (even when omitted in legacy JSON)
        let default_rules = SegmentRules::default();
        assert!(default_rules.dialogue_dashes);

        let legacy_rules: SegmentRules = serde_json::from_value(json!({
            "preset": "standard",
            "maxCharsPerLine": 42,
            "maxLines": 2,
            "minDurationMs": 1000,
            "maxDurationMs": 7000,
            "maxCps": 17.0
        }))
        .unwrap();
        assert!(legacy_rules.dialogue_dashes);
        assert_eq!(
            serde_json::to_value(&legacy_rules).unwrap().get("dialogueDashes"),
            Some(&json!(true))
        );

        let disabled_dashes: SegmentRules = serde_json::from_value(json!({
            "preset": "standard",
            "maxCharsPerLine": 42,
            "maxLines": 2,
            "minDurationMs": 1000,
            "maxDurationMs": 7000,
            "maxCps": 17.0,
            "dialogueDashes": false
        }))
        .unwrap();
        assert!(!disabled_dashes.dialogue_dashes);

        // 2. MultiClipExportMode camelCase + ExportOptions backward compat
        assert_eq!(MultiClipExportMode::default(), MultiClipExportMode::Unified);
        assert_eq!(
            serde_json::to_value(MultiClipExportMode::Unified).unwrap(),
            json!("unified")
        );
        assert_eq!(
            serde_json::to_value(MultiClipExportMode::SplitPerClip).unwrap(),
            json!("splitPerClip")
        );
        let legacy_export: ExportOptions = serde_json::from_value(json!({
            "outputDir": null,
            "saveBesideAudio": true,
            "includeSourceSrt": false,
            "formats": ["srt"],
            "utf8Bom": false
        }))
        .unwrap();
        assert_eq!(legacy_export.multi_clip_mode, MultiClipExportMode::Unified);
        assert_eq!(
            serde_json::to_value(&legacy_export).unwrap().get("multiClipMode"),
            Some(&json!("unified"))
        );

        // 3. TimelineAudioClip serde roundtrip & magnetic offset calculation
        let mut clips = vec![
            TimelineAudioClip {
                clip_id: "c1".to_string(),
                audio_path: "/media/part1.mp3".to_string(),
                audio_file_name: "part1.mp3".to_string(),
                timeline_start_ms: 123,
                duration_ms: 5_000,
                gap_before_ms: 0,
            },
            TimelineAudioClip {
                clip_id: "c2".to_string(),
                audio_path: "/media/part2.wav".to_string(),
                audio_file_name: "part2.wav".to_string(),
                timeline_start_ms: 0,
                duration_ms: 4_000,
                gap_before_ms: 250,
            },
            TimelineAudioClip {
                clip_id: "c3".to_string(),
                audio_path: "/media/part3.mp3".to_string(),
                audio_file_name: "part3.mp3".to_string(),
                timeline_start_ms: 0,
                duration_ms: 3_000,
                gap_before_ms: 0,
            },
        ];
        recompute_magnetic_clip_offsets(&mut clips);
        assert_eq!(clips[0].timeline_start_ms, 0);
        assert_eq!(clips[1].timeline_start_ms, 5_250);
        assert_eq!(clips[2].timeline_start_ms, 9_250);

        let clip_val = serde_json::to_value(&clips[1]).unwrap();
        assert_eq!(clip_val.get("clipId"), Some(&json!("c2")));
        assert_eq!(clip_val.get("audioPath"), Some(&json!("/media/part2.wav")));
        assert_eq!(clip_val.get("audioFileName"), Some(&json!("part2.wav")));
        assert_eq!(clip_val.get("timelineStartMs"), Some(&json!(5_250)));
        assert_eq!(clip_val.get("durationMs"), Some(&json!(4_000)));
        assert_eq!(clip_val.get("gapBeforeMs"), Some(&json!(250)));
        assert_eq!(
            serde_json::from_value::<TimelineAudioClip>(clip_val).unwrap(),
            clips[1]
        );

        // 4. SubtitleProject legacy checkpoint omits timelineClips on serialize when empty & synthesizes 1-clip sequence
        let legacy_proj: SubtitleProject = serde_json::from_value(json!({
            "jobId": "legacy-one",
            "audioPath": "/tmp/solo.mp3",
            "audioFileName": "solo.mp3",
            "durationMs": 8500,
            "detectedLanguage": "en",
            "options": JobOptions::default(),
            "words": [],
            "cues": [],
            "phase": "completed",
            "completedTranslationBatches": 0,
            "errorMessage": null,
            "updatedAt": "2026-11-28T10:00:00Z"
        }))
        .unwrap();
        assert!(legacy_proj.timeline_clips.is_empty());
        assert!(serde_json::to_value(&legacy_proj)
            .unwrap()
            .get("timelineClips")
            .is_none());
        let eff_legacy = effective_timeline_clips(&legacy_proj);
        assert_eq!(eff_legacy.len(), 1);
        assert_eq!(eff_legacy[0].audio_path, "/tmp/solo.mp3");
        assert_eq!(eff_legacy[0].duration_ms, 8500);
        assert_eq!(eff_legacy[0].timeline_start_ms, 0);

        let mut multi_proj = legacy_proj;
        multi_proj.timeline_clips = clips.clone();
        multi_proj.duration_ms = 12_250;
        let multi_val = serde_json::to_value(&multi_proj).unwrap();
        assert!(multi_val.get("timelineClips").is_some());
        let roundtripped: SubtitleProject = serde_json::from_value(multi_val).unwrap();
        assert_eq!(roundtripped.timeline_clips, clips);
        assert_eq!(effective_timeline_clips(&roundtripped), clips);
    }

    #[test]
    fn glossary_profiles_legacy_compat_and_roundtrip() {
        let legacy_cfg: AppConfig = serde_json::from_value(json!({
            "uiLanguage": "en",
            "modelsDirOverride": null,
            "activeWhisperModelId": null,
            "activeLlmModelId": null,
            "customModels": [],
            "translation": TranslationConfig::default(),
            "defaultSegmentRules": SegmentRules::default(),
            "defaultScript": "latin",
            "export": ExportOptions::default(),
            "hasCompletedSetup": true
        }))
        .unwrap();
        assert!(legacy_cfg.glossary_profiles.is_empty());
        assert_eq!(legacy_cfg.active_glossary_profile_id, None);

        let mut terms = BTreeMap::new();
        terms.insert("EasySRT".to_string(), "EasySRT Studio".to_string());
        terms.insert("CUDA".to_string(), "CUDA".to_string());
        let cfg = AppConfig {
            glossary_profiles: vec![GlossaryProfile {
                id: "prof-1".to_string(),
                name: "Studio Terms".to_string(),
                terms,
            }],
            active_glossary_profile_id: Some("prof-1".to_string()),
            ..Default::default()
        };

        let serialized = serde_json::to_value(&cfg).unwrap();
        assert_eq!(
            serialized.get("activeGlossaryProfileId"),
            Some(&json!("prof-1"))
        );
        let profiles_json = serialized.get("glossaryProfiles").unwrap().as_array().unwrap();
        assert_eq!(profiles_json.len(), 1);
        assert_eq!(profiles_json[0].get("id"), Some(&json!("prof-1")));
        assert_eq!(profiles_json[0].get("name"), Some(&json!("Studio Terms")));

        let roundtripped: AppConfig = serde_json::from_value(serialized).unwrap();
        assert_eq!(roundtripped.glossary_profiles, cfg.glossary_profiles);
        assert_eq!(
            roundtripped.active_glossary_profile_id,
            Some("prof-1".to_string())
        );
    }

    #[test]
    fn v060_contracts_and_v051_backward_compat() {
        // 1. Default TranslationConfig uses context_window = 4096 and empty maps
        let default_tr = TranslationConfig::default();
        assert_eq!(default_tr.context_window, 4096);
        assert!(default_tr.provider_models.is_empty());
        assert!(default_tr.custom_pricing_per_1m.is_empty());

        // 2. v0.5.1 AppConfig JSON without shortcuts, autoSyncGlobalGlossaries, providerModels, customPricingPer1m
        let v051_cfg: AppConfig = serde_json::from_value(json!({
            "uiLanguage": "sr",
            "modelsDirOverride": null,
            "activeWhisperModelId": "whisper-large-v3-turbo",
            "activeLlmModelId": "llm-gemma3-4b-q8",
            "customModels": [],
            "translation": {
                "provider": "deepSeek",
                "deepseekModel": "deepseek-chat",
                "customBaseUrl": "",
                "customModel": "",
                "batchSize": 25,
                "contextWindow": 2048
            },
            "defaultSegmentRules": SegmentRules::default(),
            "defaultScript": "latin",
            "export": ExportOptions::default(),
            "hasCompletedSetup": true,
            "privacyConsentVersion": 1,
            "autoSendCrashReports": false,
            "shareAnonymousUsageMetrics": false,
            "shareAnonymizedTranslationEdits": false,
            "autoCheckUpdates": true,
            "lastUpdateCheckEpochSec": 100,
            "telemetryCohortSalt": "",
            "telemetryCohortMonth": "",
            "editorSourceFontSize": 19,
            "editorTranslatedFontSize": 22,
            "autoProbeOnImport": true,
            "autoCheckpoints": true,
            "followPlayhead": true,
            "allowLocalEncryptedVault": false,
            "glossaryProfiles": [],
            "activeGlossaryProfileId": null
        }))
        .unwrap();
        assert!(v051_cfg.shortcuts.is_empty());
        assert!(v051_cfg.auto_sync_global_glossaries);
        assert!(v051_cfg.translation.provider_models.is_empty());
        assert!(v051_cfg.translation.custom_pricing_per_1m.is_empty());
        assert_eq!(v051_cfg.translation.context_window, 2048);

        // 3. v0.5.1 SubtitleProject checkpoint JSON without v0.6.0 fields
        let v051_project: SubtitleProject = serde_json::from_value(json!({
            "jobId": "v051-job-1",
            "audioPath": "/tmp/sample.mp3",
            "audioFileName": "sample.mp3",
            "durationMs": 4000,
            "detectedLanguage": "en",
            "options": {
                "sourceLanguage": "en",
                "targetLanguage": "sr",
                "script": "latin",
                "segmentRules": SegmentRules::default(),
                "glossary": {},
                "polishSerbian": true,
                "correctSourceAsr": false,
                "translationStyle": "natural",
                "addressForm": "auto",
                "removeFillers": true,
                "providerOverride": null
            },
            "words": [],
            "cues": [{
                "id": 1,
                "startMs": 0,
                "endMs": 2000,
                "sourceText": "Testing one two.",
                "translatedText": "Testiram jedan dva.",
                "cps": 9.5,
                "warnings": []
            }],
            "phase": "completed",
            "completedTranslationBatches": 1,
            "topicContext": "Test",
            "completedTranslationStyle": "natural",
            "errorMessage": null,
            "updatedAt": "2026-12-01T10:00:00Z"
        }))
        .unwrap();
        assert!(!v051_project.options.auto_condense_high_cps);
        assert!(v051_project.options.use_global_domain_glossary);
        assert_eq!(v051_project.last_usage, None);
        assert_eq!(v051_project.matched_global_glossary_pack, None);
        assert_eq!(v051_project.cues[0].asr_confidence, None);
        assert!(v051_project.cues[0].low_confidence_words.is_empty());

        // Optional empty fields are omitted on serialization
        let serialized_proj = serde_json::to_value(&v051_project).unwrap();
        assert!(serialized_proj.get("lastUsage").is_none());
        assert!(serialized_proj.get("matchedGlobalGlossaryPack").is_none());
        assert!(serialized_proj["cues"][0].get("asrConfidence").is_none());
        assert!(serialized_proj["cues"][0].get("lowConfidenceWords").is_none());

        // 4. Legacy ApiKeyStatus JSON without providerKeys deserializes cleanly
        let legacy_key_status: ApiKeyStatus = serde_json::from_value(json!({
            "hasDeepSeekKey": true,
            "hasCustomApiKey": false,
            "storageBackend": "keyring"
        }))
        .unwrap();
        assert!(legacy_key_status.has_deep_seek_key);
        assert!(legacy_key_status.provider_keys.is_empty());

        // 5. Round-trip new DTOs checking camelCase keys
        let rate = ModelPricingRate {
            input_usd_per_1m: 0.27,
            cached_input_usd_per_1m: Some(0.07),
            output_usd_per_1m: 1.10,
        };
        let model_opt = ProviderModelOption {
            id: "claude-sonnet-4-5".to_string(),
            label: "Claude Sonnet 4.5".to_string(),
            tier: Some("balanced".to_string()),
            context_window: Some(200_000),
            pricing: Some(rate),
            is_curated: true,
        };
        let desc = ProviderDescriptorDto {
            id: TranslationProviderKind::Anthropic,
            display_name: "Anthropic".to_string(),
            wire_protocol: "anthropicMessages".to_string(),
            default_base_url: Some("https://api.anthropic.com/v1".to_string()),
            default_model: Some("claude-sonnet-4-5".to_string()),
            requires_api_key: true,
            supports_model_discovery: true,
            api_key_url: Some("https://console.anthropic.com/".to_string()),
            curated_models: vec![model_opt.clone()],
        };
        let desc_val = serde_json::to_value(&desc).unwrap();
        assert_eq!(desc_val.get("id"), Some(&json!("anthropic")));
        assert_eq!(desc_val.get("displayName"), Some(&json!("Anthropic")));
        assert_eq!(desc_val.get("wireProtocol"), Some(&json!("anthropicMessages")));
        assert_eq!(
            desc_val["curatedModels"][0]["pricing"].get("cachedInputUsdPer1m"),
            Some(&json!(0.07))
        );
        assert_eq!(serde_json::from_value::<ProviderDescriptorDto>(desc_val).unwrap(), desc);

        let conn = ProviderConnectionTestResult {
            ok: true,
            latency_ms: 142,
            model_count: Some(42),
            error: None,
        };
        let conn_val = serde_json::to_value(&conn).unwrap();
        assert_eq!(conn_val.get("latencyMs"), Some(&json!(142)));
        assert_eq!(conn_val.get("modelCount"), Some(&json!(42)));
        assert_eq!(serde_json::from_value::<ProviderConnectionTestResult>(conn_val).unwrap(), conn);

        let tok = TokenUsage {
            input_tokens: 1000,
            cached_input_tokens: 250,
            output_tokens: 400,
            reported_cost_usd: None,
        };
        let tok_val = serde_json::to_value(&tok).unwrap();
        assert_eq!(tok_val.get("inputTokens"), Some(&json!(1000)));
        assert_eq!(tok_val.get("cachedInputTokens"), Some(&json!(250)));
        assert_eq!(tok_val.get("outputTokens"), Some(&json!(400)));
        assert!(tok_val.get("reportedCostUsd").is_none());
        assert_eq!(serde_json::from_value::<TokenUsage>(tok_val).unwrap(), tok);

        let proj_usage = ProjectUsageSummary {
            provider: TranslationProviderKind::OpenRouter,
            model: "google/gemini-2.5-flash".to_string(),
            input_tokens: 12000,
            cached_input_tokens: 1000,
            output_tokens: 3400,
            estimated_cost_usd: 0.0042,
            pricing_known: true,
        };
        let usage_val = serde_json::to_value(&proj_usage).unwrap();
        assert_eq!(usage_val.get("provider"), Some(&json!("openRouter")));
        assert_eq!(usage_val.get("estimatedCostUsd"), Some(&json!(0.0042)));
        assert_eq!(serde_json::from_value::<ProjectUsageSummary>(usage_val).unwrap(), proj_usage);

        let entry = UsageLedgerEntry {
            id: "entry-1".to_string(),
            timestamp_epoch_ms: 1_700_000_000_000,
            job_id: "job-1".to_string(),
            provider: TranslationProviderKind::Groq,
            model: "llama-3.3-70b-versatile".to_string(),
            audio_duration_ms: 600_000,
            input_tokens: 5000,
            cached_input_tokens: 0,
            output_tokens: 1500,
            estimated_cost_usd: 0.0041,
            pricing_known: true,
        };
        let entry_val = serde_json::to_value(&entry).unwrap();
        assert_eq!(entry_val.get("timestampEpochMs"), Some(&json!(1_700_000_000_000u64)));
        assert_eq!(serde_json::from_value::<UsageLedgerEntry>(entry_val).unwrap(), entry);

        let ledger_summary = UsageLedgerSummary {
            today: UsageTotals {
                job_count: 1,
                audio_duration_ms: 600_000,
                input_tokens: 5000,
                cached_input_tokens: 0,
                output_tokens: 1500,
                estimated_cost_usd: 0.0041,
                unpriced_job_count: 0,
            },
            month: UsageTotals::default(),
            all_time: UsageTotals::default(),
            avg_cost_per_10_min_usd: Some(0.0041),
            by_provider_model: vec![UsageBreakdownRow {
                provider: TranslationProviderKind::Groq,
                model: "llama-3.3-70b-versatile".to_string(),
                job_count: 1,
                audio_duration_ms: 600_000,
                input_tokens: 5000,
                cached_input_tokens: 0,
                output_tokens: 1500,
                estimated_cost_usd: 0.0041,
                pricing_known: true,
            }],
            entry_count: 1,
            archived_entry_count: 0,
        };
        let summary_val = serde_json::to_value(&ledger_summary).unwrap();
        assert_eq!(summary_val.get("avgCostPer10MinUsd"), Some(&json!(0.0041)));
        assert_eq!(summary_val.get("archivedEntryCount"), Some(&json!(0)));
        assert_eq!(serde_json::from_value::<UsageLedgerSummary>(summary_val).unwrap(), ledger_summary);

        let matched = MatchedGlossaryPackMeta {
            pack_id: "basketball".to_string(),
            pack_name_en: "Basketball".to_string(),
            pack_name_sr: "Košarka".to_string(),
            pack_version: "1.0.0".to_string(),
            applied_term_count: 8,
        };
        let matched_val = serde_json::to_value(&matched).unwrap();
        assert_eq!(matched_val.get("appliedTermCount"), Some(&json!(8)));
        assert_eq!(serde_json::from_value::<MatchedGlossaryPackMeta>(matched_val).unwrap(), matched);

        let sync_status = GlobalGlossarySyncStatus {
            enabled: true,
            cached_pack_count: 1,
            last_synced_at: Some("2026-12-26T20:00:00Z".to_string()),
            packs: vec![GlobalGlossaryPackSummary {
                id: "basketball".to_string(),
                name_en: "Basketball".to_string(),
                name_sr: "Košarka".to_string(),
                version: "1.0.0".to_string(),
                keywords: vec!["nba".to_string()],
                sha256: "abc123".to_string(),
                term_count: 15,
            }],
        };
        let sync_val = serde_json::to_value(&sync_status).unwrap();
        assert_eq!(sync_val.get("cachedPackCount"), Some(&json!(1)));
        assert_eq!(sync_val["packs"][0].get("termCount"), Some(&json!(15)));
        assert_eq!(serde_json::from_value::<GlobalGlossarySyncStatus>(sync_val).unwrap(), sync_status);
    }
}
