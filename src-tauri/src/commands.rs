//! Tauri IPC command surface matching `src/lib/tauri.ts`.

use crate::media_server::MediaServerState;
use crate::models::{
    AddressForm, ApiKeyStatus, AppConfig, BugReportRequest, CatalogItemKind, CatalogManifest,
    CrashReportRequest, CustomModelEntry, DiagnosticsPreview, ExportOptions, ExportResult,
    GlobalGlossarySyncStatus, InstalledComponentStatus, JobOptions, MediaProbeResult,
    PlaybackMediaSource, ProviderConnectionTestResult, ProviderDescriptorDto, ProviderModelOption,
    ReportSubmitResult, SegmentRules, SerbianScript, SetupStatus, SubtitleCue, SubtitleProject,
    TelemetrySamplePayloads, TimelineAudioClip, TranslationProviderKind, UpdateCheckResult,
    UsageLedgerSummary, WaveformPreviewData,
};
use crate::pipeline::{self, PipelineState};
use crate::{diagnostics, setup_manager, storage};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc,
};
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::UpdaterExt;

const DEFAULT_WAVEFORM_BUCKETS: u32 = 2_000;
const MAX_WAVEFORM_BUCKETS: u32 = 16_384;
const MAX_WEBAUDIO_DECODE_BYTES: u64 = 24 * 1024 * 1024;

fn map_err(err: anyhow::Error) -> String {
    err.to_string()
}

/// Offloads synchronous filesystem, subprocess, or CPU-heavy work onto Tokio's blocking pool
/// so async IPC handlers never stall the runtime (`BUG-M2`).
async fn run_blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> anyhow::Result<T> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| format!("Background task panicked: {e}"))?
        .map_err(map_err)
}

// ---------------------------------------------------------------------------
// Setup & Catalog Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn get_setup_status(app: AppHandle) -> Result<SetupStatus, String> {
    run_blocking(move || setup_manager::get_setup_status(&app)).await
}

#[tauri::command]
pub async fn get_catalog(app: AppHandle) -> Result<CatalogManifest, String> {
    run_blocking(move || setup_manager::load_catalog(&app)).await
}

#[tauri::command]
pub async fn install_component(
    app: AppHandle,
    item_id: String,
) -> Result<InstalledComponentStatus, String> {
    setup_manager::install_component(&app, &item_id)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn install_core_runtime(app: AppHandle) -> Result<SetupStatus, String> {
    setup_manager::install_core_runtime(&app)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn install_recommended_bundle(app: AppHandle) -> Result<SetupStatus, String> {
    setup_manager::install_recommended_bundle(&app)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn import_custom_model(
    app: AppHandle,
    source_path: String,
    kind: CatalogItemKind,
    name: Option<String>,
) -> Result<CustomModelEntry, String> {
    run_blocking(move || setup_manager::import_custom_model(&app, &source_path, kind, name)).await
}

#[tauri::command]
pub async fn delete_model(app: AppHandle, model_id: String) -> Result<(), String> {
    run_blocking(move || setup_manager::delete_model(&app, &model_id)).await
}

// ---------------------------------------------------------------------------
// Config & API Key Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn get_config(app: AppHandle) -> Result<AppConfig, String> {
    run_blocking(move || storage::load_config(&app)).await
}

#[tauri::command]
pub async fn save_config(app: AppHandle, config: AppConfig) -> Result<AppConfig, String> {
    run_blocking(move || storage::save_config(&app, &config)).await
}

#[tauri::command]
pub async fn get_api_key_status(app: AppHandle) -> Result<ApiKeyStatus, String> {
    run_blocking(move || storage::get_api_key_status(&app)).await
}

#[tauri::command]
pub async fn set_api_key(
    app: AppHandle,
    provider: TranslationProviderKind,
    api_key: String,
) -> Result<ApiKeyStatus, String> {
    run_blocking(move || storage::set_api_key(&app, provider, &api_key)).await
}

#[tauri::command]
pub async fn clear_api_key(
    app: AppHandle,
    provider: TranslationProviderKind,
) -> Result<ApiKeyStatus, String> {
    run_blocking(move || storage::clear_api_key(&app, provider)).await
}

// ---------------------------------------------------------------------------
// Multi-Provider Registry, Usage Ledger & Global Domain Glossary Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_provider_descriptors() -> Vec<ProviderDescriptorDto> {
    pipeline::providers::list_provider_descriptors()
}

#[tauri::command]
pub async fn fetch_provider_models(
    app: AppHandle,
    provider: TranslationProviderKind,
) -> Result<Vec<ProviderModelOption>, String> {
    pipeline::providers::fetch_provider_models(&app, provider)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn test_provider_connection(
    app: AppHandle,
    provider: TranslationProviderKind,
    model_override: Option<String>,
) -> Result<ProviderConnectionTestResult, String> {
    pipeline::providers::test_provider_connection(&app, provider, model_override)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn get_usage_ledger_summary(app: AppHandle) -> Result<UsageLedgerSummary, String> {
    run_blocking(move || {
        let cfg = storage::load_config(&app)?;
        let paths = storage::resolve_storage_paths(&app, cfg.models_dir_override.as_deref())?;
        pipeline::usage_ledger::get_usage_ledger_summary_for_paths(&paths)
    })
    .await
}

#[tauri::command]
pub async fn reset_usage_ledger(app: AppHandle) -> Result<(), String> {
    run_blocking(move || {
        let cfg = storage::load_config(&app)?;
        let paths = storage::resolve_storage_paths(&app, cfg.models_dir_override.as_deref())?;
        pipeline::usage_ledger::reset_usage_ledger_for_paths(&paths)
    })
    .await
}

#[tauri::command]
pub async fn get_global_glossary_status(
    app: AppHandle,
) -> Result<GlobalGlossarySyncStatus, String> {
    run_blocking(move || {
        let cfg = storage::load_config(&app)?;
        let paths = storage::resolve_storage_paths(&app, cfg.models_dir_override.as_deref())?;
        Ok(pipeline::global_glossary::get_global_glossary_status_for_paths(
            &paths,
            cfg.auto_sync_global_glossaries,
        ))
    })
    .await
}

#[tauri::command]
pub async fn sync_global_glossaries(
    app: AppHandle,
    force: bool,
) -> Result<GlobalGlossarySyncStatus, String> {
    let app_for_cfg = app.clone();
    let (paths, auto_sync) = run_blocking(move || {
        let cfg = storage::load_config(&app_for_cfg)?;
        let paths = storage::resolve_storage_paths(&app_for_cfg, cfg.models_dir_override.as_deref())?;
        Ok((paths, cfg.auto_sync_global_glossaries))
    })
    .await?;

    pipeline::global_glossary::sync_global_glossaries_for_paths(&paths, auto_sync, force)
        .await
        .map_err(map_err)
}

// ---------------------------------------------------------------------------
// Checkpoint Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn list_checkpoints(app: AppHandle) -> Result<Vec<SubtitleProject>, String> {
    run_blocking(move || storage::list_checkpoints(&app)).await
}

#[tauri::command]
pub async fn load_checkpoint(app: AppHandle, job_id: String) -> Result<SubtitleProject, String> {
    run_blocking(move || storage::load_checkpoint(&app, &job_id)).await
}

#[tauri::command]
pub async fn save_project_checkpoint(
    app: AppHandle,
    project: SubtitleProject,
) -> Result<(), String> {
    run_blocking(move || {
        storage::validate_job_id(&project.job_id)?;
        storage::save_checkpoint(&app, &project)
    })
    .await
}

#[tauri::command]
pub async fn delete_checkpoint(app: AppHandle, job_id: String) -> Result<(), String> {
    run_blocking(move || storage::delete_checkpoint(&app, &job_id)).await
}

// ---------------------------------------------------------------------------
// Pipeline & Background Media Probe Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn import_subtitle_file(
    app: AppHandle,
    subtitle_path: String,
    options: JobOptions,
) -> Result<SubtitleProject, String> {
    run_blocking(move || pipeline::import_subtitle_file(&app, subtitle_path, options)).await
}

#[tauri::command]
pub async fn try_load_companion_subtitles(
    audio_path: String,
    options: JobOptions,
) -> Result<Option<SubtitleProject>, String> {
    run_blocking(move || {
        pipeline::importer::try_load_companion_subtitles(PathBuf::from(&audio_path).as_path(), &options)
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn transcribe_audio(
    app: AppHandle,
    state: State<'_, PipelineState>,
    audio_path: String,
    options: JobOptions,
    job_id: Option<String>,
    topic_context: Option<String>,
    timeline_clips: Option<Vec<TimelineAudioClip>>,
    suggested_address: Option<AddressForm>,
) -> Result<SubtitleProject, String> {
    let _ = suggested_address;
    pipeline::transcribe_audio(
        &app,
        state.inner(),
        audio_path,
        options,
        job_id,
        topic_context,
        timeline_clips,
    )
    .await
    .map_err(map_err)
}

#[tauri::command]
pub async fn resegment_project(
    project: SubtitleProject,
    rules: SegmentRules,
) -> Result<SubtitleProject, String> {
    run_blocking(move || pipeline::resegment_project(project, rules)).await
}

#[tauri::command]
pub async fn translate_project(
    app: AppHandle,
    state: State<'_, PipelineState>,
    project: SubtitleProject,
    suggested_address: Option<AddressForm>,
) -> Result<SubtitleProject, String> {
    pipeline::translate_project(&app, state.inner(), project, suggested_address)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn polish_project(
    app: AppHandle,
    state: State<'_, PipelineState>,
    project: SubtitleProject,
) -> Result<SubtitleProject, String> {
    pipeline::polish_project(&app, state.inner(), project)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn condense_project_cps(
    app: AppHandle,
    state: State<'_, PipelineState>,
    project: SubtitleProject,
) -> Result<SubtitleProject, String> {
    pipeline::condense_project_cps(&app, state.inner(), project)
        .await
        .map_err(map_err)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn run_full_pipeline(
    app: AppHandle,
    state: State<'_, PipelineState>,
    audio_path: String,
    options: JobOptions,
    job_id: Option<String>,
    topic_context: Option<String>,
    timeline_clips: Option<Vec<TimelineAudioClip>>,
    suggested_address: Option<AddressForm>,
) -> Result<SubtitleProject, String> {
    pipeline::run_full_pipeline(
        &app,
        state.inner(),
        audio_path,
        options,
        job_id,
        topic_context,
        timeline_clips,
        suggested_address,
    )
    .await
    .map_err(map_err)
}

#[tauri::command]
pub async fn run_local_llm_batch(
    app: AppHandle,
    state: State<'_, PipelineState>,
    projects: Vec<SubtitleProject>,
) -> Result<Vec<SubtitleProject>, String> {
    pipeline::run_local_llm_batch(&app, state.inner(), projects)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn cancel_job(
    state: State<'_, PipelineState>,
    job_id: String,
) -> Result<(), String> {
    let _ = state.cancel_job(&job_id).await;
    Ok(())
}

#[tauri::command]
pub async fn probe_media_file(
    app: AppHandle,
    state: State<'_, PipelineState>,
    job_id: String,
    audio_path: String,
) -> Result<MediaProbeResult, String> {
    let out = pipeline::probe::probe_media_file_with_usage(&app, state.inner(), &job_id, &audio_path)
        .await
        .map_err(map_err)?;

    if let (Some(usage), Some(provider), Some(model)) =
        (out.topic_usage, out.topic_provider, out.topic_model)
    {
        if usage.input_tokens > 0
            || usage.cached_input_tokens > 0
            || usage.output_tokens > 0
            || usage.reported_cost_usd.is_some()
        {
            let app_for_ledger = app.clone();
            let job_id_for_ledger = job_id.clone();
            let duration_ms = out.result.duration_ms.unwrap_or(0);
            if let Err(err) = run_blocking(move || {
                let cfg = storage::load_config(&app_for_ledger)?;
                let paths = storage::resolve_storage_paths(
                    &app_for_ledger,
                    cfg.models_dir_override.as_deref(),
                )?;
                let _ = pipeline::usage_ledger::record_usage_for_paths(
                    &paths,
                    &job_id_for_ledger,
                    provider,
                    &model,
                    duration_ms,
                    &usage,
                    &cfg.translation.custom_pricing_per_1m,
                )?;
                Ok(())
            })
            .await
            {
                tracing::warn!(
                    job_id = %job_id,
                    "Failed to record Stage 3 probe usage in ledger: {err}"
                );
            }
        }
    }

    Ok(out.result)
}

#[tauri::command]
pub async fn cancel_media_probe(
    state: State<'_, PipelineState>,
    job_id: Option<String>,
) -> Result<bool, String> {
    Ok(state.cancel_active_probe(job_id.as_deref()).await)
}

// ---------------------------------------------------------------------------
// Script Conversion, Export & Scoped Streaming Waveform Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn convert_cues_script(
    cues: Vec<SubtitleCue>,
    target_script: SerbianScript,
) -> Result<Vec<SubtitleCue>, String> {
    run_blocking(move || pipeline::convert_cues_script(cues, target_script)).await
}

#[tauri::command]
pub async fn get_project_modified_cue_count(
    app: AppHandle,
    job_id: String,
) -> Result<usize, String> {
    run_blocking(move || pipeline::get_project_modified_cue_count(&app, &job_id)).await
}

#[tauri::command]
pub async fn export_subtitles(
    app: AppHandle,
    project: SubtitleProject,
    options: ExportOptions,
    skip_training_donation: Option<bool>,
) -> Result<ExportResult, String> {
    run_blocking(move || pipeline::export_subtitles(&app, project, options, skip_training_donation))
        .await
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlaybackBytesStrategy {
    DirectRawBytes,
    TranscodeCompactAudio,
}

pub fn select_audio_playback_strategy(path: &Path, file_size: u64) -> PlaybackBytesStrategy {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let compressed_audio_ext = matches!(ext.as_str(), "mp3" | "ogg" | "m4a" | "aac" | "opus");
    if compressed_audio_ext {
        return if file_size <= pipeline::ffmpeg::MAX_DIRECT_COMPRESSED_AUDIO_BYTES {
            PlaybackBytesStrategy::DirectRawBytes
        } else {
            PlaybackBytesStrategy::TranscodeCompactAudio
        };
    }

    let lossless_audio_ext = matches!(ext.as_str(), "wav" | "flac");
    if lossless_audio_ext && file_size <= pipeline::ffmpeg::MAX_DIRECT_PLAYBACK_AUDIO_BYTES {
        PlaybackBytesStrategy::DirectRawBytes
    } else {
        PlaybackBytesStrategy::TranscodeCompactAudio
    }
}

async fn resolve_ffmpeg_and_playback_temp_dir(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let app_for_resolve = app.clone();
    run_blocking(move || {
        let ffmpeg = setup_manager::resolve_binary_path(&app_for_resolve, CatalogItemKind::Ffmpeg)?;
        let paths = storage::resolve_storage_paths(&app_for_resolve, None)?;
        let temp_dir = storage::ensure_private_playback_temp_dir(Path::new(&paths.data_dir))?;
        Ok((ffmpeg, temp_dir))
    })
    .await
}

/// Validates that `audio_path` resolves to an approved media file and streams raw bytes directly
/// to the WebView via Tauri v2 raw binary IPC (`Vec<u8>` -> `ArrayBuffer`, zero Base64/JSON).
/// Browser-native compressed audio <= 192 MiB and lossless `.wav`/`.flac` <= 48 MiB stream
/// directly without re-encoding; video containers and oversized files transcode into compact audio.
#[tauri::command]
pub async fn read_audio_playback_bytes(
    app: AppHandle,
    audio_path: String,
) -> Result<tauri::ipc::Response, String> {
    let (canonical_path, file_size) = run_blocking(move || {
        let canonical = pipeline::ffmpeg::validate_approved_media_file(&audio_path)?;
        let meta = std::fs::metadata(&canonical).map_err(|e| {
            anyhow::anyhow!(
                "Failed to inspect media file metadata for {}: {e}",
                canonical.display()
            )
        })?;
        Ok((canonical, meta.len()))
    })
    .await?;

    match select_audio_playback_strategy(&canonical_path, file_size) {
        PlaybackBytesStrategy::DirectRawBytes => {
            let is_mp3 = canonical_path
                .extension()
                .and_then(|s| s.to_str())
                .map(|s| s.eq_ignore_ascii_case("mp3"))
                .unwrap_or(false);

            if is_mp3 {
                let check_path = canonical_path.clone();
                let has_seek_hdr =
                    run_blocking(move || Ok(pipeline::ffmpeg::mp3_has_seek_header(&check_path)))
                        .await
                        .unwrap_or(true);

                if !has_seek_hdr {
                    if let Ok((ffmpeg_bin, playback_temp_dir)) =
                        resolve_ffmpeg_and_playback_temp_dir(&app).await
                    {
                        let cancel_flag = Arc::new(AtomicBool::new(false));
                        match pipeline::ffmpeg::remux_mp3_with_xing_header(
                            &ffmpeg_bin,
                            &canonical_path,
                            &playback_temp_dir,
                            &cancel_flag,
                        )
                        .await
                        {
                            Ok(bytes) => return Ok(tauri::ipc::Response::new(bytes)),
                            Err(err) => {
                                tracing::warn!(
                                    "MP3 Xing remux failed for {} ({err:#}); serving raw bytes",
                                    canonical_path.display()
                                );
                            }
                        }
                    }
                }
            }

            let bytes = run_blocking(move || {
                std::fs::read(&canonical_path).map_err(|e| {
                    anyhow::anyhow!(
                        "Failed to read audio file {}: {e}",
                        canonical_path.display()
                    )
                })
            })
            .await?;
            Ok(tauri::ipc::Response::new(bytes))
        }
        PlaybackBytesStrategy::TranscodeCompactAudio => {
            let (ffmpeg_bin, playback_temp_dir) =
                resolve_ffmpeg_and_playback_temp_dir(&app).await?;
            let cancel_flag = Arc::new(AtomicBool::new(false));
            let audio_bytes = pipeline::ffmpeg::extract_playback_audio_bytes(
                &ffmpeg_bin,
                &canonical_path,
                &playback_temp_dir,
                &cancel_flag,
            )
            .await
            .map_err(map_err)?;
            Ok(tauri::ipc::Response::new(audio_bytes))
        }
    }
}

/// Prepares an approved audio/video file for loopback HTTP/1.1 Range streaming (`127.0.0.1`),
/// losslessly adding a Xing/Info seek header to headerless MP3 files or transcoding video
/// containers / oversized files to compact MP3/WAV so `<audio>` streams smoothly without IPC copies.
#[tauri::command]
pub async fn prepare_audio_playback_url(
    app: AppHandle,
    media_server: State<'_, MediaServerState>,
    audio_path: String,
) -> Result<PlaybackMediaSource, String> {
    let (canonical_path, file_size, mtime_secs) = run_blocking(move || {
        let canonical = pipeline::ffmpeg::validate_approved_media_file(&audio_path)?;
        let meta = std::fs::metadata(&canonical).map_err(|e| {
            anyhow::anyhow!(
                "Failed to inspect media file metadata for {}: {e}",
                canonical.display()
            )
        })?;
        let mtime_secs = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        Ok((canonical, meta.len(), mtime_secs))
    })
    .await?;

    if let Some((stream_url, mime_type, byte_length)) = media_server
        .lookup_cached(&canonical_path, file_size, mtime_secs)
        .await
        .map_err(map_err)?
    {
        return Ok(PlaybackMediaSource {
            stream_url,
            mime_type,
            byte_length,
            can_use_web_audio: byte_length <= MAX_WEBAUDIO_DECODE_BYTES,
        });
    }

    let (serve_path, mime_type, is_temp) = match select_audio_playback_strategy(&canonical_path, file_size) {
        PlaybackBytesStrategy::DirectRawBytes => {
            let is_mp3 = canonical_path
                .extension()
                .and_then(|s| s.to_str())
                .map(|s| s.eq_ignore_ascii_case("mp3"))
                .unwrap_or(false);

            let mut resolved = None;
            if is_mp3 {
                let check_path = canonical_path.clone();
                let has_seek_hdr =
                    run_blocking(move || Ok(pipeline::ffmpeg::mp3_has_seek_header(&check_path)))
                        .await
                        .unwrap_or(true);

                if !has_seek_hdr {
                    if let Ok((ffmpeg_bin, playback_temp_dir)) =
                        resolve_ffmpeg_and_playback_temp_dir(&app).await
                    {
                        let cancel_flag = Arc::new(AtomicBool::new(false));
                        match pipeline::ffmpeg::remux_mp3_with_xing_to_file(
                            &ffmpeg_bin,
                            &canonical_path,
                            &playback_temp_dir,
                            &cancel_flag,
                        )
                        .await
                        {
                            Ok(remux_path) => {
                                resolved = Some((remux_path, "audio/mpeg".to_string(), true));
                            }
                            Err(err) => {
                                tracing::warn!(
                                    "MP3 Xing remux to file failed for {} ({err:#}); streaming raw file",
                                    canonical_path.display()
                                );
                            }
                        }
                    }
                }
            }

            resolved.unwrap_or_else(|| {
                let mime = pipeline::ffmpeg::infer_media_mime_type(&canonical_path).to_string();
                (canonical_path.clone(), mime, false)
            })
        }
        PlaybackBytesStrategy::TranscodeCompactAudio => {
            let (ffmpeg_bin, playback_temp_dir) =
                resolve_ffmpeg_and_playback_temp_dir(&app).await?;
            let cancel_flag = Arc::new(AtomicBool::new(false));
            let (transcoded_path, mime) = pipeline::ffmpeg::extract_playback_audio_to_file(
                &ffmpeg_bin,
                &canonical_path,
                &playback_temp_dir,
                &cancel_flag,
            )
            .await
            .map_err(map_err)?;
            (transcoded_path, mime.to_string(), true)
        }
    };

    let (stream_url, mime_type, byte_length) = media_server
        .register_file(
            canonical_path,
            file_size,
            mtime_secs,
            serve_path,
            mime_type,
            is_temp,
        )
        .await
        .map_err(map_err)?;

    Ok(PlaybackMediaSource {
        stream_url,
        mime_type,
        byte_length,
        can_use_web_audio: byte_length <= MAX_WEBAUDIO_DECODE_BYTES,
    })
}

/// Validates that `audio_path` resolves to a regular file with an approved media extension,
/// computes bounded-RAM waveform peaks via FFmpeg, and dynamically grants read-only access
/// to ONLY that canonical file on Tauri's `asset://` protocol scope (`SEC-H1`, WS6).
#[tauri::command]
pub async fn prepare_audio_waveform(
    app: AppHandle,
    audio_path: String,
    target_buckets: Option<u32>,
) -> Result<WaveformPreviewData, String> {
    let app_for_resolve = app.clone();
    let (canonical_path, ffmpeg_bin) = run_blocking(move || {
        let canonical = pipeline::ffmpeg::validate_approved_media_file(&audio_path)?;
        let ffmpeg = setup_manager::resolve_binary_path(&app_for_resolve, CatalogItemKind::Ffmpeg)?;
        Ok((canonical, ffmpeg))
    })
    .await?;

    let buckets = target_buckets
        .unwrap_or(DEFAULT_WAVEFORM_BUCKETS)
        .clamp(1, MAX_WAVEFORM_BUCKETS) as usize;
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let (peaks, duration_ms) = pipeline::ffmpeg::extract_waveform_peaks(
        &ffmpeg_bin,
        &canonical_path,
        buckets,
        &cancel_flag,
    )
    .await
    .map_err(map_err)?;

    app.asset_protocol_scope()
        .allow_file(&canonical_path)
        .map_err(|e| format!("Failed to grant asset protocol access for audio preview: {e}"))?;

    Ok(WaveformPreviewData {
        canonical_path: canonical_path.to_string_lossy().into_owned(),
        duration_ms,
        peaks,
    })
}

fn is_valid_hyprland_window_addr(addr: &str) -> bool {
    addr.starts_with("0x")
        && (3..=34).contains(&addr.len())
        && addr[2..].bytes().all(|b| b.is_ascii_hexdigit())
}

#[cfg(target_os = "linux")]
async fn hyprland_set_maximized(pid: u32, maximized: Option<bool>) -> Option<bool> {
    std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE")?;
    let hyprctl_timeout = std::time::Duration::from_secs(2);
    let out = tokio::time::timeout(
        hyprctl_timeout,
        tokio::process::Command::new("hyprctl")
            .args(["clients", "-j"])
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !out.status.success() {
        return None;
    }
    let clients: Vec<serde_json::Value> = serde_json::from_slice(&out.stdout).ok()?;
    let target_client = clients
        .iter()
        .find(|c| c.get("pid").and_then(|v| v.as_u64()) == Some(u64::from(pid)))?;

    let addr = target_client.get("address").and_then(|v| v.as_str())?;
    if !is_valid_hyprland_window_addr(addr) {
        return None;
    }
    let current = target_client
        .get("fullscreen")
        .and_then(|v| v.as_i64())
        .unwrap_or(0)
        != 0;
    let target = maximized.unwrap_or(!current);
    if target != current {
        let action = if target { "set" } else { "unset" };
        let expr = format!(
            "hl.dsp.window.fullscreen({{ mode = \"maximized\", action = \"{action}\", window = \"address:{addr}\" }})"
        );
        let _ = tokio::time::timeout(
            hyprctl_timeout,
            tokio::process::Command::new("hyprctl")
                .args(["dispatch", &expr])
                .output(),
        )
        .await;
    }
    Some(target)
}

#[tauri::command]
pub async fn set_window_maximized(
    window: tauri::WebviewWindow,
    maximized: Option<bool>,
) -> std::result::Result<bool, String> {
    #[cfg(target_os = "linux")]
    if let Some(target) = hyprland_set_maximized(std::process::id(), maximized).await {
        if target {
            let _ = window.maximize();
        } else {
            let _ = window.unmaximize();
        }
        return Ok(target);
    }

    let current = window.is_maximized().unwrap_or(false);
    let target = maximized.unwrap_or(!current);
    if target {
        window.maximize().map_err(|e| e.to_string())?;
    } else {
        window.unmaximize().map_err(|e| e.to_string())?;
    }
    Ok(target)
}

// ---------------------------------------------------------------------------
// Diagnostics, Crash Reporting, & Bug Report Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn collect_diagnostics_preview(app: AppHandle) -> Result<DiagnosticsPreview, String> {
    diagnostics::collect_diagnostics_preview(&app)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn submit_bug_report(
    app: AppHandle,
    request: BugReportRequest,
) -> Result<ReportSubmitResult, String> {
    diagnostics::submit_bug_report(&app, request)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn submit_crash_report(
    app: AppHandle,
    request: CrashReportRequest,
) -> Result<ReportSubmitResult, String> {
    diagnostics::submit_crash_report(&app, request)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn flush_pending_crash_reports(app: AppHandle) -> Result<u32, String> {
    diagnostics::flush_pending_crash_reports(&app)
        .await
        .map_err(map_err)
}

#[tauri::command]
pub async fn save_diagnostics_local(app: AppHandle) -> Result<String, String> {
    run_blocking(move || diagnostics::save_diagnostics_local(&app)).await
}

#[tauri::command]
pub async fn get_telemetry_sample_payloads() -> Result<TelemetrySamplePayloads, String> {
    Ok(diagnostics::build_telemetry_sample_payloads())
}

const DIRECT_GITHUB_UPDATER_ENDPOINT: &str =
    "https://github.com/Gruya13/EasySRT-Studio/releases/latest/download/latest.json";
const AUTO_UPDATE_CHECK_INTERVAL_SECS: u64 = 86_400;
pub const EVENT_APP_UPDATE_PROGRESS: &str = "app-update-progress";

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateProgressEvent {
    pub event: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_length: Option<Option<u64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chunk_length: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub downloaded_bytes: Option<u64>,
}

fn build_app_updater(
    app: &AppHandle,
    disabled_by_env: bool,
    timeout: std::time::Duration,
) -> Result<tauri_plugin_updater::Updater, String> {
    if disabled_by_env {
        let fallback_url = reqwest::Url::parse(DIRECT_GITHUB_UPDATER_ENDPOINT)
            .map_err(|e| format!("Invalid fallback updater URL: {e}"))?;
        app.updater_builder()
            .timeout(timeout)
            .endpoints(vec![fallback_url])
            .map_err(|e| e.to_string())?
            .build()
            .map_err(|e| e.to_string())
    } else {
        app.updater_builder()
            .timeout(timeout)
            .build()
            .map_err(|e| e.to_string())
    }
}

/// Checks for application updates via the Rust HTTP updater client (`tauri-plugin-updater`)
/// so the WebView CSP (`connect-src`) never needs external domains.
///
/// Respects `auto_check_updates`, the 24-hour rate limit, and `DO_NOT_TRACK=1` /
/// `EASYSRT_TELEMETRY_URL=off` on automatic (`!force`) checks. When `force == true` and
/// telemetry is disabled by env, uses ONLY the direct GitHub fallback endpoint.
#[tauri::command]
pub async fn check_app_update(app: AppHandle, force: bool) -> Result<UpdateCheckResult, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let now_sec = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    let app_for_cfg = app.clone();
    let config = run_blocking(move || storage::load_config(&app_for_cfg)).await?;
    let disabled_by_env = diagnostics::is_telemetry_disabled_by_env();

    if !force {
        if disabled_by_env {
            return Ok(UpdateCheckResult {
                checked: false,
                skipped_reason: Some("telemetry_disabled_by_env".to_string()),
                update_available: false,
                current_version,
                latest_version: None,
                release_notes: None,
                release_date: None,
                last_update_check_epoch_sec: config.last_update_check_epoch_sec,
            });
        }
        if !config.auto_check_updates {
            return Ok(UpdateCheckResult {
                checked: false,
                skipped_reason: Some("auto_check_disabled".to_string()),
                update_available: false,
                current_version,
                latest_version: None,
                release_notes: None,
                release_date: None,
                last_update_check_epoch_sec: config.last_update_check_epoch_sec,
            });
        }
        if config.last_update_check_epoch_sec > 0
            && now_sec.saturating_sub(config.last_update_check_epoch_sec)
                < AUTO_UPDATE_CHECK_INTERVAL_SECS
        {
            return Ok(UpdateCheckResult {
                checked: false,
                skipped_reason: Some("checked_recently".to_string()),
                update_available: false,
                current_version,
                latest_version: None,
                release_notes: None,
                release_date: None,
                last_update_check_epoch_sec: config.last_update_check_epoch_sec,
            });
        }
    }

    let recorded_epoch_sec = if !disabled_by_env {
        let app_for_save = app.clone();
        run_blocking(move || {
            storage::update_config(&app_for_save, |cfg| {
                cfg.last_update_check_epoch_sec = now_sec;
            })
        })
        .await?;
        now_sec
    } else {
        config.last_update_check_epoch_sec
    };

    let updater = build_app_updater(&app, disabled_by_env, std::time::Duration::from_secs(10))?;

    match updater.check().await {
        Ok(Some(update)) => {
            let latest_version = update.version.trim().trim_start_matches(['v', 'V']).to_string();
            let release_date = update.date.and_then(|d| {
                chrono::DateTime::from_timestamp(d.unix_timestamp(), d.nanosecond())
                    .map(|dt| dt.to_rfc3339())
            });
            Ok(UpdateCheckResult {
                checked: true,
                skipped_reason: None,
                update_available: true,
                current_version,
                latest_version: Some(latest_version),
                release_notes: update.body,
                release_date,
                last_update_check_epoch_sec: recorded_epoch_sec,
            })
        }
        Ok(None) => Ok(UpdateCheckResult {
            checked: true,
            skipped_reason: None,
            update_available: false,
            current_version: current_version.clone(),
            latest_version: Some(current_version),
            release_notes: None,
            release_date: None,
            last_update_check_epoch_sec: recorded_epoch_sec,
        }),
        Err(err) => Err(err.to_string()),
    }
}

/// Downloads, cryptographically verifies (minisign), and installs an available application update
/// via the Rust updater client while streaming `"app-update-progress"` events to the WebView.
#[tauri::command]
pub async fn install_app_update(app: AppHandle) -> Result<bool, String> {
    let disabled_by_env = diagnostics::is_telemetry_disabled_by_env();
    let updater = build_app_updater(&app, disabled_by_env, std::time::Duration::from_secs(600))?;

    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Ok(false);
    };

    let mut first_chunk = true;
    let total_downloaded = Arc::new(AtomicU64::new(0));
    let total_for_chunk = Arc::clone(&total_downloaded);
    let total_for_finish = Arc::clone(&total_downloaded);
    let app_for_chunk = app.clone();
    let app_for_finish = app.clone();

    update
        .download_and_install(
            move |chunk_length, content_length| {
                if first_chunk {
                    first_chunk = false;
                    let _ = app_for_chunk.emit(
                        EVENT_APP_UPDATE_PROGRESS,
                        AppUpdateProgressEvent {
                            event: "started",
                            content_length: Some(content_length),
                            chunk_length: None,
                            downloaded_bytes: Some(0),
                        },
                    );
                }
                let chunk_u64 = chunk_length as u64;
                let downloaded = total_for_chunk
                    .fetch_add(chunk_u64, Ordering::Relaxed)
                    .saturating_add(chunk_u64);
                let _ = app_for_chunk.emit(
                    EVENT_APP_UPDATE_PROGRESS,
                    AppUpdateProgressEvent {
                        event: "progress",
                        content_length: Some(content_length),
                        chunk_length: Some(chunk_u64),
                        downloaded_bytes: Some(downloaded),
                    },
                );
            },
            move || {
                let downloaded = total_for_finish.load(Ordering::Relaxed);
                let _ = app_for_finish.emit(
                    EVENT_APP_UPDATE_PROGRESS,
                    AppUpdateProgressEvent {
                        event: "finished",
                        content_length: None,
                        chunk_length: None,
                        downloaded_bytes: Some(downloaded),
                    },
                );
            },
        )
        .await
        .map_err(|e| e.to_string())?;

    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::{select_audio_playback_strategy, PlaybackBytesStrategy};
    use crate::pipeline::ffmpeg::{
        validate_approved_media_file, MAX_DIRECT_COMPRESSED_AUDIO_BYTES,
        MAX_DIRECT_PLAYBACK_AUDIO_BYTES,
    };
    use std::fs;
    use std::path::Path;

    #[test]
    fn media_allowlist_rejects_sensitive_files_directories_and_non_media_symlinks() {
        let base = std::env::temp_dir().join(format!(
            "easysrt_media_allowlist_{}",
            uuid::Uuid::new_v4()
        ));
        let ssh_dir = base.join(".ssh");
        fs::create_dir_all(&ssh_dir).unwrap();

        let json_file = base.join("config.json");
        let ssh_key = ssh_dir.join("id_rsa");
        let mp3_file = base.join("sample.MP3");
        let webm_file = base.join("video.webm");
        let opus_file = base.join("voice.opus");
        let wma_file = base.join("legacy.wma");

        fs::write(&json_file, b"{}").unwrap();
        fs::write(&ssh_key, b"-----BEGIN OPENSSH PRIVATE KEY-----").unwrap();
        fs::write(&mp3_file, b"ID3").unwrap();
        fs::write(&webm_file, b"WEBM").unwrap();
        fs::write(&opus_file, b"OggS").unwrap();
        fs::write(&wma_file, b"ASF").unwrap();

        // Must reject non-media files, extensionless keys, directories, empty/NUL, and missing paths
        assert!(validate_approved_media_file(json_file.to_str().unwrap()).is_err());
        assert!(validate_approved_media_file(ssh_key.to_str().unwrap()).is_err());
        assert!(validate_approved_media_file(base.to_str().unwrap()).is_err());
        assert!(validate_approved_media_file("").is_err());
        assert!(validate_approved_media_file("clip.mp3\0.json").is_err());
        assert!(validate_approved_media_file(base.join("missing.mp3").to_str().unwrap()).is_err());

        // Must accept approved media extensions (case-insensitive)
        assert!(validate_approved_media_file(mp3_file.to_str().unwrap()).is_ok());
        assert!(validate_approved_media_file(webm_file.to_str().unwrap()).is_ok());
        assert!(validate_approved_media_file(opus_file.to_str().unwrap()).is_ok());
        assert!(validate_approved_media_file(wma_file.to_str().unwrap()).is_ok());

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;

            // Symlinks disguised with `.mp3` extension pointing to non-media files MUST be rejected
            let evil_json_link = base.join("disguised_json.mp3");
            let evil_ssh_link = base.join("disguised_key.wav");
            let evil_dir_link = base.join("disguised_dir.mp4");
            let good_media_link = base.join("alias_clip.mp3");

            symlink(&json_file, &evil_json_link).unwrap();
            symlink(&ssh_key, &evil_ssh_link).unwrap();
            symlink(&ssh_dir, &evil_dir_link).unwrap();
            symlink(&mp3_file, &good_media_link).unwrap();

            assert!(
                validate_approved_media_file(evil_json_link.to_str().unwrap()).is_err(),
                "Symlink fake.mp3 -> config.json must be rejected"
            );
            assert!(
                validate_approved_media_file(evil_ssh_link.to_str().unwrap()).is_err(),
                "Symlink fake.wav -> .ssh/id_rsa must be rejected"
            );
            assert!(
                validate_approved_media_file(evil_dir_link.to_str().unwrap()).is_err(),
                "Symlink fake.mp4 -> directory must be rejected"
            );

            // Symlink pointing to a genuine approved media file resolves to its canonical target
            let resolved =
                validate_approved_media_file(good_media_link.to_str().unwrap()).unwrap();
            assert_eq!(resolved, fs::canonicalize(&mp3_file).unwrap());
        }

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn select_audio_playback_strategy_handles_formats_and_size_bounds() {
        for ext in ["mp3", "MP3", "ogg", "m4a", "aac", "opus"] {
            let p = Path::new("/tmp").join(format!("clip.{ext}"));
            assert_eq!(
                select_audio_playback_strategy(&p, 2 * 1024 * 1024),
                PlaybackBytesStrategy::DirectRawBytes,
                "expected DirectRawBytes for small .{ext}"
            );
            assert_eq!(
                select_audio_playback_strategy(&p, 55 * 1024 * 1024),
                PlaybackBytesStrategy::DirectRawBytes,
                "expected DirectRawBytes for 55 MiB podcast .{ext}"
            );
            assert_eq!(
                select_audio_playback_strategy(&p, MAX_DIRECT_COMPRESSED_AUDIO_BYTES),
                PlaybackBytesStrategy::DirectRawBytes,
                "expected DirectRawBytes at exact limit for .{ext}"
            );
            assert_eq!(
                select_audio_playback_strategy(&p, MAX_DIRECT_COMPRESSED_AUDIO_BYTES + 1),
                PlaybackBytesStrategy::TranscodeCompactAudio,
                "expected TranscodeCompactAudio over limit for .{ext}"
            );
        }

        for ext in ["wav", "WAV", "flac"] {
            let p = Path::new("/tmp").join(format!("studio.{ext}"));
            assert_eq!(
                select_audio_playback_strategy(&p, 2 * 1024 * 1024),
                PlaybackBytesStrategy::DirectRawBytes,
                "expected DirectRawBytes for small .{ext}"
            );
            assert_eq!(
                select_audio_playback_strategy(&p, MAX_DIRECT_PLAYBACK_AUDIO_BYTES),
                PlaybackBytesStrategy::DirectRawBytes,
                "expected DirectRawBytes at exact limit for .{ext}"
            );
            assert_eq!(
                select_audio_playback_strategy(&p, MAX_DIRECT_PLAYBACK_AUDIO_BYTES + 1),
                PlaybackBytesStrategy::TranscodeCompactAudio,
                "expected TranscodeCompactAudio over limit for .{ext}"
            );
        }

        for ext in ["mp4", "mkv", "mov", "webm", "wma", "avi"] {
            let p = Path::new("/tmp").join(format!("video.{ext}"));
            assert_eq!(
                select_audio_playback_strategy(&p, 1024 * 1024),
                PlaybackBytesStrategy::TranscodeCompactAudio,
                "expected TranscodeCompactAudio for container/legacy .{ext}"
            );
        }
    }

    #[test]
    fn default_capability_excludes_updater_default_permission() {
        let raw = include_str!("../capabilities/default.json");
        let parsed: serde_json::Value = serde_json::from_str(raw).unwrap();
        let perms = parsed["permissions"]
            .as_array()
            .expect("permissions must be an array");
        assert!(
            !perms.iter().any(|p| p.as_str() == Some("updater:default")),
            "updater:default must not be present in capabilities/default.json"
        );
        assert!(!raw.contains("updater:default"));
    }

    #[test]
    fn hyprland_window_addr_validation_rejects_injection_and_accepts_hex() {
        use super::is_valid_hyprland_window_addr;

        assert!(is_valid_hyprland_window_addr("0x55a1b2c3d4e0"));
        assert!(is_valid_hyprland_window_addr("0x1"));
        assert!(!is_valid_hyprland_window_addr("0x"));
        assert!(!is_valid_hyprland_window_addr("55a1b2c3"));
        assert!(!is_valid_hyprland_window_addr("0x1234\"}) ; exec"));
        assert!(!is_valid_hyprland_window_addr("0xzzzz"));
        assert!(!is_valid_hyprland_window_addr(&format!(
            "0x{}",
            "a".repeat(33)
        )));
    }

    #[test]
    fn app_update_progress_payload_serializes_camel_case() {
        use super::AppUpdateProgressEvent;

        let started = serde_json::to_value(AppUpdateProgressEvent {
            event: "started",
            content_length: Some(Some(1024)),
            chunk_length: None,
            downloaded_bytes: Some(0),
        })
        .unwrap();
        assert_eq!(started["event"], "started");
        assert_eq!(started["contentLength"], 1024);
        assert!(started.get("chunkLength").is_none());
        assert_eq!(started["downloadedBytes"], 0);

        let started_unknown_len = serde_json::to_value(AppUpdateProgressEvent {
            event: "started",
            content_length: Some(None),
            chunk_length: None,
            downloaded_bytes: Some(0),
        })
        .unwrap();
        assert!(started_unknown_len.get("contentLength").unwrap().is_null());

        let finished = serde_json::to_value(AppUpdateProgressEvent {
            event: "finished",
            content_length: None,
            chunk_length: None,
            downloaded_bytes: Some(1024),
        })
        .unwrap();
        assert_eq!(finished["event"], "finished");
        assert!(finished.get("contentLength").is_none());
        assert!(finished.get("chunkLength").is_none());
        assert_eq!(finished["downloadedBytes"], 1024);
    }
}
