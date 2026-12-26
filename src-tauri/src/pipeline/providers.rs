//! Static 12-provider AI registry, curated pricing table, live model discovery,
//! OpenRouter pricing cache (`<data_dir>/model_pricing_cache.json`), and non-destructive
//! connection testing.
//!
//! All external requests run strictly inside Rust (`reqwest` with `Policy::none()`,
//! `12 s` timeout, streamed `4 MiB` response cap, `SEC-H2` SSRF/TLS URL validation,
//! and multi-provider API-key redaction in errors).

use crate::diagnostics;
use crate::models::{
    ModelPricingRate, ProviderConnectionTestResult, ProviderDescriptorDto, ProviderModelOption,
    StoragePaths, TranslationConfig, TranslationProviderKind,
};
use crate::pipeline::translator;
use crate::storage;
use anyhow::{anyhow, Context, Result};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::AppHandle;

pub const MODEL_PRICING_CACHE_FILE_NAME: &str = "model_pricing_cache.json";
pub const ANTHROPIC_API_VERSION: &str = "2023-06-01";
pub const PROVIDER_HTTP_TIMEOUT_SECS: u64 = 12;
pub const MAX_MODELS_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_CONNECTION_TEST_RESPONSE_BYTES: usize = 1024 * 1024;
const MAX_PRICING_USD_PER_1M: f64 = 500.0;

/// Wire protocol used when invoking a provider's chat/messages endpoint.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WireProtocol {
    OpenAiChatCompletions,
    AnthropicMessages,
}

impl WireProtocol {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::OpenAiChatCompletions => "openAiChatCompletions",
            Self::AnthropicMessages => "anthropicMessages",
        }
    }
}

/// Authentication header strategy for a provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthHeaderKind {
    None,
    Bearer,
    OptionalBearer,
    AnthropicXApiKey,
}

/// Static curated model metadata bundled with the provider registry.
#[derive(Debug, Clone, Copy)]
pub struct CuratedModelSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub tier: &'static str,
    pub context_window: u32,
    pub pricing: Option<ModelPricingRate>,
}

/// Static descriptor for one of the 12 supported translation providers.
#[derive(Debug, Clone, Copy)]
pub struct ProviderSpec {
    pub id: TranslationProviderKind,
    pub slug: &'static str,
    pub display_name: &'static str,
    pub wire_protocol: WireProtocol,
    pub default_base_url: Option<&'static str>,
    pub default_model: Option<&'static str>,
    pub auth_kind: AuthHeaderKind,
    pub requires_api_key: bool,
    pub supports_model_discovery: bool,
    pub api_key_url: Option<&'static str>,
    pub extra_headers: &'static [(&'static str, &'static str)],
    pub curated_models: &'static [CuratedModelSpec],
}

const fn rate(input: f64, cached: Option<f64>, output: f64) -> Option<ModelPricingRate> {
    Some(ModelPricingRate {
        input_usd_per_1m: input,
        cached_input_usd_per_1m: cached,
        output_usd_per_1m: output,
    })
}

const DEEPSEEK_MODELS: &[CuratedModelSpec] = &[
    CuratedModelSpec {
        id: "deepseek-chat",
        label: "DeepSeek V3 (Chat)",
        tier: "balanced",
        context_window: 64_000,
        pricing: rate(0.27, Some(0.07), 1.10),
    },
    CuratedModelSpec {
        id: "deepseek-reasoner",
        label: "DeepSeek R1 (Reasoner)",
        tier: "flagship",
        context_window: 64_000,
        pricing: rate(0.55, Some(0.14), 2.19),
    },
];

const OPENAI_MODELS: &[CuratedModelSpec] = &[
    CuratedModelSpec {
        id: "gpt-4.1-mini",
        label: "GPT-4.1 mini",
        tier: "balanced",
        context_window: 1_047_576,
        pricing: rate(0.40, Some(0.10), 1.60),
    },
    CuratedModelSpec {
        id: "gpt-4.1-nano",
        label: "GPT-4.1 nano",
        tier: "fast",
        context_window: 1_047_576,
        pricing: rate(0.10, Some(0.025), 0.40),
    },
    CuratedModelSpec {
        id: "gpt-4.1",
        label: "GPT-4.1",
        tier: "flagship",
        context_window: 1_047_576,
        pricing: rate(2.00, Some(0.50), 8.00),
    },
    CuratedModelSpec {
        id: "gpt-4o-mini",
        label: "GPT-4o mini",
        tier: "fast",
        context_window: 128_000,
        pricing: rate(0.15, Some(0.075), 0.60),
    },
    CuratedModelSpec {
        id: "gpt-4o",
        label: "GPT-4o",
        tier: "flagship",
        context_window: 128_000,
        pricing: rate(2.50, Some(1.25), 10.00),
    },
];

const ANTHROPIC_MODELS: &[CuratedModelSpec] = &[
    CuratedModelSpec {
        id: "claude-sonnet-4-5",
        label: "Claude Sonnet 4.5",
        tier: "balanced",
        context_window: 200_000,
        pricing: rate(3.00, Some(0.30), 15.00),
    },
    CuratedModelSpec {
        id: "claude-haiku-4-5",
        label: "Claude Haiku 4.5",
        tier: "fast",
        context_window: 200_000,
        pricing: rate(1.00, Some(0.10), 5.00),
    },
    CuratedModelSpec {
        id: "claude-opus-4-1",
        label: "Claude Opus 4.1",
        tier: "flagship",
        context_window: 200_000,
        pricing: rate(15.00, Some(1.50), 75.00),
    },
    CuratedModelSpec {
        id: "claude-3-5-haiku-latest",
        label: "Claude 3.5 Haiku",
        tier: "fast",
        context_window: 200_000,
        pricing: rate(0.80, Some(0.08), 4.00),
    },
];

const GEMINI_MODELS: &[CuratedModelSpec] = &[
    CuratedModelSpec {
        id: "gemini-2.5-flash",
        label: "Gemini 2.5 Flash",
        tier: "fast",
        context_window: 1_048_576,
        pricing: rate(0.30, Some(0.075), 2.50),
    },
    CuratedModelSpec {
        id: "gemini-2.5-flash-lite",
        label: "Gemini 2.5 Flash-Lite",
        tier: "fast",
        context_window: 1_048_576,
        pricing: rate(0.10, Some(0.025), 0.40),
    },
    CuratedModelSpec {
        id: "gemini-2.5-pro",
        label: "Gemini 2.5 Pro",
        tier: "flagship",
        context_window: 1_048_576,
        pricing: rate(1.25, Some(0.3125), 10.00),
    },
];

const OPENROUTER_MODELS: &[CuratedModelSpec] = &[
    CuratedModelSpec {
        id: "google/gemini-2.5-flash",
        label: "Gemini 2.5 Flash (OpenRouter)",
        tier: "fast",
        context_window: 1_048_576,
        pricing: rate(0.30, None, 2.50),
    },
    CuratedModelSpec {
        id: "deepseek/deepseek-chat-v3-0324",
        label: "DeepSeek V3 0324 (OpenRouter)",
        tier: "balanced",
        context_window: 128_000,
        pricing: rate(0.28, None, 0.88),
    },
    CuratedModelSpec {
        id: "anthropic/claude-sonnet-4.5",
        label: "Claude Sonnet 4.5 (OpenRouter)",
        tier: "flagship",
        context_window: 200_000,
        pricing: rate(3.00, None, 15.00),
    },
    CuratedModelSpec {
        id: "openai/gpt-4.1-mini",
        label: "GPT-4.1 mini (OpenRouter)",
        tier: "balanced",
        context_window: 1_047_576,
        pricing: rate(0.40, None, 1.60),
    },
];

const GROQ_MODELS: &[CuratedModelSpec] = &[
    CuratedModelSpec {
        id: "llama-3.3-70b-versatile",
        label: "Llama 3.3 70B Versatile",
        tier: "balanced",
        context_window: 128_000,
        pricing: rate(0.59, None, 0.79),
    },
    CuratedModelSpec {
        id: "llama-3.1-8b-instant",
        label: "Llama 3.1 8B Instant",
        tier: "fast",
        context_window: 128_000,
        pricing: rate(0.05, None, 0.08),
    },
    CuratedModelSpec {
        id: "meta-llama/llama-4-scout-17b-16e-instruct",
        label: "Llama 4 Scout 17B",
        tier: "fast",
        context_window: 128_000,
        pricing: rate(0.11, None, 0.34),
    },
    CuratedModelSpec {
        id: "qwen/qwen3-32b",
        label: "Qwen 3 32B",
        tier: "balanced",
        context_window: 128_000,
        pricing: rate(0.29, None, 0.59),
    },
];

const MISTRAL_MODELS: &[CuratedModelSpec] = &[
    CuratedModelSpec {
        id: "mistral-medium-latest",
        label: "Mistral Medium",
        tier: "balanced",
        context_window: 128_000,
        pricing: rate(0.40, None, 2.00),
    },
    CuratedModelSpec {
        id: "mistral-small-latest",
        label: "Mistral Small",
        tier: "fast",
        context_window: 128_000,
        pricing: rate(0.10, None, 0.30),
    },
    CuratedModelSpec {
        id: "mistral-large-latest",
        label: "Mistral Large",
        tier: "flagship",
        context_window: 128_000,
        pricing: rate(2.00, None, 6.00),
    },
];

const XAI_MODELS: &[CuratedModelSpec] = &[
    CuratedModelSpec {
        id: "grok-3-mini",
        label: "Grok 3 mini",
        tier: "fast",
        context_window: 131_072,
        pricing: rate(0.30, Some(0.075), 0.50),
    },
    CuratedModelSpec {
        id: "grok-3",
        label: "Grok 3",
        tier: "flagship",
        context_window: 131_072,
        pricing: rate(3.00, Some(0.75), 15.00),
    },
];

const TOGETHER_MODELS: &[CuratedModelSpec] = &[
    CuratedModelSpec {
        id: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
        label: "Llama 3.3 70B Turbo",
        tier: "balanced",
        context_window: 128_000,
        pricing: rate(0.88, None, 0.88),
    },
    CuratedModelSpec {
        id: "meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo",
        label: "Llama 3.1 8B Turbo",
        tier: "fast",
        context_window: 128_000,
        pricing: rate(0.18, None, 0.18),
    },
    CuratedModelSpec {
        id: "deepseek-ai/DeepSeek-V3",
        label: "DeepSeek V3",
        tier: "flagship",
        context_window: 128_000,
        pricing: rate(1.25, None, 1.25),
    },
];

const FIREWORKS_MODELS: &[CuratedModelSpec] = &[
    CuratedModelSpec {
        id: "accounts/fireworks/models/deepseek-v3",
        label: "DeepSeek V3",
        tier: "balanced",
        context_window: 128_000,
        pricing: rate(0.90, Some(0.45), 0.90),
    },
    CuratedModelSpec {
        id: "accounts/fireworks/models/llama-v3p3-70b-instruct",
        label: "Llama 3.3 70B Instruct",
        tier: "balanced",
        context_window: 128_000,
        pricing: rate(0.90, None, 0.90),
    },
    CuratedModelSpec {
        id: "accounts/fireworks/models/llama-v3p1-8b-instruct",
        label: "Llama 3.1 8B Instruct",
        tier: "fast",
        context_window: 128_000,
        pricing: rate(0.20, None, 0.20),
    },
];

const ANTHROPIC_EXTRA_HEADERS: &[(&str, &str)] = &[("anthropic-version", ANTHROPIC_API_VERSION)];
const OPENROUTER_EXTRA_HEADERS: &[(&str, &str)] = &[
    ("HTTP-Referer", "https://github.com/Gruya13/EasySRT-Studio"),
    ("X-Title", "EasySRT Studio"),
];

pub const PROVIDER_REGISTRY: [ProviderSpec; 12] = [
    ProviderSpec {
        id: TranslationProviderKind::LocalLlama,
        slug: "localLlama",
        display_name: "Local (llama.cpp)",
        wire_protocol: WireProtocol::OpenAiChatCompletions,
        default_base_url: None,
        default_model: None,
        auth_kind: AuthHeaderKind::None,
        requires_api_key: false,
        supports_model_discovery: false,
        api_key_url: None,
        extra_headers: &[],
        curated_models: &[],
    },
    ProviderSpec {
        id: TranslationProviderKind::DeepSeek,
        slug: "deepSeek",
        display_name: "DeepSeek",
        wire_protocol: WireProtocol::OpenAiChatCompletions,
        default_base_url: Some("https://api.deepseek.com/v1"),
        default_model: Some("deepseek-chat"),
        auth_kind: AuthHeaderKind::Bearer,
        requires_api_key: true,
        supports_model_discovery: true,
        api_key_url: Some("https://platform.deepseek.com/api_keys"),
        extra_headers: &[],
        curated_models: DEEPSEEK_MODELS,
    },
    ProviderSpec {
        id: TranslationProviderKind::OpenAi,
        slug: "openAi",
        display_name: "OpenAI",
        wire_protocol: WireProtocol::OpenAiChatCompletions,
        default_base_url: Some("https://api.openai.com/v1"),
        default_model: Some("gpt-4.1-mini"),
        auth_kind: AuthHeaderKind::Bearer,
        requires_api_key: true,
        supports_model_discovery: true,
        api_key_url: Some("https://platform.openai.com/api-keys"),
        extra_headers: &[],
        curated_models: OPENAI_MODELS,
    },
    ProviderSpec {
        id: TranslationProviderKind::Anthropic,
        slug: "anthropic",
        display_name: "Anthropic (Claude)",
        wire_protocol: WireProtocol::AnthropicMessages,
        default_base_url: Some("https://api.anthropic.com/v1"),
        default_model: Some("claude-sonnet-4-5"),
        auth_kind: AuthHeaderKind::AnthropicXApiKey,
        requires_api_key: true,
        supports_model_discovery: true,
        api_key_url: Some("https://console.anthropic.com/settings/keys"),
        extra_headers: ANTHROPIC_EXTRA_HEADERS,
        curated_models: ANTHROPIC_MODELS,
    },
    ProviderSpec {
        id: TranslationProviderKind::Gemini,
        slug: "gemini",
        display_name: "Google Gemini",
        wire_protocol: WireProtocol::OpenAiChatCompletions,
        default_base_url: Some("https://generativelanguage.googleapis.com/v1beta/openai"),
        default_model: Some("gemini-2.5-flash"),
        auth_kind: AuthHeaderKind::Bearer,
        requires_api_key: true,
        supports_model_discovery: true,
        api_key_url: Some("https://aistudio.google.com/app/apikey"),
        extra_headers: &[],
        curated_models: GEMINI_MODELS,
    },
    ProviderSpec {
        id: TranslationProviderKind::OpenRouter,
        slug: "openRouter",
        display_name: "OpenRouter",
        wire_protocol: WireProtocol::OpenAiChatCompletions,
        default_base_url: Some("https://openrouter.ai/api/v1"),
        default_model: Some("google/gemini-2.5-flash"),
        auth_kind: AuthHeaderKind::Bearer,
        requires_api_key: true,
        supports_model_discovery: true,
        api_key_url: Some("https://openrouter.ai/keys"),
        extra_headers: OPENROUTER_EXTRA_HEADERS,
        curated_models: OPENROUTER_MODELS,
    },
    ProviderSpec {
        id: TranslationProviderKind::Groq,
        slug: "groq",
        display_name: "Groq",
        wire_protocol: WireProtocol::OpenAiChatCompletions,
        default_base_url: Some("https://api.groq.com/openai/v1"),
        default_model: Some("llama-3.3-70b-versatile"),
        auth_kind: AuthHeaderKind::Bearer,
        requires_api_key: true,
        supports_model_discovery: true,
        api_key_url: Some("https://console.groq.com/keys"),
        extra_headers: &[],
        curated_models: GROQ_MODELS,
    },
    ProviderSpec {
        id: TranslationProviderKind::Mistral,
        slug: "mistral",
        display_name: "Mistral",
        wire_protocol: WireProtocol::OpenAiChatCompletions,
        default_base_url: Some("https://api.mistral.ai/v1"),
        default_model: Some("mistral-medium-latest"),
        auth_kind: AuthHeaderKind::Bearer,
        requires_api_key: true,
        supports_model_discovery: true,
        api_key_url: Some("https://console.mistral.ai/api-keys"),
        extra_headers: &[],
        curated_models: MISTRAL_MODELS,
    },
    ProviderSpec {
        id: TranslationProviderKind::Xai,
        slug: "xai",
        display_name: "xAI (Grok)",
        wire_protocol: WireProtocol::OpenAiChatCompletions,
        default_base_url: Some("https://api.x.ai/v1"),
        default_model: Some("grok-3-mini"),
        auth_kind: AuthHeaderKind::Bearer,
        requires_api_key: true,
        supports_model_discovery: true,
        api_key_url: Some("https://console.x.ai"),
        extra_headers: &[],
        curated_models: XAI_MODELS,
    },
    ProviderSpec {
        id: TranslationProviderKind::Together,
        slug: "together",
        display_name: "Together AI",
        wire_protocol: WireProtocol::OpenAiChatCompletions,
        default_base_url: Some("https://api.together.xyz/v1"),
        default_model: Some("meta-llama/Llama-3.3-70B-Instruct-Turbo"),
        auth_kind: AuthHeaderKind::Bearer,
        requires_api_key: true,
        supports_model_discovery: true,
        api_key_url: Some("https://api.together.ai/settings/api-keys"),
        extra_headers: &[],
        curated_models: TOGETHER_MODELS,
    },
    ProviderSpec {
        id: TranslationProviderKind::Fireworks,
        slug: "fireworks",
        display_name: "Fireworks AI",
        wire_protocol: WireProtocol::OpenAiChatCompletions,
        default_base_url: Some("https://api.fireworks.ai/inference/v1"),
        default_model: Some("accounts/fireworks/models/deepseek-v3"),
        auth_kind: AuthHeaderKind::Bearer,
        requires_api_key: true,
        supports_model_discovery: true,
        api_key_url: Some("https://fireworks.ai/account/api-keys"),
        extra_headers: &[],
        curated_models: FIREWORKS_MODELS,
    },
    ProviderSpec {
        id: TranslationProviderKind::CustomOpenAi,
        slug: "customOpenAi",
        display_name: "Custom OpenAI-Compatible",
        wire_protocol: WireProtocol::OpenAiChatCompletions,
        default_base_url: None,
        default_model: None,
        auth_kind: AuthHeaderKind::OptionalBearer,
        requires_api_key: false,
        supports_model_discovery: true,
        api_key_url: None,
        extra_headers: &[],
        curated_models: &[],
    },
];

/// Exact §4.3 case-insensitive substring exclusion list for non-chat models.
const NON_CHAT_MODEL_EXCLUDES: &[&str] = &[
    "embedding",
    "embed",
    "whisper",
    "tts",
    "dall-e",
    "imagen",
    "moderation",
    "rerank",
    "audio-",
    "transcribe",
    "realtime",
    "veo",
    "sora",
    "flux",
    "stable-diffusion",
];

static OPENROUTER_PRICING_MEM_CACHE: OnceLock<Mutex<HashMap<PathBuf, BTreeMap<String, ModelPricingRate>>>> =
    OnceLock::new();

pub fn get_provider_spec(provider: TranslationProviderKind) -> &'static ProviderSpec {
    PROVIDER_REGISTRY
        .iter()
        .find(|spec| spec.id == provider)
        .expect("PROVIDER_REGISTRY must contain all 12 TranslationProviderKind variants")
}

pub fn provider_key_slug(provider: TranslationProviderKind) -> &'static str {
    get_provider_spec(provider).slug
}

pub fn provider_extra_headers(provider: TranslationProviderKind) -> Vec<(String, String)> {
    get_provider_spec(provider)
        .extra_headers
        .iter()
        .map(|&(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

fn curated_spec_to_dto(spec: &CuratedModelSpec) -> ProviderModelOption {
    ProviderModelOption {
        id: spec.id.to_string(),
        label: spec.label.to_string(),
        tier: Some(spec.tier.to_string()),
        context_window: Some(spec.context_window),
        pricing: spec.pricing,
        is_curated: true,
    }
}

/// Returns static UI/IPC descriptors for all 12 `TranslationProviderKind` entries.
pub fn list_provider_descriptors() -> Vec<ProviderDescriptorDto> {
    PROVIDER_REGISTRY
        .iter()
        .map(|spec| ProviderDescriptorDto {
            id: spec.id,
            display_name: spec.display_name.to_string(),
            wire_protocol: spec.wire_protocol.as_str().to_string(),
            default_base_url: spec.default_base_url.map(str::to_string),
            default_model: spec.default_model.map(str::to_string),
            requires_api_key: spec.requires_api_key,
            supports_model_discovery: spec.supports_model_discovery,
            api_key_url: spec.api_key_url.map(str::to_string),
            curated_models: spec.curated_models.iter().map(curated_spec_to_dto).collect(),
        })
        .collect()
}

/// Resolves the active model ID for `provider`, checking `provider_models` first,
/// then legacy `deepseek_model` / `custom_model`, and finally the provider default.
pub fn resolve_provider_model(cfg: &TranslationConfig, provider: TranslationProviderKind) -> String {
    if let Some(model) = cfg
        .provider_models
        .get(&provider)
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    {
        return model.to_string();
    }

    match provider {
        TranslationProviderKind::DeepSeek => {
            let legacy = cfg.deepseek_model.trim();
            if !legacy.is_empty() {
                return legacy.to_string();
            }
        }
        TranslationProviderKind::CustomOpenAi => {
            let legacy = cfg.custom_model.trim();
            if !legacy.is_empty() {
                return legacy.to_string();
            }
        }
        _ => {}
    }

    get_provider_spec(provider)
        .default_model
        .unwrap_or("")
        .to_string()
}

/// Resolves the canonical or user-configured base URL for `provider`.
pub fn resolve_provider_base_url(
    cfg: &TranslationConfig,
    provider: TranslationProviderKind,
) -> Option<String> {
    match provider {
        TranslationProviderKind::CustomOpenAi => {
            let trimmed = cfg.custom_base_url.trim().trim_end_matches('/');
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        other => get_provider_spec(other).default_base_url.map(str::to_string),
    }
}

/// Exact then longest-prefix lookup in the provider's built-in curated pricing table.
pub fn lookup_curated_pricing(
    provider: TranslationProviderKind,
    model: &str,
) -> Option<ModelPricingRate> {
    let trimmed = model.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lowered = trimmed.to_ascii_lowercase();
    let spec = get_provider_spec(provider);

    for item in spec.curated_models {
        if item.id.eq_ignore_ascii_case(&lowered) {
            return item.pricing;
        }
    }

    let mut best_match: Option<(usize, ModelPricingRate)> = None;
    for item in spec.curated_models {
        let Some(rate) = item.pricing else {
            continue;
        };
        let item_lower = item.id.to_ascii_lowercase();
        if lowered.starts_with(&item_lower) {
            let next_char = lowered.as_bytes().get(item_lower.len()).copied();
            if matches!(next_char, Some(b'-' | b':' | b'@' | b'.' | b'/')) {
                let len = item_lower.len();
                if best_match.is_none_or(|(best_len, _)| len > best_len) {
                    best_match = Some((len, rate));
                }
            }
        }
    }

    best_match.map(|(_, rate)| rate)
}

/// Resolves the per-1M token pricing rate for `(provider, model)` implementing
/// §4.4 precedence levels 2–6 (level 1 `reported_cost_usd` is handled in `usage_ledger`):
///
/// 2. `LocalLlama` -> `$0.00 / $0.00`
/// 3. User override in `custom_overrides` (`"<provider>:<model>"`, then `"<model>"`)
/// 4. Live cached OpenRouter rate (`openrouter_cache`)
/// 5. Built-in curated table (exact, then longest prefix match)
/// 6. Unknown -> `None`
pub fn resolve_provider_pricing(
    provider: TranslationProviderKind,
    model: &str,
    custom_overrides: &BTreeMap<String, ModelPricingRate>,
    openrouter_cache: &BTreeMap<String, ModelPricingRate>,
) -> Option<ModelPricingRate> {
    if provider == TranslationProviderKind::LocalLlama {
        return Some(ModelPricingRate {
            input_usd_per_1m: 0.0,
            cached_input_usd_per_1m: Some(0.0),
            output_usd_per_1m: 0.0,
        });
    }

    let trimmed = model.trim();
    if trimmed.is_empty() {
        return None;
    }

    // Level 3: explicit user override ("<provider>:<model>" or "<model>")
    let slug = provider_key_slug(provider);
    let scoped_key = format!("{slug}:{trimmed}");
    if let Some(rate) = custom_overrides.get(&scoped_key) {
        return Some(*rate);
    }
    if let Some(rate) = custom_overrides.get(trimmed) {
        return Some(*rate);
    }
    // Case-insensitive fallback for user overrides
    let scoped_lower = scoped_key.to_ascii_lowercase();
    let model_lower = trimmed.to_ascii_lowercase();
    for (k, v) in custom_overrides {
        let kl = k.trim().to_ascii_lowercase();
        if kl == scoped_lower {
            return Some(*v);
        }
    }
    for (k, v) in custom_overrides {
        let kl = k.trim().to_ascii_lowercase();
        if kl == model_lower {
            return Some(*v);
        }
    }

    // Level 4: live cached OpenRouter rate
    if provider == TranslationProviderKind::OpenRouter {
        if let Some(rate) = openrouter_cache.get(trimmed) {
            return Some(*rate);
        }
        for (k, v) in openrouter_cache {
            if k.eq_ignore_ascii_case(trimmed) {
                return Some(*v);
            }
        }
    }

    // Level 5: built-in curated pricing table
    lookup_curated_pricing(provider, trimmed)
}

/// Returns `true` when `model_id` matches any §4.3 non-chat exclusion keyword.
pub fn is_excluded_non_chat_model(model_id: &str) -> bool {
    let lowered = model_id.to_ascii_lowercase();
    NON_CHAT_MODEL_EXCLUDES
        .iter()
        .any(|needle| lowered.contains(needle))
}

#[derive(Debug, Deserialize)]
struct RemoteModelsEnvelope {
    #[serde(default)]
    data: Vec<RemoteModelEntry>,
}

#[derive(Debug, Deserialize)]
struct RemoteModelEntry {
    #[serde(default)]
    id: String,
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    context_length: Option<u32>,
    #[serde(default)]
    context_window: Option<u32>,
    #[serde(default)]
    pricing: Option<RemoteOpenRouterPricing>,
}

#[derive(Debug, Deserialize)]
struct RemoteOpenRouterPricing {
    #[serde(default)]
    prompt: Option<serde_json::Value>,
    #[serde(default)]
    completion: Option<serde_json::Value>,
}

fn parse_openrouter_rate_value(val: Option<&serde_json::Value>) -> Option<f64> {
    let per_token = match val? {
        serde_json::Value::String(s) => s.trim().parse::<f64>().ok()?,
        serde_json::Value::Number(n) => n.as_f64()?,
        _ => return None,
    };
    if !per_token.is_finite() || per_token < 0.0 {
        return None;
    }
    let per_1m = per_token * 1_000_000.0;
    if !per_1m.is_finite() {
        return None;
    }
    Some(per_1m.clamp(0.0, MAX_PRICING_USD_PER_1M))
}

fn parse_openrouter_pricing(pricing: Option<&RemoteOpenRouterPricing>) -> Option<ModelPricingRate> {
    let p = pricing?;
    let input = parse_openrouter_rate_value(p.prompt.as_ref())?;
    let output = parse_openrouter_rate_value(p.completion.as_ref())?;
    Some(ModelPricingRate {
        input_usd_per_1m: input,
        cached_input_usd_per_1m: None,
        output_usd_per_1m: output,
    })
}

/// Parses a `GET /models` JSON body, filters out non-chat models, extracts OpenRouter
/// per-1M pricing (clamped to `[0.0, 500.0]`), and orders curated models first then
/// remaining fetched models alphabetically.
pub fn parse_models_response(
    provider: TranslationProviderKind,
    body: &[u8],
) -> Result<(Vec<ProviderModelOption>, BTreeMap<String, ModelPricingRate>)> {
    let envelope: RemoteModelsEnvelope =
        serde_json::from_slice(body).context("Failed to parse /models JSON response")?;

    let spec = get_provider_spec(provider);
    let mut curated_by_id: HashMap<String, &CuratedModelSpec> = HashMap::new();
    for item in spec.curated_models {
        curated_by_id.insert(item.id.to_ascii_lowercase(), item);
    }

    let mut extracted_rates: BTreeMap<String, ModelPricingRate> = BTreeMap::new();
    let mut fetched_by_lower: HashMap<String, ProviderModelOption> = HashMap::new();

    for entry in envelope.data {
        let id = entry.id.trim();
        if id.is_empty() || is_excluded_non_chat_model(id) {
            continue;
        }
        let lower = id.to_ascii_lowercase();

        let live_pricing = if provider == TranslationProviderKind::OpenRouter {
            let parsed = parse_openrouter_pricing(entry.pricing.as_ref());
            if let Some(rate) = parsed {
                extracted_rates.insert(id.to_string(), rate);
            }
            parsed
        } else {
            None
        };

        if let Some(curated) = curated_by_id.get(&lower) {
            let mut opt = curated_spec_to_dto(curated);
            if let Some(rate) = live_pricing {
                opt.pricing = Some(rate);
            }
            if let Some(ctx) = entry.context_length.or(entry.context_window) {
                opt.context_window = Some(ctx);
            }
            fetched_by_lower.entry(lower).or_insert(opt);
        } else if let std::collections::hash_map::Entry::Vacant(slot) =
            fetched_by_lower.entry(lower)
        {
            let label = entry
                .display_name
                .as_deref()
                .or(entry.name.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(id)
                .to_string();
            let pricing = live_pricing.or_else(|| lookup_curated_pricing(provider, id));
            slot.insert(ProviderModelOption {
                id: id.to_string(),
                label,
                tier: None,
                context_window: entry.context_length.or(entry.context_window),
                pricing,
                is_curated: false,
            });
        }
    }

    let mut ordered: Vec<ProviderModelOption> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    // Curated models first, preserving registry order.
    for item in spec.curated_models {
        let lower = item.id.to_ascii_lowercase();
        seen.insert(lower.clone());
        if let Some(opt) = fetched_by_lower.remove(&lower) {
            ordered.push(opt);
        } else {
            ordered.push(curated_spec_to_dto(item));
        }
    }

    // Remaining fetched models sorted alphabetically by lowercased ID.
    let mut rest: Vec<(String, ProviderModelOption)> = fetched_by_lower
        .into_iter()
        .filter(|(k, _)| !seen.contains(k))
        .collect();
    rest.sort_by(|(ka, _), (kb, _)| ka.cmp(kb));
    for (_, opt) in rest {
        ordered.push(opt);
    }

    Ok((ordered, extracted_rates))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PricingCacheFile {
    #[serde(default = "default_cache_schema_version")]
    schema_version: u32,
    #[serde(default)]
    openrouter_rates: BTreeMap<String, ModelPricingRate>,
}

fn default_cache_schema_version() -> u32 {
    1
}

pub fn model_pricing_cache_path(paths: &StoragePaths) -> PathBuf {
    Path::new(&paths.data_dir).join(MODEL_PRICING_CACHE_FILE_NAME)
}

fn pricing_mem_cache() -> &'static Mutex<HashMap<PathBuf, BTreeMap<String, ModelPricingRate>>> {
    OPENROUTER_PRICING_MEM_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn load_openrouter_pricing_cache_for_paths(
    paths: &StoragePaths,
) -> BTreeMap<String, ModelPricingRate> {
    let cache_path = model_pricing_cache_path(paths);
    if let Ok(guard) = pricing_mem_cache().lock() {
        if let Some(cached) = guard.get(&cache_path) {
            return cached.clone();
        }
    }

    let rates = match fs::read_to_string(&cache_path) {
        Ok(raw) => serde_json::from_str::<PricingCacheFile>(&raw)
            .map(|file| file.openrouter_rates)
            .unwrap_or_else(|err| {
                tracing::warn!(
                    "Failed to parse model pricing cache {}: {err}",
                    cache_path.display()
                );
                BTreeMap::new()
            }),
        Err(_) => BTreeMap::new(),
    };

    if let Ok(mut guard) = pricing_mem_cache().lock() {
        guard.insert(cache_path, rates.clone());
    }
    rates
}

pub fn save_openrouter_pricing_cache_for_paths(
    paths: &StoragePaths,
    rates: &BTreeMap<String, ModelPricingRate>,
) -> Result<()> {
    let cache_path = model_pricing_cache_path(paths);
    let payload = PricingCacheFile {
        schema_version: default_cache_schema_version(),
        openrouter_rates: rates.clone(),
    };
    let bytes = serde_json::to_vec_pretty(&payload)
        .context("Failed to serialize OpenRouter pricing cache")?;
    storage::atomic_write_bytes_with_mode(&cache_path, &bytes, true)
        .context("Failed to persist OpenRouter pricing cache")?;

    if let Ok(mut guard) = pricing_mem_cache().lock() {
        guard.insert(cache_path, rates.clone());
    }
    Ok(())
}

/// Builds a hardened HTTP client with `Policy::none()` and the given timeout.
pub(crate) fn build_provider_http_client(timeout: Duration) -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()
        .context("Failed to initialize provider HTTP client")
}

/// Streamed bounded HTTP response reader enforcing `max_bytes`.
pub(crate) async fn read_response_bytes_bounded(
    resp: reqwest::Response,
    max_bytes: usize,
) -> Result<Vec<u8>> {
    if let Some(len) = resp.content_length() {
        if len > max_bytes as u64 {
            return Err(anyhow!(
                "Response body exceeds safety limit ({len} bytes > {max_bytes} bytes)"
            ));
        }
    }

    let mut out = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.context("Failed while reading HTTP response stream")?;
        if out.len().saturating_add(chunk.len()) > max_bytes {
            return Err(anyhow!(
                "Response body exceeds safety limit (> {max_bytes} bytes)"
            ));
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

/// Applies provider-specific authentication and required extra headers.
pub fn apply_provider_auth_headers(
    mut req: reqwest::RequestBuilder,
    provider: TranslationProviderKind,
    api_key: Option<&str>,
) -> reqwest::RequestBuilder {
    let spec = get_provider_spec(provider);
    let clean_key = api_key.map(str::trim).filter(|s| !s.is_empty());
    match (spec.auth_kind, clean_key) {
        (AuthHeaderKind::AnthropicXApiKey, Some(key)) => {
            req = req.header("x-api-key", key);
        }
        (AuthHeaderKind::Bearer | AuthHeaderKind::OptionalBearer, Some(key)) => {
            req = req.bearer_auth(key);
        }
        _ => {}
    }
    for &(name, value) in spec.extra_headers {
        req = req.header(name, value);
    }
    req
}

/// Sanitizes an error message so provider API keys and secrets can never leak to UI or logs.
pub fn sanitize_provider_error(raw: &str, api_key: Option<&str>) -> String {
    let mut scrubbed = raw.to_string();
    if let Some(key) = api_key.map(str::trim).filter(|s| !s.is_empty()) {
        scrubbed = scrubbed.replace(key, "[REDACTED_API_KEY]");
    }
    let sanitized = diagnostics::sanitize_diagnostic_text(&scrubbed);
    sanitized.chars().take(320).collect()
}

fn join_endpoint(base_url: &str, suffix: &str) -> String {
    let trimmed_base = base_url.trim().trim_end_matches('/');
    let trimmed_suffix = suffix.trim_start_matches('/');
    format!("{trimmed_base}/{trimmed_suffix}")
}

/// Fetches and filters live models from `base_url/models` using a caller-supplied client.
pub async fn fetch_provider_models_with_client(
    client: &reqwest::Client,
    provider: TranslationProviderKind,
    base_url: &str,
    api_key: Option<&str>,
    cache_paths: Option<&StoragePaths>,
) -> Result<Vec<ProviderModelOption>> {
    if provider == TranslationProviderKind::LocalLlama {
        return Ok(Vec::new());
    }

    let has_api_key = api_key.is_some_and(|k| !k.trim().is_empty());
    let validated = translator::validate_translation_base_url(base_url, has_api_key)
        .map_err(|e| anyhow!("{}", sanitize_provider_error(&e.to_string(), api_key)))?;
    let models_url = join_endpoint(validated.as_str(), "models");

    let req = apply_provider_auth_headers(client.get(&models_url), provider, api_key);
    let resp = req
        .send()
        .await
        .map_err(|e| anyhow!("Request to /models failed: {}", sanitize_provider_error(&e.to_string(), api_key)))?;

    let status = resp.status();
    if !status.is_success() {
        let err_body = read_response_bytes_bounded(resp, 64 * 1024)
            .await
            .unwrap_or_default();
        let preview = sanitize_provider_error(&String::from_utf8_lossy(&err_body), api_key);
        if preview.is_empty() {
            return Err(anyhow!("Provider /models returned HTTP {status}"));
        }
        return Err(anyhow!(
            "Provider /models returned HTTP {status}: {preview}"
        ));
    }

    let body = read_response_bytes_bounded(resp, MAX_MODELS_RESPONSE_BYTES)
        .await
        .map_err(|e| anyhow!("{}", sanitize_provider_error(&e.to_string(), api_key)))?;

    let (models, openrouter_rates) = parse_models_response(provider, &body)?;

    if provider == TranslationProviderKind::OpenRouter && !openrouter_rates.is_empty() {
        if let Some(paths) = cache_paths {
            let mut merged = load_openrouter_pricing_cache_for_paths(paths);
            for (k, v) in openrouter_rates {
                merged.insert(k, v);
            }
            if let Err(err) = save_openrouter_pricing_cache_for_paths(paths, &merged) {
                tracing::warn!("Failed to save OpenRouter pricing cache: {err:#}");
            }
        }
    }

    Ok(models)
}

/// Tauri IPC implementation for `fetch_provider_models`.
pub async fn fetch_provider_models(
    app: &AppHandle,
    provider: TranslationProviderKind,
) -> Result<Vec<ProviderModelOption>> {
    if provider == TranslationProviderKind::LocalLlama {
        return Ok(Vec::new());
    }

    let cfg = storage::load_config(app)?;
    let paths = storage::resolve_storage_paths(app, cfg.models_dir_override.as_deref())?;
    let base_url = resolve_provider_base_url(&cfg.translation, provider).ok_or_else(|| {
        anyhow!(
            "No endpoint URL configured for {}",
            get_provider_spec(provider).display_name
        )
    })?;
    let api_key = storage::get_api_key(app, provider)?;
    if get_provider_spec(provider).requires_api_key
        && api_key.as_deref().is_none_or(|k| k.trim().is_empty())
    {
        return Err(anyhow!(
            "Configure an API key for {} before refreshing models",
            get_provider_spec(provider).display_name
        ));
    }

    let client = build_provider_http_client(Duration::from_secs(PROVIDER_HTTP_TIMEOUT_SECS))?;
    fetch_provider_models_with_client(&client, provider, &base_url, api_key.as_deref(), Some(&paths))
        .await
}

/// Non-destructive connection test using a caller-supplied HTTP client.
///
/// Calls `GET {base}/models` and measures latency; for `CustomOpenAi` endpoints that
/// return 404/405/501 on `/models`, falls back to a minimal `max_tokens: 1` chat ping.
pub async fn test_provider_connection_with_client(
    client: &reqwest::Client,
    provider: TranslationProviderKind,
    base_url: &str,
    api_key: Option<&str>,
    model_for_ping: Option<&str>,
) -> ProviderConnectionTestResult {
    let started = Instant::now();
    let has_api_key = api_key.is_some_and(|k| !k.trim().is_empty());

    let validated = match translator::validate_translation_base_url(base_url, has_api_key) {
        Ok(url) => url,
        Err(err) => {
            return ProviderConnectionTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as u64,
                model_count: None,
                error: Some(sanitize_provider_error(&err.to_string(), api_key)),
            };
        }
    };

    let models_url = join_endpoint(validated.as_str(), "models");
    let models_resp = apply_provider_auth_headers(client.get(&models_url), provider, api_key)
        .send()
        .await;

    match models_resp {
        Ok(resp) => {
            let status = resp.status();
            if status.is_success() {
                let body = read_response_bytes_bounded(resp, MAX_MODELS_RESPONSE_BYTES)
                    .await
                    .unwrap_or_default();
                let model_count = serde_json::from_slice::<RemoteModelsEnvelope>(&body)
                    .ok()
                    .map(|env| {
                        env.data
                            .iter()
                            .map(|e| e.id.trim())
                            .filter(|id| !id.is_empty() && !is_excluded_non_chat_model(id))
                            .map(|id| id.to_ascii_lowercase())
                            .collect::<HashSet<_>>()
                            .len()
                    });
                return ProviderConnectionTestResult {
                    ok: true,
                    latency_ms: started.elapsed().as_millis() as u64,
                    model_count,
                    error: None,
                };
            }

            if provider == TranslationProviderKind::CustomOpenAi
                && matches!(status.as_u16(), 404 | 405 | 501)
            {
                let ping_model = model_for_ping
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("default");
                let chat_url = join_endpoint(validated.as_str(), "chat/completions");
                let payload = serde_json::json!({
                    "model": ping_model,
                    "max_tokens": 1,
                    "messages": [{ "role": "user", "content": "ping" }]
                });
                let ping_resp =
                    apply_provider_auth_headers(client.post(&chat_url), provider, api_key)
                        .json(&payload)
                        .send()
                        .await;
                return match ping_resp {
                    Ok(pr) if pr.status().is_success() => ProviderConnectionTestResult {
                        ok: true,
                        latency_ms: started.elapsed().as_millis() as u64,
                        model_count: None,
                        error: None,
                    },
                    Ok(pr) => {
                        let ps = pr.status();
                        let body = read_response_bytes_bounded(pr, MAX_CONNECTION_TEST_RESPONSE_BYTES)
                            .await
                            .unwrap_or_default();
                        let preview =
                            sanitize_provider_error(&String::from_utf8_lossy(&body), api_key);
                        ProviderConnectionTestResult {
                            ok: false,
                            latency_ms: started.elapsed().as_millis() as u64,
                            model_count: None,
                            error: Some(if preview.is_empty() {
                                format!("HTTP {ps}")
                            } else {
                                format!("HTTP {ps}: {preview}")
                            }),
                        }
                    }
                    Err(err) => ProviderConnectionTestResult {
                        ok: false,
                        latency_ms: started.elapsed().as_millis() as u64,
                        model_count: None,
                        error: Some(sanitize_provider_error(&err.to_string(), api_key)),
                    },
                };
            }

            let err_body = read_response_bytes_bounded(resp, 64 * 1024)
                .await
                .unwrap_or_default();
            let preview = sanitize_provider_error(&String::from_utf8_lossy(&err_body), api_key);
            ProviderConnectionTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as u64,
                model_count: None,
                error: Some(if preview.is_empty() {
                    format!("HTTP {status}")
                } else {
                    format!("HTTP {status}: {preview}")
                }),
            }
        }
        Err(err) => ProviderConnectionTestResult {
            ok: false,
            latency_ms: started.elapsed().as_millis() as u64,
            model_count: None,
            error: Some(sanitize_provider_error(&err.to_string(), api_key)),
        },
    }
}

/// Tauri IPC implementation for `test_provider_connection`.
pub async fn test_provider_connection(
    app: &AppHandle,
    provider: TranslationProviderKind,
    model_override: Option<String>,
) -> Result<ProviderConnectionTestResult> {
    if provider == TranslationProviderKind::LocalLlama {
        return Ok(ProviderConnectionTestResult {
            ok: true,
            latency_ms: 0,
            model_count: None,
            error: None,
        });
    }

    let cfg = storage::load_config(app)?;
    let Some(base_url) = resolve_provider_base_url(&cfg.translation, provider) else {
        return Ok(ProviderConnectionTestResult {
            ok: false,
            latency_ms: 0,
            model_count: None,
            error: Some(format!(
                "No endpoint URL configured for {}",
                get_provider_spec(provider).display_name
            )),
        });
    };
    let api_key = storage::get_api_key(app, provider)?;
    if get_provider_spec(provider).requires_api_key
        && api_key.as_deref().is_none_or(|k| k.trim().is_empty())
    {
        return Ok(ProviderConnectionTestResult {
            ok: false,
            latency_ms: 0,
            model_count: None,
            error: Some(format!(
                "No API key configured for {}",
                get_provider_spec(provider).display_name
            )),
        });
    }

    let resolved_model = model_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| resolve_provider_model(&cfg.translation, provider));

    let client = build_provider_http_client(Duration::from_secs(PROVIDER_HTTP_TIMEOUT_SECS))?;
    Ok(test_provider_connection_with_client(
        &client,
        provider,
        &base_url,
        api_key.as_deref(),
        Some(&resolved_model),
    )
    .await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::StorageMode;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn temp_paths(label: &str) -> (PathBuf, StoragePaths) {
        let dir = std::env::temp_dir().join(format!(
            "easysrt-providers-test-{}-{}",
            label,
            uuid::Uuid::new_v4()
        ));
        let paths = StoragePaths {
            mode: StorageMode::Installed,
            root_dir: dir.to_string_lossy().into_owned(),
            bin_dir: dir.join("bin").to_string_lossy().into_owned(),
            models_dir: dir.join("models").to_string_lossy().into_owned(),
            data_dir: dir.join("data").to_string_lossy().into_owned(),
            config_path: dir.join("config.json").to_string_lossy().into_owned(),
        };
        fs::create_dir_all(&paths.data_dir).unwrap();
        (dir, paths)
    }

    async fn spawn_mock_server(
        handler: impl Fn(String) -> (u16, String) + Send + Sync + 'static,
    ) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handler = std::sync::Arc::new(handler);
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let handler = std::sync::Arc::clone(&handler);
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    let (status, body) = handler(req);
                    let resp = format!(
                        "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                });
            }
        });
        format!("http://127.0.0.1:{}/v1", addr.port())
    }

    #[test]
    fn registry_contains_all_12_providers_with_canonical_urls() {
        let list = list_provider_descriptors();
        assert_eq!(list.len(), 12);

        let anthropic = list
            .iter()
            .find(|p| p.id == TranslationProviderKind::Anthropic)
            .unwrap();
        assert_eq!(anthropic.wire_protocol, "anthropicMessages");
        assert_eq!(
            anthropic.default_base_url.as_deref(),
            Some("https://api.anthropic.com/v1")
        );
        assert_eq!(anthropic.default_model.as_deref(), Some("claude-sonnet-4-5"));

        let deepseek = list
            .iter()
            .find(|p| p.id == TranslationProviderKind::DeepSeek)
            .unwrap();
        assert_eq!(
            deepseek.default_base_url.as_deref(),
            Some("https://api.deepseek.com/v1")
        );

        let gemini = list
            .iter()
            .find(|p| p.id == TranslationProviderKind::Gemini)
            .unwrap();
        assert_eq!(
            gemini.default_base_url.as_deref(),
            Some("https://generativelanguage.googleapis.com/v1beta/openai")
        );

        let openrouter = list
            .iter()
            .find(|p| p.id == TranslationProviderKind::OpenRouter)
            .unwrap();
        assert_eq!(
            openrouter.default_base_url.as_deref(),
            Some("https://openrouter.ai/api/v1")
        );
        assert_eq!(
            provider_extra_headers(TranslationProviderKind::OpenRouter),
            vec![
                (
                    "HTTP-Referer".to_string(),
                    "https://github.com/Gruya13/EasySRT-Studio".to_string()
                ),
                ("X-Title".to_string(), "EasySRT Studio".to_string()),
            ]
        );
    }

    #[test]
    fn resolve_provider_model_respects_overrides_and_legacy_fallbacks() {
        let mut cfg = TranslationConfig::default();
        assert_eq!(
            resolve_provider_model(&cfg, TranslationProviderKind::DeepSeek),
            "deepseek-chat"
        );
        cfg.deepseek_model = "deepseek-reasoner".to_string();
        assert_eq!(
            resolve_provider_model(&cfg, TranslationProviderKind::DeepSeek),
            "deepseek-reasoner"
        );
        cfg.provider_models
            .insert(TranslationProviderKind::DeepSeek, "deepseek-v3-custom".to_string());
        assert_eq!(
            resolve_provider_model(&cfg, TranslationProviderKind::DeepSeek),
            "deepseek-v3-custom"
        );

        cfg.custom_model = "my-vllm-model".to_string();
        assert_eq!(
            resolve_provider_model(&cfg, TranslationProviderKind::CustomOpenAi),
            "my-vllm-model"
        );
        assert_eq!(
            resolve_provider_model(&cfg, TranslationProviderKind::Groq),
            "llama-3.3-70b-versatile"
        );
    }

    #[test]
    fn non_chat_model_filter_excludes_all_spec_keywords() {
        let excluded = [
            "text-embedding-3-small",
            "voyage-embed-2",
            "whisper-large-v3",
            "tts-1-hd",
            "dall-e-3",
            "imagen-3",
            "omni-moderation-latest",
            "cohere-rerank-v3",
            "gpt-4o-audio-preview",
            "gpt-4o-transcribe",
            "gpt-4o-realtime-preview",
            "veo-2",
            "sora-1",
            "flux-pro",
            "stable-diffusion-xl",
        ];
        for id in excluded {
            assert!(
                is_excluded_non_chat_model(id),
                "Expected model '{id}' to be excluded"
            );
        }
        assert!(!is_excluded_non_chat_model("gpt-4.1-mini"));
        assert!(!is_excluded_non_chat_model("claude-sonnet-4-5"));
        assert!(!is_excluded_non_chat_model("deepseek-chat"));
    }

    #[test]
    fn parse_models_response_filters_sorts_and_clamps_openrouter_pricing() {
        let body = serde_json::json!({
            "data": [
                { "id": "z-vendor/zebra", "pricing": { "prompt": "0.000001", "completion": "0.000002" } },
                { "id": "a-vendor/alpha", "pricing": { "prompt": "0.002", "completion": "0.000005" } },
                { "id": "openai/whisper-large", "pricing": { "prompt": "0.00001", "completion": "0" } },
                { "id": "openrouter/auto", "pricing": { "prompt": "-1", "completion": "-1" } },
                { "id": "google/gemini-2.5-flash", "pricing": { "prompt": "0.00000015", "completion": "0.0000006" } }
            ]
        });

        let (models, rates) =
            parse_models_response(TranslationProviderKind::OpenRouter, body.to_string().as_bytes())
                .unwrap();

        // Curated first
        assert!(models[0].is_curated);
        assert_eq!(models[0].id, "google/gemini-2.5-flash");
        assert!((models[0].pricing.unwrap().input_usd_per_1m - 0.15).abs() < 1e-6);
        // Non-chat excluded
        assert!(!models.iter().any(|m| m.id.contains("whisper")));
        // Non-curated alphabetical after curated block
        let non_curated: Vec<&str> = models
            .iter()
            .filter(|m| !m.is_curated)
            .map(|m| m.id.as_str())
            .collect();
        assert_eq!(
            non_curated,
            vec!["a-vendor/alpha", "openrouter/auto", "z-vendor/zebra"]
        );
        // Clamped to 500.0 USD/1M
        assert_eq!(rates.get("a-vendor/alpha").unwrap().input_usd_per_1m, 500.0);
        // Negative sentinel skipped
        assert!(!rates.contains_key("openrouter/auto"));
    }

    #[test]
    fn pricing_precedence_handles_all_levels() {
        let mut custom = BTreeMap::new();
        custom.insert(
            "openRouter:google/gemini-2.5-flash".to_string(),
            ModelPricingRate {
                input_usd_per_1m: 9.0,
                cached_input_usd_per_1m: None,
                output_usd_per_1m: 18.0,
            },
        );
        custom.insert(
            "my-local-alias".to_string(),
            ModelPricingRate {
                input_usd_per_1m: 1.5,
                cached_input_usd_per_1m: Some(0.5),
                output_usd_per_1m: 3.0,
            },
        );

        let mut or_cache = BTreeMap::new();
        or_cache.insert(
            "vendor/cached-model".to_string(),
            ModelPricingRate {
                input_usd_per_1m: 0.42,
                cached_input_usd_per_1m: None,
                output_usd_per_1m: 0.84,
            },
        );

        // LocalLlama always $0
        let local = resolve_provider_pricing(
            TranslationProviderKind::LocalLlama,
            "any-gguf",
            &custom,
            &or_cache,
        )
        .unwrap();
        assert_eq!(local.input_usd_per_1m, 0.0);
        assert_eq!(local.output_usd_per_1m, 0.0);

        // User scoped override beats OpenRouter cache & curated
        let scoped = resolve_provider_pricing(
            TranslationProviderKind::OpenRouter,
            "google/gemini-2.5-flash",
            &custom,
            &or_cache,
        )
        .unwrap();
        assert_eq!(scoped.input_usd_per_1m, 9.0);

        // Unscoped custom override
        let alias = resolve_provider_pricing(
            TranslationProviderKind::CustomOpenAi,
            "my-local-alias",
            &custom,
            &or_cache,
        )
        .unwrap();
        assert_eq!(alias.input_usd_per_1m, 1.5);

        // OpenRouter cache
        let cached = resolve_provider_pricing(
            TranslationProviderKind::OpenRouter,
            "vendor/cached-model",
            &custom,
            &or_cache,
        )
        .unwrap();
        assert_eq!(cached.input_usd_per_1m, 0.42);

        // Curated prefix match
        let prefixed = resolve_provider_pricing(
            TranslationProviderKind::OpenAi,
            "gpt-4.1-mini-2025-04-14",
            &custom,
            &or_cache,
        )
        .unwrap();
        assert_eq!(prefixed.input_usd_per_1m, 0.40);

        // Unknown custom model -> None
        assert!(resolve_provider_pricing(
            TranslationProviderKind::CustomOpenAi,
            "totally-unknown-model",
            &custom,
            &or_cache
        )
        .is_none());
    }

    #[tokio::test]
    async fn fetch_models_sends_anthropic_headers_and_sanitizes_errors() {
        let base_url = spawn_mock_server(|req| {
            let lower = req.to_ascii_lowercase();
            assert!(
                lower.contains("x-api-key: sk-ant-secret1234567890"),
                "expected x-api-key header, got: {req}"
            );
            assert!(
                lower.contains("anthropic-version: 2023-06-01"),
                "expected anthropic-version header, got: {req}"
            );
            (
                200,
                r#"{"data":[{"id":"claude-sonnet-4-5","display_name":"Claude Sonnet 4.5"},{"id":"whisper-1"}]}"#.to_string(),
            )
        })
        .await;

        let client = build_provider_http_client(Duration::from_secs(5)).unwrap();
        let models = fetch_provider_models_with_client(
            &client,
            TranslationProviderKind::Anthropic,
            &base_url,
            Some("sk-ant-secret1234567890"),
            None,
        )
        .await
        .unwrap();

        assert!(models.iter().any(|m| m.id == "claude-sonnet-4-5"));
        assert!(!models.iter().any(|m| m.id == "whisper-1"));

        // Verify exact key scrubbing even for non-standard keys.
        let err = sanitize_provider_error(
            "Upstream echoed custom-secret-key-xyz in response",
            Some("custom-secret-key-xyz"),
        );
        assert!(!err.contains("custom-secret-key-xyz"));
        assert!(err.contains("[REDACTED_API_KEY]"));
    }

    #[tokio::test]
    async fn test_connection_falls_back_to_chat_ping_for_custom_openai_without_models() {
        let base_url = spawn_mock_server(|req| {
            if req.starts_with("GET /v1/models") {
                (404, r#"{"error":"not found"}"#.to_string())
            } else if req.starts_with("POST /v1/chat/completions") {
                assert!(req.contains("\"max_tokens\":1") || req.contains("\"max_tokens\": 1"));
                (200, r#"{"choices":[{"message":{"content":"ok"}}]}"#.to_string())
            } else {
                (500, r#"{"error":"unexpected"}"#.to_string())
            }
        })
        .await;

        let client = build_provider_http_client(Duration::from_secs(5)).unwrap();
        let res = test_provider_connection_with_client(
            &client,
            TranslationProviderKind::CustomOpenAi,
            &base_url,
            None,
            Some("local-model"),
        )
        .await;
        assert!(res.ok);
        assert_eq!(res.model_count, None);
        assert!(res.error.is_none());
    }

    #[test]
    fn openrouter_pricing_cache_persists_with_0600_mode_on_unix() {
        let (dir, paths) = temp_paths("cache");
        let mut rates = BTreeMap::new();
        rates.insert(
            "vendor/demo".to_string(),
            ModelPricingRate {
                input_usd_per_1m: 0.5,
                cached_input_usd_per_1m: None,
                output_usd_per_1m: 1.5,
            },
        );
        save_openrouter_pricing_cache_for_paths(&paths, &rates).unwrap();
        let loaded = load_openrouter_pricing_cache_for_paths(&paths);
        assert_eq!(loaded.get("vendor/demo").unwrap().output_usd_per_1m, 1.5);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(model_pricing_cache_path(&paths))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        let _ = fs::remove_dir_all(&dir);
    }
}
