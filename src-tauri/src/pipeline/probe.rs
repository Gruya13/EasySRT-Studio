//! Workstream 5 — Preemptible 3-Stage Background Media Intake Probe.
//!
//! Runs quietly after audio/video import (strictly serialized one file at a time,
//! zero overlap with real transcription/translation jobs) and progressively emits
//! `probe-progress` (`EVENT_PROBE_PROGRESS`) events across:
//! 1. Stage 1 (`"acoustic"`): FFmpeg duration + sparse 12 s 16 kHz PCM windows +
//!    CPU MFCC/F0 speaker count (`diarizer::estimate_speaker_count_from_wav_slices`)
//!    and voiced speech ratio.
//! 2. Stage 2 (`"asr"`): `whisper-cli` on the first ~35 s window for `detected_language`
//!    and a ~80–120 word transcript snippet.
//! 3. Stage 3 (`"topic"`): Configured cloud LLM (or idle GPU local `llama-server`)
//!    via `translator::classify_media_topic` for concise topic + suggested register.
//!
//! Clicking Run/Transcribe or calling `cancel_media_probe` sets `cancel_flag` and
//! awaits clean teardown (including temp WAV cleanup and local `llama-server` stop)
//! so zero GPU/VRAM contention occurs.

use crate::models::{
    AppConfig, CatalogItemKind, MediaProbeResult, TokenUsage, TranslationProviderKind,
    TranslationStyle, VramTier, EVENT_PROBE_PROGRESS,
};
use crate::pipeline::{diarizer, ffmpeg, llama_server, translator, whisper, PipelineState};
use crate::{diagnostics, hardware, setup_manager, storage};
use anyhow::{anyhow, Context, Result};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const SHORT_CLIP_THRESHOLD_MS: u64 = 90_000;
const SPARSE_WINDOW_SECS: f64 = 14.0;
const SPARSE_WINDOW_FRACTIONS: [f64; 6] = [0.0, 0.16, 0.34, 0.52, 0.70, 0.88];
const ASR_SNIPPET_WINDOW_SECS: f64 = 35.0;
/// Media longer than 5 minutes (`300_000 ms`) uses two-window Stage 2 sampling (`[Intro]` + `[Main conversation]`).
pub const TWO_WINDOW_PROBE_THRESHOLD_MS: u64 = 300_000;
const TWO_WINDOW_INTRO_SECS: f64 = 18.0;
const TWO_WINDOW_MAIN_SECS: f64 = 25.0;
const TWO_WINDOW_MAIN_CENTER_FRACTION: f64 = 0.20;
const TWO_WINDOW_INTRO_MAX_WORDS: usize = 50;
const TWO_WINDOW_MAIN_MAX_WORDS: usize = 70;
const MAX_SNIPPET_WORDS: usize = 120;
const MAX_TOPIC_SNIPPET_CHARS: usize = 1_800;
const MAX_TOPIC_CONTEXT_CHARS: usize = 200;
const MIN_SNIPPET_WORDS_FOR_TOPIC: usize = 5;
const MAX_PROBE_HTTP_RESPONSE_BYTES: usize = 1024 * 1024;
const PROBE_LLM_TIMEOUT_SECS: u64 = 15;
const ANTHROPIC_API_VERSION: &str = "2023-06-01";
const OPENROUTER_HTTP_REFERER: &str = "https://github.com/Gruya13/EasySRT-Studio";
const OPENROUTER_APP_TITLE: &str = "EasySRT Studio";

const SPEECH_FRAME_LEN: usize = 512; // 32 ms @ 16 kHz
const SPEECH_HOP_LEN: usize = 320; // 20 ms @ 16 kHz
const SPEECH_ABS_RMS_FLOOR: f64 = 0.004;
const SPEECH_REL_RMS_RATIO: f64 = 0.12;

/// Stage 2 ASR sampling window descriptor.
#[derive(Debug, Clone, PartialEq)]
pub struct ProbeAsrWindow {
    pub label: &'static str,
    pub start_secs: f64,
    pub duration_secs: f64,
}

/// Wire protocol used by the Stage 3 media topic classifier.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProbeWireProtocol {
    OpenAiChatCompletions,
    AnthropicMessages,
}

/// Resolved LLM endpoint used for Stage 3 topic classification across all providers.
#[derive(Debug, Clone)]
pub struct ProbeCloudEndpoint {
    pub provider: TranslationProviderKind,
    pub protocol: ProbeWireProtocol,
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
    pub extra_headers: Vec<(String, String)>,
}

/// Stage 3 topic classification paired with reported token usage.
#[derive(Debug, Clone)]
pub struct ProbeTopicClassificationOutput {
    pub classification: translator::MediaTopicClassification,
    pub usage: TokenUsage,
}

/// Full output returned by [`probe_media_file_with_usage`], exposing Stage 3 token usage
/// so callers can accumulate probe costs into the local usage ledger.
#[derive(Debug, Clone)]
pub struct MediaProbeOutput {
    pub result: MediaProbeResult,
    pub topic_usage: Option<TokenUsage>,
    pub topic_provider: Option<TranslationProviderKind>,
    pub topic_model: Option<String>,
}

/// RAII cleanup guard guaranteeing every temporary probe WAV file is deleted
/// on normal completion, cancellation, error, or panic.
struct TempFileCleanupGuard {
    paths: Vec<PathBuf>,
}

impl TempFileCleanupGuard {
    fn new() -> Self {
        Self { paths: Vec::new() }
    }

    fn track(&mut self, path: PathBuf) {
        self.paths.push(path);
    }
}

impl Drop for TempFileCleanupGuard {
    fn drop(&mut self) {
        for path in &self.paths {
            let _ = fs::remove_file(path);
        }
    }
}

/// Computes sparse `(start_secs, duration_secs)` windows for Stage 1 acoustic probing:
/// - Clips `<= 90 s`: single full-clip window `(0.0, dur_secs)`.
/// - Clips `> 90 s`: up to 6 sparse 14-second windows at `0%`, `16%`, `34%`, `52%`, `70%`, `88%`.
pub fn compute_probe_window_plan(duration_ms: u64) -> Vec<(f64, f64)> {
    if duration_ms == 0 {
        return vec![(0.0, SPARSE_WINDOW_SECS)];
    }

    let dur_secs = (duration_ms as f64) / 1000.0;
    if duration_ms <= SHORT_CLIP_THRESHOLD_MS {
        return vec![(0.0, dur_secs.max(0.5))];
    }

    let mut windows: Vec<(f64, f64)> = Vec::with_capacity(SPARSE_WINDOW_FRACTIONS.len());
    let max_start = (dur_secs - SPARSE_WINDOW_SECS).max(0.0);

    for frac in SPARSE_WINDOW_FRACTIONS {
        let start = (dur_secs * frac).min(max_start).max(0.0);
        let win_dur = SPARSE_WINDOW_SECS.min((dur_secs - start).max(0.5));
        if windows
            .last()
            .is_some_and(|&(prev_s, prev_d)| start < prev_s + prev_d - 0.5)
        {
            continue;
        }
        windows.push((start, win_dur));
    }

    if windows.is_empty() {
        windows.push((0.0, dur_secs.clamp(0.5, SPARSE_WINDOW_SECS)));
    }

    windows
}

/// Computes Stage 2 ASR sampling windows:
/// - Media `<= 300_000 ms` (5 min): single `~35 s` window starting at `0 s`.
/// - Media `> 300_000 ms` (> 5 min): two compact windows totaling `43 s` (`<= 45 s`):
///   - Window A (`Intro`): `0..18 s`
///   - Window B (`Main conversation`): centered at `20%` of media duration (`25 s` span)
pub fn compute_asr_probe_window_plan(duration_ms: u64) -> Vec<ProbeAsrWindow> {
    if duration_ms <= TWO_WINDOW_PROBE_THRESHOLD_MS {
        let dur_secs = if duration_ms > 0 {
            ASR_SNIPPET_WINDOW_SECS.min((duration_ms as f64 / 1000.0).max(1.0))
        } else {
            ASR_SNIPPET_WINDOW_SECS
        };
        return vec![ProbeAsrWindow {
            label: "Intro",
            start_secs: 0.0,
            duration_secs: dur_secs,
        }];
    }

    let dur_secs = (duration_ms as f64) / 1000.0;
    let center = dur_secs * TWO_WINDOW_MAIN_CENTER_FRACTION;
    let max_main_start = (dur_secs - TWO_WINDOW_MAIN_SECS).max(TWO_WINDOW_INTRO_SECS);
    let main_start = (center - TWO_WINDOW_MAIN_SECS / 2.0)
        .max(TWO_WINDOW_INTRO_SECS)
        .min(max_main_start);
    let main_dur = TWO_WINDOW_MAIN_SECS.min((dur_secs - main_start).max(1.0));

    vec![
        ProbeAsrWindow {
            label: "Intro",
            start_secs: 0.0,
            duration_secs: TWO_WINDOW_INTRO_SECS,
        },
        ProbeAsrWindow {
            label: "Main conversation",
            start_secs: main_start,
            duration_secs: main_dur,
        },
    ]
}

fn collapse_inline_whitespace(raw: &str) -> String {
    raw.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Formats the Stage 2 transcript snippet for Stage 3 topic classification.
/// When both windows are non-empty, preserves explicit `[Intro]` and `[Main conversation]`
/// section headers so the classifier prioritizes the main conversation for register/address.
pub fn format_two_window_probe_snippet(intro_text: &str, main_text: &str) -> String {
    let intro = collapse_inline_whitespace(intro_text);
    let main = collapse_inline_whitespace(main_text);
    match (intro.is_empty(), main.is_empty()) {
        (false, false) => format!("[Intro]\n{intro}\n\n[Main conversation]\n{main}"),
        (false, true) => intro,
        (true, false) => main,
        (true, true) => String::new(),
    }
}

/// System prompt for Stage 3 topic/style/address classification, explicitly instructing
/// the model to prioritize `[Main conversation]` over `[Intro]` when they differ.
pub fn build_probe_topic_system_prompt() -> &'static str {
    "You classify audio/video transcript snippets for a subtitle translation studio.\n\
     Output ONLY a strict compact JSON object with four keys:\n\
     {\"topic\": \"<concise 3-7 word topic/domain summary>\", \"suggestedStyle\": \"natural\" | \"formal\", \"suggestedAddress\": \"vi\" | \"ti\" | \"auto\", \"estimatedSpeakers\": 1 | 2 | 3}\n\
     RULES:\n\
     - Snippets from long media may contain separate `[Intro]` and `[Main conversation]` sections. Whenever `[Intro]` and `[Main conversation]` differ in tone, formality, or speaker rapport, determine `suggestedAddress` and `suggestedStyle` primarily from `[Main conversation]`.\n\
     - Use \"natural\" for podcasts, interviews, vlogs, dialogue, gaming, comedy, or everyday conversational speech.\n\
     - Use \"formal\" for documentaries, news broadcasts, academic/scientific lectures, legal/medical/corporate presentations, or official speeches.\n\
     - For `suggestedAddress`: use \"vi\" for TV/press interviews, public figures, lectures, formal talks, or news; use \"ti\" for casual podcasts, long informal peer host+guest shows (>= 20 min), friends, or vlogs; use \"auto\" if unclear.\n\
     - For `estimatedSpeakers`: use 1 for monologues, narrations, single-anchor news reports, lectures, tutorials, poetry, or storytelling (including rhetorical questions or quotes spoken by one narrator).\n\
     - Use 2 ONLY when the snippet unmistakably shows back-and-forth exchange between two distinct people (e.g., an interviewer asking a question and an interviewee answering, or two people greeting/conversing).\n\
     - Use 3 ONLY when 3 or more distinct speakers clearly participate in the snippet.\n\
     - Keep `topic` concise (3-7 words, no line breaks, no markdown fences, no commentary)."
}

struct CloudProviderProbeSpec {
    protocol: ProbeWireProtocol,
    base_url: &'static str,
    default_model: &'static str,
    extra_headers: &'static [(&'static str, &'static str)],
}

fn canonical_cloud_provider_spec(
    provider: TranslationProviderKind,
) -> Option<CloudProviderProbeSpec> {
    match provider {
        TranslationProviderKind::DeepSeek => Some(CloudProviderProbeSpec {
            protocol: ProbeWireProtocol::OpenAiChatCompletions,
            base_url: "https://api.deepseek.com/v1",
            default_model: "deepseek-chat",
            extra_headers: &[],
        }),
        TranslationProviderKind::OpenAi => Some(CloudProviderProbeSpec {
            protocol: ProbeWireProtocol::OpenAiChatCompletions,
            base_url: "https://api.openai.com/v1",
            default_model: "gpt-4.1-mini",
            extra_headers: &[],
        }),
        TranslationProviderKind::Anthropic => Some(CloudProviderProbeSpec {
            protocol: ProbeWireProtocol::AnthropicMessages,
            base_url: "https://api.anthropic.com/v1",
            default_model: "claude-sonnet-4-5",
            extra_headers: &[("anthropic-version", ANTHROPIC_API_VERSION)],
        }),
        TranslationProviderKind::Gemini => Some(CloudProviderProbeSpec {
            protocol: ProbeWireProtocol::OpenAiChatCompletions,
            base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
            default_model: "gemini-2.5-flash",
            extra_headers: &[],
        }),
        TranslationProviderKind::OpenRouter => Some(CloudProviderProbeSpec {
            protocol: ProbeWireProtocol::OpenAiChatCompletions,
            base_url: "https://openrouter.ai/api/v1",
            default_model: "google/gemini-2.5-flash",
            extra_headers: &[
                ("HTTP-Referer", OPENROUTER_HTTP_REFERER),
                ("X-Title", OPENROUTER_APP_TITLE),
            ],
        }),
        TranslationProviderKind::Groq => Some(CloudProviderProbeSpec {
            protocol: ProbeWireProtocol::OpenAiChatCompletions,
            base_url: "https://api.groq.com/openai/v1",
            default_model: "llama-3.3-70b-versatile",
            extra_headers: &[],
        }),
        TranslationProviderKind::Mistral => Some(CloudProviderProbeSpec {
            protocol: ProbeWireProtocol::OpenAiChatCompletions,
            base_url: "https://api.mistral.ai/v1",
            default_model: "mistral-medium-latest",
            extra_headers: &[],
        }),
        TranslationProviderKind::Xai => Some(CloudProviderProbeSpec {
            protocol: ProbeWireProtocol::OpenAiChatCompletions,
            base_url: "https://api.x.ai/v1",
            default_model: "grok-3-mini",
            extra_headers: &[],
        }),
        TranslationProviderKind::Together => Some(CloudProviderProbeSpec {
            protocol: ProbeWireProtocol::OpenAiChatCompletions,
            base_url: "https://api.together.xyz/v1",
            default_model: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
            extra_headers: &[],
        }),
        TranslationProviderKind::Fireworks => Some(CloudProviderProbeSpec {
            protocol: ProbeWireProtocol::OpenAiChatCompletions,
            base_url: "https://api.fireworks.ai/inference/v1",
            default_model: "accounts/fireworks/models/deepseek-v3",
            extra_headers: &[],
        }),
        TranslationProviderKind::LocalLlama | TranslationProviderKind::CustomOpenAi => None,
    }
}

/// Resolves a cloud Stage 3 topic-classifier endpoint for all 11 cloud providers using a
/// caller-supplied optional API key (pure, testable without `AppHandle`).
pub fn resolve_probe_cloud_endpoint_from_key(
    config: &AppConfig,
    provider: TranslationProviderKind,
    api_key: Option<String>,
) -> Result<ProbeCloudEndpoint> {
    let clean_key = api_key
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty());

    let configured_model = config
        .translation
        .provider_models
        .get(&provider)
        .map(|m| m.trim().to_string())
        .filter(|m| !m.is_empty());

    if provider == TranslationProviderKind::LocalLlama {
        return Err(anyhow!(
            "resolve_probe_cloud_endpoint called with LocalLlama provider"
        ));
    }

    if provider == TranslationProviderKind::CustomOpenAi {
        let base_url = config.translation.custom_base_url.trim().to_string();
        if base_url.is_empty() {
            return Err(anyhow!(
                "Custom OpenAI-compatible base URL is not configured in Settings."
            ));
        }
        let validated_url =
            translator::validate_translation_base_url(&base_url, clean_key.is_some())?;
        let model = configured_model
            .or_else(|| {
                let legacy = config.translation.custom_model.trim();
                (!legacy.is_empty()).then(|| legacy.to_string())
            })
            .unwrap_or_else(|| "default".to_string());
        return Ok(ProbeCloudEndpoint {
            provider,
            protocol: ProbeWireProtocol::OpenAiChatCompletions,
            base_url: validated_url.as_str().trim_end_matches('/').to_string(),
            model,
            api_key: clean_key,
            extra_headers: Vec::new(),
        });
    }

    let spec = canonical_cloud_provider_spec(provider)
        .ok_or_else(|| anyhow!("Unsupported cloud provider: {provider:?}"))?;

    let key = clean_key.ok_or_else(|| {
        anyhow!("API key is not configured for provider {provider:?}.")
    })?;

    let model = configured_model
        .or_else(|| {
            if provider == TranslationProviderKind::DeepSeek {
                let legacy = config.translation.deepseek_model.trim();
                (!legacy.is_empty()).then(|| legacy.to_string())
            } else {
                None
            }
        })
        .unwrap_or_else(|| spec.default_model.to_string());

    Ok(ProbeCloudEndpoint {
        provider,
        protocol: spec.protocol,
        base_url: spec.base_url.to_string(),
        model,
        api_key: Some(key),
        extra_headers: spec
            .extra_headers
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect(),
    })
}

/// Resolves a cloud Stage 3 topic-classifier endpoint for all 11 cloud providers using
/// EasySRT's OS keyring / encrypted-vault secret storage.
pub fn resolve_probe_cloud_endpoint(
    app: &AppHandle,
    config: &AppConfig,
    provider: TranslationProviderKind,
) -> Result<ProbeCloudEndpoint> {
    if provider == TranslationProviderKind::LocalLlama {
        return Err(anyhow!(
            "resolve_probe_cloud_endpoint called with LocalLlama provider"
        ));
    }
    let key = storage::get_api_key_with_opt_in(app, provider, config.allow_local_encrypted_vault)?;
    resolve_probe_cloud_endpoint_from_key(config, provider, key)
}

fn sanitize_probe_error_preview(raw: &str, max_chars: usize) -> String {
    let bounded: String = raw
        .chars()
        .take(max_chars.saturating_mul(4).max(1024))
        .collect();
    diagnostics::sanitize_diagnostic_text(&bounded)
        .chars()
        .take(max_chars)
        .collect()
}

fn sanitize_probe_topic(raw: &str) -> Option<String> {
    let collapsed = collapse_inline_whitespace(raw);
    let capped: String = collapsed
        .chars()
        .take(MAX_TOPIC_CONTEXT_CHARS)
        .collect::<String>()
        .trim()
        .to_string();
    if capped.is_empty() {
        None
    } else {
        Some(capped)
    }
}

fn sanitize_multiline_snippet(raw: &str, max_chars: usize) -> String {
    let cleaned: String = raw
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .filter(|c| *c == '\n' || !c.is_control())
        .collect();
    cleaned.trim().chars().take(max_chars).collect()
}

async fn read_response_body_limited(mut resp: reqwest::Response, max_bytes: usize) -> Result<String> {
    let mut buf = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .context("Failed reading probe LLM response stream")?
    {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(anyhow!(
                "Probe LLM response exceeded maximum allowed size ({max_bytes} bytes)"
            ));
        }
        buf.extend_from_slice(&chunk);
    }
    String::from_utf8(buf).context("Probe LLM response was not valid UTF-8")
}

#[derive(Debug, Deserialize)]
struct ProbeTopicClassificationResponse {
    topic: String,
    #[serde(
        default,
        alias = "suggestedStyle",
        alias = "suggested_style",
        alias = "style"
    )]
    suggested_style: Option<String>,
    #[serde(
        default,
        alias = "suggestedAddress",
        alias = "suggested_address",
        alias = "addressForm"
    )]
    suggested_address: Option<String>,
    #[serde(
        default,
        alias = "estimatedSpeakers",
        alias = "estimated_speakers",
        alias = "speakers"
    )]
    estimated_speakers: Option<u32>,
}

fn parse_openai_usage(value: &serde_json::Value) -> TokenUsage {
    let Some(usage) = value.get("usage") else {
        return TokenUsage::default();
    };
    let input_tokens = usage
        .get("prompt_tokens")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0);
    let output_tokens = usage
        .get("completion_tokens")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0);
    let cached_input_tokens = usage
        .get("prompt_tokens_details")
        .and_then(|d| d.get("cached_tokens"))
        .and_then(serde_json::Value::as_u64)
        .or_else(|| {
            usage
                .get("prompt_cache_hit_tokens")
                .and_then(serde_json::Value::as_u64)
        })
        .unwrap_or(0)
        .min(input_tokens);
    let reported_cost_usd = usage
        .get("cost")
        .and_then(serde_json::Value::as_f64)
        .filter(|c| c.is_finite() && *c >= 0.0);

    TokenUsage {
        input_tokens,
        cached_input_tokens,
        output_tokens,
        reported_cost_usd,
    }
}

fn parse_anthropic_usage(value: &serde_json::Value) -> TokenUsage {
    let Some(usage) = value.get("usage") else {
        return TokenUsage::default();
    };
    let non_cached_input = usage
        .get("input_tokens")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0);
    let cache_read = usage
        .get("cache_read_input_tokens")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0);
    let output_tokens = usage
        .get("output_tokens")
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(0);

    TokenUsage {
        input_tokens: non_cached_input.saturating_add(cache_read),
        cached_input_tokens: cache_read,
        output_tokens,
        reported_cost_usd: None,
    }
}

fn parse_anthropic_message_text(value: &serde_json::Value) -> Result<String> {
    let blocks = value
        .get("content")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| anyhow!("Anthropic response missing 'content' array"))?;
    let mut joined = String::new();
    for block in blocks {
        if block.get("type").and_then(serde_json::Value::as_str) == Some("text") {
            if let Some(text) = block.get("text").and_then(serde_json::Value::as_str) {
                joined.push_str(text);
            }
        }
    }
    if joined.trim().is_empty() {
        return Err(anyhow!("Anthropic response contained no text blocks"));
    }
    Ok(joined)
}

/// Classifies a Stage 2 transcript snippet (including `[Intro]` / `[Main conversation]`
/// sections for media `> 5 min`) across all 11 cloud providers and local `llama-server`,
/// returning both the classification and reported [`TokenUsage`].
/// Enforces `SEC-H2` URL validation, zero redirects, bounded response reads, and a 15 s timeout.
pub async fn classify_media_topic_with_usage(
    endpoint: &ProbeCloudEndpoint,
    snippet: &str,
    detected_language: Option<&str>,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<ProbeTopicClassificationOutput> {
    if cancel_flag.load(Ordering::SeqCst) {
        return Err(anyhow!("Probe cancelled"));
    }

    let capped_snippet = sanitize_multiline_snippet(snippet, MAX_TOPIC_SNIPPET_CHARS);
    if capped_snippet.is_empty() {
        return Err(anyhow!("Media topic classification snippet is empty"));
    }

    let has_key = endpoint
        .api_key
        .as_deref()
        .is_some_and(|k| !k.trim().is_empty());
    let validated_base = translator::validate_translation_base_url(&endpoint.base_url, has_key)?;
    let base = validated_base.as_str().trim_end_matches('/');

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(PROBE_LLM_TIMEOUT_SECS))
        .build()
        .context("Failed to initialize probe HTTP client")?;

    let system_prompt = build_probe_topic_system_prompt();
    let user_payload = serde_json::json!({
        "detected_language": detected_language
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("unknown"),
        "snippet": capped_snippet,
    });
    let user_prompt = serde_json::to_string(&user_payload)
        .context("Failed to serialize media topic classification payload")?;

    let model = if endpoint.model.trim().is_empty() {
        "local-model".to_string()
    } else {
        endpoint.model.trim().to_string()
    };

    let (url, req_builder) = match endpoint.protocol {
        ProbeWireProtocol::AnthropicMessages => {
            let url = format!("{base}/messages");
            let body = serde_json::json!({
                "model": model,
                "max_tokens": 256,
                "temperature": 0.2,
                "system": system_prompt,
                "messages": [{ "role": "user", "content": user_prompt }],
            });
            let mut req = client.post(&url).json(&body);
            if let Some(key) = endpoint.api_key.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
                req = req.header("x-api-key", key);
            }
            for (hk, hv) in &endpoint.extra_headers {
                req = req.header(hk, hv);
            }
            (url, req)
        }
        ProbeWireProtocol::OpenAiChatCompletions => {
            let url = format!("{base}/chat/completions");
            let response_format = if translator::is_loopback_endpoint(&validated_base) {
                serde_json::json!({
                    "type": "json_schema",
                    "json_schema": {
                        "name": "media_topic_classification",
                        "strict": true,
                        "schema": {
                            "type": "object",
                            "properties": {
                                "topic": { "type": "string" },
                                "suggestedStyle": { "type": "string", "enum": ["natural", "formal"] },
                                "suggestedAddress": { "type": "string", "enum": ["vi", "ti", "auto"] },
                                "estimatedSpeakers": { "type": "integer", "minimum": 1, "maximum": 3 }
                            },
                            "required": ["topic", "suggestedStyle", "suggestedAddress", "estimatedSpeakers"],
                            "additionalProperties": false
                        }
                    }
                })
            } else {
                serde_json::json!({ "type": "json_object" })
            };
            let body = serde_json::json!({
                "model": model,
                "messages": [
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": user_prompt }
                ],
                "temperature": 0.2,
                "response_format": response_format,
            });
            let mut req = client.post(&url).json(&body);
            if let Some(key) = endpoint.api_key.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
                req = req.bearer_auth(key);
            }
            for (hk, hv) in &endpoint.extra_headers {
                req = req.header(hk, hv);
            }
            (url, req)
        }
    };

    let resp = tokio::select! {
        res = req_builder.send() => res.with_context(|| format!("Probe HTTP request to {url} failed"))?,
        _ = async {
            while !cancel_flag.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        } => {
            return Err(anyhow!("Probe cancelled"));
        }
    };

    let status = resp.status();
    let body_text = read_response_body_limited(resp, MAX_PROBE_HTTP_RESPONSE_BYTES).await?;
    if !status.is_success() {
        return Err(anyhow!(
            "Probe LLM endpoint returned HTTP {}: {}",
            status,
            sanitize_probe_error_preview(&body_text, 300)
        ));
    }

    let envelope: serde_json::Value = serde_json::from_str(&body_text).with_context(|| {
        format!(
            "Failed to deserialize probe LLM response: {}",
            sanitize_probe_error_preview(&body_text, 240)
        )
    })?;

    let (raw_content, usage) = match endpoint.protocol {
        ProbeWireProtocol::AnthropicMessages => (
            parse_anthropic_message_text(&envelope)?,
            parse_anthropic_usage(&envelope),
        ),
        ProbeWireProtocol::OpenAiChatCompletions => {
            let content = envelope
                .get("choices")
                .and_then(serde_json::Value::as_array)
                .and_then(|choices| choices.first())
                .and_then(|c| c.get("message"))
                .and_then(|m| m.get("content"))
                .and_then(serde_json::Value::as_str)
                .ok_or_else(|| anyhow!("Chat completions response contained no choices"))?
                .to_string();
            (content, parse_openai_usage(&envelope))
        }
    };

    let cleaned = translator::clean_llm_json_response(&raw_content);
    let parsed: ProbeTopicClassificationResponse =
        serde_json::from_str(&cleaned).with_context(|| {
            format!(
                "Failed to parse media topic classification JSON (cleaned: {})",
                sanitize_probe_error_preview(&cleaned, 240)
            )
        })?;

    let topic = sanitize_probe_topic(&parsed.topic)
        .ok_or_else(|| anyhow!("Media topic classification returned an empty topic"))?;

    let suggested_style = match parsed
        .suggested_style
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .as_deref()
    {
        Some(s) if s == "formal" || s.starts_with("formal") || s.starts_with("knjiž") => {
            TranslationStyle::Formal
        }
        _ => TranslationStyle::Natural,
    };

    let suggested_address = parsed
        .suggested_address
        .as_deref()
        .and_then(translator::parse_address_form_hint);

    let estimated_speakers = parsed
        .estimated_speakers
        .filter(|&n| n >= 1)
        .map(|n| n.clamp(1, 3));

    Ok(ProbeTopicClassificationOutput {
        classification: translator::MediaTopicClassification {
            topic,
            suggested_style,
            suggested_address,
            estimated_speakers,
        },
        usage,
    })
}

/// Reads a 16-bit PCM WAV file's `data` chunk samples normalized to `[-1.0, 1.0]`.
fn read_wav_pcm16_samples(path: &Path) -> Result<Vec<f64>> {
    let mut file = File::open(path)
        .with_context(|| format!("Failed to open probe WAV slice: {}", path.display()))?;
    let file_len = file
        .metadata()
        .with_context(|| format!("Failed to inspect probe WAV slice: {}", path.display()))?
        .len();
    if file_len < 12 {
        return Ok(Vec::new());
    }

    let mut riff = [0u8; 12];
    file.read_exact(&mut riff)?;
    if &riff[0..4] != b"RIFF" || &riff[8..12] != b"WAVE" {
        return Err(anyhow!("Invalid RIFF/WAVE header in {}", path.display()));
    }

    let mut pos: u64 = 12;
    let mut data_loc: Option<(u64, u64)> = None;
    while pos.saturating_add(8) <= file_len {
        let mut hdr = [0u8; 8];
        file.read_exact(&mut hdr)?;
        let chunk_size = u64::from(u32::from_le_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]));
        let payload_start = pos.saturating_add(8);

        if &hdr[0..4] == b"data" {
            let avail = file_len.saturating_sub(payload_start);
            let pcm_bytes = chunk_size.min(avail) & !1;
            data_loc = Some((payload_start, pcm_bytes));
            break;
        }

        let padded = chunk_size.saturating_add(chunk_size & 1);
        let Some(next_pos) = payload_start.checked_add(padded) else {
            break;
        };
        if next_pos <= pos || next_pos >= file_len {
            break;
        }
        file.seek(SeekFrom::Start(next_pos))?;
        pos = next_pos;
    }

    let Some((offset, pcm_bytes)) = data_loc else {
        return Ok(Vec::new());
    };
    if pcm_bytes == 0 {
        return Ok(Vec::new());
    }

    file.seek(SeekFrom::Start(offset))?;
    let mut raw = vec![0u8; pcm_bytes as usize];
    file.read_exact(&mut raw)?;

    let mut samples = Vec::with_capacity((pcm_bytes / 2) as usize);
    for &[lo, hi] in raw.as_chunks::<2>().0 {
        let s = i16::from_le_bytes([lo, hi]);
        samples.push(f64::from(s) / 32_768.0);
    }
    Ok(samples)
}

/// Computes active speech frame ratio in `0.0..=1.0` across one or more 16 kHz mono PCM16 WAV slices.
pub fn compute_speech_ratio_from_wav_slices(
    wav_paths: &[&Path],
    cancel_flag: &Arc<AtomicBool>,
) -> Result<f64> {
    if wav_paths.is_empty() {
        return Ok(0.0);
    }

    let mut frame_rms_values: Vec<f64> = Vec::new();
    let mut peak_rms = 0.0_f64;

    for &wav_path in wav_paths {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err(anyhow!("Probe cancelled"));
        }
        let samples = read_wav_pcm16_samples(wav_path)?;
        if samples.len() < SPEECH_FRAME_LEN {
            continue;
        }
        let inv_n = 1.0 / (SPEECH_FRAME_LEN as f64);
        let mut off = 0usize;
        while off.saturating_add(SPEECH_FRAME_LEN) <= samples.len() {
            let slice = &samples[off..off + SPEECH_FRAME_LEN];
            let mut sum = 0.0_f64;
            for &s in slice {
                sum += s;
            }
            let mean = sum * inv_n;
            let mut sq = 0.0_f64;
            for &s in slice {
                let d = s - mean;
                sq += d * d;
            }
            let rms = (sq * inv_n).max(0.0).sqrt();
            if rms.is_finite() {
                if rms > peak_rms {
                    peak_rms = rms;
                }
                frame_rms_values.push(rms);
            }
            off = off.saturating_add(SPEECH_HOP_LEN);
        }
    }

    if frame_rms_values.is_empty() || peak_rms < SPEECH_ABS_RMS_FLOOR {
        return Ok(0.0);
    }

    let gate = (peak_rms * SPEECH_REL_RMS_RATIO).max(SPEECH_ABS_RMS_FLOOR);
    let active = frame_rms_values.iter().filter(|&&r| r >= gate).count();
    let ratio = (active as f64) / (frame_rms_values.len() as f64);
    Ok(((ratio.clamp(0.0, 1.0)) * 1000.0).round() / 1000.0)
}

/// Runs CPU-only Stage 1 acoustic analysis (`estimated_speakers`, `speech_ratio`)
/// over extracted 16 kHz mono PCM16 WAV slices, checking `cancel_flag` cooperatively.
pub fn analyze_acoustic_wav_slices(
    wav_paths: &[&Path],
    cancel_flag: &Arc<AtomicBool>,
) -> Result<(u32, f64)> {
    if cancel_flag.load(Ordering::SeqCst) {
        return Err(anyhow!("Probe cancelled"));
    }

    let speech_ratio = compute_speech_ratio_from_wav_slices(wav_paths, cancel_flag)?;
    if cancel_flag.load(Ordering::SeqCst) {
        return Err(anyhow!("Probe cancelled"));
    }

    let speakers = diarizer::estimate_speaker_count_from_wav_slices(wav_paths)? as u32;
    Ok((speakers.clamp(1, 3), speech_ratio))
}

fn extract_snippet_text(words: &[crate::models::TimedWord], max_words: usize) -> String {
    words
        .iter()
        .map(|w| w.text.trim())
        .filter(|t| !t.is_empty())
        .take(max_words)
        .collect::<Vec<_>>()
        .join(" ")
}

fn apply_topic_classification_to_probe_result(
    result: &mut MediaProbeResult,
    classification: translator::MediaTopicClassification,
) {
    let resolved_addr = translator::resolve_auto_address_from_context(
        result.duration_ms,
        Some(&classification.topic),
        Some(classification.suggested_style == crate::models::TranslationStyle::Formal),
        classification.suggested_address,
    );
    result.topic = Some(classification.topic);
    result.suggested_style = Some(classification.suggested_style);
    if let Some(addr) = resolved_addr {
        result.suggested_address = Some(addr);
    }
    if let Some(llm_speakers) = classification.estimated_speakers {
        let merged = result
            .estimated_speakers
            .unwrap_or(1)
            .max(llm_speakers)
            .clamp(1, 3);
        result.estimated_speakers = Some(merged);
    }
}

fn emit_probe_progress(app: &AppHandle, result: &MediaProbeResult) {
    let _ = app.emit(EVENT_PROBE_PROGRESS, result.clone());
}

fn build_probe_temp_path(temp_dir: &Path, probe_nonce: &str, suffix: &str) -> PathBuf {
    temp_dir.join(format!("probe-{probe_nonce}-{suffix}.wav"))
}

/// Executes the 3-stage preemptible background media intake probe for `audio_path`.
///
/// Emits progressive `probe-progress` events (`"acoustic"` -> `"asr"` -> `"topic"` -> `"completed"`
/// or `"cancelled"` / `"failed"`) and guarantees all temporary WAV files and any transient
/// `llama-server` process are cleaned up before returning.
/// Validates a media probe `job_id` against `storage::validate_job_id` before any probe state
/// or subprocess is created.
pub fn validate_probe_job_id(job_id: &str) -> Result<&str> {
    let resolved_job_id = job_id.trim();
    if resolved_job_id.is_empty() {
        return Err(anyhow!("Media probe job_id must not be empty"));
    }
    storage::validate_job_id(resolved_job_id)?;
    Ok(resolved_job_id)
}

async fn probe_media_file_entry(
    app: Option<&AppHandle>,
    state: &PipelineState,
    job_id: &str,
    audio_path: &str,
) -> Result<MediaProbeOutput> {
    let resolved_job_id = validate_probe_job_id(job_id)?;
    let app = app.ok_or_else(|| anyhow!("AppHandle is required"))?;

    // Serialize probes strictly one-at-a-time: preempt any previous in-flight probe first.
    let (cancel_flag, _probe_guard) = state.begin_probe(resolved_job_id).await;

    let mut result = MediaProbeResult {
        job_id: resolved_job_id.to_string(),
        audio_path: audio_path.to_string(),
        stage: "acoustic".to_string(),
        duration_ms: None,
        speech_ratio: None,
        estimated_speakers: None,
        detected_language: None,
        topic: None,
        suggested_style: None,
        suggested_address: None,
        error: None,
    };
    let mut topic_usage: Option<TokenUsage> = None;
    let mut topic_provider: Option<TranslationProviderKind> = None;
    let mut topic_model: Option<String> = None;

    macro_rules! finish_cancelled {
        () => {{
            result.stage = "cancelled".to_string();
            emit_probe_progress(app, &result);
            return Ok(MediaProbeOutput {
                result,
                topic_usage,
                topic_provider,
                topic_model,
            });
        }};
    }

    if cancel_flag.load(Ordering::SeqCst) {
        finish_cancelled!();
    }

    let raw_audio_path = audio_path.to_string();
    let canonical_path =
        match tokio::task::spawn_blocking(move || ffmpeg::validate_approved_media_file(&raw_audio_path))
            .await
            .map_err(|e| anyhow!("Media validation task panicked: {e}"))?
        {
            Ok(p) => p,
            Err(err) => {
                result.stage = "failed".to_string();
                result.error = Some(err.to_string());
                emit_probe_progress(app, &result);
                return Err(err);
            }
        };

    let app_clone = app.clone();
    let (ffmpeg_bin, storage_paths) = match tokio::task::spawn_blocking(move || -> Result<_> {
        let ffmpeg = setup_manager::resolve_binary_path(&app_clone, CatalogItemKind::Ffmpeg)?;
        let paths = storage::resolve_storage_paths(&app_clone, None)?;
        Ok((ffmpeg, paths))
    })
    .await
    .map_err(|e| anyhow!("Probe path resolution task panicked: {e}"))?
    {
        Ok(pair) => pair,
        Err(err) => {
            result.stage = "failed".to_string();
            result.error = Some(err.to_string());
            emit_probe_progress(app, &result);
            return Err(err);
        }
    };

    let temp_dir = Path::new(&storage_paths.data_dir).join("temp");
    let _ = fs::create_dir_all(&temp_dir);
    let probe_nonce = uuid::Uuid::new_v4().to_string();
    let mut cleanup = TempFileCleanupGuard::new();

    // -----------------------------------------------------------------------
    // Stage 1: Acoustic & Speaker Probe (FFmpeg duration + full <= 90 s or sparse 14 s windows)
    // -----------------------------------------------------------------------
    let duration_ms = match ffmpeg::probe_media_duration_ms(&ffmpeg_bin, &canonical_path).await {
        Ok(ms) => ms,
        Err(err) => {
            if cancel_flag.load(Ordering::SeqCst) {
                finish_cancelled!();
            }
            result.stage = "failed".to_string();
            result.error = Some(err.to_string());
            emit_probe_progress(app, &result);
            return Err(err);
        }
    };
    result.duration_ms = Some(duration_ms);

    if cancel_flag.load(Ordering::SeqCst) {
        finish_cancelled!();
    }

    let window_plan = compute_probe_window_plan(duration_ms);
    let mut window_entries: Vec<(f64, PathBuf)> = Vec::with_capacity(window_plan.len());
    for (idx, (start_secs, win_dur)) in window_plan.iter().enumerate() {
        if cancel_flag.load(Ordering::SeqCst) {
            finish_cancelled!();
        }
        let win_path = build_probe_temp_path(&temp_dir, &probe_nonce, &format!("win{idx}"));
        cleanup.track(win_path.clone());
        match ffmpeg::extract_pcm16_window_wav(
            &ffmpeg_bin,
            &canonical_path,
            &win_path,
            *start_secs,
            *win_dur,
            &cancel_flag,
        )
        .await
        {
            Ok(extracted_ms) if extracted_ms > 0 => {
                window_entries.push((*start_secs, win_path));
            }
            Ok(_) => {}
            Err(err) => {
                if cancel_flag.load(Ordering::SeqCst) {
                    finish_cancelled!();
                }
                tracing::warn!(
                    "Probe window {idx} extraction failed for {}: {err:#}",
                    canonical_path.display()
                );
            }
        }
    }

    if !window_entries.is_empty() {
        let paths_for_cpu: Vec<PathBuf> = window_entries.iter().map(|(_, p)| p.clone()).collect();
        let flag_for_cpu = Arc::clone(&cancel_flag);
        let acoustic_res = tokio::task::spawn_blocking(move || {
            let refs: Vec<&Path> = paths_for_cpu.iter().map(PathBuf::as_path).collect();
            analyze_acoustic_wav_slices(&refs, &flag_for_cpu)
        })
        .await
        .map_err(|e| anyhow!("Acoustic probe task panicked: {e}"))?;

        match acoustic_res {
            Ok((speakers, speech_ratio)) => {
                result.estimated_speakers = Some(speakers);
                result.speech_ratio = Some(speech_ratio);
            }
            Err(err) => {
                if cancel_flag.load(Ordering::SeqCst) {
                    finish_cancelled!();
                }
                tracing::warn!("Acoustic probe analysis failed: {err:#}");
            }
        }
    }

    result.stage = "acoustic".to_string();
    emit_probe_progress(app, &result);

    if cancel_flag.load(Ordering::SeqCst) {
        finish_cancelled!();
    }

    // -----------------------------------------------------------------------
    // Stage 2: Speech Snippet ASR (single ~35 s window <= 5 min; two-window > 5 min)
    // -----------------------------------------------------------------------
    let app_for_whisper = app.clone();
    let whisper_assets = tokio::task::spawn_blocking(move || {
        let bin = setup_manager::resolve_binary_path(&app_for_whisper, CatalogItemKind::WhisperBin)
            .ok();
        let model = setup_manager::resolve_active_whisper_model_path(&app_for_whisper).ok();
        let vad = setup_manager::resolve_vad_model_path(&app_for_whisper)
            .ok()
            .flatten();
        (bin, model, vad)
    })
    .await
    .unwrap_or((None, None, None));

    let mut snippet_text = String::new();
    if let (Some(whisper_bin), Some(whisper_model), vad_model) = whisper_assets {
        let asr_plan = compute_asr_probe_window_plan(duration_ms);
        let is_two_window = asr_plan.len() == 2;
        let mut asr_wavs: Vec<(ProbeAsrWindow, PathBuf)> = Vec::with_capacity(asr_plan.len());

        for (idx, win) in asr_plan.into_iter().enumerate() {
            if cancel_flag.load(Ordering::SeqCst) {
                finish_cancelled!();
            }
            let reused = !is_two_window
                && duration_ms > 0
                && duration_ms <= (ASR_SNIPPET_WINDOW_SECS as u64) * 1000
                && window_entries.len() == 1;
            let wav_opt = if reused {
                Some(window_entries[0].1.clone())
            } else {
                let asr_path = build_probe_temp_path(&temp_dir, &probe_nonce, &format!("asr{idx}"));
                cleanup.track(asr_path.clone());
                match ffmpeg::extract_pcm16_window_wav(
                    &ffmpeg_bin,
                    &canonical_path,
                    &asr_path,
                    win.start_secs,
                    win.duration_secs,
                    &cancel_flag,
                )
                .await
                {
                    Ok(ms) if ms > 0 => Some(asr_path),
                    Ok(_) => None,
                    Err(err) => {
                        if cancel_flag.load(Ordering::SeqCst) {
                            finish_cancelled!();
                        }
                        tracing::warn!(
                            "Probe Stage 2 window {idx} ({}) WAV extraction failed: {err:#}",
                            win.label
                        );
                        None
                    }
                }
            };
            if let Some(p) = wav_opt {
                asr_wavs.push((win, p));
            }
        }

        let mut intro_text = String::new();
        let mut main_text = String::new();
        let mut intro_lang: Option<String> = None;
        let mut main_lang: Option<String> = None;
        let mut asr_succeeded = false;
        let empty_glossary = BTreeMap::new();

        for (win, asr_wav_path) in &asr_wavs {
            if cancel_flag.load(Ordering::SeqCst) {
                finish_cancelled!();
            }
            let max_words = if is_two_window {
                if win.label == "Intro" {
                    TWO_WINDOW_INTRO_MAX_WORDS
                } else {
                    TWO_WINDOW_MAIN_MAX_WORDS
                }
            } else {
                MAX_SNIPPET_WORDS
            };

            match whisper::run_whisper_cli(
                &whisper_bin,
                &whisper_model,
                vad_model.as_deref(),
                asr_wav_path,
                "auto",
                &empty_glossary,
                &cancel_flag,
                |_, _| {},
            )
            .await
            {
                Ok(whisper_out) => {
                    asr_succeeded = true;
                    let text = extract_snippet_text(&whisper_out.words, max_words);
                    if win.label == "Intro" {
                        intro_text = text;
                        intro_lang = whisper_out.detected_language.clone();
                    } else {
                        main_text = text;
                        main_lang = whisper_out.detected_language.clone();
                    }
                }
                Err(err) => {
                    if cancel_flag.load(Ordering::SeqCst) {
                        finish_cancelled!();
                    }
                    tracing::warn!(
                        "Probe Stage 2 Whisper ASR window '{}' skipped due to error: {err:#}",
                        win.label
                    );
                }
            }
        }

        if asr_succeeded {
            if duration_ms > SHORT_CLIP_THRESHOLD_MS
                && result.estimated_speakers.unwrap_or(1) <= 1
                && !window_entries.is_empty()
                && !asr_wavs.is_empty()
                && asr_wavs[0].1 != window_entries[0].1
                && !cancel_flag.load(Ordering::SeqCst)
            {
                let mut refined_paths = Vec::with_capacity(asr_wavs.len() + window_entries.len());
                for (_, p) in &asr_wavs {
                    refined_paths.push(p.clone());
                }
                let intro_end = asr_wavs[0].0.start_secs + asr_wavs[0].0.duration_secs;
                for (start_secs, p) in &window_entries {
                    if *start_secs >= intro_end - 1.0 {
                        refined_paths.push(p.clone());
                    }
                }
                if let Ok(Ok(refined_spk)) = tokio::task::spawn_blocking(move || {
                    let refs: Vec<&Path> = refined_paths.iter().map(PathBuf::as_path).collect();
                    diarizer::estimate_speaker_count_from_wav_slices(&refs)
                })
                .await
                {
                    if cancel_flag.load(Ordering::SeqCst) {
                        finish_cancelled!();
                    }
                    let refined_u32 = (refined_spk as u32).clamp(1, 3);
                    if refined_u32 > result.estimated_speakers.unwrap_or(1) {
                        result.estimated_speakers = Some(refined_u32);
                    }
                }
            }

            result.detected_language = main_lang.or(intro_lang);
            snippet_text = if is_two_window {
                format_two_window_probe_snippet(&intro_text, &main_text)
            } else {
                intro_text
            };
            result.stage = "asr".to_string();
            emit_probe_progress(app, &result);
        }
    }

    if cancel_flag.load(Ordering::SeqCst) {
        finish_cancelled!();
    }

    // -----------------------------------------------------------------------
    // Stage 3: Topic & Style Inference (All 11 cloud providers OR idle GPU local llama-server)
    // -----------------------------------------------------------------------
    let snippet_word_count = snippet_text.split_whitespace().count();
    if snippet_word_count >= MIN_SNIPPET_WORDS_FOR_TOPIC {
        let app_for_cfg = app.clone();
        let config_opt = tokio::task::spawn_blocking(move || storage::load_config(&app_for_cfg).ok())
            .await
            .ok()
            .flatten();

        if let Some(config) = config_opt {
            let mut local_guard: Option<llama_server::LlamaServerGuard> = None;

            let endpoint_opt = match config.translation.provider {
                TranslationProviderKind::LocalLlama => {
                    // Only spin up local llama-server for background topic probe when GPU is available
                    // and no active pipeline jobs are running.
                    if !state.has_active_jobs().await {
                        let app_local = app.clone();
                        let local_ready = tokio::task::spawn_blocking(move || {
                            let gpu = hardware::detect_gpu();
                            if gpu.recommended_tier == VramTier::CpuOnly {
                                return None;
                            }
                            let llama_bin = setup_manager::resolve_binary_path(
                                &app_local,
                                CatalogItemKind::LlamaBin,
                            )
                            .ok()?;
                            let llm_model =
                                setup_manager::resolve_active_llm_model_path(&app_local).ok()?;
                            Some((llama_bin, llm_model))
                        })
                        .await
                        .ok()
                        .flatten();

                        if let Some((llama_bin, llm_model)) = local_ready {
                            if !cancel_flag.load(Ordering::SeqCst) {
                                match llama_server::LlamaServerGuard::start_in_log_dir(
                                    &llama_bin,
                                    &llm_model,
                                    2048,
                                    &cancel_flag,
                                    &temp_dir,
                                )
                                .await
                                {
                                    Ok(guard) => {
                                        let ep = ProbeCloudEndpoint {
                                            provider: TranslationProviderKind::LocalLlama,
                                            protocol: ProbeWireProtocol::OpenAiChatCompletions,
                                            base_url: guard.base_url().to_string(),
                                            model: "local-llm".to_string(),
                                            api_key: Some(guard.api_key().to_string()),
                                            extra_headers: Vec::new(),
                                        };
                                        local_guard = Some(guard);
                                        Some(ep)
                                    }
                                    Err(err) => {
                                        if cancel_flag.load(Ordering::SeqCst) {
                                            finish_cancelled!();
                                        }
                                        tracing::warn!(
                                            "Probe Stage 3 local llama-server skipped: {err:#}"
                                        );
                                        None
                                    }
                                }
                            } else {
                                None
                            }
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                }
                cloud_provider => {
                    let app_ep = app.clone();
                    let cfg_ep = config.clone();
                    tokio::task::spawn_blocking(move || {
                        resolve_probe_cloud_endpoint(&app_ep, &cfg_ep, cloud_provider).ok()
                    })
                    .await
                    .ok()
                    .flatten()
                }
            };

            if let Some(endpoint) = endpoint_opt {
                let ep_provider = endpoint.provider;
                let ep_model = endpoint.model.clone();
                let topic_res = classify_media_topic_with_usage(
                    &endpoint,
                    &snippet_text,
                    result.detected_language.as_deref(),
                    &cancel_flag,
                )
                .await;

                if let Some(mut guard) = local_guard.take() {
                    guard.stop();
                }

                match topic_res {
                    Ok(output) => {
                        apply_topic_classification_to_probe_result(
                            &mut result,
                            output.classification,
                        );
                        topic_usage = Some(output.usage);
                        topic_provider = Some(ep_provider);
                        topic_model = Some(ep_model);
                        result.stage = "topic".to_string();
                        emit_probe_progress(app, &result);
                    }
                    Err(err) => {
                        if cancel_flag.load(Ordering::SeqCst) {
                            finish_cancelled!();
                        }
                        tracing::warn!("Probe Stage 3 topic classification skipped: {err:#}");
                    }
                }
            } else if let Some(mut guard) = local_guard.take() {
                guard.stop();
            }
        }
    }

    if cancel_flag.load(Ordering::SeqCst) {
        finish_cancelled!();
    }

    result.stage = "completed".to_string();
    emit_probe_progress(app, &result);
    Ok(MediaProbeOutput {
        result,
        topic_usage,
        topic_provider,
        topic_model,
    })
}

/// Executes the 3-stage preemptible background media intake probe for `audio_path`,
/// returning both the [`MediaProbeResult`] and any Stage 3 LLM [`TokenUsage`].
pub async fn probe_media_file_with_usage(
    app: &AppHandle,
    state: &PipelineState,
    job_id: &str,
    audio_path: &str,
) -> Result<MediaProbeOutput> {
    probe_media_file_entry(Some(app), state, job_id, audio_path).await
}

/// Executes the 3-stage preemptible background media intake probe for `audio_path`.
///
/// Emits progressive `probe-progress` events (`"acoustic"` -> `"asr"` -> `"topic"` -> `"completed"`
/// or `"cancelled"` / `"failed"`) and guarantees all temporary WAV files and any transient
/// `llama-server` process are cleaned up before returning.
pub async fn probe_media_file(
    app: &AppHandle,
    state: &PipelineState,
    job_id: &str,
    audio_path: &str,
) -> Result<MediaProbeResult> {
    probe_media_file_with_usage(app, state, job_id, audio_path)
        .await
        .map(|out| out.result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;
    use std::time::{Duration, Instant};

    #[derive(Clone, Copy)]
    struct SynthFormant {
        center_hz: f64,
        bandwidth_hz: f64,
        gain: f64,
    }

    #[derive(Clone, Copy)]
    struct SynthVoice {
        f0_hz: f64,
        formants: [SynthFormant; 3],
    }

    const VOICE_120HZ: SynthVoice = SynthVoice {
        f0_hz: 120.0,
        formants: [
            SynthFormant {
                center_hz: 450.0,
                bandwidth_hz: 120.0,
                gain: 1.3,
            },
            SynthFormant {
                center_hz: 1_050.0,
                bandwidth_hz: 180.0,
                gain: 0.9,
            },
            SynthFormant {
                center_hz: 2_400.0,
                bandwidth_hz: 250.0,
                gain: 0.35,
            },
        ],
    };

    const VOICE_215HZ: SynthVoice = SynthVoice {
        f0_hz: 215.0,
        formants: [
            SynthFormant {
                center_hz: 680.0,
                bandwidth_hz: 140.0,
                gain: 0.95,
            },
            SynthFormant {
                center_hz: 1_950.0,
                bandwidth_hz: 220.0,
                gain: 1.3,
            },
            SynthFormant {
                center_hz: 3_100.0,
                bandwidth_hz: 300.0,
                gain: 0.85,
            },
        ],
    };

    fn synthesize_voice_wav(path: &Path, voice: SynthVoice, duration_secs: f64) {
        let sample_rate = 16_000usize;
        let total_samples = ((sample_rate as f64) * duration_secs).round() as usize;
        let mut pcm = Vec::with_capacity(total_samples);

        // Precompute harmonic weights shaped by formant resonances
        let max_h = ((7_200.0 / voice.f0_hz).floor() as usize).clamp(1, 40);
        let mut harmonic_amps = Vec::with_capacity(max_h);
        for h in 1..=max_h {
            let freq = (h as f64) * voice.f0_hz;
            let glottal = 1.0 / (h as f64).powf(0.85);
            let mut env = 0.05;
            for f in &voice.formants {
                let delta = (freq - f.center_hz) / f.bandwidth_hz;
                env += f.gain / (1.0 + delta * delta);
            }
            harmonic_amps.push((freq, glottal * env));
        }

        let norm_sum: f64 = harmonic_amps.iter().map(|(_, a)| *a).sum::<f64>().max(1.0);
        for i in 0..total_samples {
            let t = (i as f64) / (sample_rate as f64);
            let mut v = 0.0_f64;
            for &(freq, amp) in &harmonic_amps {
                v += amp * (TAU * freq * t).sin();
            }
            let sample = ((v / norm_sum) * 0.75).clamp(-0.98, 0.98);
            pcm.push((sample * 32_767.0).round() as i16);
        }

        write_pcm16_wav(path, &pcm);
    }

    fn write_pcm16_wav(path: &Path, samples: &[i16]) {
        let data_len = (samples.len() * 2) as u32;
        let riff_len = data_len + 36;
        let mut bytes = Vec::with_capacity(44 + data_len as usize);
        bytes.extend_from_slice(b"RIFF");
        bytes.extend_from_slice(&riff_len.to_le_bytes());
        bytes.extend_from_slice(b"WAVE");
        bytes.extend_from_slice(b"fmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&16_000u32.to_le_bytes());
        bytes.extend_from_slice(&32_000u32.to_le_bytes());
        bytes.extend_from_slice(&2u16.to_le_bytes());
        bytes.extend_from_slice(&16u16.to_le_bytes());
        bytes.extend_from_slice(b"data");
        bytes.extend_from_slice(&data_len.to_le_bytes());
        for &s in samples {
            bytes.extend_from_slice(&s.to_le_bytes());
        }
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn computes_sparse_probe_window_plans_for_short_and_long_media() {
        let short = compute_probe_window_plan(28_000);
        assert_eq!(short.len(), 1);
        assert!((short[0].0 - 0.0).abs() < 1e-6);
        assert!((short[0].1 - 28.0).abs() < 1e-6);

        let medium = compute_probe_window_plan(80_640);
        assert_eq!(medium.len(), 1);
        assert!((medium[0].0 - 0.0).abs() < 1e-6);
        assert!((medium[0].1 - 80.64).abs() < 1e-6);

        let long = compute_probe_window_plan(600_000); // 10 minutes
        assert_eq!(long.len(), 6);
        let expected_starts = [0.0, 96.0, 204.0, 312.0, 420.0, 528.0];
        for ((start, dur), exp_start) in long.into_iter().zip(expected_starts) {
            assert!((start - exp_start).abs() < 1e-6);
            assert!((dur - 14.0).abs() < 1e-6);
        }
    }

    #[test]
    fn maps_and_forwards_suggested_address_on_topic_classification() {
        let mut result = MediaProbeResult {
            job_id: "probe-addr-1".to_string(),
            audio_path: "/tmp/interview.wav".to_string(),
            stage: "asr".to_string(),
            duration_ms: Some(32_000),
            speech_ratio: Some(0.85),
            estimated_speakers: Some(1),
            detected_language: Some("en".to_string()),
            topic: None,
            suggested_style: None,
            suggested_address: None,
            error: None,
        };

        apply_topic_classification_to_probe_result(
            &mut result,
            translator::MediaTopicClassification {
                topic: "TV sports press interview".to_string(),
                suggested_style: crate::models::TranslationStyle::Natural,
                suggested_address: Some(crate::models::AddressForm::PoliteVi),
                estimated_speakers: Some(2),
            },
        );
        assert_eq!(result.topic.as_deref(), Some("TV sports press interview"));
        assert_eq!(
            result.suggested_style,
            Some(crate::models::TranslationStyle::Natural)
        );
        assert_eq!(
            result.suggested_address,
            Some(crate::models::AddressForm::PoliteVi)
        );
        assert_eq!(result.estimated_speakers, Some(2));

        // Omitted suggested_address preserves existing value cleanly
        apply_topic_classification_to_probe_result(
            &mut result,
            translator::MediaTopicClassification {
                topic: "Casual peer podcast".to_string(),
                suggested_style: crate::models::TranslationStyle::Natural,
                suggested_address: Some(crate::models::AddressForm::InformalTi),
                estimated_speakers: Some(1),
            },
        );
        assert_eq!(
            result.suggested_address,
            Some(crate::models::AddressForm::InformalTi)
        );
        assert_eq!(result.estimated_speakers, Some(2));

        // Long casual podcast (>= 20 min) in Auto resolves to InformalTi
        let mut long_podcast = MediaProbeResult {
            job_id: "probe-addr-2".to_string(),
            audio_path: "/tmp/podcast.wav".to_string(),
            stage: "asr".to_string(),
            duration_ms: Some(25 * 60 * 1000),
            speech_ratio: Some(0.9),
            estimated_speakers: Some(2),
            detected_language: Some("en".to_string()),
            topic: None,
            suggested_style: None,
            suggested_address: None,
            error: None,
        };
        apply_topic_classification_to_probe_result(
            &mut long_podcast,
            translator::MediaTopicClassification {
                topic: "Tech discussion between hosts".to_string(),
                suggested_style: crate::models::TranslationStyle::Natural,
                suggested_address: Some(crate::models::AddressForm::Auto),
                estimated_speakers: Some(2),
            },
        );
        assert_eq!(
            long_podcast.suggested_address,
            Some(crate::models::AddressForm::InformalTi)
        );

        // Long TV/press interview in Auto resolves to PoliteVi
        let mut tv_interview = long_podcast.clone();
        tv_interview.suggested_address = None;
        apply_topic_classification_to_probe_result(
            &mut tv_interview,
            translator::MediaTopicClassification {
                topic: "TV press interview with coach".to_string(),
                suggested_style: crate::models::TranslationStyle::Natural,
                suggested_address: Some(crate::models::AddressForm::Auto),
                estimated_speakers: Some(2),
            },
        );
        assert_eq!(
            tv_interview.suggested_address,
            Some(crate::models::AddressForm::PoliteVi)
        );
    }

    #[test]
    fn acoustic_probe_clusters_one_vs_two_synthetic_speakers_and_speech_ratio() {
        let temp_dir = std::env::temp_dir().join(format!(
            "easysrt_probe_speakers_{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&temp_dir).unwrap();

        let w0 = temp_dir.join("spk_a_0.wav");
        let w1 = temp_dir.join("spk_a_1.wav");
        let w2 = temp_dir.join("spk_b_0.wav");
        let w3 = temp_dir.join("spk_b_1.wav");
        let silent = temp_dir.join("silent.wav");

        synthesize_voice_wav(&w0, VOICE_120HZ, 4.5);
        synthesize_voice_wav(&w1, VOICE_120HZ, 4.5);
        synthesize_voice_wav(&w2, VOICE_215HZ, 4.5);
        synthesize_voice_wav(&w3, VOICE_215HZ, 4.5);
        write_pcm16_wav(&silent, &vec![0i16; 16_000 * 2]);

        let cancel = Arc::new(AtomicBool::new(false));

        // 1-speaker monologue across multiple windows -> 1 speaker, high speech ratio
        let (spk1, ratio1) =
            analyze_acoustic_wav_slices(&[w0.as_path(), w1.as_path()], &cancel).unwrap();
        assert_eq!(spk1, 1, "Expected 1 speaker for single 120 Hz voice");
        assert!(ratio1 > 0.85, "Expected high speech ratio, got {ratio1}");

        // 2-speaker interview (120 Hz + 215 Hz) across 4 windows -> 2 speakers
        let (spk2, ratio2) = analyze_acoustic_wav_slices(
            &[w0.as_path(), w2.as_path(), w1.as_path(), w3.as_path()],
            &cancel,
        )
        .unwrap();
        assert_eq!(
            spk2, 2,
            "Expected 2 speakers for alternating 120 Hz + 215 Hz voices"
        );
        assert!(ratio2 > 0.85, "Expected high speech ratio, got {ratio2}");

        // Pure silence -> speech ratio == 0.0
        let silent_ratio =
            compute_speech_ratio_from_wav_slices(&[silent.as_path()], &cancel).unwrap();
        assert_eq!(silent_ratio, 0.0);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn cancel_flag_preempts_inflight_probe_within_100ms_and_cleans_temp_files() {
        let temp_dir = std::env::temp_dir().join(format!(
            "easysrt_probe_cancel_{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&temp_dir).unwrap();
        let temp_wav = temp_dir.join("probe_inflight.wav");
        fs::write(&temp_wav, b"temp-wav-payload").unwrap();

        let state = Arc::new(PipelineState::default());
        let state_bg = Arc::clone(&state);
        let wav_bg = temp_wav.clone();

        let started = Arc::new(tokio::sync::Notify::new());
        let started_bg = Arc::clone(&started);

        let probe_task = tokio::spawn(async move {
            let (cancel_flag, _probe_guard) = state_bg.begin_probe("probe-job-99").await;
            let mut cleanup = TempFileCleanupGuard::new();
            cleanup.track(wav_bg);
            started_bg.notify_one();

            // Simulate an in-flight cooperative probe loop checking cancel_flag
            while !cancel_flag.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            // Drop cleanup guard and _probe_guard immediately on exit
        });

        started.notified().await;

        let t0 = Instant::now();
        let was_cancelled = state.cancel_active_probe(Some("probe-job-99")).await;
        let elapsed = t0.elapsed();

        assert!(was_cancelled, "Expected active probe to be cancelled");
        assert!(
            elapsed < Duration::from_millis(100),
            "Expected probe preemption in < 100 ms, took {:?}",
            elapsed
        );

        probe_task.await.unwrap();
        assert!(
            !temp_wav.exists(),
            "Temp WAV file must be cleaned up on probe cancellation"
        );

        // Pre-set cancel_flag must abort analyze_acoustic_wav_slices immediately
        let preset_cancel = Arc::new(AtomicBool::new(true));
        let t1 = Instant::now();
        let aborted = analyze_acoustic_wav_slices(&[], &preset_cancel);
        assert!(aborted.is_err());
        assert!(t1.elapsed() < Duration::from_millis(100));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    #[ignore = "Manual real-audio probe verification via EASYSRT_VERIFY_PROBE_FILES"]
    async fn verify_real_media_probe_from_env() {
        let Ok(raw_list) = std::env::var("EASYSRT_VERIFY_PROBE_FILES") else {
            return;
        };
        let ffmpeg_bin = std::env::var_os("PATH")
            .and_then(|paths| {
                std::env::split_paths(&paths)
                    .map(|dir| {
                        dir.join(if cfg!(windows) {
                            "ffmpeg.exe"
                        } else {
                            "ffmpeg"
                        })
                    })
                    .find(|p| p.is_file())
            })
            .expect("ffmpeg binary must be present in PATH");

        let temp_dir = std::env::temp_dir().join(format!(
            "easysrt_real_probe_verify_{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&temp_dir).unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let mut cleanup = TempFileCleanupGuard::new();

        for (file_idx, raw_path) in raw_list
            .split(';')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .enumerate()
        {
            let media_path = ffmpeg::validate_approved_media_file(raw_path).unwrap();
            let dur_ms = ffmpeg::probe_media_duration_ms(&ffmpeg_bin, &media_path)
                .await
                .unwrap();
            let plan = compute_probe_window_plan(dur_ms);
            let mut wav_paths = Vec::with_capacity(plan.len());

            for (win_idx, (start_secs, win_dur)) in plan.iter().enumerate() {
                let win_wav = temp_dir.join(format!("real_{file_idx}_{win_idx}.wav"));
                cleanup.track(win_wav.clone());
                let extracted = ffmpeg::extract_pcm16_window_wav(
                    &ffmpeg_bin,
                    &media_path,
                    &win_wav,
                    *start_secs,
                    *win_dur,
                    &cancel,
                )
                .await
                .unwrap();
                if extracted > 0 {
                    wav_paths.push(win_wav);
                }
            }

            let t0 = Instant::now();
            let refs: Vec<&Path> = wav_paths.iter().map(PathBuf::as_path).collect();
            let (speakers, speech_ratio) = analyze_acoustic_wav_slices(&refs, &cancel).unwrap();
            let cpu_ms = t0.elapsed().as_millis();

            let file_name = media_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(raw_path);
            println!(
                "{file_name} | dur_ms={dur_ms} | windows={} | speakers={speakers} | speech_ratio={speech_ratio:.3} | cpu_ms={cpu_ms}",
                wav_paths.len()
            );
        }

        drop(cleanup);
        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn probe_media_file_rejects_traversal_job_id_immediately() {
        assert_eq!(validate_probe_job_id(" probe-123 ").unwrap(), "probe-123");
        assert!(validate_probe_job_id("   ").is_err());

        let state = PipelineState::default();
        for bad in ["../escape", "/tmp/escape"] {
            assert!(validate_probe_job_id(bad).is_err());
            let err = probe_media_file_entry(None, &state, bad, "/nonexistent/audio.wav")
                .await
                .unwrap_err();
            assert!(
                err.to_string().contains("Invalid checkpoint job_id"),
                "unexpected probe error for {bad:?}: {err:#}"
            );
        }
    }

    #[test]
    fn computes_single_vs_two_window_asr_probe_plans() {
        // <= 300s stays single ~35s window
        let at_limit = compute_asr_probe_window_plan(TWO_WINDOW_PROBE_THRESHOLD_MS);
        assert_eq!(at_limit.len(), 1);
        assert_eq!(at_limit[0].label, "Intro");
        assert!((at_limit[0].start_secs - 0.0).abs() < 1e-6);
        assert!((at_limit[0].duration_secs - 35.0).abs() < 1e-6);

        let short = compute_asr_probe_window_plan(22_000);
        assert_eq!(short.len(), 1);
        assert!((short[0].duration_secs - 22.0).abs() < 1e-6);

        // > 300s produces two compact windows totaling <= 45s
        let over_5m = compute_asr_probe_window_plan(300_001);
        assert_eq!(over_5m.len(), 2);
        assert_eq!(over_5m[0].label, "Intro");
        assert!((over_5m[0].start_secs - 0.0).abs() < 1e-6);
        assert!((over_5m[0].duration_secs - 18.0).abs() < 1e-6);
        assert_eq!(over_5m[1].label, "Main conversation");
        assert!((over_5m[1].duration_secs - 25.0).abs() < 1e-6);
        let total = over_5m.iter().map(|w| w.duration_secs).sum::<f64>();
        assert!(total <= 45.0, "expected total <= 45s, got {total}");
        assert!(over_5m[1].start_secs >= 18.0);

        // 1-hour podcast: 20% = 720s, centered 25s window -> start = 707.5s
        let hour = compute_asr_probe_window_plan(3_600_000);
        assert_eq!(hour.len(), 2);
        assert!((hour[1].start_secs - 707.5).abs() < 1e-6);
        assert!((hour[1].duration_secs - 25.0).abs() < 1e-6);
    }

    #[test]
    fn formats_two_window_probe_snippet_and_prioritizes_main_conversation_in_prompt() {
        let both = format_two_window_probe_snippet(
            "Dobro veče,\n poštovani gledaoci.",
            "Hajde brate, reci mi iskreno.",
        );
        assert_eq!(
            both,
            "[Intro]\nDobro veče, poštovani gledaoci.\n\n[Main conversation]\nHajde brate, reci mi iskreno."
        );
        assert_eq!(
            format_two_window_probe_snippet("Only intro", "   "),
            "Only intro"
        );
        assert_eq!(
            format_two_window_probe_snippet("", "Only main"),
            "Only main"
        );
        assert_eq!(format_two_window_probe_snippet("  ", "\n\t"), "");

        let prompt = build_probe_topic_system_prompt();
        assert!(prompt.contains("[Intro]"));
        assert!(prompt.contains("[Main conversation]"));
        assert!(prompt.contains("suggestedAddress"));
        assert!(prompt.contains("suggestedStyle"));
        assert!(prompt.contains("primarily from `[Main conversation]`"));
    }

    #[test]
    fn resolves_all_eleven_cloud_providers_including_anthropic_and_openrouter() {
        let mut cfg = AppConfig::default();
        cfg.translation.custom_base_url = "https://my-llm.example.com/v1/".to_string();
        cfg.translation.custom_model = "custom-7b".to_string();

        // LocalLlama must be rejected by cloud resolver
        assert!(
            resolve_probe_cloud_endpoint_from_key(&cfg, TranslationProviderKind::LocalLlama, None)
                .is_err()
        );

        let all_cloud = [
            (
                TranslationProviderKind::DeepSeek,
                ProbeWireProtocol::OpenAiChatCompletions,
                "https://api.deepseek.com/v1",
                "deepseek-chat",
            ),
            (
                TranslationProviderKind::OpenAi,
                ProbeWireProtocol::OpenAiChatCompletions,
                "https://api.openai.com/v1",
                "gpt-4.1-mini",
            ),
            (
                TranslationProviderKind::Anthropic,
                ProbeWireProtocol::AnthropicMessages,
                "https://api.anthropic.com/v1",
                "claude-sonnet-4-5",
            ),
            (
                TranslationProviderKind::Gemini,
                ProbeWireProtocol::OpenAiChatCompletions,
                "https://generativelanguage.googleapis.com/v1beta/openai",
                "gemini-2.5-flash",
            ),
            (
                TranslationProviderKind::OpenRouter,
                ProbeWireProtocol::OpenAiChatCompletions,
                "https://openrouter.ai/api/v1",
                "google/gemini-2.5-flash",
            ),
            (
                TranslationProviderKind::Groq,
                ProbeWireProtocol::OpenAiChatCompletions,
                "https://api.groq.com/openai/v1",
                "llama-3.3-70b-versatile",
            ),
            (
                TranslationProviderKind::Mistral,
                ProbeWireProtocol::OpenAiChatCompletions,
                "https://api.mistral.ai/v1",
                "mistral-medium-latest",
            ),
            (
                TranslationProviderKind::Xai,
                ProbeWireProtocol::OpenAiChatCompletions,
                "https://api.x.ai/v1",
                "grok-3-mini",
            ),
            (
                TranslationProviderKind::Together,
                ProbeWireProtocol::OpenAiChatCompletions,
                "https://api.together.xyz/v1",
                "meta-llama/Llama-3.3-70B-Instruct-Turbo",
            ),
            (
                TranslationProviderKind::Fireworks,
                ProbeWireProtocol::OpenAiChatCompletions,
                "https://api.fireworks.ai/inference/v1",
                "accounts/fireworks/models/deepseek-v3",
            ),
            (
                TranslationProviderKind::CustomOpenAi,
                ProbeWireProtocol::OpenAiChatCompletions,
                "https://my-llm.example.com/v1",
                "custom-7b",
            ),
        ];

        for (prov, exp_proto, exp_url, exp_model) in all_cloud {
            let ep = resolve_probe_cloud_endpoint_from_key(&cfg, prov, Some("test-key".to_string()))
                .unwrap();
            assert_eq!(ep.provider, prov);
            assert_eq!(ep.protocol, exp_proto);
            assert_eq!(ep.base_url, exp_url);
            assert_eq!(ep.model, exp_model);
            if prov == TranslationProviderKind::Anthropic {
                assert!(ep
                    .extra_headers
                    .iter()
                    .any(|(k, v)| k == "anthropic-version" && v == ANTHROPIC_API_VERSION));
            }
            if prov == TranslationProviderKind::OpenRouter {
                assert!(ep
                    .extra_headers
                    .iter()
                    .any(|(k, _)| k == "HTTP-Referer"));
                assert!(ep.extra_headers.iter().any(|(k, _)| k == "X-Title"));
            }
        }

        // provider_models map overrides legacy deepseek_model and defaults
        cfg.translation
            .provider_models
            .insert(TranslationProviderKind::Anthropic, "claude-opus-4".to_string());
        let anth = resolve_probe_cloud_endpoint_from_key(
            &cfg,
            TranslationProviderKind::Anthropic,
            Some("sk-ant-test".to_string()),
        )
        .unwrap();
        assert_eq!(anth.model, "claude-opus-4");

        // Missing key rejected for canonical cloud providers
        assert!(resolve_probe_cloud_endpoint_from_key(
            &cfg,
            TranslationProviderKind::OpenAi,
            None,
        )
        .is_err());

        // CustomOpenAi enforces SEC-H2 URL policy (rejects plaintext remote HTTP)
        cfg.translation.custom_base_url = "http://remote.example.com/v1".to_string();
        assert!(resolve_probe_cloud_endpoint_from_key(
            &cfg,
            TranslationProviderKind::CustomOpenAi,
            Some("key".to_string()),
        )
        .is_err());
    }

    #[test]
    fn parses_openai_and_anthropic_usage_and_content_blocks() {
        let openai_val = serde_json::json!({
            "choices": [{ "message": { "content": "{}" } }],
            "usage": {
                "prompt_tokens": 500,
                "completion_tokens": 42,
                "prompt_tokens_details": { "cached_tokens": 120 },
                "cost": 0.00025
            }
        });
        let ou = parse_openai_usage(&openai_val);
        assert_eq!(ou.input_tokens, 500);
        assert_eq!(ou.cached_input_tokens, 120);
        assert_eq!(ou.output_tokens, 42);
        assert_eq!(ou.reported_cost_usd, Some(0.00025));

        let anthropic_val = serde_json::json!({
            "content": [
                { "type": "thinking", "text": "ignored" },
                { "type": "text", "text": "{\"topic\":\"Sports\"," },
                { "type": "text", "text": "\"suggestedStyle\":\"natural\"}" }
            ],
            "usage": {
                "input_tokens": 180,
                "cache_read_input_tokens": 300,
                "output_tokens": 35
            }
        });
        let text = parse_anthropic_message_text(&anthropic_val).unwrap();
        assert_eq!(
            text,
            "{\"topic\":\"Sports\",\"suggestedStyle\":\"natural\"}"
        );
        let au = parse_anthropic_usage(&anthropic_val);
        assert_eq!(au.input_tokens, 480);
        assert_eq!(au.cached_input_tokens, 300);
        assert_eq!(au.output_tokens, 35);
        assert_eq!(au.reported_cost_usd, None);
    }
}
