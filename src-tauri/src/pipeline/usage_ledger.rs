//! Local-only API token usage & cost ledger persisted atomically to
//! `<data_dir>/usage_ledger.json` (`0600` on Unix).
//!
//! Retains a bounded ring buffer of the latest `2,000` `UsageLedgerEntry` items plus
//! `archived_totals` rolled up per `(provider, model)` so file size stays bounded
//! forever while preserving accurate all-time totals and breakdowns.
//!
//! This file stays 100% local and is never included in crash reports, bug reports,
//! or telemetry payloads.

use crate::models::{
    ModelPricingRate, ProjectUsageSummary, StoragePaths, TokenUsage, TranslationProviderKind,
    UsageBreakdownRow, UsageLedgerEntry, UsageLedgerSummary, UsageTotals,
};
use crate::pipeline::providers;
use crate::storage;
use anyhow::{Context, Result};
use chrono::{DateTime, Datelike};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use uuid::Uuid;

pub const USAGE_LEDGER_FILE_NAME: &str = "usage_ledger.json";
pub const MAX_LEDGER_ENTRIES: usize = 2_000;
const LEDGER_SCHEMA_VERSION: u32 = 1;

static LEDGER_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn ledger_mutex() -> &'static Mutex<()> {
    LEDGER_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArchivedProviderModelTotals {
    provider: TranslationProviderKind,
    model: String,
    job_count: u64,
    audio_duration_ms: u64,
    input_tokens: u64,
    #[serde(default)]
    cached_input_tokens: u64,
    output_tokens: u64,
    estimated_cost_usd: f64,
    #[serde(default)]
    unpriced_job_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UsageLedgerFile {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    #[serde(default)]
    entries: Vec<UsageLedgerEntry>,
    #[serde(default)]
    archived_totals: Vec<ArchivedProviderModelTotals>,
}

fn default_schema_version() -> u32 {
    LEDGER_SCHEMA_VERSION
}

impl Default for UsageLedgerFile {
    fn default() -> Self {
        Self {
            schema_version: LEDGER_SCHEMA_VERSION,
            entries: Vec::new(),
            archived_totals: Vec::new(),
        }
    }
}

pub fn usage_ledger_path(paths: &StoragePaths) -> PathBuf {
    Path::new(&paths.data_dir).join(USAGE_LEDGER_FILE_NAME)
}

/// Computes USD cost from token counts using §4.4 formula:
/// `((input - cached) * input_rate + cached * cached_rate + output * output_rate) / 1_000_000.0`.
pub fn calculate_token_cost_usd(usage: &TokenUsage, rate: ModelPricingRate) -> f64 {
    let uncached = usage.input_tokens.saturating_sub(usage.cached_input_tokens);
    let cached_rate = rate.cached_input_usd_per_1m.unwrap_or(rate.input_usd_per_1m);
    let input_rate = if rate.input_usd_per_1m.is_finite() && rate.input_usd_per_1m >= 0.0 {
        rate.input_usd_per_1m
    } else {
        0.0
    };
    let eff_cached_rate = if cached_rate.is_finite() && cached_rate >= 0.0 {
        cached_rate
    } else {
        input_rate
    };
    let output_rate = if rate.output_usd_per_1m.is_finite() && rate.output_usd_per_1m >= 0.0 {
        rate.output_usd_per_1m
    } else {
        0.0
    };

    let usd = (uncached as f64 * input_rate
        + usage.cached_input_tokens as f64 * eff_cached_rate
        + usage.output_tokens as f64 * output_rate)
        / 1_000_000.0;
    if usd.is_finite() && usd >= 0.0 {
        usd
    } else {
        0.0
    }
}

/// Resolves `(estimated_cost_usd, pricing_known)` across all 6 §4.4 precedence levels:
/// 1. `usage.reported_cost_usd` (finite & `>= 0.0`)
/// 2. `LocalLlama` -> `$0.00` (`pricing_known = true`)
/// 3. User override in `custom_overrides`
/// 4. Live cached OpenRouter rate (`openrouter_cache`)
/// 5. Built-in curated table in `providers.rs`
/// 6. Unknown -> `(0.0, false)`
pub fn resolve_usage_cost(
    provider: TranslationProviderKind,
    model: &str,
    usage: &TokenUsage,
    custom_overrides: &BTreeMap<String, ModelPricingRate>,
    openrouter_cache: &BTreeMap<String, ModelPricingRate>,
) -> (f64, bool) {
    if let Some(reported) = usage.reported_cost_usd {
        if reported.is_finite() && reported >= 0.0 {
            return (reported, true);
        }
    }

    if provider == TranslationProviderKind::LocalLlama {
        return (0.0, true);
    }

    match providers::resolve_provider_pricing(provider, model, custom_overrides, openrouter_cache) {
        Some(rate) => (calculate_token_cost_usd(usage, rate), true),
        None => (0.0, false),
    }
}

fn load_ledger_file(path: &Path) -> UsageLedgerFile {
    match fs::read_to_string(path) {
        Ok(raw) => {
            let trimmed = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
            serde_json::from_str::<UsageLedgerFile>(trimmed).unwrap_or_else(|err| {
                tracing::warn!(
                    "Failed to parse usage ledger {}; starting fresh: {err}",
                    path.display()
                );
                UsageLedgerFile::default()
            })
        }
        Err(_) => UsageLedgerFile::default(),
    }
}

fn save_ledger_file(path: &Path, ledger: &UsageLedgerFile) -> Result<()> {
    let bytes = serde_json::to_vec(ledger).context("Failed to serialize usage ledger")?;
    storage::atomic_write_bytes_with_mode(path, &bytes, true)
        .context("Failed to persist usage ledger")
}

fn archive_entry(ledger: &mut UsageLedgerFile, entry: UsageLedgerEntry) {
    if let Some(bucket) = ledger
        .archived_totals
        .iter_mut()
        .find(|b| b.provider == entry.provider && b.model == entry.model)
    {
        bucket.job_count = bucket.job_count.saturating_add(1);
        bucket.audio_duration_ms = bucket
            .audio_duration_ms
            .saturating_add(entry.audio_duration_ms);
        bucket.input_tokens = bucket.input_tokens.saturating_add(entry.input_tokens);
        bucket.cached_input_tokens = bucket
            .cached_input_tokens
            .saturating_add(entry.cached_input_tokens);
        bucket.output_tokens = bucket.output_tokens.saturating_add(entry.output_tokens);
        bucket.estimated_cost_usd += entry.estimated_cost_usd;
        if !entry.pricing_known {
            bucket.unpriced_job_count = bucket.unpriced_job_count.saturating_add(1);
        }
    } else {
        ledger.archived_totals.push(ArchivedProviderModelTotals {
            provider: entry.provider,
            model: entry.model,
            job_count: 1,
            audio_duration_ms: entry.audio_duration_ms,
            input_tokens: entry.input_tokens,
            cached_input_tokens: entry.cached_input_tokens,
            output_tokens: entry.output_tokens,
            estimated_cost_usd: entry.estimated_cost_usd,
            unpriced_job_count: u64::from(!entry.pricing_known),
        });
    }
}

fn current_epoch_ms() -> u64 {
    chrono::Utc::now().timestamp_millis().max(0) as u64
}

/// Records one job's aggregated token usage into `<data_dir>/usage_ledger.json`
/// and returns its `ProjectUsageSummary`.
pub fn record_usage_for_paths(
    paths: &StoragePaths,
    job_id: &str,
    provider: TranslationProviderKind,
    model: &str,
    audio_duration_ms: u64,
    usage: &TokenUsage,
    custom_overrides: &BTreeMap<String, ModelPricingRate>,
) -> Result<ProjectUsageSummary> {
    let openrouter_cache = if provider == TranslationProviderKind::OpenRouter {
        providers::load_openrouter_pricing_cache_for_paths(paths)
    } else {
        BTreeMap::new()
    };
    record_usage_for_paths_at(
        paths,
        job_id,
        provider,
        model,
        audio_duration_ms,
        usage,
        custom_overrides,
        &openrouter_cache,
        current_epoch_ms(),
    )
}

#[allow(clippy::too_many_arguments)]
pub fn record_usage_for_paths_at(
    paths: &StoragePaths,
    job_id: &str,
    provider: TranslationProviderKind,
    model: &str,
    audio_duration_ms: u64,
    usage: &TokenUsage,
    custom_overrides: &BTreeMap<String, ModelPricingRate>,
    openrouter_cache: &BTreeMap<String, ModelPricingRate>,
    timestamp_epoch_ms: u64,
) -> Result<ProjectUsageSummary> {
    let (estimated_cost_usd, pricing_known) =
        resolve_usage_cost(provider, model, usage, custom_overrides, openrouter_cache);
    let clean_model = model.trim().to_string();

    let entry = UsageLedgerEntry {
        id: Uuid::new_v4().to_string(),
        timestamp_epoch_ms,
        job_id: job_id.to_string(),
        provider,
        model: clean_model.clone(),
        audio_duration_ms,
        input_tokens: usage.input_tokens,
        cached_input_tokens: usage.cached_input_tokens,
        output_tokens: usage.output_tokens,
        estimated_cost_usd,
        pricing_known,
    };

    let _guard = ledger_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let path = usage_ledger_path(paths);
    let mut ledger = load_ledger_file(&path);
    ledger.entries.push(entry);

    if ledger.entries.len() > MAX_LEDGER_ENTRIES {
        let excess = ledger.entries.len() - MAX_LEDGER_ENTRIES;
        let drained: Vec<UsageLedgerEntry> = ledger.entries.drain(0..excess).collect();
        for old in drained {
            archive_entry(&mut ledger, old);
        }
    }

    save_ledger_file(&path, &ledger)?;

    Ok(ProjectUsageSummary {
        provider,
        model: clean_model,
        input_tokens: usage.input_tokens,
        cached_input_tokens: usage.cached_input_tokens,
        output_tokens: usage.output_tokens,
        estimated_cost_usd,
        pricing_known,
    })
}

fn add_entry_to_totals(totals: &mut UsageTotals, entry: &UsageLedgerEntry) {
    totals.job_count = totals.job_count.saturating_add(1);
    totals.audio_duration_ms = totals
        .audio_duration_ms
        .saturating_add(entry.audio_duration_ms);
    totals.input_tokens = totals.input_tokens.saturating_add(entry.input_tokens);
    totals.cached_input_tokens = totals
        .cached_input_tokens
        .saturating_add(entry.cached_input_tokens);
    totals.output_tokens = totals.output_tokens.saturating_add(entry.output_tokens);
    totals.estimated_cost_usd += entry.estimated_cost_usd;
    if !entry.pricing_known {
        totals.unpriced_job_count = totals.unpriced_job_count.saturating_add(1);
    }
}

fn add_archive_to_totals(totals: &mut UsageTotals, bucket: &ArchivedProviderModelTotals) {
    totals.job_count = totals.job_count.saturating_add(bucket.job_count);
    totals.audio_duration_ms = totals
        .audio_duration_ms
        .saturating_add(bucket.audio_duration_ms);
    totals.input_tokens = totals.input_tokens.saturating_add(bucket.input_tokens);
    totals.cached_input_tokens = totals
        .cached_input_tokens
        .saturating_add(bucket.cached_input_tokens);
    totals.output_tokens = totals.output_tokens.saturating_add(bucket.output_tokens);
    totals.estimated_cost_usd += bucket.estimated_cost_usd;
    totals.unpriced_job_count = totals
        .unpriced_job_count
        .saturating_add(bucket.unpriced_job_count);
}

#[derive(Default)]
struct BreakdownAccum {
    job_count: u64,
    audio_duration_ms: u64,
    input_tokens: u64,
    cached_input_tokens: u64,
    output_tokens: u64,
    estimated_cost_usd: f64,
    unpriced_job_count: u64,
}

/// Computes today / month / all-time usage totals and per-`(provider, model)` breakdown.
pub fn get_usage_ledger_summary_for_paths(paths: &StoragePaths) -> Result<UsageLedgerSummary> {
    get_usage_ledger_summary_for_paths_at(paths, current_epoch_ms())
}

pub fn get_usage_ledger_summary_for_paths_at(
    paths: &StoragePaths,
    now_epoch_ms: u64,
) -> Result<UsageLedgerSummary> {
    let _guard = ledger_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let path = usage_ledger_path(paths);
    let ledger = load_ledger_file(&path);

    let now_dt = DateTime::from_timestamp_millis(now_epoch_ms as i64)
        .unwrap_or_else(chrono::Utc::now);
    let today_date = now_dt.date_naive();
    let current_year = now_dt.year();
    let current_month = now_dt.month();

    let mut today = UsageTotals::default();
    let mut month = UsageTotals::default();
    let mut all_time = UsageTotals::default();
    let mut archived_entry_count = 0u64;
    let mut priced_cost_usd = 0.0f64;
    let mut priced_duration_ms = 0u64;
    let mut by_key: BTreeMap<(TranslationProviderKind, String), BreakdownAccum> = BTreeMap::new();

    for bucket in &ledger.archived_totals {
        add_archive_to_totals(&mut all_time, bucket);
        archived_entry_count = archived_entry_count.saturating_add(bucket.job_count);
        if bucket.unpriced_job_count == 0 {
            priced_cost_usd += bucket.estimated_cost_usd;
            priced_duration_ms = priced_duration_ms.saturating_add(bucket.audio_duration_ms);
        }
        let acc = by_key
            .entry((bucket.provider, bucket.model.clone()))
            .or_default();
        acc.job_count = acc.job_count.saturating_add(bucket.job_count);
        acc.audio_duration_ms = acc
            .audio_duration_ms
            .saturating_add(bucket.audio_duration_ms);
        acc.input_tokens = acc.input_tokens.saturating_add(bucket.input_tokens);
        acc.cached_input_tokens = acc
            .cached_input_tokens
            .saturating_add(bucket.cached_input_tokens);
        acc.output_tokens = acc.output_tokens.saturating_add(bucket.output_tokens);
        acc.estimated_cost_usd += bucket.estimated_cost_usd;
        acc.unpriced_job_count = acc
            .unpriced_job_count
            .saturating_add(bucket.unpriced_job_count);
    }

    for entry in &ledger.entries {
        add_entry_to_totals(&mut all_time, entry);
        if entry.pricing_known {
            priced_cost_usd += entry.estimated_cost_usd;
            priced_duration_ms = priced_duration_ms.saturating_add(entry.audio_duration_ms);
        }
        if let Some(dt) = DateTime::from_timestamp_millis(entry.timestamp_epoch_ms as i64) {
            if dt.year() == current_year && dt.month() == current_month {
                add_entry_to_totals(&mut month, entry);
            }
            if dt.date_naive() == today_date {
                add_entry_to_totals(&mut today, entry);
            }
        }
        let acc = by_key
            .entry((entry.provider, entry.model.clone()))
            .or_default();
        acc.job_count = acc.job_count.saturating_add(1);
        acc.audio_duration_ms = acc.audio_duration_ms.saturating_add(entry.audio_duration_ms);
        acc.input_tokens = acc.input_tokens.saturating_add(entry.input_tokens);
        acc.cached_input_tokens = acc
            .cached_input_tokens
            .saturating_add(entry.cached_input_tokens);
        acc.output_tokens = acc.output_tokens.saturating_add(entry.output_tokens);
        acc.estimated_cost_usd += entry.estimated_cost_usd;
        if !entry.pricing_known {
            acc.unpriced_job_count = acc.unpriced_job_count.saturating_add(1);
        }
    }

    let avg_cost_per_10_min_usd = if priced_duration_ms > 0 {
        let val = priced_cost_usd / (priced_duration_ms as f64 / 600_000.0);
        val.is_finite().then_some(val)
    } else {
        None
    };

    let mut by_provider_model: Vec<UsageBreakdownRow> = by_key
        .into_iter()
        .map(|((provider, model), acc)| UsageBreakdownRow {
            provider,
            model,
            job_count: acc.job_count,
            audio_duration_ms: acc.audio_duration_ms,
            input_tokens: acc.input_tokens,
            cached_input_tokens: acc.cached_input_tokens,
            output_tokens: acc.output_tokens,
            estimated_cost_usd: acc.estimated_cost_usd,
            pricing_known: acc.unpriced_job_count == 0,
        })
        .collect();
    by_provider_model.sort_by(|a, b| {
        b.estimated_cost_usd
            .partial_cmp(&a.estimated_cost_usd)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.provider.cmp(&b.provider))
            .then_with(|| a.model.cmp(&b.model))
    });

    Ok(UsageLedgerSummary {
        today,
        month,
        all_time,
        avg_cost_per_10_min_usd,
        by_provider_model,
        entry_count: ledger.entries.len(),
        archived_entry_count,
    })
}

/// Atomically clears `<data_dir>/usage_ledger.json`.
pub fn reset_usage_ledger_for_paths(paths: &StoragePaths) -> Result<()> {
    let _guard = ledger_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let path = usage_ledger_path(paths);
    save_ledger_file(&path, &UsageLedgerFile::default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::StorageMode;

    fn temp_paths(label: &str) -> (PathBuf, StoragePaths) {
        let dir = std::env::temp_dir().join(format!(
            "easysrt-ledger-test-{}-{}",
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

    #[test]
    fn cost_formula_handles_cached_and_uncached_tokens() {
        let usage = TokenUsage {
            input_tokens: 1_000_000,
            cached_input_tokens: 400_000,
            output_tokens: 200_000,
            reported_cost_usd: None,
        };
        let rate = ModelPricingRate {
            input_usd_per_1m: 1.0,
            cached_input_usd_per_1m: Some(0.25),
            output_usd_per_1m: 4.0,
        };
        // (600_000 * 1.0 + 400_000 * 0.25 + 200_000 * 4.0) / 1e6 = 0.6 + 0.1 + 0.8 = 1.5
        let cost = calculate_token_cost_usd(&usage, rate);
        assert!((cost - 1.5).abs() < 1e-9);

        // When cached > input, uncached saturates at 0 (no underflow).
        let weird = TokenUsage {
            input_tokens: 100,
            cached_input_tokens: 500,
            output_tokens: 0,
            reported_cost_usd: None,
        };
        let cost_weird = calculate_token_cost_usd(&weird, rate);
        assert!((cost_weird - (500.0 * 0.25 / 1_000_000.0)).abs() < 1e-12);

        // When cached_input_usd_per_1m is None, falls back to input rate.
        let no_cached_rate = ModelPricingRate {
            input_usd_per_1m: 2.0,
            cached_input_usd_per_1m: None,
            output_usd_per_1m: 6.0,
        };
        // (600_000 * 2 + 400_000 * 2 + 200_000 * 6) / 1e6 = 3.2
        assert!((calculate_token_cost_usd(&usage, no_cached_rate) - 3.2).abs() < 1e-9);
    }

    #[test]
    fn resolve_usage_cost_covers_all_6_precedence_levels() {
        let mut custom = BTreeMap::new();
        custom.insert(
            "openAi:gpt-4.1-mini".to_string(),
            ModelPricingRate {
                input_usd_per_1m: 10.0,
                cached_input_usd_per_1m: None,
                output_usd_per_1m: 20.0,
            },
        );
        let mut or_cache = BTreeMap::new();
        or_cache.insert(
            "vendor/live-model".to_string(),
            ModelPricingRate {
                input_usd_per_1m: 2.0,
                cached_input_usd_per_1m: None,
                output_usd_per_1m: 4.0,
            },
        );
        let base_usage = TokenUsage {
            input_tokens: 500_000,
            cached_input_tokens: 0,
            output_tokens: 500_000,
            reported_cost_usd: None,
        };

        // 1. reported_cost_usd wins over everything
        let mut reported = base_usage.clone();
        reported.reported_cost_usd = Some(0.1234);
        assert_eq!(
            resolve_usage_cost(
                TranslationProviderKind::OpenAi,
                "gpt-4.1-mini",
                &reported,
                &custom,
                &or_cache
            ),
            (0.1234, true)
        );

        // 2. LocalLlama -> $0.00 (known)
        assert_eq!(
            resolve_usage_cost(
                TranslationProviderKind::LocalLlama,
                "gemma-3-4b",
                &base_usage,
                &custom,
                &or_cache
            ),
            (0.0, true)
        );

        // 3. custom_pricing_per_1m override
        let (c3, k3) = resolve_usage_cost(
            TranslationProviderKind::OpenAi,
            "gpt-4.1-mini",
            &base_usage,
            &custom,
            &or_cache,
        );
        assert!(k3);
        assert!((c3 - 15.0).abs() < 1e-9);

        // 4. OpenRouter live cache
        let (c4, k4) = resolve_usage_cost(
            TranslationProviderKind::OpenRouter,
            "vendor/live-model",
            &base_usage,
            &custom,
            &or_cache,
        );
        assert!(k4);
        assert!((c4 - 3.0).abs() < 1e-9);

        // 5. Built-in curated pricing table
        let (c5, k5) = resolve_usage_cost(
            TranslationProviderKind::DeepSeek,
            "deepseek-chat",
            &base_usage,
            &custom,
            &or_cache,
        );
        assert!(k5);
        assert!((c5 - 0.685).abs() < 1e-9);

        // 6. Unknown custom model -> (0.0, false)
        assert_eq!(
            resolve_usage_cost(
                TranslationProviderKind::CustomOpenAi,
                "unknown-custom-model",
                &base_usage,
                &custom,
                &or_cache
            ),
            (0.0, false)
        );
    }

    #[test]
    fn ring_buffer_archives_entries_past_2000_and_reset_clears_ledger() {
        let (dir, paths) = temp_paths("ring");
        let ledger_path = usage_ledger_path(&paths);
        let usage = TokenUsage {
            input_tokens: 1_000,
            cached_input_tokens: 0,
            output_tokens: 500,
            reported_cost_usd: Some(0.01),
        };
        let mut ledger = UsageLedgerFile::default();
        let base_ts = 1_760_000_000_000u64;
        for i in 0..MAX_LEDGER_ENTRIES {
            ledger.entries.push(UsageLedgerEntry {
                id: format!("e-{i}"),
                timestamp_epoch_ms: base_ts,
                job_id: format!("j-{i}"),
                provider: TranslationProviderKind::DeepSeek,
                model: "deepseek-chat".to_string(),
                audio_duration_ms: 60_000,
                input_tokens: 1_000,
                cached_input_tokens: 0,
                output_tokens: 500,
                estimated_cost_usd: 0.01,
                pricing_known: true,
            });
        }
        save_ledger_file(&ledger_path, &ledger).unwrap();

        // Push the 2001st entry via public API.
        record_usage_for_paths_at(
            &paths,
            "j-2000",
            TranslationProviderKind::DeepSeek,
            "deepseek-chat",
            60_000,
            &usage,
            &BTreeMap::new(),
            &BTreeMap::new(),
            base_ts,
        )
        .unwrap();

        let summary = get_usage_ledger_summary_for_paths_at(&paths, base_ts).unwrap();
        assert_eq!(summary.entry_count, MAX_LEDGER_ENTRIES);
        assert_eq!(summary.archived_entry_count, 1);
        assert_eq!(summary.all_time.job_count, (MAX_LEDGER_ENTRIES + 1) as u64);
        assert!((summary.all_time.estimated_cost_usd - 20.01).abs() < 1e-6);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&ledger_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        // Reset clears everything atomically.
        reset_usage_ledger_for_paths(&paths).unwrap();
        let after = get_usage_ledger_summary_for_paths_at(&paths, base_ts).unwrap();
        assert_eq!(after.entry_count, 0);
        assert_eq!(after.archived_entry_count, 0);
        assert_eq!(after.all_time.job_count, 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn summary_buckets_today_month_and_all_time_correctly() {
        let (dir, paths) = temp_paths("buckets");
        let empty = BTreeMap::new();
        let u = TokenUsage {
            input_tokens: 1_000_000,
            cached_input_tokens: 0,
            output_tokens: 0,
            reported_cost_usd: Some(1.0),
        };
        // 2026-06-15T12:00:00Z
        let today_ms = chrono::DateTime::parse_from_rfc3339("2026-06-15T12:00:00Z")
            .unwrap()
            .timestamp_millis() as u64;
        // 2026-06-02T12:00:00Z (same month, earlier day)
        let same_month_ms = chrono::DateTime::parse_from_rfc3339("2026-06-02T12:00:00Z")
            .unwrap()
            .timestamp_millis() as u64;
        // 2026-05-20T12:00:00Z (previous month)
        let prev_month_ms = chrono::DateTime::parse_from_rfc3339("2026-05-20T12:00:00Z")
            .unwrap()
            .timestamp_millis() as u64;

        record_usage_for_paths_at(
            &paths,
            "j1",
            TranslationProviderKind::OpenAi,
            "gpt-4.1-mini",
            600_000,
            &u,
            &empty,
            &empty,
            today_ms,
        )
        .unwrap();
        record_usage_for_paths_at(
            &paths,
            "j2",
            TranslationProviderKind::OpenAi,
            "gpt-4.1-mini",
            600_000,
            &u,
            &empty,
            &empty,
            same_month_ms,
        )
        .unwrap();
        record_usage_for_paths_at(
            &paths,
            "j3",
            TranslationProviderKind::DeepSeek,
            "deepseek-chat",
            600_000,
            &u,
            &empty,
            &empty,
            prev_month_ms,
        )
        .unwrap();

        let summary = get_usage_ledger_summary_for_paths_at(&paths, today_ms).unwrap();
        assert_eq!(summary.today.job_count, 1);
        assert_eq!(summary.month.job_count, 2);
        assert_eq!(summary.all_time.job_count, 3);
        assert!((summary.avg_cost_per_10_min_usd.unwrap() - 1.0).abs() < 1e-9);
        assert_eq!(summary.by_provider_model.len(), 2);
        assert_eq!(summary.by_provider_model[0].provider, TranslationProviderKind::OpenAi);

        let _ = fs::remove_dir_all(&dir);
    }
}
