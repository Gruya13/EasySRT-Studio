//! Subtitle formatters and file exporter (`.srt`, `.vtt`, `.txt`, optional UTF-8 BOM,
//! and dual source + translated `.srt` output).

use crate::models::{
    effective_timeline_clips, ExportFormat, ExportOptions, ExportResult, MultiClipExportMode,
    SubtitleCue, SubtitleProject, TimelineAudioClip,
};
use anyhow::{anyhow, Context, Result};
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};

/// Formats milliseconds as an SRT timestamp (`HH:MM:SS,mmm`).
pub fn format_srt_timestamp(ms: u64) -> String {
    let hours = ms / 3_600_000;
    let minutes = (ms % 3_600_000) / 60_000;
    let seconds = (ms % 60_000) / 1_000;
    let millis = ms % 1_000;
    format!("{hours:02}:{minutes:02}:{seconds:02},{millis:03}")
}

/// Formats milliseconds as a WebVTT timestamp (`HH:MM:SS.mmm`).
pub fn format_vtt_timestamp(ms: u64) -> String {
    let hours = ms / 3_600_000;
    let minutes = (ms % 3_600_000) / 60_000;
    let seconds = (ms % 60_000) / 1_000;
    let millis = ms % 1_000;
    format!("{hours:02}:{minutes:02}:{seconds:02}.{millis:03}")
}

fn select_cue_text(cue: &SubtitleCue, use_source: bool) -> &str {
    if use_source || cue.translated_text.trim().is_empty() {
        cue.source_text.trim()
    } else {
        cue.translated_text.trim()
    }
}

/// Generates an `.srt` document string.
pub fn format_srt(cues: &[SubtitleCue], use_source: bool, utf8_bom: bool) -> String {
    let mut out = String::new();
    if utf8_bom {
        out.push('\u{FEFF}');
    }

    for (idx, cue) in cues.iter().enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        let seq = idx + 1;
        let start = format_srt_timestamp(cue.start_ms);
        let end = format_srt_timestamp(cue.end_ms.max(cue.start_ms));
        let text = select_cue_text(cue, use_source);
        out.push_str(&format!("{seq}\n{start} --> {end}\n{text}\n"));
    }

    out
}

/// Generates a `.vtt` (WebVTT) document string.
pub fn format_vtt(cues: &[SubtitleCue], use_source: bool, utf8_bom: bool) -> String {
    let mut out = String::new();
    if utf8_bom {
        out.push('\u{FEFF}');
    }
    out.push_str("WEBVTT\n\n");

    for (idx, cue) in cues.iter().enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        let seq = idx + 1;
        let start = format_vtt_timestamp(cue.start_ms);
        let end = format_vtt_timestamp(cue.end_ms.max(cue.start_ms));
        let text = select_cue_text(cue, use_source);
        out.push_str(&format!("{seq}\n{start} --> {end}\n{text}\n"));
    }

    out
}

/// Generates a clean plain-text `.txt` transcript without timestamps.
pub fn format_txt(cues: &[SubtitleCue], use_source: bool, utf8_bom: bool) -> String {
    let mut out = String::new();
    if utf8_bom {
        out.push('\u{FEFF}');
    }

    for (idx, cue) in cues.iter().enumerate() {
        let raw = select_cue_text(cue, use_source);
        let single_line = raw.split_whitespace().collect::<Vec<_>>().join(" ");
        if single_line.is_empty() {
            continue;
        }
        if idx > 0 && !out.ends_with('\n') && out != "\u{FEFF}" {
            out.push('\n');
        }
        out.push_str(&single_line);
        out.push('\n');
    }

    out
}

fn is_windows_reserved_device_name(token: &str) -> bool {
    let upper = token.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// Sanitizes an untrusted filename stem while preserving safe single internal dots
/// (e.g. `16.9.mp3` -> `16.9`, `S01.E02.mp4` -> `S01.E02`), while stripping path
/// separators, NUL/control characters, consecutive dots (`..`), leading/trailing dots,
/// and Windows reserved device names (including `CON.1` / `NUL.ext`).
pub fn sanitize_output_stem(raw: &str, fallback: &str) -> String {
    sanitize_filename_stem(raw, fallback)
}

/// Alias for [`sanitize_output_stem`].
pub fn sanitize_filename_stem(raw: &str, fallback: &str) -> String {
    let mut cleaned = String::with_capacity(raw.len().min(128));
    let mut prev_underscore = false;
    let mut prev_dot = false;

    for ch in raw.chars() {
        if ch == '\0' || ch.is_control() || matches!(ch, '/' | '\\') {
            continue;
        }
        if ch == '.' {
            if !cleaned.is_empty() && !prev_dot {
                cleaned.push('.');
                prev_dot = true;
                prev_underscore = false;
            }
        } else if ch.is_alphanumeric() || ch == '_' || ch == '-' {
            cleaned.push(ch);
            prev_underscore = ch == '_';
            prev_dot = false;
        } else if ch.is_whitespace() && !prev_underscore && !cleaned.is_empty() {
            cleaned.push('_');
            prev_underscore = true;
            prev_dot = false;
        }
        if cleaned.chars().count() >= 120 {
            break;
        }
    }

    let trimmed = cleaned.trim_matches(|c| matches!(c, '.' | '_' | '-'));
    let first_segment = trimmed.split('.').next().unwrap_or("");
    if trimmed.is_empty()
        || trimmed.contains("..")
        || is_windows_reserved_device_name(trimmed)
        || is_windows_reserved_device_name(first_segment)
    {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Sanitizes an untrusted filename token (`target_language`, `source_language`,
/// `detected_language`) by allowing only safe alphanumeric characters, `_`, and `-`,
/// stripping `..`, `/`, `\`, NUL, and control characters, and falling back to `fallback`.
pub fn sanitize_filename_token(raw: &str, fallback: &str) -> String {
    let mut cleaned = String::with_capacity(raw.len().min(128));
    let mut prev_underscore = false;

    for ch in raw.chars() {
        if ch == '\0' || ch.is_control() || matches!(ch, '/' | '\\' | '.') {
            continue;
        }
        if ch.is_alphanumeric() || ch == '_' || ch == '-' {
            cleaned.push(ch);
            prev_underscore = ch == '_';
        } else if ch.is_whitespace() && !prev_underscore && !cleaned.is_empty() {
            cleaned.push('_');
            prev_underscore = true;
        }
        if cleaned.chars().count() >= 120 {
            break;
        }
    }

    let trimmed = cleaned.trim_matches(|c| c == '_' || c == '-');
    if trimmed.is_empty() || is_windows_reserved_device_name(trimmed) {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

fn safe_output_path(output_dir: &Path, file_name: &str) -> Result<PathBuf> {
    let rel = Path::new(file_name);
    let mut comps = rel.components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => {}
        _ => {
            return Err(anyhow!(
                "Refusing unsafe export filename '{}'",
                file_name
            ));
        }
    }

    let out_path = output_dir.join(rel);
    if out_path.parent() != Some(output_dir) {
        return Err(anyhow!(
            "Export path '{}' escapes target directory '{}'",
            out_path.display(),
            output_dir.display()
        ));
    }
    Ok(out_path)
}

fn resolve_export_dir(project: &SubtitleProject, options: &ExportOptions) -> Result<PathBuf> {
    if !options.save_beside_audio {
        if let Some(dir) = options.output_dir.as_deref() {
            let trimmed = dir.trim();
            if !trimmed.is_empty() {
                return Ok(PathBuf::from(trimmed));
            }
        }
    }

    if let Some(parent) = Path::new(&project.audio_path).parent() {
        if !parent.as_os_str().is_empty() {
            return Ok(parent.to_path_buf());
        }
    }

    if let Some(dir) = options.output_dir.as_deref() {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }

    std::env::current_dir().context("Failed to determine export output directory")
}

fn resolve_stem(project: &SubtitleProject) -> String {
    let raw_stem = Path::new(&project.audio_file_name)
        .file_stem()
        .or_else(|| Path::new(&project.audio_path).file_stem())
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("subtitles");
    sanitize_output_stem(raw_stem, "subtitles")
}

fn resolve_clip_stem(clip: &TimelineAudioClip) -> String {
    let raw_stem = Path::new(&clip.audio_file_name)
        .file_stem()
        .or_else(|| Path::new(&clip.audio_path).file_stem())
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("subtitles");
    sanitize_output_stem(raw_stem, "subtitles")
}

fn resolve_clip_export_dir(
    clip: &TimelineAudioClip,
    options: &ExportOptions,
    fallback_dir: &Path,
) -> PathBuf {
    if !options.save_beside_audio {
        return fallback_dir.to_path_buf();
    }
    if let Some(parent) = Path::new(&clip.audio_path).parent() {
        if !parent.as_os_str().is_empty() {
            return parent.to_path_buf();
        }
    }
    fallback_dir.to_path_buf()
}

fn partition_cues_for_clips(
    cues: &[SubtitleCue],
    clips: &[TimelineAudioClip],
) -> Vec<Vec<SubtitleCue>> {
    let mut buckets: Vec<Vec<SubtitleCue>> = vec![Vec::new(); clips.len()];
    if clips.is_empty() {
        return buckets;
    }

    for cue in cues {
        let mut best_idx: Option<usize> = None;
        let mut best_overlap = 0u64;

        for (idx, clip) in clips.iter().enumerate() {
            let clip_start = clip.timeline_start_ms;
            let clip_end = clip_start.saturating_add(clip.duration_ms);
            let ov_start = cue.start_ms.max(clip_start);
            let ov_end = cue.end_ms.min(clip_end);
            let overlap = ov_end.saturating_sub(ov_start);
            if overlap > best_overlap {
                best_overlap = overlap;
                best_idx = Some(idx);
            }
        }

        let target_idx = match best_idx {
            Some(idx) => idx,
            None => {
                // Zero-duration cue or cue strictly inside a gap: match containing clip or nearest clip
                clips
                    .iter()
                    .position(|c| {
                        let start = c.timeline_start_ms;
                        let end = start.saturating_add(c.duration_ms);
                        cue.start_ms >= start && cue.start_ms < end
                    })
                    .unwrap_or_else(|| {
                        clips
                            .iter()
                            .enumerate()
                            .min_by_key(|(_, c)| {
                                let start = c.timeline_start_ms;
                                let end = start.saturating_add(c.duration_ms);
                                if cue.start_ms < start {
                                    start - cue.start_ms
                                } else {
                                    cue.start_ms.saturating_sub(end)
                                }
                            })
                            .map(|(i, _)| i)
                            .unwrap_or(0)
                    })
            }
        };

        let clip = &clips[target_idx];
        let clip_start = clip.timeline_start_ms;
        let clip_end = clip_start.saturating_add(clip.duration_ms);
        let rel_start = cue.start_ms.max(clip_start).saturating_sub(clip_start);
        let rel_end = if clip.duration_ms > 0 {
            cue.end_ms
                .min(clip_end)
                .saturating_sub(clip_start)
                .max(rel_start)
        } else {
            rel_start
        };

        let mut shifted = cue.clone();
        shifted.id = (buckets[target_idx].len() + 1) as u32;
        shifted.start_ms = rel_start;
        shifted.end_ms = rel_end;
        buckets[target_idx].push(shifted);
    }

    buckets
}

#[allow(clippy::too_many_arguments)]
fn write_cues_bundle_for_stem(
    out_dir: &Path,
    stem: &str,
    cues: &[SubtitleCue],
    src_lang: &str,
    target_lang: &str,
    formats: &[ExportFormat],
    include_source_srt: bool,
    utf8_bom: bool,
    written_files: &mut Vec<String>,
) -> Result<()> {
    for fmt in formats {
        let (ext, content) = match fmt {
            ExportFormat::Srt => ("srt", format_srt(cues, false, utf8_bom)),
            ExportFormat::Vtt => ("vtt", format_vtt(cues, false, utf8_bom)),
            ExportFormat::Txt => ("txt", format_txt(cues, false, utf8_bom)),
        };

        let file_name = format!("{stem}.{target_lang}.{ext}");
        let file_path = safe_output_path(out_dir, &file_name)?;
        fs::write(&file_path, content.as_bytes()).with_context(|| {
            format!(
                "Failed to write exported subtitle file: {}",
                file_path.to_string_lossy()
            )
        })?;
        written_files.push(file_path.to_string_lossy().to_string());
    }

    if include_source_srt {
        let src_tag = if src_lang == target_lang {
            format!("{src_lang}.source")
        } else {
            src_lang.to_string()
        };
        let src_file_name = format!("{stem}.{src_tag}.srt");
        let src_file_path = safe_output_path(out_dir, &src_file_name)?;
        let src_content = format_srt(cues, true, utf8_bom);
        fs::write(&src_file_path, src_content.as_bytes()).with_context(|| {
            format!(
                "Failed to write source SRT file: {}",
                src_file_path.to_string_lossy()
            )
        })?;
        written_files.push(src_file_path.to_string_lossy().to_string());
    }

    Ok(())
}

/// Exports `project` subtitles according to `options` and returns the written file paths.
pub fn export_project_files(
    project: &SubtitleProject,
    options: &ExportOptions,
) -> Result<ExportResult> {
    let out_dir = resolve_export_dir(project, options)?;

    let has_translation = project
        .cues
        .iter()
        .any(|c| !c.translated_text.trim().is_empty());

    let raw_src_lang = project
        .detected_language
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"))
        .unwrap_or_else(|| {
            let s = project.options.source_language.trim();
            if !s.is_empty() && !s.eq_ignore_ascii_case("auto") {
                s
            } else {
                "src"
            }
        });
    let src_lang = sanitize_filename_token(raw_src_lang, "lang");

    let target_lang = if has_translation {
        let t = project.options.target_language.trim();
        if !t.is_empty() {
            sanitize_filename_token(t, "lang")
        } else {
            "sr".to_string()
        }
    } else {
        src_lang.clone()
    };

    let formats = if options.formats.is_empty() {
        vec![ExportFormat::Srt]
    } else {
        options.formats.clone()
    };

    let mut written_files = Vec::new();
    let clips = effective_timeline_clips(project);

    if options.multi_clip_mode == MultiClipExportMode::SplitPerClip && clips.len() > 1 {
        let buckets = partition_cues_for_clips(&project.cues, &clips);
        let mut used_targets: HashSet<(PathBuf, String)> = HashSet::new();

        for (idx, (clip, clip_cues)) in clips.iter().zip(buckets.iter()).enumerate() {
            let clip_out_dir = resolve_clip_export_dir(clip, options, &out_dir);
            fs::create_dir_all(&clip_out_dir).with_context(|| {
                format!(
                    "Failed to create clip export directory: {}",
                    clip_out_dir.to_string_lossy()
                )
            })?;

            let base_stem = resolve_clip_stem(clip);
            let mut stem = base_stem.clone();
            if !used_targets.insert((clip_out_dir.clone(), stem.clone())) {
                let mut part = idx + 1;
                loop {
                    let candidate = format!("{base_stem}_part{part}");
                    if used_targets.insert((clip_out_dir.clone(), candidate.clone())) {
                        stem = candidate;
                        break;
                    }
                    part += 1;
                }
            }

            write_cues_bundle_for_stem(
                &clip_out_dir,
                &stem,
                clip_cues,
                &src_lang,
                &target_lang,
                &formats,
                options.include_source_srt,
                options.utf8_bom,
                &mut written_files,
            )?;
        }

        return Ok(ExportResult { written_files });
    }

    fs::create_dir_all(&out_dir).with_context(|| {
        format!(
            "Failed to create export directory: {}",
            out_dir.to_string_lossy()
        )
    })?;

    let stem = resolve_stem(project);
    write_cues_bundle_for_stem(
        &out_dir,
        &stem,
        &project.cues,
        &src_lang,
        &target_lang,
        &formats,
        options.include_source_srt,
        options.utf8_bom,
        &mut written_files,
    )?;

    Ok(ExportResult { written_files })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{JobOptions, JobPhase};

    fn sample_cues() -> Vec<SubtitleCue> {
        vec![
            SubtitleCue {
                id: 1,
                start_ms: 500,
                end_ms: 2750,
                source_text: "Hello everyone!".to_string(),
                translated_text: "Здраво свима!\nЧеститамо Ђорђу.".to_string(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 12.0,
                warnings: vec![],
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            },
            SubtitleCue {
                id: 2,
                start_ms: 3000,
                end_ms: 5125,
                source_text: "Testing Serbian characters.".to_string(),
                translated_text: "Тест слова: čćžšđ ČĆŽŠĐ ЉЊЏ.".to_string(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 13.0,
                warnings: vec![],
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            },
        ]
    }

    #[test]
    fn formats_srt_with_and_without_bom_preserving_diacritics() {
        let cues = sample_cues();
        let srt = format_srt(&cues, false, false);
        assert!(!srt.starts_with('\u{FEFF}'));
        assert!(srt.contains("1\n00:00:00,500 --> 00:00:02,750\nЗдраво свима!\nЧеститамо Ђорђу.\n"));
        assert!(srt.contains("2\n00:00:03,000 --> 00:00:05,125\nТест слова: čćžšđ ČĆŽŠĐ ЉЊЏ.\n"));

        let srt_bom = format_srt(&cues, false, true);
        assert!(srt_bom.starts_with('\u{FEFF}'));
        assert_eq!(&srt_bom['\u{FEFF}'.len_utf8()..], srt);
    }

    #[test]
    fn formats_vtt_and_txt() {
        let cues = sample_cues();
        let vtt = format_vtt(&cues, false, false);
        assert!(vtt.starts_with("WEBVTT\n\n"));
        assert!(vtt.contains("00:00:00.500 --> 00:00:02.750"));

        let txt = format_txt(&cues, false, false);
        assert_eq!(
            txt,
            "Здраво свима! Честитамо Ђорђу.\nТест слова: čćžšđ ČĆŽŠĐ ЉЊЏ.\n"
        );
    }

    #[test]
    fn sanitize_filename_token_strips_traversal_and_falls_back_cleanly() {
        assert_eq!(sanitize_filename_token("epizoda_01", "subtitles"), "epizoda_01");
        assert_eq!(sanitize_filename_token("zh-CN", "lang"), "zh-CN");
        assert_eq!(sanitize_filename_token("../../escape", "lang"), "escape");
        assert_eq!(sanitize_filename_token("..\\..\\pwn", "lang"), "pwn");
        assert_eq!(sanitize_filename_token("../../../", "lang"), "lang");
        assert_eq!(sanitize_filename_token("...\0\n\r/\\", "subtitles"), "subtitles");
        assert_eq!(sanitize_filename_token("CON", "subtitles"), "subtitles");
    }

    #[test]
    fn exports_files_including_source_srt() {
        let temp_dir = std::env::temp_dir().join(format!(
            "easysrt_export_test_{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&temp_dir).unwrap();

        let project = SubtitleProject {
            job_id: "job-1".to_string(),
            audio_path: temp_dir.join("epizoda01.mp3").to_string_lossy().to_string(),
            audio_file_name: "epizoda01.mp3".to_string(),
            duration_ms: 6000,
            detected_language: Some("en".to_string()),
            options: JobOptions::default(),
            words: vec![],
            cues: sample_cues(),
            phase: JobPhase::Completed,
            completed_translation_batches: 1,
            topic_context: None,
            completed_translation_style: None,
            timeline_clips: Vec::new(),
            error_message: None,
            updated_at: "2026-11-22T18:00:00Z".to_string(),
            last_usage: None,
            matched_global_glossary_pack: None,
        };

        let opts = ExportOptions {
            output_dir: None,
            save_beside_audio: true,
            include_source_srt: true,
            formats: vec![ExportFormat::Srt, ExportFormat::Vtt, ExportFormat::Txt],
            utf8_bom: true,
            multi_clip_mode: MultiClipExportMode::Unified,
        };

        let res = export_project_files(&project, &opts).unwrap();
        assert_eq!(res.written_files.len(), 4);

        let sr_srt = fs::read_to_string(temp_dir.join("epizoda01.sr.srt")).unwrap();
        assert!(sr_srt.starts_with('\u{FEFF}'));
        assert!(sr_srt.contains("čćžšđ ČĆŽŠĐ"));

        let en_srt = fs::read_to_string(temp_dir.join("epizoda01.en.srt")).unwrap();
        assert!(en_srt.contains("Hello everyone!"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn traversal_in_language_or_stem_cannot_escape_output_dir() {
        let outer_dir = std::env::temp_dir().join(format!(
            "easysrt_export_escape_{}",
            uuid::Uuid::new_v4()
        ));
        let output_dir = outer_dir.join("nested").join("exports");
        fs::create_dir_all(&output_dir).unwrap();

        let options = JobOptions {
            target_language: "../../escape".to_string(),
            source_language: "../../../src_escape".to_string(),
            ..JobOptions::default()
        };

        let project = SubtitleProject {
            job_id: "job-escape".to_string(),
            audio_path: output_dir.join("clip.mp3").to_string_lossy().to_string(),
            audio_file_name: "../../evil_stem\0.mp3".to_string(),
            duration_ms: 6000,
            detected_language: Some("../../det_escape".to_string()),
            options,
            words: vec![],
            cues: sample_cues(),
            phase: JobPhase::Completed,
            completed_translation_batches: 1,
            topic_context: None,
            completed_translation_style: None,
            timeline_clips: Vec::new(),
            error_message: None,
            updated_at: "2026-11-22T18:00:00Z".to_string(),
            last_usage: None,
            matched_global_glossary_pack: None,
        };

        let export_opts = ExportOptions {
            output_dir: Some(output_dir.to_string_lossy().to_string()),
            save_beside_audio: false,
            include_source_srt: true,
            formats: vec![ExportFormat::Srt],
            utf8_bom: false,
            multi_clip_mode: MultiClipExportMode::Unified,
        };

        let res = export_project_files(&project, &export_opts).unwrap();
        assert_eq!(res.written_files.len(), 2);

        for written in &res.written_files {
            let p = Path::new(written);
            assert_eq!(
                p.parent(),
                Some(output_dir.as_path()),
                "Exported file {} escaped output_dir {}",
                p.display(),
                output_dir.display()
            );
            assert!(p.is_file());
        }

        // Verify nothing leaked into outer_dir or outer_dir/nested
        assert!(!outer_dir.join("escape.srt").exists());
        assert!(!outer_dir.join("nested").join("escape.srt").exists());

        let _ = fs::remove_dir_all(&outer_dir);
    }

    #[test]
    fn preserves_safe_single_dots_in_stem_while_blocking_traversal_and_reserved_names() {
        assert_eq!(sanitize_filename_stem("16.9", "subtitles"), "16.9");
        assert_eq!(
            sanitize_filename_stem("S01.E02.Final", "subtitles"),
            "S01.E02.Final"
        );
        assert_eq!(sanitize_filename_stem("..a..b..", "subtitles"), "a.b");
        assert_eq!(sanitize_filename_stem(".hidden", "subtitles"), "hidden");
        assert_eq!(sanitize_filename_stem("...", "subtitles"), "subtitles");
        assert_eq!(sanitize_filename_stem("CON.1", "subtitles"), "subtitles");
        assert_eq!(sanitize_filename_stem("NUL.mp3", "subtitles"), "subtitles");
        assert_eq!(
            sanitize_filename_stem("../../evil_stem\0", "subtitles"),
            "evil_stem"
        );

        let temp_dir = std::env::temp_dir().join(format!(
            "easysrt_export_dots_{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&temp_dir).unwrap();

        let project = SubtitleProject {
            job_id: "job-dots".to_string(),
            audio_path: temp_dir.join("16.9.mp3").to_string_lossy().to_string(),
            audio_file_name: "16.9.mp3".to_string(),
            duration_ms: 6000,
            detected_language: Some("en".to_string()),
            options: JobOptions::default(),
            words: vec![],
            cues: sample_cues(),
            phase: JobPhase::Completed,
            completed_translation_batches: 1,
            topic_context: None,
            completed_translation_style: None,
            timeline_clips: Vec::new(),
            error_message: None,
            updated_at: "2026-11-25T11:00:00Z".to_string(),
            last_usage: None,
            matched_global_glossary_pack: None,
        };

        let opts = ExportOptions {
            output_dir: None,
            save_beside_audio: true,
            include_source_srt: true,
            formats: vec![ExportFormat::Srt],
            utf8_bom: false,
            multi_clip_mode: MultiClipExportMode::Unified,
        };

        let res = export_project_files(&project, &opts).unwrap();
        assert_eq!(res.written_files.len(), 2);
        assert!(temp_dir.join("16.9.sr.srt").is_file());
        assert!(temp_dir.join("16.9.en.srt").is_file());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn multiclip_split_per_clip_partitions_shifts_renumbers_and_blocks_traversal() {
        let base_dir = std::env::temp_dir().join(format!(
            "easysrt_split_export_{}",
            uuid::Uuid::new_v4()
        ));
        let dir_a = base_dir.join("part_a");
        let dir_b = base_dir.join("part_b");
        let custom_out = base_dir.join("exports");
        fs::create_dir_all(&dir_a).unwrap();
        fs::create_dir_all(&dir_b).unwrap();

        let clips = vec![
            TimelineAudioClip {
                clip_id: "c1".to_string(),
                audio_path: dir_a.join("part.01.mp3").to_string_lossy().into_owned(),
                audio_file_name: "part.01.mp3".to_string(),
                timeline_start_ms: 0,
                duration_ms: 10_000,
                gap_before_ms: 0,
            },
            TimelineAudioClip {
                clip_id: "c2".to_string(),
                audio_path: dir_b.join("part_02.mp3").to_string_lossy().into_owned(),
                audio_file_name: "../../evil_part.02.mp3".to_string(),
                timeline_start_ms: 10_500,
                duration_ms: 8_000,
                gap_before_ms: 500,
            },
        ];

        let cues = vec![
            SubtitleCue {
                id: 1,
                start_ms: 500,
                end_ms: 3_000,
                source_text: "First clip cue one.".to_string(),
                translated_text: "Prvi klip titl jedan.".to_string(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 10.0,
                warnings: vec![],
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            },
            SubtitleCue {
                id: 2,
                start_ms: 7_500,
                end_ms: 9_800,
                source_text: "First clip cue two.".to_string(),
                translated_text: "Prvi klip titl dva.".to_string(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 10.0,
                warnings: vec![],
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            },
            // Boundary-straddling cue with majority in clip 2 (10_500..12_200 = 1700ms vs 0ms in clip 1)
            SubtitleCue {
                id: 3,
                start_ms: 10_500,
                end_ms: 12_200,
                source_text: "Second clip cue one.".to_string(),
                translated_text: "Drugi klip titl jedan.".to_string(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 10.0,
                warnings: vec![],
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            },
            SubtitleCue {
                id: 4,
                start_ms: 14_000,
                end_ms: 18_500,
                source_text: "Second clip cue two.".to_string(),
                translated_text: "Drugi klip titl dva.".to_string(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 10.0,
                warnings: vec![],
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            },
        ];

        let project = SubtitleProject {
            job_id: "job-split".to_string(),
            audio_path: clips[0].audio_path.clone(),
            audio_file_name: "part.01.mp3".to_string(),
            duration_ms: 18_500,
            detected_language: Some("en".to_string()),
            options: JobOptions::default(),
            words: vec![],
            cues,
            phase: JobPhase::Completed,
            completed_translation_batches: 1,
            topic_context: None,
            completed_translation_style: None,
            timeline_clips: clips,
            error_message: None,
            updated_at: "2026-11-28T12:00:00Z".to_string(),
            last_usage: None,
            matched_global_glossary_pack: None,
        };

        // 1. Unified mode exports a single continuous SRT
        let unified_opts = ExportOptions {
            output_dir: Some(custom_out.to_string_lossy().into_owned()),
            save_beside_audio: false,
            include_source_srt: false,
            formats: vec![ExportFormat::Srt],
            utf8_bom: false,
            multi_clip_mode: MultiClipExportMode::Unified,
        };
        let unified_res = export_project_files(&project, &unified_opts).unwrap();
        assert_eq!(unified_res.written_files.len(), 1);
        let unified_srt = fs::read_to_string(&unified_res.written_files[0]).unwrap();
        assert!(unified_srt.contains("4\n00:00:14,000 --> 00:00:18,500\nDrugi klip titl dva."));

        // 2. SplitPerClip mode writes next to each clip's audio when save_beside_audio = true
        let split_beside_opts = ExportOptions {
            output_dir: None,
            save_beside_audio: true,
            include_source_srt: true,
            formats: vec![ExportFormat::Srt],
            utf8_bom: false,
            multi_clip_mode: MultiClipExportMode::SplitPerClip,
        };
        let split_res = export_project_files(&project, &split_beside_opts).unwrap();
        assert_eq!(split_res.written_files.len(), 4);

        let clip1_sr = fs::read_to_string(dir_a.join("part.01.sr.srt")).unwrap();
        assert!(clip1_sr.contains("1\n00:00:00,500 --> 00:00:03,000\nPrvi klip titl jedan."));
        assert!(clip1_sr.contains("2\n00:00:07,500 --> 00:00:09,800\nPrvi klip titl dva."));
        assert!(!clip1_sr.contains("Drugi klip"));

        // Clip 2 had `../../evil_part.02.mp3`, sanitized safely inside dir_b as `evil_part.02.sr.srt`
        let clip2_sr_path = dir_b.join("evil_part.02.sr.srt");
        assert!(clip2_sr_path.is_file());
        let clip2_sr = fs::read_to_string(&clip2_sr_path).unwrap();
        assert!(clip2_sr.contains("1\n00:00:00,000 --> 00:00:01,700\nDrugi klip titl jedan."));
        assert!(clip2_sr.contains("2\n00:00:03,500 --> 00:00:08,000\nDrugi klip titl dva."));
        assert!(!clip2_sr.contains("Prvi klip"));

        let clip2_en = fs::read_to_string(dir_b.join("evil_part.02.en.srt")).unwrap();
        assert!(clip2_en.contains("1\n00:00:00,000 --> 00:00:01,700\nSecond clip cue one."));

        // 3. SplitPerClip with save_beside_audio = false writes all files inside custom_out without escaping
        let split_dir_opts = ExportOptions {
            output_dir: Some(custom_out.to_string_lossy().into_owned()),
            save_beside_audio: false,
            include_source_srt: false,
            formats: vec![ExportFormat::Srt],
            utf8_bom: false,
            multi_clip_mode: MultiClipExportMode::SplitPerClip,
        };
        let split_dir_res = export_project_files(&project, &split_dir_opts).unwrap();
        assert_eq!(split_dir_res.written_files.len(), 2);
        for written in &split_dir_res.written_files {
            assert_eq!(Path::new(written).parent(), Some(custom_out.as_path()));
        }

        let _ = fs::remove_dir_all(&base_dir);
    }
}
