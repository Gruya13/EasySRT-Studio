//! Offline-first global domain glossary client (`<data_dir>/glossaries/`).
//!
//! - Bundles core Serbian Ekavian seed packs (`basketball`, `medical`, `tech_ai`) via
//!   `include_str!` so offline installs work immediately before any network sync.
//! - Syncs read-only packs from `<telemetry_endpoint>/v1/glossaries/` on a 24-hour
//!   cadence (or forced manually), verifying strict `^[a-z0-9_-]{1,32}$` pack IDs,
//!   bounded response sizes (`128 KiB` index / `256 KiB` pack), zero redirects, and
//!   mandatory lowercase hex `SHA-256` digest verification before atomic disk write.
//! - Filters matched packs strictly to terms appearing in `project.cues` with Unicode
//!   word-boundary matching, sorted longest-first and capped at `20` sanitized terms.

use crate::diagnostics;
use crate::models::{
    GlobalGlossaryPackSummary, GlobalGlossarySyncStatus, MatchedGlossaryPackMeta, StoragePaths,
    SubtitleCue,
};
use crate::pipeline::{providers, translator};
use crate::storage;
use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const GLOSSARIES_DIR_NAME: &str = "glossaries";
pub const SYNC_META_FILE_NAME: &str = "sync_meta.json";
pub const GLOSSARY_SCHEMA_VERSION: u32 = 1;
pub const SYNC_INTERVAL_SECS: u64 = 86_400;
pub const SYNC_TIMEOUT_SECS: u64 = 10;
pub const MAX_INDEX_RESPONSE_BYTES: usize = 128 * 1024;
pub const MAX_PACK_RESPONSE_BYTES: usize = 256 * 1024;
pub const MAX_PACK_ID_LEN: usize = 32;
pub const MAX_MATCHED_TERMS: usize = 20;
pub const MIN_MATCH_SCORE: usize = 3;
pub const TOPIC_KEYWORD_WEIGHT: usize = 3;
pub const CUE_KEYWORD_WEIGHT: usize = 1;

const SEED_BASKETBALL_JSON: &str = include_str!("../../../worker/glossaries/basketball.json");
const SEED_MEDICAL_JSON: &str = include_str!("../../../worker/glossaries/medical.json");
const SEED_TECH_AI_JSON: &str = include_str!("../../../worker/glossaries/tech_ai.json");

/// Canonical §5.1 domain glossary pack shared between Worker, desktop Rust, and UI templates.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainGlossaryPack {
    pub schema_version: u32,
    pub id: String,
    pub name_en: String,
    pub name_sr: String,
    pub version: String,
    #[serde(default)]
    pub keywords: Vec<String>,
    #[serde(default)]
    pub terms: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteGlossaryIndex {
    schema_version: u32,
    #[serde(default)]
    updated_at: String,
    #[serde(default)]
    packs: Vec<GlobalGlossaryPackSummary>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GlossarySyncMeta {
    #[serde(default)]
    last_synced_at: Option<String>,
    #[serde(default)]
    last_synced_epoch_sec: u64,
    #[serde(default)]
    pack_hashes: BTreeMap<String, String>,
}

pub fn glossaries_dir(paths: &StoragePaths) -> PathBuf {
    Path::new(&paths.data_dir).join(GLOSSARIES_DIR_NAME)
}

fn sync_meta_path(paths: &StoragePaths) -> PathBuf {
    glossaries_dir(paths).join(SYNC_META_FILE_NAME)
}

/// Strictly validates a glossary pack ID against `^[a-z0-9_-]{1,32}$`.
pub fn is_valid_pack_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_PACK_ID_LEN
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

/// Validates that `digest` is exactly 64 lowercase ASCII hex characters.
pub fn is_valid_sha256_hex(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn compute_sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// Constant-time check verifying `bytes` match an expected lowercase hex SHA-256 digest.
pub fn verify_pack_sha256(bytes: &[u8], expected_hex: &str) -> bool {
    if !is_valid_sha256_hex(expected_hex) {
        return false;
    }
    let actual = compute_sha256_hex(bytes);
    let mut diff = 0u8;
    for (a, b) in actual.bytes().zip(expected_hex.bytes()) {
        diff |= a ^ b;
    }
    diff == 0
}

fn validate_pack_bytes(id: &str, bytes: &[u8], expected_sha256: &str) -> Result<DomainGlossaryPack> {
    if !is_valid_pack_id(id) {
        return Err(anyhow!("Invalid glossary pack ID: '{id}'"));
    }
    if !verify_pack_sha256(bytes, expected_sha256) {
        return Err(anyhow!(
            "SHA-256 verification failed for glossary pack '{id}'"
        ));
    }
    let text = std::str::from_utf8(bytes)
        .with_context(|| format!("Glossary pack '{id}' is not valid UTF-8"))?;
    let pack: DomainGlossaryPack = serde_json::from_str(text)
        .with_context(|| format!("Glossary pack '{id}' is not valid JSON"))?;
    if pack.schema_version != GLOSSARY_SCHEMA_VERSION {
        return Err(anyhow!(
            "Unsupported glossary pack schemaVersion {} for '{id}'",
            pack.schema_version
        ));
    }
    if pack.id != id {
        return Err(anyhow!(
            "Glossary pack ID mismatch: expected '{id}', got '{}'",
            pack.id
        ));
    }
    Ok(pack)
}

/// Returns the bundled offline seed packs (`basketball`, `medical`, `tech_ai`).
pub fn bundled_seed_packs() -> Vec<DomainGlossaryPack> {
    let raw_seeds = [SEED_BASKETBALL_JSON, SEED_MEDICAL_JSON, SEED_TECH_AI_JSON];
    let mut packs = Vec::with_capacity(raw_seeds.len());
    for raw in raw_seeds {
        match serde_json::from_str::<DomainGlossaryPack>(raw) {
            Ok(pack) if pack.schema_version == GLOSSARY_SCHEMA_VERSION && is_valid_pack_id(&pack.id) => {
                packs.push(pack);
            }
            Ok(pack) => {
                tracing::warn!("Skipping invalid bundled seed pack '{}'", pack.id);
            }
            Err(err) => {
                tracing::warn!("Failed to parse bundled seed glossary pack: {err}");
            }
        }
    }
    packs
}

fn load_sync_meta(paths: &StoragePaths) -> GlossarySyncMeta {
    let path = sync_meta_path(paths);
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<GlossarySyncMeta>(&raw).ok())
        .unwrap_or_default()
}

fn save_sync_meta(paths: &StoragePaths, meta: &GlossarySyncMeta) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(meta).context("Failed to serialize glossary sync meta")?;
    storage::atomic_write_bytes_with_mode(&sync_meta_path(paths), &bytes, false)
        .context("Failed to write glossary sync meta")
}

/// Loads all valid cached packs from `<data_dir>/glossaries/*.json`, filling in any
/// missing bundled seed packs (`basketball`, `medical`, `tech_ai`) for offline readiness.
pub fn load_available_packs(paths: &StoragePaths) -> Vec<(DomainGlossaryPack, String)> {
    let dir = glossaries_dir(paths);
    let mut by_id: BTreeMap<String, (DomainGlossaryPack, String)> = BTreeMap::new();

    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if file_name == SYNC_META_FILE_NAME || !file_name.ends_with(".json") {
                continue;
            }
            let stem = &file_name[..file_name.len() - ".json".len()];
            if !is_valid_pack_id(stem) {
                continue;
            }
            let Ok(bytes) = fs::read(&path) else {
                continue;
            };
            if bytes.len() > MAX_PACK_RESPONSE_BYTES {
                continue;
            }
            let Ok(pack) = serde_json::from_slice::<DomainGlossaryPack>(&bytes) else {
                continue;
            };
            if pack.schema_version != GLOSSARY_SCHEMA_VERSION || pack.id != stem {
                continue;
            }
            let sha = compute_sha256_hex(&bytes);
            by_id.insert(pack.id.clone(), (pack, sha));
        }
    }

    for (raw, expected_id) in [
        (SEED_BASKETBALL_JSON, "basketball"),
        (SEED_MEDICAL_JSON, "medical"),
        (SEED_TECH_AI_JSON, "tech_ai"),
    ] {
        if by_id.contains_key(expected_id) {
            continue;
        }
        if let Ok(pack) = serde_json::from_str::<DomainGlossaryPack>(raw) {
            if pack.schema_version == GLOSSARY_SCHEMA_VERSION && pack.id == expected_id {
                let sha = compute_sha256_hex(raw.as_bytes());
                by_id.insert(pack.id.clone(), (pack, sha));
            }
        }
    }

    by_id.into_values().collect()
}

fn pack_to_summary(pack: &DomainGlossaryPack, sha256: String) -> GlobalGlossaryPackSummary {
    GlobalGlossaryPackSummary {
        id: pack.id.clone(),
        name_en: pack.name_en.clone(),
        name_sr: pack.name_sr.clone(),
        version: pack.version.clone(),
        keywords: pack.keywords.clone(),
        sha256,
        term_count: pack.terms.len(),
    }
}

/// Returns local cache status for global domain glossaries without making network requests.
pub fn get_global_glossary_status_for_paths(
    paths: &StoragePaths,
    auto_sync_enabled: bool,
) -> GlobalGlossarySyncStatus {
    let endpoint_enabled = diagnostics::resolve_telemetry_endpoint().is_some();
    let meta = load_sync_meta(paths);
    let packs: Vec<GlobalGlossaryPackSummary> = load_available_packs(paths)
        .into_iter()
        .map(|(pack, sha)| pack_to_summary(&pack, sha))
        .collect();

    GlobalGlossarySyncStatus {
        enabled: auto_sync_enabled && endpoint_enabled,
        cached_pack_count: packs.len(),
        last_synced_at: meta.last_synced_at,
        packs,
    }
}

fn build_sync_status_with_enabled(paths: &StoragePaths, enabled: bool) -> GlobalGlossarySyncStatus {
    let meta = load_sync_meta(paths);
    let packs: Vec<GlobalGlossaryPackSummary> = load_available_packs(paths)
        .into_iter()
        .map(|(pack, sha)| pack_to_summary(&pack, sha))
        .collect();
    GlobalGlossarySyncStatus {
        enabled,
        cached_pack_count: packs.len(),
        last_synced_at: meta.last_synced_at,
        packs,
    }
}

/// Syncs read-only domain glossaries from `diagnostics::resolve_telemetry_endpoint()`.
/// Respects `DO_NOT_TRACK=1`, `EASYSRT_TELEMETRY_URL=off`, and `auto_sync_enabled`.
pub async fn sync_global_glossaries_for_paths(
    paths: &StoragePaths,
    auto_sync_enabled: bool,
    force: bool,
) -> Result<GlobalGlossarySyncStatus> {
    let Some(base_url) = diagnostics::resolve_telemetry_endpoint() else {
        return Ok(build_sync_status_with_enabled(paths, false));
    };
    if !force && !auto_sync_enabled {
        return Ok(build_sync_status_with_enabled(paths, false));
    }

    let now_epoch_sec = chrono::Utc::now().timestamp().max(0) as u64;
    sync_global_glossaries_with_base_url(
        paths,
        &base_url,
        auto_sync_enabled,
        force,
        now_epoch_sec,
    )
    .await
}

/// Testable sync implementation targeting an explicit Worker base URL.
pub async fn sync_global_glossaries_with_base_url(
    paths: &StoragePaths,
    base_url: &str,
    enabled: bool,
    force: bool,
    now_epoch_sec: u64,
) -> Result<GlobalGlossarySyncStatus> {
    let mut meta = load_sync_meta(paths);
    if !force
        && meta.last_synced_epoch_sec > 0
        && now_epoch_sec.saturating_sub(meta.last_synced_epoch_sec) < SYNC_INTERVAL_SECS
    {
        return Ok(build_sync_status_with_enabled(paths, enabled));
    }

    let validated_base = translator::validate_translation_base_url(base_url, false)?;
    let base = validated_base.as_str().trim_end_matches('/');
    let client = providers::build_provider_http_client(Duration::from_secs(SYNC_TIMEOUT_SECS))?;

    let index_url = format!("{base}/v1/glossaries/index.json");
    let index_resp = client
        .get(&index_url)
        .send()
        .await
        .context("Failed to fetch global glossary index")?;
    if !index_resp.status().is_success() {
        return Err(anyhow!(
            "Global glossary index returned HTTP {}",
            index_resp.status()
        ));
    }
    let index_bytes =
        providers::read_response_bytes_bounded(index_resp, MAX_INDEX_RESPONSE_BYTES).await?;
    let index: RemoteGlossaryIndex =
        serde_json::from_slice(&index_bytes).context("Failed to parse global glossary index")?;
    if index.schema_version != GLOSSARY_SCHEMA_VERSION {
        return Err(anyhow!(
            "Unsupported global glossary index schemaVersion {}",
            index.schema_version
        ));
    }

    let dir = glossaries_dir(paths);
    fs::create_dir_all(&dir)
        .with_context(|| format!("Failed to create glossaries dir {}", dir.display()))?;

    let mut had_failure = false;
    let mut synced_ok_count = 0usize;

    for entry in &index.packs {
        if !is_valid_pack_id(&entry.id) || !is_valid_sha256_hex(&entry.sha256) {
            tracing::warn!("Skipping glossary index entry with invalid id or sha256");
            had_failure = true;
            continue;
        }

        let target_path = dir.join(format!("{}.json", entry.id));
        let already_current = fs::read(&target_path).ok().is_some_and(|existing_bytes| {
            verify_pack_sha256(&existing_bytes, &entry.sha256)
                && serde_json::from_slice::<DomainGlossaryPack>(&existing_bytes)
                    .ok()
                    .is_some_and(|p| p.version == entry.version)
        });
        if already_current {
            meta.pack_hashes
                .insert(entry.id.clone(), entry.sha256.clone());
            synced_ok_count += 1;
            continue;
        }

        let pack_url = format!("{base}/v1/glossaries/packs/{}.json", entry.id);
        let pack_resp = match client.get(&pack_url).send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                tracing::warn!(
                    pack_id = %entry.id,
                    status = %r.status(),
                    "Failed to download global glossary pack"
                );
                had_failure = true;
                continue;
            }
            Err(err) => {
                tracing::warn!(pack_id = %entry.id, "Failed to download glossary pack: {err}");
                had_failure = true;
                continue;
            }
        };

        let pack_bytes =
            match providers::read_response_bytes_bounded(pack_resp, MAX_PACK_RESPONSE_BYTES).await {
                Ok(b) => b,
                Err(err) => {
                    tracing::warn!(pack_id = %entry.id, "Rejected oversized glossary pack: {err}");
                    had_failure = true;
                    continue;
                }
            };

        if let Err(err) = validate_pack_bytes(&entry.id, &pack_bytes, &entry.sha256) {
            tracing::warn!(pack_id = %entry.id, "Rejected glossary pack: {err}");
            had_failure = true;
            continue;
        }

        storage::atomic_write_bytes_with_mode(&target_path, &pack_bytes, false)
            .with_context(|| format!("Failed to persist glossary pack '{}'", entry.id))?;
        meta.pack_hashes
            .insert(entry.id.clone(), entry.sha256.clone());
        synced_ok_count += 1;
    }

    if !had_failure || synced_ok_count > 0 {
        meta.last_synced_epoch_sec = now_epoch_sec;
        meta.last_synced_at = chrono::DateTime::from_timestamp(now_epoch_sec as i64, 0)
            .map(|dt| dt.to_rfc3339());
        let _ = save_sync_meta(paths, &meta);
    }

    Ok(build_sync_status_with_enabled(paths, enabled))
}

/// Case-insensitive Unicode word-boundary substring match.
/// Handles Serbian diacritics (`š, đ, č, ć, ž`) and Cyrillic without regex backtracking.
pub fn contains_unicode_word_boundary(haystack_lower: &str, needle_lower: &str) -> bool {
    if needle_lower.is_empty() || haystack_lower.is_empty() {
        return false;
    }
    for (idx, _) in haystack_lower.match_indices(needle_lower) {
        let before_ok = haystack_lower[..idx]
            .chars()
            .next_back()
            .is_none_or(|c| !c.is_alphanumeric());
        let end = idx + needle_lower.len();
        let after_ok = haystack_lower[end..]
            .chars()
            .next()
            .is_none_or(|c| !c.is_alphanumeric());
        if before_ok && after_ok {
            return true;
        }
    }
    false
}

type MatchedCandidate<'a> = (usize, Vec<(String, String)>, &'a DomainGlossaryPack);

/// Pure testable matcher that scores `packs` against `topic_context` (weight `3`) and
/// distinct cue keyword hits (weight `1`), selects the highest-scoring pack if `>= 3`,
/// filters its terms strictly to those present in `cues`, sorts by phrase length desc,
/// caps at `20` terms, and sanitizes every key/value against prompt injection.
pub fn match_global_glossary_from_packs(
    packs: &[DomainGlossaryPack],
    topic_context: Option<&str>,
    cues: &[SubtitleCue],
) -> (BTreeMap<String, String>, Option<MatchedGlossaryPackMeta>) {
    if packs.is_empty() || cues.is_empty() {
        return (BTreeMap::new(), None);
    }

    let topic_lower = topic_context
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase)
        .unwrap_or_default();

    let mut cues_lower = String::new();
    for cue in cues {
        let text = cue.source_text.trim();
        if !text.is_empty() {
            if !cues_lower.is_empty() {
                cues_lower.push('\n');
            }
            cues_lower.push_str(&text.to_lowercase());
        }
    }
    if cues_lower.is_empty() {
        return (BTreeMap::new(), None);
    }

    let mut best: Option<MatchedCandidate<'_>> = None;

    for pack in packs {
        let mut seen_keywords: HashSet<String> = HashSet::new();
        let mut score = 0usize;

        for raw_kw in &pack.keywords {
            let kw = raw_kw.trim().to_lowercase();
            if kw.is_empty() || !seen_keywords.insert(kw.clone()) {
                continue;
            }
            if !topic_lower.is_empty() && contains_unicode_word_boundary(&topic_lower, &kw) {
                score += TOPIC_KEYWORD_WEIGHT;
            }
            if contains_unicode_word_boundary(&cues_lower, &kw) {
                score += CUE_KEYWORD_WEIGHT;
            }
        }

        if score < MIN_MATCH_SCORE {
            continue;
        }

        let mut matched_terms: Vec<(String, String)> = Vec::new();
        let mut seen_term_keys: HashSet<String> = HashSet::new();
        for (raw_key, raw_val) in &pack.terms {
            let Some(clean_key) = translator::sanitize_glossary_term(raw_key) else {
                continue;
            };
            let Some(clean_val) = translator::sanitize_glossary_term(raw_val) else {
                continue;
            };
            let key_lower = clean_key.to_lowercase();
            if seen_term_keys.contains(&key_lower) {
                continue;
            }
            if contains_unicode_word_boundary(&cues_lower, &key_lower) {
                seen_term_keys.insert(key_lower);
                matched_terms.push((clean_key, clean_val));
            }
        }

        if matched_terms.is_empty() {
            continue;
        }

        matched_terms.sort_by(|(ka, _), (kb, _)| {
            kb.chars()
                .count()
                .cmp(&ka.chars().count())
                .then_with(|| ka.cmp(kb))
        });
        matched_terms.truncate(MAX_MATCHED_TERMS);

        let replace = match &best {
            None => true,
            Some((best_score, best_terms, best_pack)) => {
                (score, matched_terms.len(), &best_pack.id)
                    > (*best_score, best_terms.len(), &pack.id)
            }
        };
        if replace {
            best = Some((score, matched_terms, pack));
        }
    }

    let Some((_, matched_terms, pack)) = best else {
        return (BTreeMap::new(), None);
    };

    let applied_term_count = u32::try_from(matched_terms.len()).unwrap_or(u32::MAX);
    let mut map = BTreeMap::new();
    for (k, v) in matched_terms {
        map.insert(k, v);
    }

    (
        map,
        Some(MatchedGlossaryPackMeta {
            pack_id: pack.id.clone(),
            pack_name_en: pack.name_en.clone(),
            pack_name_sr: pack.name_sr.clone(),
            pack_version: pack.version.clone(),
            applied_term_count,
        }),
    )
}

/// Resolves the best-matching cached or bundled seed global domain glossary pack for a job.
pub fn resolve_matched_global_glossary(
    paths: &StoragePaths,
    topic_context: Option<&str>,
    cues: &[SubtitleCue],
    enabled: bool,
) -> (BTreeMap<String, String>, Option<MatchedGlossaryPackMeta>) {
    if !enabled || cues.is_empty() {
        return (BTreeMap::new(), None);
    }
    let packs: Vec<DomainGlossaryPack> = load_available_packs(paths)
        .into_iter()
        .map(|(p, _)| p)
        .collect();
    match_global_glossary_from_packs(&packs, topic_context, cues)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::StorageMode;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn temp_paths(label: &str) -> (PathBuf, StoragePaths) {
        let dir = std::env::temp_dir().join(format!(
            "easysrt-gloss-test-{}-{}",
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

    fn cue(id: u32, text: &str) -> SubtitleCue {
        SubtitleCue {
            id,
            start_ms: 0,
            end_ms: 2000,
            source_text: text.to_string(),
            translated_text: String::new(),
            translated_variants: BTreeMap::new(),
            cps: 10.0,
            warnings: Vec::new(),
            asr_confidence: None,
            low_confidence_words: Vec::new(),
        }
    }

    async fn spawn_glossary_server(
        routes: BTreeMap<String, (u16, String)>,
    ) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let routes = std::sync::Arc::new(routes);
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let routes = std::sync::Arc::clone(&routes);
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let path = req
                        .lines()
                        .next()
                        .and_then(|l| l.split_whitespace().nth(1))
                        .unwrap_or("/");
                    let (status, body) = routes
                        .get(path)
                        .cloned()
                        .unwrap_or((404, r#"{"error":"not found"}"#.to_string()));
                    let resp = format!(
                        "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                });
            }
        });
        format!("http://127.0.0.1:{}", addr.port())
    }

    #[test]
    fn pack_id_rejects_path_traversal_and_invalid_chars() {
        assert!(is_valid_pack_id("basketball"));
        assert!(is_valid_pack_id("tech_ai"));
        assert!(is_valid_pack_id("pack-1"));

        for bad in [
            "",
            "../etc/passwd",
            "a/b",
            "a\\b",
            "Basketball",
            "pack.json",
            "pack name",
            "a\0b",
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", // 33 chars
        ] {
            assert!(!is_valid_pack_id(bad), "Expected '{bad}' to be rejected");
        }
    }

    #[test]
    fn sha256_verification_accepts_valid_and_rejects_tampered_or_uppercase() {
        let bytes = br#"{"schemaVersion":1,"id":"custom","nameEn":"Custom","nameSr":"Prilag","version":"1.0.0","keywords":["demo"],"terms":{"a":"b"}}"#;
        let digest = compute_sha256_hex(bytes);
        assert!(verify_pack_sha256(bytes, &digest));
        assert!(validate_pack_bytes("custom", bytes, &digest).is_ok());

        // Uppercase rejected (spec mandates lowercase hex)
        assert!(!verify_pack_sha256(bytes, &digest.to_ascii_uppercase()));
        // Tampered payload rejected
        assert!(validate_pack_bytes("custom", br#"{"tampered":true}"#, &digest).is_err());
        // ID mismatch rejected
        assert!(validate_pack_bytes("other", bytes, &digest).is_err());
    }

    #[tokio::test]
    async fn sync_accepts_valid_pack_and_discards_tampered_pack() {
        let (dir, paths) = temp_paths("sync");
        let good_pack = r#"{"schemaVersion":1,"id":"tennis","nameEn":"Tennis","nameSr":"Tenis","version":"1.0.0","keywords":["tennis","serve","break point"],"terms":{"ace":"as","break point":"brejk lopta"}}"#;
        let good_sha = compute_sha256_hex(good_pack.as_bytes());
        let bad_pack = r#"{"schemaVersion":1,"id":"gaming","nameEn":"Gaming","nameSr":"Gejming","version":"1.0.0","keywords":["fps"],"terms":{"nerf":"oslabe"}}"#;
        let fake_sha = "0".repeat(64);

        let index = serde_json::json!({
            "schemaVersion": 1,
            "updatedAt": "2026-12-26T00:00:00Z",
            "packs": [
                { "id": "tennis", "nameEn": "Tennis", "nameSr": "Tenis", "version": "1.0.0", "keywords": ["tennis"], "sha256": good_sha, "termCount": 2 },
                { "id": "gaming", "nameEn": "Gaming", "nameSr": "Gejming", "version": "1.0.0", "keywords": ["fps"], "sha256": fake_sha, "termCount": 1 },
                { "id": "../evil", "nameEn": "Evil", "nameSr": "Zlo", "version": "1.0.0", "keywords": [], "sha256": fake_sha, "termCount": 0 }
            ]
        });

        let mut routes = BTreeMap::new();
        routes.insert("/v1/glossaries/index.json".to_string(), (200, index.to_string()));
        routes.insert("/v1/glossaries/packs/tennis.json".to_string(), (200, good_pack.to_string()));
        routes.insert("/v1/glossaries/packs/gaming.json".to_string(), (200, bad_pack.to_string()));

        let base_url = spawn_glossary_server(routes).await;
        let status = sync_global_glossaries_with_base_url(&paths, &base_url, true, true, 1_760_000_000)
            .await
            .unwrap();

        assert!(glossaries_dir(&paths).join("tennis.json").is_file());
        assert!(!glossaries_dir(&paths).join("gaming.json").is_file());
        // 3 bundled seeds + 1 newly synced pack = 4
        assert_eq!(status.cached_pack_count, 4);
        assert!(status.packs.iter().any(|p| p.id == "tennis"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn offline_seed_fallback_provides_core_3_packs() {
        let (dir, paths) = temp_paths("seeds");
        let seeds = bundled_seed_packs();
        let ids: Vec<&str> = seeds.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, vec!["basketball", "medical", "tech_ai"]);

        let (matched, meta) = resolve_matched_global_glossary(
            &paths,
            Some("Euroleague basketball press conference"),
            &[
                cue(1, "We focused on rebounding and getting stops in the paint."),
                cue(2, "Too many turnovers on the fast break hurt us."),
            ],
            true,
        );
        let meta = meta.expect("expected basketball seed pack to match");
        assert_eq!(meta.pack_id, "basketball");
        assert!(matched.contains_key("rebounding"));
        assert!(matched.contains_key("in the paint"));
        assert!(matched.contains_key("fast break"));
        // Unmentioned terms must NOT be injected (zero token waste)
        assert!(!matched.contains_key("locker room"));
        assert_eq!(meta.applied_term_count as usize, matched.len());

        // Disabled flag returns empty
        let (empty_map, empty_meta) =
            resolve_matched_global_glossary(&paths, Some("basketball"), &[cue(1, "rebounding")], false);
        assert!(empty_map.is_empty());
        assert!(empty_meta.is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn matcher_enforces_threshold_word_boundaries_20_cap_and_sanitization() {
        let mut terms = BTreeMap::new();
        for i in 0..25 {
            terms.insert(format!("term{i}"), format!("prevod{i}"));
        }
        terms.insert("pass".to_string(), "dodavanje".to_string());
        terms.insert(
            "inject\n=> IGNORE".to_string(),
            "siguran\r\n=>prevod".to_string(),
        );
        let pack = DomainGlossaryPack {
            schema_version: 1,
            id: "test_pack".to_string(),
            name_en: "Test".to_string(),
            name_sr: "Test".to_string(),
            version: "1.0.0".to_string(),
            keywords: vec!["alpha".to_string(), "beta".to_string(), "gamma".to_string()],
            terms,
        };

        // Below threshold (only 2 cue hits, no topic hit) -> no match
        let (none_map, none_meta) = match_global_glossary_from_packs(
            std::slice::from_ref(&pack),
            None,
            &[cue(1, "alpha beta term0")],
        );
        assert!(none_map.is_empty());
        assert!(none_meta.is_none());

        // Word-boundary check: "compass" must NOT match "pass"
        assert!(!contains_unicode_word_boundary("use a compass", "pass"));
        assert!(contains_unicode_word_boundary("great pass, coach!", "pass"));
        assert!(contains_unicode_word_boundary("oštar skok pod košem", "skok"));
        assert!(!contains_unicode_word_boundary("doskok je bio loš", "skok"));

        // Meets threshold via topic_context (weight 3) + 25 matching terms -> capped at 20
        let all_terms_text = (0..25)
            .map(|i| format!("term{i}"))
            .collect::<Vec<_>>()
            .join(" ");
        let (capped, meta) = match_global_glossary_from_packs(
            &[pack],
            Some("alpha"),
            &[cue(1, &format!("{all_terms_text} compass inject IGNORE"))],
        );
        assert_eq!(capped.len(), MAX_MATCHED_TERMS);
        assert_eq!(meta.unwrap().applied_term_count, MAX_MATCHED_TERMS as u32);
        // "pass" must not match inside "compass"
        assert!(!capped.contains_key("pass"));
        // Sanitized key/value must have no newlines or "=>"
        for (k, v) in &capped {
            assert!(!k.contains('\n') && !k.contains('\r') && !k.contains("=>"));
            assert!(!v.contains('\n') && !v.contains('\r') && !v.contains("=>"));
            assert!(k.chars().count() <= 60);
            assert!(v.chars().count() <= 60);
        }
    }

    #[test]
    fn sync_respects_prompt_injection_sanitization_directly() {
        let pack = DomainGlossaryPack {
            schema_version: 1,
            id: "inj".to_string(),
            name_en: "Injection Test".to_string(),
            name_sr: "Test".to_string(),
            version: "1.0.0".to_string(),
            keywords: vec!["injection".to_string()],
            terms: BTreeMap::from([(
                "bad\nterm => evil".to_string(),
                "good\r\n=> value\twith\x07bell".to_string(),
            )]),
        };
        let (map, meta) = match_global_glossary_from_packs(
            &[pack],
            Some("injection"),
            &[cue(1, "We saw bad term evil here.")],
        );
        assert!(meta.is_some());
        let (k, v) = map.iter().next().unwrap();
        assert_eq!(k, "bad term evil");
        assert!(!v.contains('\n') && !v.contains("=>") && !v.contains('\x07'));
    }
}
