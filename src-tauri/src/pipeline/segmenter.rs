//! Word-to-cue subtitle segmentation, balanced line wrapping, and CPS/warning metrics.

use crate::models::{
    JobOptions, JobPhase, SegmentPreset, SegmentRules, SubtitleCue, SubtitleProject, TimedWord,
};
use anyhow::Result;
use std::path::Path;

/// Minimum breathing gap between consecutive subtitle cues (2 frames @ 25 fps).
pub const MIN_INTER_CUE_GAP_MS: u64 = 80;

const INTER_SEGMENT_PAUSE_MS: u64 = 200;
const HARD_PAUSE_MS: u64 = 500;
const SOFT_PAUSE_THRESHOLD_MS: u64 = 150;
const SHORT_SILENCE_BRIDGE_MS: u64 = 500;
const SHORT_SILENCE_BRIDGE_REELS_MS: u64 = 350;
const POST_SPEECH_HOLD_MS: u64 = 350;
const POST_SPEECH_HOLD_REELS_MS: u64 = 250;
const MIN_PAUSE_CLEAR_GAP_MS: u64 = 200;
const MIN_GAP_PULLBACK_DURATION_MS: u64 = 300;
const MIN_GAP_SPLIT_DURATION_MS: u64 = 160;
const COMMA_EARLY_SPLIT_MIN_PREFIX_CHARS: usize = 22;
const COMMA_EARLY_SPLIT_MIN_REM_CHARS: usize = 12;
const CLAUSE_PUNCT_SPLIT_BONUS: isize = 24;
const LEADING_CONJ_HESITATION_WINDOW_MS: u64 = 2_200;
const LEADING_CONJ_TIGHTEN_GAP_MS: u64 = 600;
const LEADING_CONJ_MAX_PRE_HOLD_MS: u64 = 350;
const ECHO_DEDUPE_MAX_GAP_MS: u64 = 600;
const MICRO_CUE_COALESCE_MAX_GAP_MS: u64 = 700;
const UNFINISHED_CONTINUATION_COALESCE_MAX_GAP_MS: u64 = 900;
const GENUINE_LONG_PAUSE_MS: u64 = 950;
const MICRO_CUE_MAX_DURATION_MS: u64 = 900;
const STANDALONE_REPLY_MIN_PAUSE_MS: u64 = 250;
const DIALOGUE_DASH_MAX_GAP_MS: u64 = 1_500;
const RAPID_DIALOGUE_PAIR_MAX_GAP_MS: u64 = 500;
const RAPID_DIALOGUE_TURN_MAX_DURATION_MS: u64 = 2_500;

const LOW_CONFIDENCE_WORD_THRESHOLD: f64 = 0.55;
const LOW_CONFIDENCE_WARN_MIN_WORD_PROB: f64 = 0.45;
const LOW_CONFIDENCE_WARN_MEAN_PROB: f64 = 0.68;
const MAX_LOW_CONFIDENCE_WORDS: usize = 5;
const LOW_ASR_CONFIDENCE_WARNING: &str = "low_asr_confidence";
const TRANSLATION_FALLBACK_WARNING: &str = "translation_fallback";

#[derive(Debug, Clone, Default)]
struct AsrConfidenceStats {
    prob_sum: f64,
    prob_count: usize,
    min_prob: Option<f64>,
    low_words: Vec<String>,
}

impl AsrConfidenceStats {
    fn from_words(words: &[TimedWord]) -> Self {
        let mut stats = Self::default();
        let mut seen = std::collections::HashSet::new();
        for w in words {
            if !w.probability.is_finite() {
                continue;
            }
            let p = w.probability.clamp(0.0, 1.0);
            stats.prob_sum += p;
            stats.prob_count += 1;
            stats.min_prob = Some(match stats.min_prob {
                Some(cur) => cur.min(p),
                None => p,
            });
            if p < LOW_CONFIDENCE_WORD_THRESHOLD && stats.low_words.len() < MAX_LOW_CONFIDENCE_WORDS {
                if let Some(clean) = normalize_low_confidence_word(&w.text) {
                    let key = clean.to_lowercase();
                    if seen.insert(key) {
                        stats.low_words.push(clean);
                    }
                }
            }
        }
        stats
    }

    fn merge(&self, other: &Self) -> Self {
        let mut low_words = Vec::with_capacity(MAX_LOW_CONFIDENCE_WORDS);
        let mut seen = std::collections::HashSet::new();
        for word in self.low_words.iter().chain(other.low_words.iter()) {
            if low_words.len() >= MAX_LOW_CONFIDENCE_WORDS {
                break;
            }
            let key = word.to_lowercase();
            if seen.insert(key) {
                low_words.push(word.clone());
            }
        }
        let min_prob = match (self.min_prob, other.min_prob) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) | (None, Some(a)) => Some(a),
            (None, None) => None,
        };
        Self {
            prob_sum: self.prob_sum + other.prob_sum,
            prob_count: self.prob_count + other.prob_count,
            min_prob,
            low_words,
        }
    }

    fn apply_to_cue(&self, cue: &mut SubtitleCue) {
        if self.prob_count == 0 {
            cue.asr_confidence = None;
            cue.low_confidence_words.clear();
            cue.warnings.retain(|w| w != LOW_ASR_CONFIDENCE_WARNING);
            return;
        }
        let raw_mean = (self.prob_sum / (self.prob_count as f64)).clamp(0.0, 1.0);
        let rounded_mean = (raw_mean * 1000.0).round() / 1000.0;
        cue.asr_confidence = Some(rounded_mean);
        cue.low_confidence_words = self.low_words.clone();

        let is_low = self
            .min_prob
            .is_some_and(|m| m < LOW_CONFIDENCE_WARN_MIN_WORD_PROB)
            || raw_mean < LOW_CONFIDENCE_WARN_MEAN_PROB;
        set_warning_flag(&mut cue.warnings, LOW_ASR_CONFIDENCE_WARNING, is_low);
    }
}

fn normalize_low_confidence_word(raw: &str) -> Option<String> {
    let cleaned = raw
        .trim()
        .trim_matches(|c: char| !c.is_alphanumeric())
        .trim();
    if cleaned.chars().count() < 2 || !cleaned.chars().any(|c| c.is_alphanumeric()) {
        return None;
    }
    Some(cleaned.to_string())
}

fn set_warning_flag(warnings: &mut Vec<String>, flag: &str, present: bool) {
    if present {
        if !warnings.iter().any(|w| w == flag) {
            warnings.push(flag.to_string());
        }
    } else {
        warnings.retain(|w| w != flag);
    }
}

fn merge_cue_asr_confidence(
    target: &mut SubtitleCue,
    other: &SubtitleCue,
    target_word_weight: usize,
    other_word_weight: usize,
) {
    let tw = target_word_weight.max(1) as f64;
    let ow = other_word_weight.max(1) as f64;

    let merged_conf = match (target.asr_confidence, other.asr_confidence) {
        (Some(a), Some(b)) if a.is_finite() && b.is_finite() => {
            let mean = ((a.clamp(0.0, 1.0) * tw + b.clamp(0.0, 1.0) * ow) / (tw + ow))
                .clamp(0.0, 1.0);
            Some((mean * 1000.0).round() / 1000.0)
        }
        (Some(a), _) if a.is_finite() => Some((a.clamp(0.0, 1.0) * 1000.0).round() / 1000.0),
        (_, Some(b)) if b.is_finite() => Some((b.clamp(0.0, 1.0) * 1000.0).round() / 1000.0),
        _ => None,
    };

    let mut merged_words = Vec::with_capacity(MAX_LOW_CONFIDENCE_WORDS);
    let mut seen = std::collections::HashSet::new();
    for word in target
        .low_confidence_words
        .iter()
        .chain(other.low_confidence_words.iter())
    {
        if merged_words.len() >= MAX_LOW_CONFIDENCE_WORDS {
            break;
        }
        if let Some(clean) = normalize_low_confidence_word(word) {
            let key = clean.to_lowercase();
            if seen.insert(key) {
                merged_words.push(clean);
            }
        }
    }

    let had_low_asr = target.warnings.iter().any(|w| w == LOW_ASR_CONFIDENCE_WARNING)
        || other.warnings.iter().any(|w| w == LOW_ASR_CONFIDENCE_WARNING);
    let had_fallback = target.warnings.iter().any(|w| w == TRANSLATION_FALLBACK_WARNING)
        || other.warnings.iter().any(|w| w == TRANSLATION_FALLBACK_WARNING);

    target.asr_confidence = merged_conf;
    target.low_confidence_words = merged_words;

    let should_warn_low_asr =
        had_low_asr || merged_conf.is_some_and(|m| m < LOW_CONFIDENCE_WARN_MEAN_PROB);
    set_warning_flag(&mut target.warnings, LOW_ASR_CONFIDENCE_WARNING, should_warn_low_asr);
    set_warning_flag(&mut target.warnings, TRANSLATION_FALLBACK_WARNING, had_fallback);
}

/// Returns preset rules for `Standard` (2x42) or `Reels` (1x20), or preserves custom values.
pub fn normalize_rules(rules: &SegmentRules) -> SegmentRules {
    match rules.preset {
        SegmentPreset::Standard => SegmentRules {
            preset: SegmentPreset::Standard,
            max_chars_per_line: if rules.max_chars_per_line == 0 {
                42
            } else {
                rules.max_chars_per_line
            },
            max_lines: if rules.max_lines == 0 {
                2
            } else {
                rules.max_lines
            },
            min_duration_ms: if rules.min_duration_ms == 0 {
                1000
            } else {
                rules.min_duration_ms
            },
            max_duration_ms: if rules.max_duration_ms == 0 {
                7000
            } else {
                rules.max_duration_ms
            },
            max_cps: if rules.max_cps <= 0.0 {
                17.0
            } else {
                rules.max_cps
            },
            split_on_speaker_change: rules.split_on_speaker_change,
            dialogue_dashes: rules.dialogue_dashes,
        },
        SegmentPreset::Reels => SegmentRules {
            preset: SegmentPreset::Reels,
            max_chars_per_line: if rules.max_chars_per_line == 0 || rules.max_chars_per_line == 42 {
                20
            } else {
                rules.max_chars_per_line
            },
            max_lines: if rules.max_lines == 0 || rules.max_lines == 2 {
                1
            } else {
                rules.max_lines
            },
            min_duration_ms: if rules.min_duration_ms == 0 {
                600
            } else {
                rules.min_duration_ms
            },
            max_duration_ms: if rules.max_duration_ms == 0 || rules.max_duration_ms == 7000 {
                3500
            } else {
                rules.max_duration_ms
            },
            max_cps: if rules.max_cps <= 0.0 {
                18.0
            } else {
                rules.max_cps
            },
            split_on_speaker_change: rules.split_on_speaker_change,
            dialogue_dashes: rules.dialogue_dashes,
        },
        SegmentPreset::Custom => SegmentRules {
            preset: SegmentPreset::Custom,
            max_chars_per_line: rules.max_chars_per_line.max(10),
            max_lines: rules.max_lines.clamp(1, 4),
            min_duration_ms: rules.min_duration_ms.max(200),
            max_duration_ms: rules.max_duration_ms.max(1000),
            max_cps: if rules.max_cps <= 0.0 {
                17.0
            } else {
                rules.max_cps
            },
            split_on_speaker_change: rules.split_on_speaker_change,
            dialogue_dashes: rules.dialogue_dashes,
        },
    }
}

fn ends_with_sentence_punct(word: &str) -> bool {
    let trimmed = word.trim_end_matches(['"', '\'', '”', '’', ')', ']']);
    if trimmed.is_empty() {
        return false;
    }
    // Avoid splitting after common short Serbian/English abbreviations like "dr.", "g.", "br."
    let lower = trimmed.to_lowercase();
    for abbr in [
        "dr.", "mr.", "sv.", "br.", "st.", "prof.", "tj.", "npr.", "др.", "мр.", "св.", "бр.",
        "проф.", "тј.", "нпр.",
    ] {
        if lower == abbr {
            return false;
        }
    }
    trimmed.ends_with('.')
        || trimmed.ends_with('!')
        || trimmed.ends_with('?')
        || trimmed.ends_with('…')
}

fn ends_with_clause_punct(word: &str) -> bool {
    let trimmed = word.trim_end_matches(['"', '\'', '”', '’', ')', ']']);
    trimmed.ends_with(',')
        || trimmed.ends_with(';')
        || trimmed.ends_with(':')
        || trimmed.ends_with('—')
        || trimmed.ends_with('–')
}

fn is_vocal_hesitation(word: &str) -> bool {
    let clean = word
        .trim_matches(|c: char| !c.is_alphanumeric())
        .to_lowercase();
    matches!(
        clean.as_str(),
        "uh" | "um" | "erm" | "er" | "hmm" | "mm" | "uhm"
    )
}

fn is_standalone_comma(word: &str) -> bool {
    let trimmed = word.trim();
    !trimmed.is_empty() && trimmed.chars().all(|c| c == ',')
}

/// Strips unambiguous non-lexical vocal hesitations (`"uh"`, `"um"`, `"erm"`, `"er"`,
/// `"hmm"`, `"mm"`, `"uhm"`) before segmentation, propagating `speaker_change` onto the
/// next surviving word and cleaning up adjacent orphan or doubled commas.
pub fn strip_vocal_hesitations(words: &[TimedWord]) -> Vec<TimedWord> {
    let mut out: Vec<TimedWord> = Vec::with_capacity(words.len());
    let mut pending_speaker_change = false;
    let mut just_stripped = false;

    for w in words {
        let trimmed = w.text.trim();
        if trimmed.is_empty() {
            pending_speaker_change |= w.speaker_change;
            continue;
        }

        if is_vocal_hesitation(trimmed) {
            pending_speaker_change |= w.speaker_change;
            while out.last().is_some_and(|prev| is_standalone_comma(&prev.text)) {
                if let Some(popped) = out.pop() {
                    pending_speaker_change |= popped.speaker_change;
                }
            }
            if let Some(prev) = out.last_mut() {
                while prev.text.ends_with(",,") {
                    prev.text.pop();
                }
            }
            just_stripped = true;
            continue;
        }

        if is_standalone_comma(trimmed)
            && (just_stripped
                || out.is_empty()
                || out.last().is_some_and(|prev| {
                    ends_with_clause_punct(&prev.text) || ends_with_sentence_punct(&prev.text)
                }))
        {
            pending_speaker_change |= w.speaker_change;
            continue;
        }

        let mut kept = w.clone();
        kept.text = trimmed.to_string();
        if just_stripped {
            let cleaned_leading = kept.text.trim_start_matches([',', ' ', '\t']);
            if cleaned_leading.is_empty() {
                pending_speaker_change |= kept.speaker_change;
                continue;
            }
            if cleaned_leading.len() != kept.text.len() {
                kept.text = cleaned_leading.to_string();
            }
        }
        if pending_speaker_change {
            kept.speaker_change = true;
            pending_speaker_change = false;
        }
        out.push(kept);
        just_stripped = false;
    }

    out
}

fn normalize_stutter_token(raw: &str) -> String {
    raw.trim()
        .trim_matches(|c: char| !c.is_alphanumeric() && c != '\'' && c != '’')
        .replace('’', "'")
        .to_lowercase()
}

fn is_short_function_stutter_word(norm: &str) -> bool {
    matches!(
        norm,
        // English short function words (articles, prepositions, pronouns, auxiliaries, contractions)
        "the"
            | "a"
            | "an"
            | "to"
            | "of"
            | "in"
            | "on"
            | "at"
            | "by"
            | "for"
            | "with"
            | "from"
            | "and"
            | "or"
            | "but"
            | "if"
            | "that"
            | "this"
            | "it"
            | "is"
            | "are"
            | "was"
            | "were"
            | "be"
            | "i"
            | "you"
            | "we"
            | "they"
            | "he"
            | "she"
            | "my"
            | "your"
            | "our"
            | "his"
            | "her"
            | "its"
            | "their"
            | "i've"
            | "i'm"
            | "it's"
            | "we're"
            | "you're"
            | "they're"
            | "he's"
            | "she's"
            | "that's"
            // Serbian Latin short function words (intentionally excluding "da", "ne", "no", "yes")
            | "u"
            | "na"
            | "za"
            | "od"
            | "do"
            | "sa"
            | "s"
            | "iz"
            | "o"
            | "po"
            | "pri"
            | "ka"
            | "k"
            | "kroz"
            | "ali"
            | "ili"
            | "je"
            | "su"
            | "sam"
            | "smo"
            | "ste"
            | "ću"
            | "će"
            | "bi"
            | "se"
            | "si"
            | "mi"
            | "ti"
            | "mu"
            | "ga"
            | "joj"
            | "im"
            | "ih"
            | "nego"
            | "pa"
            | "te"
            | "jer"
            | "ako"
            | "dok"
            | "kad"
            | "kada"
            | "koji"
            | "koja"
            | "koje"
            | "što"
            | "šta"
            // Serbian Cyrillic short function words (intentionally excluding "да", "не")
            | "и"
            | "а"
            | "у"
            | "на"
            | "за"
            | "од"
            | "до"
            | "са"
            | "с"
            | "из"
            | "о"
            | "по"
            | "при"
            | "ка"
            | "к"
            | "кроз"
            | "али"
            | "или"
            | "је"
            | "су"
            | "сам"
            | "смо"
            | "сте"
            | "ћу"
            | "ће"
            | "би"
            | "се"
            | "си"
            | "ми"
            | "ти"
            | "му"
            | "га"
            | "јој"
            | "им"
            | "их"
            | "него"
            | "па"
            | "те"
            | "јер"
            | "ако"
            | "док"
            | "кад"
            | "када"
            | "који"
            | "која"
            | "које"
            | "што"
            | "шта"
    )
}

fn preserve_leading_capitalization(source: &str, target: &str) -> String {
    let first_src_alpha = source.trim().chars().find(|c| c.is_alphabetic());
    if !first_src_alpha.is_some_and(char::is_uppercase) {
        return target.to_string();
    }
    let mut out = String::with_capacity(target.len());
    let mut uppercased = false;
    for ch in target.chars() {
        if !uppercased && ch.is_alphabetic() {
            if ch.is_lowercase() {
                for up in ch.to_uppercase() {
                    out.push(up);
                }
            } else {
                out.push(ch);
            }
            uppercased = true;
        } else {
            out.push(ch);
        }
    }
    out
}

/// Collapses consecutive spoken ASR stutters (`3+` identical normalized words in a row like
/// `"I've, I've, I've"` -> single word preserving the widest `start_ms..end_ms` span, and `2`
/// consecutive identical short function words like `"the the"`, `"to to"`, `"nego nego"`, `"te te"`),
/// while preserving intentional 2-word emphases (`"no, no"`, `"yes, yes"`, `"da, da"`, `"ne, ne"`)
/// and never collapsing across `speaker_change` boundaries.
pub fn collapse_spoken_stutters(words: &[TimedWord]) -> Vec<TimedWord> {
    if words.len() < 2 {
        return words.to_vec();
    }

    let mut out: Vec<TimedWord> = Vec::with_capacity(words.len());
    let mut i = 0usize;

    while i < words.len() {
        let norm = normalize_stutter_token(&words[i].text);
        if norm.is_empty() || !norm.chars().any(|c| c.is_alphabetic()) {
            out.push(words[i].clone());
            i += 1;
            continue;
        }

        let mut j = i + 1;
        while j < words.len() {
            if words[j].speaker_change {
                break;
            }
            let gap = words[j].start_ms.saturating_sub(words[j - 1].end_ms);
            if ends_with_sentence_punct(&words[j - 1].text) && gap >= GENUINE_LONG_PAUSE_MS {
                break;
            }
            if normalize_stutter_token(&words[j].text) != norm {
                break;
            }
            j += 1;
        }

        let run_len = j - i;
        let should_collapse =
            run_len >= 3 || (run_len == 2 && is_short_function_stutter_word(&norm));

        if should_collapse {
            let mut merged = words[j - 1].clone();
            merged.start_ms = words[i..j]
                .iter()
                .map(|w| w.start_ms)
                .min()
                .unwrap_or(merged.start_ms);
            merged.end_ms = words[i..j]
                .iter()
                .map(|w| w.end_ms)
                .max()
                .unwrap_or(merged.end_ms);
            merged.probability = words[i..j]
                .iter()
                .map(|w| w.probability)
                .fold(0.0_f64, f64::max);
            merged.speaker_change = words[i].speaker_change;
            merged.text = preserve_leading_capitalization(&words[i].text, &words[j - 1].text);
            out.push(merged);
            i = j;
        } else {
            out.push(words[i].clone());
            i += 1;
        }
    }

    out
}

fn is_dangling_function_word(word: &str) -> bool {
    let clean = word
        .trim_matches(|c: char| !c.is_alphanumeric())
        .to_lowercase();
    matches!(
        clean.as_str(),
        "the"
            | "a"
            | "an"
            | "most"
            | "more"
            | "less"
            | "least"
            | "very"
            | "too"
            | "to"
            | "of"
            | "in"
            | "on"
            | "at"
            | "by"
            | "for"
            | "with"
            | "from"
            | "into"
            | "onto"
            | "upon"
            | "without"
            | "within"
            | "between"
            | "through"
            | "during"
            | "against"
            | "among"
            | "around"
            | "behind"
            | "beyond"
            | "towards"
            | "toward"
            | "and"
            | "or"
            | "but"
            | "so"
            | "well"
            | "which"
            | "that"
            | "what"
            | "why"
            | "how"
            | "if"
            | "whether"
            | "who"
            | "whom"
            | "whose"
            | "where"
            | "when"
            | "while"
            | "because"
            | "although"
            | "since"
            | "until"
            | "unless"
            | "before"
            | "after"
            | "has"
            | "have"
            | "had"
            | "is"
            | "are"
            | "was"
            | "were"
            | "be"
            | "we"
            | "i"
            | "you"
            | "they"
            | "he"
            | "she"
            | "this"
            | "these"
            | "those"
            | "our"
            | "my"
            | "your"
            | "his"
            | "her"
            | "their"
            | "its"
            | "not"
            | "no"
            | "u"
            | "na"
            | "za"
            | "od"
            | "do"
            | "sa"
            | "s"
            | "iz"
            | "kroz"
            | "o"
            | "po"
            | "pri"
            | "ka"
            | "k"
            | "ali"
            | "ili"
            | "da"
            | "je"
            | "su"
            | "sam"
            | "smo"
            | "ste"
            | "ću"
            | "će"
            | "bi"
            | "ne"
            | "koji"
            | "koja"
            | "koje"
            | "kojeg"
            | "kojem"
            | "kojim"
            | "čiji"
            | "čija"
            | "čije"
            | "što"
            | "šta"
            | "sta"
            | "ko"
            | "koga"
            | "kom"
            | "kome"
            | "čemu"
            | "cemu"
            | "zašto"
            | "zasto"
            | "kako"
            | "gde"
            | "gdje"
            | "kuda"
            | "odakle"
            | "otkud"
            | "koliko"
            | "zar"
            | "li"
            | "jer"
            | "ako"
            | "dok"
            | "kad"
            | "kada"
            | "nego"
            | "već"
            | "niti"
            | "pa"
            | "te"
            | "и"
            | "а"
            | "али"
            | "или"
            | "да"
            | "па"
            | "те"
            | "јер"
            | "него"
            | "шта"
            | "ко"
            | "кога"
            | "ком"
            | "коме"
            | "чему"
            | "зашто"
            | "како"
            | "где"
            | "гдје"
            | "куда"
            | "одакле"
            | "откуд"
            | "колико"
            | "зар"
            | "ли"
            | "кад"
            | "када"
            | "док"
            | "ако"
            | "у"
            | "на"
            | "за"
            | "од"
            | "до"
            | "са"
            | "с"
            | "из"
            | "кроз"
            | "о"
            | "по"
            | "при"
            | "ка"
            | "к"
            | "је"
            | "су"
            | "сам"
            | "смо"
            | "сте"
            | "ћу"
            | "ће"
            | "би"
            | "не"
            | "који"
            | "која"
            | "које"
            | "којег"
            | "којем"
            | "којим"
            | "чији"
            | "чија"
            | "чије"
            | "што"
            | "већ"
            | "нити"
            | "moj"
            | "tvoj"
            | "njegov"
            | "njen"
            | "naš"
            | "vaš"
            | "njihov"
            | "ovaj"
            | "ova"
            | "ovo"
    )
}

/// Returns `true` when Whisper emitted a separated bound prefix token (`naj`, `ne`, `pre`,
/// `pod`, `nad`, `anti`, `ultra` or Cyrillic equivalents) without terminal punctuation so
/// cue splitting and line wrapping never separate it from the following stem.
pub fn is_bound_prefix_token(word: &str) -> bool {
    let trimmed = word.trim();
    if trimmed.is_empty() || ends_with_sentence_punct(trimmed) || ends_with_clause_punct(trimmed) {
        return false;
    }
    let clean = trimmed
        .trim_matches(|c: char| !c.is_alphanumeric())
        .to_lowercase();
    matches!(
        clean.as_str(),
        "naj"
            | "ne"
            | "pre"
            | "pod"
            | "nad"
            | "anti"
            | "ultra"
            | "нај"
            | "не"
            | "пре"
            | "под"
            | "над"
            | "анти"
            | "ултра"
    )
}

fn is_dangling_or_bound_prefix(word: &str) -> bool {
    is_dangling_function_word(word) || is_bound_prefix_token(word)
}

fn slice_char_len(words: &[TimedWord]) -> usize {
    let mut len = 0usize;
    for (idx, w) in words.iter().enumerate() {
        len += w.text.chars().count();
        if idx > 0 {
            len += 1;
        }
    }
    len
}

/// Returns `true` for relative pronouns, subordinating conjunctions, and prepositions
/// that naturally continue a clause after a brief speaker breath pause.
fn is_continuation_starter(word: &str) -> bool {
    let clean = word
        .trim_matches(|c: char| !c.is_alphanumeric())
        .to_lowercase();
    matches!(
        clean.as_str(),
        "which"
            | "that"
            | "who"
            | "whom"
            | "whose"
            | "where"
            | "when"
            | "while"
            | "because"
            | "although"
            | "since"
            | "until"
            | "unless"
            | "of"
            | "to"
            | "for"
            | "with"
            | "by"
            | "from"
            | "into"
            | "onto"
            | "upon"
            | "without"
            | "within"
            | "between"
            | "through"
            | "koji"
            | "koja"
            | "koje"
            | "kojeg"
            | "kojem"
            | "kojim"
            | "čiji"
            | "čija"
            | "čije"
            | "što"
            | "jer"
            | "gdje"
            | "gde"
            | "kako"
    )
}

/// Recognizes single-word Serbian and English sentence-opening conjunctions/fillers
/// that Whisper often isolates with spurious punctuation during brief hesitations.
/// Explicit emphatic exclamations (`"Da!"`, `"Ne!"`, `"Stop!"`) and standalone questions
/// (`"Da?"`, `"I?"`) are excluded so they remain standalone cues.
fn is_leading_conjunction_or_filler(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return false;
    }
    let without_closing_quotes = trimmed.trim_end_matches(['"', '\'', '”', '’', '»', ')', ']']);
    if without_closing_quotes.ends_with('!') || without_closing_quotes.ends_with('?') {
        return false;
    }
    if trimmed.split_whitespace().count() != 1 {
        return false;
    }
    let clean = trimmed
        .trim_matches(|c: char| !c.is_alphanumeric())
        .to_lowercase();
    matches!(
        clean.as_str(),
        "i" | "a"
            | "ali"
            | "pa"
            | "nego"
            | "te"
            | "jer"
            | "da"
            | "и"
            | "а"
            | "али"
            | "па"
            | "него"
            | "те"
            | "јер"
            | "да"
            | "and"
            | "but"
            | "so"
            | "or"
            | "well"
            | "like"
            | "znači"
            | "znaci"
            | "ovaj"
            | "значи"
            | "овај"
    )
}

fn starts_with_lowercase_alpha(text: &str) -> bool {
    text.chars()
        .find(|c| c.is_alphabetic())
        .is_some_and(|c| c.is_lowercase())
}

fn is_sentence_capable_filler(word: &str) -> bool {
    let core = word
        .trim()
        .trim_matches(|c: char| !c.is_alphanumeric())
        .to_lowercase();
    matches!(
        core.as_str(),
        "da" | "да" | "well" | "like" | "znači" | "znaci" | "ovaj" | "значи" | "овај"
    )
}

/// Returns `true` if `conj` is a leading conjunction/filler that should stay attached
/// to `next_text` across a hesitation pause.
///
/// Standalone sentence-capable fillers ending in a single period (e.g. `"Da."`, `"Well."`)
/// followed by a non-lowercase new sentence (e.g. `"Idemo sutra."`) are genuine complete
/// utterances (`"Yes."`) and stay standalone, whereas `"Da."` + lowercase `"vidimo..."`,
/// `"Da..."` + continuation, and `"I."` + `"Zatim..."` still attach.
fn should_attach_leading_conjunction(conj: &str, next_text: &str) -> bool {
    if !is_leading_conjunction_or_filler(conj) {
        return false;
    }
    if is_sentence_capable_filler(conj) {
        let without_closing_quotes = conj
            .trim()
            .trim_end_matches(['"', '\'', '”', '’', '»', ')', ']']);
        let ends_with_single_period =
            without_closing_quotes.ends_with('.') && !without_closing_quotes.ends_with("..");
        if ends_with_single_period && !starts_with_lowercase_alpha(next_text) {
            return false;
        }
    }
    true
}

/// Strips spurious Whisper trailing `.`, `,`, `...`, `…` from a leading conjunction
/// when attaching it to a continuing clause, preserving casing on the conjunction itself.
/// For sentence-capable fillers (`"da"`, `"да"`, `"well"`), trailing commas are always
/// preserved so `"Da, idemo sutra."` and `"Well, we left."` retain their meaning, while
/// spurious `.`/`…` before a lowercase continuation (`"Da."` + `"vidimo..."`) are stripped.
fn clean_attached_leading_conjunction(conj: &str, next_text: &str) -> String {
    let trimmed = conj.trim();
    let next_is_lower = starts_with_lowercase_alpha(next_text);
    let sentence_capable = is_sentence_capable_filler(trimmed);
    let has_sentence_break = trimmed.ends_with('.') || trimmed.ends_with('…');
    let has_clause_break = trimmed.ends_with(',');

    let should_strip = if sentence_capable {
        next_is_lower && has_sentence_break
    } else {
        has_sentence_break || has_clause_break
    };

    if should_strip {
        let stripped = trimmed.trim_end_matches(['.', ',', '…']);
        if !stripped.is_empty() {
            return stripped.to_string();
        }
    }
    trimmed.to_string()
}

/// Computes a safe start timestamp when a leading conjunction is attached across a
/// hesitation pause so long pauses (> 600 ms) don't hold the merged subtitle silently
/// on screen before the continuing clause begins.
fn tighten_leading_conjunction_start(
    conj_start_ms: u64,
    conj_speech_end_ms: u64,
    next_start_ms: u64,
) -> u64 {
    let speech_gap_ms = next_start_ms.saturating_sub(conj_speech_end_ms);
    let tightened = if speech_gap_ms <= LEADING_CONJ_TIGHTEN_GAP_MS {
        conj_start_ms
    } else {
        let conj_dur = conj_speech_end_ms.saturating_sub(conj_start_ms);
        conj_start_ms.max(
            next_start_ms.saturating_sub(conj_dur.saturating_add(LEADING_CONJ_MAX_PRE_HOLD_MS)),
        )
    };
    tightened.min(next_start_ms)
}

/// Measures remaining characters starting at `from_idx` (inclusive, including single spaces
/// between words) until the next word ending with sentence punctuation (`.`, `!`, `?`, `…`)
/// or end of slice, stopping once `len > cap`.
fn distance_to_next_sentence_end(words: &[TimedWord], from_idx: usize, cap: usize) -> usize {
    let mut len = 0usize;
    for (idx, word) in words.iter().enumerate().skip(from_idx) {
        let word_len = word.text.chars().count();
        len = if idx == from_idx {
            word_len
        } else {
            len + 1 + word_len
        };
        if len > cap || ends_with_sentence_punct(&word.text) {
            return len;
        }
    }
    len
}

/// Scans from `current_idx + 1` to the first word with `ends_with_sentence_punct`
/// (stopping if an internal gap reaches `GENUINE_LONG_PAUSE_MS` >= 950 ms, or turn ends)
/// and returns `true` when the full sentence from `start_idx` through that sentence end
/// fits within `max_total_chars` and `max_duration_ms`.
fn remaining_sentence_fits_in_cue(
    turn_words: &[TimedWord],
    current_idx: usize,
    current_char_len: usize,
    cue_start_ms: u64,
    max_total_chars: usize,
    max_duration_ms: u64,
) -> bool {
    if current_idx + 1 >= turn_words.len() {
        return true;
    }
    if turn_words[current_idx + 1]
        .start_ms
        .saturating_sub(turn_words[current_idx].end_ms)
        >= GENUINE_LONG_PAUSE_MS
    {
        return false;
    }
    let mut total_chars = current_char_len;
    for j in (current_idx + 1)..turn_words.len() {
        if j > current_idx + 1
            && turn_words[j]
                .start_ms
                .saturating_sub(turn_words[j - 1].end_ms)
                >= GENUINE_LONG_PAUSE_MS
        {
            return true;
        }
        total_chars += 1 + turn_words[j].text.chars().count();
        let total_dur = turn_words[j].end_ms.saturating_sub(cue_start_ms);
        if total_chars > max_total_chars || total_dur > max_duration_ms {
            return false;
        }
        if ends_with_sentence_punct(&turn_words[j].text) {
            return true;
        }
    }
    true
}

fn distance_to_next_natural_break(words: &[TimedWord], from_idx: usize, max_chars: usize) -> usize {
    let mut len = 0usize;
    for idx in from_idx..words.len() {
        let word_len = words[idx].text.chars().count();
        len = if idx == from_idx {
            word_len
        } else {
            len + 1 + word_len
        };
        if len > max_chars || ends_with_sentence_punct(&words[idx].text) {
            return len;
        }
        if let Some(next_word) = words.get(idx + 1) {
            let gap = next_word.start_ms.saturating_sub(words[idx].end_ms);
            if gap >= INTER_SEGMENT_PAUSE_MS
                || (ends_with_clause_punct(&words[idx].text) && gap >= 120)
            {
                return len;
            }
        }
    }
    len
}

#[derive(Debug, Clone)]
struct CueWithMeta {
    cue: SubtitleCue,
    speech_end_ms: u64,
    starts_new_speaker: bool,
    rolled_back_at_clause_boundary: bool,
    asr_stats: AsrConfidenceStats,
}

fn try_merge_leading_conjunction_cue(
    curr: &CueWithMeta,
    next: &mut CueWithMeta,
    rules: &SegmentRules,
    max_total_chars: usize,
) -> bool {
    if next.starts_new_speaker {
        return false;
    }
    let speech_gap_ms = next.cue.start_ms.saturating_sub(curr.speech_end_ms);
    if speech_gap_ms > LEADING_CONJ_HESITATION_WINDOW_MS {
        return false;
    }

    let next_flat = next
        .cue
        .source_text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if next_flat.is_empty() {
        return false;
    }
    if !should_attach_leading_conjunction(&curr.cue.source_text, &next_flat) {
        return false;
    }

    let cleaned_conj = clean_attached_leading_conjunction(&curr.cue.source_text, &next_flat);
    let merged_flat = format!("{cleaned_conj} {next_flat}");
    if merged_flat.chars().count() > max_total_chars {
        return false;
    }

    let merged_start =
        tighten_leading_conjunction_start(curr.cue.start_ms, curr.speech_end_ms, next.cue.start_ms);
    if next.speech_end_ms.saturating_sub(merged_start) > rules.max_duration_ms {
        return false;
    }
    let merged_end = next
        .cue
        .end_ms
        .min(merged_start.saturating_add(rules.max_duration_ms))
        .max(next.speech_end_ms);

    next.cue.start_ms = merged_start;
    next.cue.end_ms = merged_end;
    let merged_asr = curr.asr_stats.merge(&next.asr_stats);
    let had_fallback = curr.cue.warnings.iter().any(|w| w == TRANSLATION_FALLBACK_WARNING)
        || next.cue.warnings.iter().any(|w| w == TRANSLATION_FALLBACK_WARNING);
    if merged_asr.prob_count > 0 {
        merged_asr.apply_to_cue(&mut next.cue);
        set_warning_flag(&mut next.cue.warnings, TRANSLATION_FALLBACK_WARNING, had_fallback);
    } else {
        let curr_w = cue_word_count_and_terminal(&curr.cue).0;
        let next_w = cue_word_count_and_terminal(&next.cue).0;
        merge_cue_asr_confidence(&mut next.cue, &curr.cue, next_w, curr_w);
    }
    next.asr_stats = merged_asr;
    next.cue.source_text =
        wrap_balanced_lines(&merged_flat, rules.max_chars_per_line, rules.max_lines);
    compute_cue_metrics(&mut next.cue, rules);
    next.starts_new_speaker = curr.starts_new_speaker;
    true
}

/// Post-pass safety net: merges any remaining isolated single-word leading conjunction cue
/// into the immediately following same-speaker cue when within the hesitation window and
/// character/duration limits.
fn merge_isolated_leading_conjunction_cues_meta(
    items: Vec<CueWithMeta>,
    rules: &SegmentRules,
    max_total_chars: usize,
) -> Vec<CueWithMeta> {
    let mut merged_rev: Vec<CueWithMeta> = Vec::with_capacity(items.len());
    for item in items.into_iter().rev() {
        let merged = if let Some(next) = merged_rev.last_mut() {
            try_merge_leading_conjunction_cue(&item, next, rules, max_total_chars)
        } else {
            false
        };
        if !merged {
            merged_rev.push(item);
        }
    }
    merged_rev.reverse();
    merged_rev
}

#[cfg(test)]
fn merge_isolated_leading_conjunction_cues(
    items: Vec<CueWithMeta>,
    rules: &SegmentRules,
    max_total_chars: usize,
) -> Vec<SubtitleCue> {
    let merged = merge_isolated_leading_conjunction_cues_meta(items, rules, max_total_chars);
    let mut cues: Vec<SubtitleCue> = merged.into_iter().map(|m| m.cue).collect();
    for (idx, cue) in cues.iter_mut().enumerate() {
        cue.id = (idx + 1) as u32;
    }
    cues
}

fn cue_single_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn strip_leading_dialogue_dash(text: &str) -> &str {
    let trimmed = text.trim_start();
    for prefix in ["- ", "– ", "— "] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            return rest.trim_start();
        }
    }
    trimmed
}

fn starts_with_dialogue_dash_prefix(text: &str) -> bool {
    let trimmed = text.trim_start();
    trimmed.starts_with("- ")
        || trimmed.starts_with("– ")
        || trimmed.starts_with("— ")
        || trimmed == "-"
        || trimmed == "–"
        || trimmed == "—"
}

fn has_speaker_change_between_cues(
    prev_cue: &SubtitleCue,
    curr_cue: &SubtitleCue,
    speaker_change_boundaries_ms: &[u64],
) -> bool {
    if starts_with_dialogue_dash_prefix(&curr_cue.source_text) {
        return true;
    }
    speaker_change_boundaries_ms.iter().any(|&b_ms| {
        b_ms > prev_cue.start_ms && b_ms <= curr_cue.start_ms.saturating_add(40)
    })
}

fn has_long_silence_between(
    start_ms: u64,
    end_ms: u64,
    silence_windows: &[(u64, u64)],
    min_silence_ms: u64,
) -> bool {
    if end_ms <= start_ms {
        return false;
    }
    silence_windows.iter().any(|&(s, e)| {
        let overlap_s = s.max(start_ms);
        let overlap_e = e.min(end_ms);
        overlap_e.saturating_sub(overlap_s) >= min_silence_ms
    })
}

fn normalize_echo_comparison_text(text: &str) -> String {
    strip_leading_dialogue_dash(text)
        .split_whitespace()
        .map(|w| {
            w.trim_matches(|c: char| !c.is_alphanumeric())
                .to_lowercase()
        })
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_echo_eligible_normalized(norm: &str) -> bool {
    !norm.is_empty() && (norm.split_whitespace().count() >= 3 || norm.chars().count() >= 12)
}

fn deduplicate_consecutive_asr_echoes_meta(
    items: Vec<CueWithMeta>,
    rules: &SegmentRules,
    silence_windows: &[(u64, u64)],
) -> Vec<CueWithMeta> {
    if items.len() < 2 {
        return items;
    }

    let mut out: Vec<CueWithMeta> = Vec::with_capacity(items.len());
    for item in items {
        let should_merge = if let Some(prev) = out.last() {
            if item.starts_new_speaker {
                false
            } else {
                let speech_gap_ms = item.cue.start_ms.saturating_sub(prev.speech_end_ms);
                let cue_gap_ms = item.cue.start_ms.saturating_sub(prev.cue.end_ms);
                if cue_gap_ms < ECHO_DEDUPE_MAX_GAP_MS
                    && speech_gap_ms < ECHO_DEDUPE_MAX_GAP_MS
                    && !has_long_silence_between(
                        prev.speech_end_ms,
                        item.cue.start_ms,
                        silence_windows,
                        ECHO_DEDUPE_MAX_GAP_MS,
                    )
                {
                    let norm_prev = normalize_echo_comparison_text(&prev.cue.source_text);
                    let norm_curr = normalize_echo_comparison_text(&item.cue.source_text);
                    is_echo_eligible_normalized(&norm_prev) && norm_prev == norm_curr
                } else {
                    false
                }
            }
        } else {
            false
        };

        if should_merge {
            if let Some(prev) = out.last_mut() {
                let max_end = prev.cue.start_ms.saturating_add(rules.max_duration_ms);
                prev.cue.end_ms = item.cue.end_ms.min(max_end).max(prev.cue.end_ms);
                prev.speech_end_ms = item.speech_end_ms.min(max_end).max(prev.speech_end_ms);
                let merged_asr = prev.asr_stats.merge(&item.asr_stats);
                let had_fallback = prev.cue.warnings.iter().any(|w| w == TRANSLATION_FALLBACK_WARNING)
                    || item.cue.warnings.iter().any(|w| w == TRANSLATION_FALLBACK_WARNING);
                if merged_asr.prob_count > 0 {
                    merged_asr.apply_to_cue(&mut prev.cue);
                    set_warning_flag(&mut prev.cue.warnings, TRANSLATION_FALLBACK_WARNING, had_fallback);
                } else {
                    let prev_w = cue_word_count_and_terminal(&prev.cue).0;
                    let curr_w = cue_word_count_and_terminal(&item.cue).0;
                    merge_cue_asr_confidence(&mut prev.cue, &item.cue, prev_w, curr_w);
                }
                prev.asr_stats = merged_asr;
                compute_cue_metrics(&mut prev.cue, rules);
            }
        } else {
            out.push(item);
        }
    }

    out
}

/// Deduplicates consecutive same-speaker Whisper ASR echo cues having identical normalized
/// text (case/punctuation-insensitive, `>= 3` words or `>= 12` chars) separated by `< 600 ms`,
/// merging the duplicate span (clamped to `rules.max_duration_ms`) and dropping the echo.
pub fn deduplicate_consecutive_asr_echoes(
    cues: &mut Vec<SubtitleCue>,
    speaker_change_boundaries_ms: &[u64],
    rules: &SegmentRules,
) {
    if cues.len() < 2 {
        return;
    }
    let norm_rules = normalize_rules(rules);
    let mut out: Vec<SubtitleCue> = Vec::with_capacity(cues.len());
    for cue in cues.drain(..) {
        let should_merge = if let Some(prev) = out.last() {
            let speaker_change =
                has_speaker_change_between_cues(prev, &cue, speaker_change_boundaries_ms);
            let gap_ms = cue.start_ms.saturating_sub(prev.end_ms);
            if !speaker_change && gap_ms < ECHO_DEDUPE_MAX_GAP_MS {
                let norm_prev = normalize_echo_comparison_text(&prev.source_text);
                let norm_curr = normalize_echo_comparison_text(&cue.source_text);
                is_echo_eligible_normalized(&norm_prev) && norm_prev == norm_curr
            } else {
                false
            }
        } else {
            false
        };

        if should_merge {
            if let Some(prev) = out.last_mut() {
                let max_end = prev.start_ms.saturating_add(norm_rules.max_duration_ms);
                prev.end_ms = cue.end_ms.min(max_end).max(prev.end_ms);
                let prev_w = cue_word_count_and_terminal(prev).0;
                let curr_w = cue_word_count_and_terminal(&cue).0;
                merge_cue_asr_confidence(prev, &cue, prev_w, curr_w);
                compute_cue_metrics(prev, &norm_rules);
            }
        } else {
            out.push(cue);
        }
    }
    for (idx, cue) in out.iter_mut().enumerate() {
        cue.id = (idx + 1) as u32;
    }
    *cues = out;
}

fn is_standalone_short_reply_cue(
    cue: &SubtitleCue,
    prev_gap_ms: Option<u64>,
    next_gap_ms: Option<u64>,
) -> bool {
    let body = strip_leading_dialogue_dash(&cue.source_text);
    let flat = cue_single_line(body);
    let mut words = flat.split_whitespace();
    let Some(only_word) = words.next() else {
        return false;
    };
    if words.next().is_some() {
        return false;
    }
    let without_quotes = only_word.trim_end_matches(['"', '\'', '”', '’', '»', ')', ']']);
    let has_terminal_punct = without_quotes.ends_with('.')
        || without_quotes.ends_with('!')
        || without_quotes.ends_with('?')
        || without_quotes.ends_with('…');
    if !has_terminal_punct {
        return false;
    }
    let core = without_quotes
        .trim_matches(|c: char| !c.is_alphanumeric())
        .to_lowercase();
    let matches_reply = matches!(
        core.as_str(),
        "da" | "ne"
            | "vau"
            | "yes"
            | "no"
            | "wow"
            | "ok"
            | "okay"
            | "dobro"
            | "važi"
            | "vazi"
            | "hvala"
            | "ćao"
            | "cao"
            | "zdravo"
            | "hej"
            | "jeste"
            | "nije"
            | "tačno"
            | "tacno"
            | "naravno"
            | "aha"
            | "mhm"
            | "да"
            | "не"
            | "вау"
            | "добро"
            | "важи"
            | "хвала"
            | "ћао"
            | "здраво"
            | "хеј"
            | "јесте"
            | "није"
            | "тачно"
            | "наравно"
    );
    if !matches_reply {
        return false;
    }
    if without_quotes.ends_with('!') || without_quotes.ends_with('?') {
        return true;
    }
    prev_gap_ms.is_none_or(|g| g >= STANDALONE_REPLY_MIN_PAUSE_MS)
        && next_gap_ms.is_none_or(|g| g >= STANDALONE_REPLY_MIN_PAUSE_MS)
}

fn cue_word_count_and_terminal(cue: &SubtitleCue) -> (usize, bool) {
    let body = strip_leading_dialogue_dash(&cue.source_text);
    let flat = cue_single_line(body);
    let words: Vec<&str> = flat.split_whitespace().collect();
    let terminal = words
        .last()
        .is_some_and(|w| ends_with_sentence_punct(w));
    (words.len(), terminal)
}

fn is_under_length_fragment(cue: &SubtitleCue) -> bool {
    let (word_count, terminal) = cue_word_count_and_terminal(cue);
    if word_count == 0 {
        return false;
    }
    let dur_ms = cue.end_ms.saturating_sub(cue.start_ms);
    dur_ms < MICRO_CUE_MAX_DURATION_MS || word_count <= 1 || (word_count <= 2 && !terminal)
}

fn try_merge_two_cues_text(
    curr: &SubtitleCue,
    next: &SubtitleCue,
    rules: &SegmentRules,
    max_total_chars: usize,
) -> Option<String> {
    let curr_has_dash = starts_with_dialogue_dash_prefix(&curr.source_text);
    let curr_body = cue_single_line(strip_leading_dialogue_dash(&curr.source_text));
    let next_body = cue_single_line(strip_leading_dialogue_dash(&next.source_text));
    if curr_body.is_empty() || next_body.is_empty() {
        return None;
    }
    let merged_body = format!("{curr_body} {next_body}");
    let total_chars = merged_body.chars().count() + if curr_has_dash { 2 } else { 0 };
    if total_chars > max_total_chars {
        return None;
    }
    if curr_has_dash {
        Some(wrap_balanced_lines_with_prefix(
            "- ",
            &merged_body,
            rules.max_chars_per_line,
            rules.max_lines,
        ))
    } else {
        Some(wrap_balanced_lines(
            &merged_body,
            rules.max_chars_per_line,
            rules.max_lines,
        ))
    }
}

fn coalesce_same_speaker_micro_cues_meta(
    items: Vec<CueWithMeta>,
    rules: &SegmentRules,
    silence_windows: &[(u64, u64)],
) -> Vec<CueWithMeta> {
    if items.len() < 2 {
        return items;
    }
    let max_total_chars = (rules.max_chars_per_line.max(1) * rules.max_lines.max(1)) as usize;
    let mut out: Vec<CueWithMeta> = Vec::with_capacity(items.len());
    let total = items.len();

    for (idx, item) in items.iter().enumerate() {
        let next_speech_gap = items
            .get(idx + 1)
            .map(|n| n.cue.start_ms.saturating_sub(item.speech_end_ms));

        let merged_text = if let Some(prev) = out.last() {
            if item.starts_new_speaker {
                None
            } else {
                let speech_gap_ms = item.cue.start_ms.saturating_sub(prev.speech_end_ms);
                let cue_gap_ms = item.cue.start_ms.saturating_sub(prev.cue.end_ms);
                let combined_dur = item.cue.end_ms.saturating_sub(prev.cue.start_ms);

                let prev_prev_gap = if out.len() >= 2 {
                    Some(
                        prev.cue
                            .start_ms
                            .saturating_sub(out[out.len() - 2].speech_end_ms),
                    )
                } else {
                    None
                };

                let (prev_words, prev_terminal) = cue_word_count_and_terminal(&prev.cue);
                let (curr_words, _) = cue_word_count_and_terminal(&item.cue);
                let prev_dur = prev.cue.end_ms.saturating_sub(prev.cue.start_ms);
                let curr_dur = item.cue.end_ms.saturating_sub(item.cue.start_ms);

                let is_unfinished_continuation = !prev_terminal
                    && starts_with_lowercase_alpha(strip_leading_dialogue_dash(
                        &item.cue.source_text,
                    ));
                let max_coalesce_gap_ms = if is_unfinished_continuation {
                    UNFINISHED_CONTINUATION_COALESCE_MAX_GAP_MS
                } else {
                    MICRO_CUE_COALESCE_MAX_GAP_MS
                };

                let rollback_guard = prev.rolled_back_at_clause_boundary && prev_words >= 2;
                let intentional_hard_pause_phrases = !is_unfinished_continuation
                    && speech_gap_ms >= HARD_PAUSE_MS
                    && prev_dur >= MICRO_CUE_MAX_DURATION_MS
                    && curr_dur >= MICRO_CUE_MAX_DURATION_MS
                    && prev_words >= 2
                    && curr_words >= 2;
                let silence_blocks = has_long_silence_between(
                    prev.speech_end_ms,
                    item.cue.start_ms,
                    silence_windows,
                    max_coalesce_gap_ms + 1,
                );

                if !starts_with_dialogue_dash_prefix(&item.cue.source_text)
                    && !rollback_guard
                    && !intentional_hard_pause_phrases
                    && !silence_blocks
                    && speech_gap_ms <= max_coalesce_gap_ms
                    && cue_gap_ms <= max_coalesce_gap_ms
                    && combined_dur <= rules.max_duration_ms
                    && (is_unfinished_continuation
                        || is_under_length_fragment(&prev.cue)
                        || is_under_length_fragment(&item.cue))
                    && !is_standalone_short_reply_cue(&prev.cue, prev_prev_gap, Some(speech_gap_ms))
                    && !is_standalone_short_reply_cue(&item.cue, Some(speech_gap_ms), next_speech_gap)
                {
                    try_merge_two_cues_text(&prev.cue, &item.cue, rules, max_total_chars)
                } else {
                    None
                }
            }
        } else {
            None
        };

        if let Some(wrapped) = merged_text {
            if let Some(prev) = out.last_mut() {
                prev.cue.end_ms = item.cue.end_ms.max(prev.cue.end_ms);
                prev.speech_end_ms = item.speech_end_ms.max(prev.speech_end_ms);
                let merged_asr = prev.asr_stats.merge(&item.asr_stats);
                let had_fallback = prev.cue.warnings.iter().any(|w| w == TRANSLATION_FALLBACK_WARNING)
                    || item.cue.warnings.iter().any(|w| w == TRANSLATION_FALLBACK_WARNING);
                if merged_asr.prob_count > 0 {
                    merged_asr.apply_to_cue(&mut prev.cue);
                    set_warning_flag(&mut prev.cue.warnings, TRANSLATION_FALLBACK_WARNING, had_fallback);
                } else {
                    let prev_w = cue_word_count_and_terminal(&prev.cue).0;
                    let curr_w = cue_word_count_and_terminal(&item.cue).0;
                    merge_cue_asr_confidence(&mut prev.cue, &item.cue, prev_w, curr_w);
                }
                prev.asr_stats = merged_asr;
                prev.cue.source_text = wrapped;
                prev.rolled_back_at_clause_boundary = item.rolled_back_at_clause_boundary;
                compute_cue_metrics(&mut prev.cue, rules);
            }
        } else {
            out.push(item.clone());
        }
    }

    let _ = total;
    out
}

/// Merges consecutive same-speaker under-length fragments (`<= 2` non-terminal words, `<= 1`
/// word, or duration `< 900 ms`, excluding true standalone short replies such as `"Da."`, `"Ne."`,
/// `"Vau."`, `"Yes."`, `"No."` bounded by clear pauses) when `gap <= 700 ms` and combined
/// duration/layout budgets permit, preserving `>= 80 ms` surrounding gaps.
pub fn coalesce_same_speaker_micro_cues(
    cues: &mut Vec<SubtitleCue>,
    speaker_change_boundaries_ms: &[u64],
    rules: &SegmentRules,
) {
    if cues.len() < 2 {
        return;
    }

    let norm_rules = normalize_rules(rules);
    let max_total_chars = (norm_rules.max_chars_per_line.max(1) * norm_rules.max_lines.max(1)) as usize;
    let source_cues = std::mem::take(cues);
    let mut out: Vec<SubtitleCue> = Vec::with_capacity(source_cues.len());

    for (idx, cue) in source_cues.iter().enumerate() {
        let next_gap = source_cues
            .get(idx + 1)
            .map(|n| n.start_ms.saturating_sub(cue.end_ms));

        let merged_text = if let Some(prev) = out.last() {
            let speaker_change =
                has_speaker_change_between_cues(prev, cue, speaker_change_boundaries_ms);
            let gap_ms = cue.start_ms.saturating_sub(prev.end_ms);
            let combined_dur = cue.end_ms.saturating_sub(prev.start_ms);
            let prev_prev_gap = if out.len() >= 2 {
                Some(prev.start_ms.saturating_sub(out[out.len() - 2].end_ms))
            } else {
                None
            };

            let (_, prev_terminal) = cue_word_count_and_terminal(prev);
            let is_unfinished_continuation = !prev_terminal
                && starts_with_lowercase_alpha(strip_leading_dialogue_dash(&cue.source_text));
            let max_coalesce_gap_ms = if is_unfinished_continuation {
                UNFINISHED_CONTINUATION_COALESCE_MAX_GAP_MS
            } else {
                MICRO_CUE_COALESCE_MAX_GAP_MS
            };

            if !speaker_change
                && gap_ms <= max_coalesce_gap_ms
                && combined_dur <= norm_rules.max_duration_ms
                && (is_unfinished_continuation
                    || is_under_length_fragment(prev)
                    || is_under_length_fragment(cue))
                && !is_standalone_short_reply_cue(prev, prev_prev_gap, Some(gap_ms))
                && !is_standalone_short_reply_cue(cue, Some(gap_ms), next_gap)
            {
                try_merge_two_cues_text(prev, cue, &norm_rules, max_total_chars)
            } else {
                None
            }
        } else {
            None
        };

        if let Some(wrapped) = merged_text {
            if let Some(prev) = out.last_mut() {
                let prev_w = cue_word_count_and_terminal(prev).0;
                let curr_w = cue_word_count_and_terminal(cue).0;
                merge_cue_asr_confidence(prev, cue, prev_w, curr_w);
                prev.end_ms = cue.end_ms.max(prev.end_ms);
                prev.source_text = wrapped;
                compute_cue_metrics(prev, &norm_rules);
            }
        } else {
            out.push(cue.clone());
        }
    }

    enforce_min_inter_cue_gap(&mut out, &norm_rules);
    for (idx, cue) in out.iter_mut().enumerate() {
        cue.id = (idx + 1) as u32;
    }
    *cues = out;
}

fn is_valid_dialogue_turn_boundary(prev_text: &str, next_text: &str) -> bool {
    let prev_body = cue_single_line(strip_leading_dialogue_dash(prev_text));
    let next_body = cue_single_line(strip_leading_dialogue_dash(next_text));
    if prev_body.is_empty() || next_body.is_empty() {
        return false;
    }
    if starts_with_lowercase_alpha(&next_body) {
        return false;
    }
    let prev_trimmed = prev_body
        .trim_end()
        .trim_end_matches(['"', '\'', '”', '“', '’', '‘', '»', ')', ']']);
    prev_body
        .split_whitespace()
        .last()
        .is_some_and(ends_with_sentence_punct)
        || prev_trimmed.ends_with(['.', '!', '?', '…', '—', '–'])
        || prev_trimmed.ends_with("--")
}

fn apply_dialogue_dashes_with_flags(
    cues: &mut Vec<SubtitleCue>,
    speaker_change_flags: &[bool],
    rules: &SegmentRules,
    dialogue_dashes: bool,
) {
    if !dialogue_dashes || cues.len() < 2 {
        return;
    }

    let norm_rules = normalize_rules(rules);
    let max_chars = norm_rules.max_chars_per_line.max(1) as usize;
    let source_cues = std::mem::take(cues);
    let mut out: Vec<SubtitleCue> = Vec::with_capacity(source_cues.len());
    let mut last_is_combined_pair = false;

    for (idx, mut cue) in source_cues.into_iter().enumerate() {
        let starts_new_speaker = speaker_change_flags.get(idx).copied().unwrap_or(false);
        let valid_turn_boundary = out
            .last()
            .is_some_and(|prev| is_valid_dialogue_turn_boundary(&prev.source_text, &cue.source_text));
        if idx > 0 && starts_new_speaker && valid_turn_boundary {
            let prev_end = out.last().map_or(cue.start_ms, |p| p.end_ms);
            let gap_ms = cue.start_ms.saturating_sub(prev_end);

            let can_combine_rapid_pair = if let Some(prev) = out.last() {
                if !last_is_combined_pair
                    && norm_rules.max_lines >= 2
                    && gap_ms <= RAPID_DIALOGUE_PAIR_MAX_GAP_MS
                {
                    let prev_dur = prev.end_ms.saturating_sub(prev.start_ms);
                    let curr_dur = cue.end_ms.saturating_sub(cue.start_ms);
                    let combined_dur = cue.end_ms.saturating_sub(prev.start_ms);
                    let prev_body = cue_single_line(strip_leading_dialogue_dash(&prev.source_text));
                    let curr_body = cue_single_line(strip_leading_dialogue_dash(&cue.source_text));
                    let prev_len = 2 + prev_body.chars().count();
                    let curr_len = 2 + curr_body.chars().count();
                    let combined_cps = if combined_dur > 0 {
                        ((prev_len + curr_len) as f64) / (combined_dur as f64 / 1000.0)
                    } else {
                        999.0
                    };
                    !prev_body.is_empty()
                        && !curr_body.is_empty()
                        && prev_dur <= RAPID_DIALOGUE_TURN_MAX_DURATION_MS
                        && curr_dur <= RAPID_DIALOGUE_TURN_MAX_DURATION_MS
                        && combined_dur <= norm_rules.max_duration_ms
                        && prev_len <= max_chars
                        && curr_len <= max_chars
                        && combined_cps <= norm_rules.max_cps
                } else {
                    false
                }
            } else {
                false
            };

            if can_combine_rapid_pair {
                if let Some(prev) = out.last_mut() {
                    let prev_body = cue_single_line(strip_leading_dialogue_dash(&prev.source_text));
                    let curr_body = cue_single_line(strip_leading_dialogue_dash(&cue.source_text));
                    let prev_w = cue_word_count_and_terminal(prev).0;
                    let curr_w = cue_word_count_and_terminal(&cue).0;
                    merge_cue_asr_confidence(prev, &cue, prev_w, curr_w);
                    prev.end_ms = cue.end_ms.max(prev.end_ms);
                    prev.source_text = format!("- {prev_body}\n- {curr_body}");
                    compute_cue_metrics(prev, &norm_rules);
                    last_is_combined_pair = true;
                    continue;
                }
            }

            if gap_ms <= DIALOGUE_DASH_MAX_GAP_MS {
                let body = cue_single_line(strip_leading_dialogue_dash(&cue.source_text));
                if !body.is_empty() {
                    cue.source_text = wrap_balanced_lines_with_prefix(
                        "- ",
                        &body,
                        norm_rules.max_chars_per_line,
                        norm_rules.max_lines,
                    );
                    compute_cue_metrics(&mut cue, &norm_rules);
                }
            }
        }

        last_is_combined_pair = false;
        out.push(cue);
    }

    for (idx, cue) in out.iter_mut().enumerate() {
        cue.id = (idx + 1) as u32;
    }
    *cues = out;
}

/// Applies Serbian/broadcast `"- "` dialogue dashes when `dialogue_dashes == true` and a
/// speaker-change boundary (`speaker_change_boundaries_ms`) separates adjacent turns
/// (`gap <= 1_500 ms`), formatting rapid short back-and-forth turns as `"- Line A\n- Line B"`
/// when both fit within layout/CPS budgets, and accounting for the 2-char `"- "` prefix
/// during `max_chars_per_line` wrapping.
pub fn apply_dialogue_dashes(
    cues: &mut Vec<SubtitleCue>,
    speaker_change_boundaries_ms: &[u64],
    rules: &SegmentRules,
    dialogue_dashes: bool,
) {
    if !dialogue_dashes || cues.len() < 2 {
        return;
    }
    let mut flags = vec![false; cues.len()];
    for i in 1..cues.len() {
        flags[i] = has_speaker_change_between_cues(
            &cues[i - 1],
            &cues[i],
            speaker_change_boundaries_ms,
        );
    }
    apply_dialogue_dashes_with_flags(cues, &flags, rules, dialogue_dashes);
}

/// Enforces at least `MIN_INTER_CUE_GAP_MS` (80 ms / 2 frames @ 25 fps) between
/// consecutive cues so back-to-back subtitles remain visually distinct on screen.
pub fn enforce_min_inter_cue_gap(cues: &mut [SubtitleCue], rules: &SegmentRules) {
    if cues.len() < 2 {
        return;
    }

    for k in 0..(cues.len() - 1) {
        let curr_start = cues[k].start_ms;
        let curr_end = cues[k].end_ms;
        let next_start = cues[k + 1].start_ms;
        let next_end = cues[k + 1].end_ms;

        if next_start >= curr_end && next_start - curr_end >= MIN_INTER_CUE_GAP_MS {
            continue;
        }

        let mut curr_changed = false;
        let mut next_changed = false;

        let target_curr_end = next_start.saturating_sub(MIN_INTER_CUE_GAP_MS);
        if next_start >= MIN_INTER_CUE_GAP_MS
            && target_curr_end >= curr_start.saturating_add(MIN_GAP_PULLBACK_DURATION_MS)
        {
            if cues[k].end_ms != target_curr_end {
                cues[k].end_ms = target_curr_end;
                curr_changed = true;
            }
        } else {
            let needed = if next_start >= curr_end {
                MIN_INTER_CUE_GAP_MS - (next_start - curr_end)
            } else {
                (curr_end - next_start).saturating_add(MIN_INTER_CUE_GAP_MS)
            };

            let curr_dur = curr_end.saturating_sub(curr_start);
            let next_dur = next_end.saturating_sub(next_start);
            let left_slack = curr_dur.saturating_sub(MIN_GAP_SPLIT_DURATION_MS);
            let right_slack = next_dur.saturating_sub(MIN_GAP_SPLIT_DURATION_MS);

            let half = needed / 2;
            let mut left_cut = half.min(left_slack);
            let rem_after_left = needed.saturating_sub(left_cut);
            let right_cut = rem_after_left.min(right_slack);
            let rem_after_right = needed.saturating_sub(left_cut).saturating_sub(right_cut);
            if rem_after_right > 0 {
                left_cut = left_cut.saturating_add(rem_after_right.min(left_slack - left_cut));
            }

            if left_cut > 0 {
                cues[k].end_ms = curr_end.saturating_sub(left_cut);
                curr_changed = true;
            }
            if right_cut > 0 {
                cues[k + 1].start_ms = next_start.saturating_add(right_cut);
                next_changed = true;
            }
        }

        if curr_changed {
            compute_cue_metrics(&mut cues[k], rules);
        }
        if next_changed {
            compute_cue_metrics(&mut cues[k + 1], rules);
        }
    }
}

/// Groups `TimedWord`s into readable `SubtitleCue`s according to `rules`.
pub fn segment_words(words: &[TimedWord], rules: &SegmentRules) -> Vec<SubtitleCue> {
    let speaker_change_indices: Vec<usize> = words
        .iter()
        .enumerate()
        .filter_map(|(idx, word)| word.speaker_change.then_some(idx))
        .collect();
    segment_words_with_options(
        words,
        rules,
        &speaker_change_indices,
        rules.split_on_speaker_change,
        false,
    )
}

/// Groups `TimedWord`s into readable `SubtitleCue`s according to `rules`, optionally
/// forcing immediate cue breaks at `speaker_change_indices` (0-based indices into `words`).
pub fn segment_words_with_speaker_changes(
    words: &[TimedWord],
    rules: &SegmentRules,
    speaker_change_indices: &[usize],
    split_on_speaker_change: bool,
) -> Vec<SubtitleCue> {
    segment_words_with_options(
        words,
        rules,
        speaker_change_indices,
        split_on_speaker_change,
        false,
    )
}

/// Groups `TimedWord`s into readable `SubtitleCue`s according to `rules`, optionally
/// forcing immediate cue breaks at `speaker_change_indices` (0-based indices into `words`)
/// and optionally stripping non-lexical vocal hesitations (`remove_fillers`) before
/// mapping speaker-turn boundaries so speaker indices stay aligned.
pub fn segment_words_with_options(
    words: &[TimedWord],
    rules: &SegmentRules,
    speaker_change_indices: &[usize],
    split_on_speaker_change: bool,
    remove_fillers: bool,
) -> Vec<SubtitleCue> {
    segment_words_core(
        words,
        rules,
        speaker_change_indices,
        split_on_speaker_change,
        remove_fillers,
        &[],
        false,
    )
}

fn map_speaker_boundaries_to_word_indices(
    words: &[TimedWord],
    speaker_change_boundaries_ms: &[u64],
) -> Vec<usize> {
    let mut indices: Vec<usize> = words
        .iter()
        .enumerate()
        .filter_map(|(idx, word)| (idx > 0 && word.speaker_change).then_some(idx))
        .collect();

    for &b_ms in speaker_change_boundaries_ms {
        if let Some((idx, _)) = words.iter().enumerate().skip(1).find(|&(idx, w)| {
            w.start_ms >= b_ms
                || (w.start_ms.saturating_add(40) >= b_ms && words[idx - 1].end_ms <= b_ms)
        }) {
            if !indices.contains(&idx) {
                indices.push(idx);
            }
        }
    }
    indices.sort_unstable();
    indices
}

/// Segments `words` into `SubtitleCue`s and builds a `SubtitleProject`, honoring
/// `silence_windows`, `speaker_change_boundaries_ms`, and `dialogue_dashes`.
#[allow(clippy::too_many_arguments)]
pub fn segment_words_with_dialogue_dashes(
    job_id: &str,
    audio_path: &str,
    words: &[TimedWord],
    target_language: &str,
    rules: &SegmentRules,
    silence_windows: &[(u64, u64)],
    speaker_change_boundaries_ms: &[u64],
    dialogue_dashes: bool,
) -> Result<SubtitleProject> {
    let normalized_rules = normalize_rules(rules);
    let speaker_change_indices =
        map_speaker_boundaries_to_word_indices(words, speaker_change_boundaries_ms);
    let cues = segment_words_core(
        words,
        &normalized_rules,
        &speaker_change_indices,
        normalized_rules.split_on_speaker_change || dialogue_dashes,
        false,
        silence_windows,
        dialogue_dashes,
    );

    let audio_file_name = Path::new(audio_path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("audio.wav")
        .to_string();
    let duration_ms = words
        .iter()
        .map(|w| w.end_ms)
        .max()
        .unwrap_or(0)
        .max(cues.iter().map(|c| c.end_ms).max().unwrap_or(0));

    Ok(SubtitleProject {
        job_id: job_id.to_string(),
        audio_path: audio_path.to_string(),
        audio_file_name,
        duration_ms,
        detected_language: None,
        options: JobOptions {
            target_language: target_language.to_string(),
            segment_rules: normalized_rules,
            ..JobOptions::default()
        },
        words: words.to_vec(),
        cues,
        phase: JobPhase::Completed,
        completed_translation_batches: 0,
        topic_context: None,
        completed_translation_style: None,
        timeline_clips: Vec::new(),
        error_message: None,
        updated_at: chrono::Utc::now().to_rfc3339(),
        last_usage: None,
        matched_global_glossary_pack: None,
    })
}

fn segment_words_core(
    words: &[TimedWord],
    rules: &SegmentRules,
    speaker_change_indices: &[usize],
    split_on_speaker_change: bool,
    remove_fillers: bool,
    silence_windows: &[(u64, u64)],
    dialogue_dashes: bool,
) -> Vec<SubtitleCue> {
    let rules = normalize_rules(rules);

    let (working_words, raw_speaker_changes): (Vec<TimedWord>, Vec<bool>) = if remove_fillers {
        let mut tagged = words.to_vec();
        if split_on_speaker_change {
            for &idx in speaker_change_indices {
                if let Some(w) = tagged.get_mut(idx) {
                    w.speaker_change = true;
                }
            }
        } else {
            for w in &mut tagged {
                w.speaker_change = false;
            }
        }
        let stripped = collapse_spoken_stutters(&strip_vocal_hesitations(&tagged));
        let breaks = if split_on_speaker_change {
            stripped.iter().map(|w| w.speaker_change).collect()
        } else {
            vec![false; stripped.len()]
        };
        (stripped, breaks)
    } else {
        let mut breaks = vec![false; words.len()];
        if split_on_speaker_change {
            for (idx, w) in words.iter().enumerate() {
                if w.speaker_change {
                    breaks[idx] = true;
                }
            }
            for &idx in speaker_change_indices {
                if idx < breaks.len() {
                    breaks[idx] = true;
                }
            }
        }
        (words.to_vec(), breaks)
    };

    let mut cleaned_words = Vec::with_capacity(working_words.len());
    let mut effective_speaker_breaks = Vec::with_capacity(working_words.len());
    let mut pending_speaker_change = false;
    for (orig_idx, w) in working_words.into_iter().enumerate() {
        pending_speaker_change |= raw_speaker_changes[orig_idx];
        let trimmed = w.text.trim().to_string();
        if !trimmed.is_empty() {
            let mut cleaned = w;
            cleaned.end_ms = cleaned.end_ms.max(cleaned.start_ms);
            cleaned.text = trimmed;
            cleaned_words.push(cleaned);
            effective_speaker_breaks.push(pending_speaker_change);
            pending_speaker_change = false;
        }
    }

    if cleaned_words.is_empty() {
        return Vec::new();
    }
    effective_speaker_breaks[0] = false;

    let max_total_chars = (rules.max_chars_per_line.max(1) * rules.max_lines.max(1)) as usize;
    let mut cues_with_meta: Vec<CueWithMeta> = Vec::new();
    let mut start_idx = 0;

    while start_idx < cleaned_words.len() {
        // Bound the current cue candidate strictly to the active speaker's turn so
        // lookahead, leading-conjunction attachment, and hard-limit lookback never
        // cross a speaker-change boundary.
        let turn_end = ((start_idx + 1)..cleaned_words.len())
            .find(|&idx| effective_speaker_breaks[idx])
            .unwrap_or(cleaned_words.len());
        let turn_words = &cleaned_words[..turn_end];

        let mut cue_start_ms = turn_words[start_idx].start_ms;
        let mut last_fit_idx = start_idx;
        let mut char_len = turn_words[start_idx].text.chars().count();
        let mut hit_hard_limit = false;
        let mut attached_leading_conj: Option<String> = None;
        let mut rolled_back_at_clause_boundary = false;

        for i in start_idx..turn_end {
            if i > start_idx {
                let added_chars = 1 + turn_words[i].text.chars().count();
                let candidate_chars = char_len + added_chars;
                let candidate_duration = turn_words[i].end_ms.saturating_sub(cue_start_ms);

                if candidate_chars > max_total_chars || candidate_duration > rules.max_duration_ms {
                    hit_hard_limit = true;
                    break;
                }
                char_len = candidate_chars;
                last_fit_idx = i;
            }

            let next_word = turn_words.get(i + 1);
            let gap = next_word.map_or(0, |nw| nw.start_ms.saturating_sub(turn_words[i].end_ms));

            // Suppress premature break when cue consists solely of one leading
            // conjunction/filler followed within the hesitation window by a
            // same-speaker continuation.
            if i == start_idx && is_leading_conjunction_or_filler(&turn_words[i].text) {
                if let Some(nw) = next_word {
                    if should_attach_leading_conjunction(&turn_words[i].text, &nw.text) {
                        if gap <= LEADING_CONJ_HESITATION_WINDOW_MS {
                            let cleaned_conj =
                                clean_attached_leading_conjunction(&turn_words[i].text, &nw.text);
                            char_len = cleaned_conj.chars().count();
                            cue_start_ms = tighten_leading_conjunction_start(
                                turn_words[i].start_ms,
                                turn_words[i].end_ms,
                                nw.start_ms,
                            );
                            attached_leading_conj = Some(cleaned_conj);
                            continue;
                        }
                        // Pause exceeds hesitation window (> 2.2s): keep standalone.
                        last_fit_idx = i;
                        hit_hard_limit = false;
                        break;
                    }
                } else {
                    // End of speaker turn or transcript.
                    last_fit_idx = i;
                    hit_hard_limit = false;
                    break;
                }
            }

            // Priority 1: Break immediately on sentence-ending punctuation
            if ends_with_sentence_punct(&turn_words[i].text) {
                last_fit_idx = i;
                hit_hard_limit = false;
                break;
            }

            // Priority 2/3: Break on clause punctuation or inter-segment pauses
            // without leaving dangling function words or tiny orphan fragments.
            if let Some(next_word) = next_word {
                let candidate_duration = turn_words[i].end_ms.saturating_sub(cue_start_ms);

                if ends_with_clause_punct(&turn_words[i].text)
                    && !is_dangling_or_bound_prefix(&turn_words[i].text)
                {
                    let rem_sentence = distance_to_next_sentence_end(
                        turn_words,
                        i + 1,
                        max_total_chars.max(COMMA_EARLY_SPLIT_MIN_REM_CHARS),
                    );
                    let long_sentence_comma_split = char_len + 1 + rem_sentence > max_total_chars
                        && char_len >= COMMA_EARLY_SPLIT_MIN_PREFIX_CHARS
                        && rem_sentence >= COMMA_EARLY_SPLIT_MIN_REM_CHARS;
                    let sentence_fits_short_pause = gap < UNFINISHED_CONTINUATION_COALESCE_MAX_GAP_MS
                        && remaining_sentence_fits_in_cue(
                            turn_words,
                            i,
                            char_len,
                            cue_start_ms,
                            max_total_chars,
                            rules.max_duration_ms,
                        );

                    if long_sentence_comma_split
                        || (!sentence_fits_short_pause
                            && ((char_len >= 14
                                && candidate_duration >= 900
                                && gap >= INTER_SEGMENT_PAUSE_MS)
                                || gap >= 380))
                    {
                        last_fit_idx = i;
                        hit_hard_limit = false;
                        break;
                    }
                }

                // If a hard pause follows a trailing unpunctuated clause/question starter
                // immediately after sentence/clause punctuation (e.g. "Okay, alright, what" + 520ms),
                // roll back cleanly to the punctuation boundary so the starter opens the next cue.
                if is_dangling_function_word(&turn_words[i].text)
                    && gap >= HARD_PAUSE_MS
                    && i > start_idx
                    && !(i == start_idx + 1 && attached_leading_conj.is_some())
                    && (ends_with_sentence_punct(&turn_words[i - 1].text)
                        || ends_with_clause_punct(&turn_words[i - 1].text))
                    && !ends_with_sentence_punct(&turn_words[i].text)
                    && !ends_with_clause_punct(&turn_words[i].text)
                    && slice_char_len(&turn_words[start_idx..=(i - 1)]) >= 4
                {
                    last_fit_idx = i - 1;
                    hit_hard_limit = false;
                    rolled_back_at_clause_boundary = true;
                    break;
                }

                if !is_dangling_or_bound_prefix(&turn_words[i].text)
                    && gap >= INTER_SEGMENT_PAUSE_MS
                {
                    let next_is_closing_word = (ends_with_clause_punct(&next_word.text)
                        || ends_with_sentence_punct(&next_word.text))
                        && (char_len + 1 + next_word.text.chars().count()) <= max_total_chars
                        && next_word.end_ms.saturating_sub(cue_start_ms) <= rules.max_duration_ms;

                    if !next_is_closing_word {
                        let next_chunk_len =
                            distance_to_next_natural_break(turn_words, i + 1, max_total_chars);
                        let would_overflow_next =
                            char_len + 1 + next_chunk_len > max_total_chars;
                        let words_in_cue = i - start_idx + 1;
                        let single_short = words_in_cue == 1 && char_len < 8;
                        let next_is_cont = is_continuation_starter(&next_word.text);
                        let sentence_fits_short_pause = gap
                            < UNFINISHED_CONTINUATION_COALESCE_MAX_GAP_MS
                            && remaining_sentence_fits_in_cue(
                                turn_words,
                                i,
                                char_len,
                                cue_start_ms,
                                max_total_chars,
                                rules.max_duration_ms,
                            );

                        if would_overflow_next
                            || (!sentence_fits_short_pause
                                && !single_short
                                && !(next_is_cont && gap < 1100)
                                && ((char_len >= 26 && candidate_duration >= 1200)
                                    || gap >= HARD_PAUSE_MS))
                        {
                            last_fit_idx = i;
                            hit_hard_limit = false;
                            break;
                        }
                    }
                }
            }
        }

        // If we stopped because adding the next word would exceed max chars or max duration,
        // look back within start_idx..=last_fit_idx for a balanced prepositional/clause break
        // so we don't strand a 1-2 word tail like "of an accident." on the next cue.
        let mut end_idx = last_fit_idx;
        if hit_hard_limit && last_fit_idx > start_idx {
            let rem =
                distance_to_next_natural_break(turn_words, last_fit_idx + 1, max_total_chars);
            let balanced_mid_split = if rem < 24 && max_total_chars >= 36 {
                let target_half = (char_len + rem) / 2;
                let mut best_idx: Option<usize> = None;
                let mut best_score = isize::MAX;
                let search_end = if ends_with_clause_punct(&turn_words[last_fit_idx].text)
                    && rem >= COMMA_EARLY_SPLIT_MIN_REM_CHARS
                {
                    last_fit_idx
                } else {
                    last_fit_idx - 1
                };
                for idx in start_idx..=search_end {
                    if is_dangling_or_bound_prefix(&turn_words[idx].text) {
                        continue;
                    }
                    let prefix_len = slice_char_len(&turn_words[start_idx..=idx]);
                    if prefix_len < 24 {
                        continue;
                    }
                    let tail_len = if idx == last_fit_idx {
                        rem
                    } else {
                        slice_char_len(&turn_words[(idx + 1)..=last_fit_idx]) + 1 + rem
                    };
                    let clause_bonus = if ends_with_clause_punct(&turn_words[idx].text)
                        && tail_len >= COMMA_EARLY_SPLIT_MIN_REM_CHARS
                    {
                        CLAUSE_PUNCT_SPLIT_BONUS
                    } else {
                        0
                    };
                    let cont_bonus = if turn_words
                        .get(idx + 1)
                        .is_some_and(|w| is_continuation_starter(&w.text))
                    {
                        10
                    } else {
                        0
                    };
                    let bonus = clause_bonus + cont_bonus;
                    let score = (prefix_len as isize - target_half as isize).abs() - bonus;
                    if score < best_score {
                        best_score = score;
                        best_idx = Some(idx);
                    }
                }
                best_idx
            } else {
                None
            };

            if let Some(mid_idx) = balanced_mid_split {
                end_idx = mid_idx;
            } else {
                let min_clause_prefix_chars = if max_total_chars >= 36 {
                    (max_total_chars / 4).max(18)
                } else {
                    (max_total_chars / 3).max(1)
                };
                let min_prefix_chars = if max_total_chars >= 36 {
                    (max_total_chars / 3).max(18)
                } else {
                    (max_total_chars / 3).max(1)
                };

                if let Some(clause_idx) = (start_idx..=last_fit_idx).rev().find(|&idx| {
                    ends_with_clause_punct(&turn_words[idx].text)
                        && !is_dangling_or_bound_prefix(&turn_words[idx].text)
                        && slice_char_len(&turn_words[start_idx..=idx]) >= min_clause_prefix_chars
                }) {
                    end_idx = clause_idx;
                } else if let Some(pause_idx) = (start_idx..last_fit_idx).rev().find(|&idx| {
                    turn_words[idx + 1]
                        .start_ms
                        .saturating_sub(turn_words[idx].end_ms)
                        >= SOFT_PAUSE_THRESHOLD_MS
                        && !is_dangling_or_bound_prefix(&turn_words[idx].text)
                        && slice_char_len(&turn_words[start_idx..=idx]) >= min_prefix_chars
                }) {
                    end_idx = pause_idx;
                } else if is_dangling_or_bound_prefix(&turn_words[last_fit_idx].text) {
                    if let Some(non_dangling) = (start_idx..last_fit_idx)
                        .rev()
                        .take(4)
                        .find(|&idx| !is_dangling_or_bound_prefix(&turn_words[idx].text))
                    {
                        end_idx = non_dangling;
                    }
                }
            }
        }

        // General Structural Rollback Rule: never strand a single unpunctuated word (or a
        // 2-word `<clause-punct> <starter/conjunction> <word>` tail) at the end of a cue
        // when speech continues in the same turn.
        // Complete closing vocatives (e.g. "Hvala ti, brate.") remain intact because the trailing
        // word carries terminal punctuation.
        if end_idx > start_idx
            && end_idx + 1 < turn_end
            && !(end_idx == start_idx + 1 && attached_leading_conj.is_some())
            && (ends_with_sentence_punct(&cleaned_words[end_idx - 1].text)
                || ends_with_clause_punct(&cleaned_words[end_idx - 1].text))
            && !ends_with_sentence_punct(&cleaned_words[end_idx].text)
            && !ends_with_clause_punct(&cleaned_words[end_idx].text)
            && slice_char_len(&cleaned_words[start_idx..=(end_idx - 1)]) >= 4
        {
            end_idx -= 1;
            rolled_back_at_clause_boundary = true;
        } else if end_idx >= start_idx + 2
            && end_idx + 1 < turn_end
            && !(end_idx == start_idx + 2 && attached_leading_conj.is_some())
            && ends_with_clause_punct(&cleaned_words[end_idx - 2].text)
            && is_dangling_function_word(&cleaned_words[end_idx - 1].text)
            && !ends_with_sentence_punct(&cleaned_words[end_idx - 1].text)
            && !ends_with_clause_punct(&cleaned_words[end_idx - 1].text)
            && !ends_with_sentence_punct(&cleaned_words[end_idx].text)
            && !ends_with_clause_punct(&cleaned_words[end_idx].text)
            && slice_char_len(&cleaned_words[start_idx..=(end_idx - 2)]) >= 8
        {
            end_idx -= 2;
            rolled_back_at_clause_boundary = true;
        }

        // Bound-prefix safety net: never end a cue on a separated bound prefix token when
        // the stem immediately follows in the same speaker turn.
        if end_idx > start_idx
            && end_idx + 1 < turn_end
            && is_bound_prefix_token(&cleaned_words[end_idx].text)
        {
            end_idx -= 1;
        }

        let raw_text = if end_idx > start_idx {
            if let Some(ref cleaned_conj) = attached_leading_conj {
                let mut parts = Vec::with_capacity(end_idx - start_idx + 1);
                parts.push(cleaned_conj.as_str());
                parts.extend(
                    cleaned_words[(start_idx + 1)..=end_idx]
                        .iter()
                        .map(|w| w.text.as_str()),
                );
                parts.join(" ")
            } else {
                cleaned_words[start_idx..=end_idx]
                    .iter()
                    .map(|w| w.text.as_str())
                    .collect::<Vec<_>>()
                    .join(" ")
            }
        } else {
            cleaned_words[start_idx].text.clone()
        };

        let wrapped_text =
            wrap_balanced_lines(&raw_text, rules.max_chars_per_line, rules.max_lines);

        let start_ms = if end_idx > start_idx && attached_leading_conj.is_some() {
            cue_start_ms
        } else {
            cleaned_words[start_idx].start_ms
        };
        let speech_end_ms = cleaned_words[end_idx].end_ms;
        let max_allowed_end = start_ms
            .saturating_add(rules.max_duration_ms)
            .max(speech_end_ms);
        let desired_min_end = start_ms.saturating_add(rules.min_duration_ms);
        let (bridge_threshold_ms, hold_ms) = match rules.preset {
            SegmentPreset::Reels => (SHORT_SILENCE_BRIDGE_REELS_MS, POST_SPEECH_HOLD_REELS_MS),
            SegmentPreset::Standard | SegmentPreset::Custom => {
                (SHORT_SILENCE_BRIDGE_MS, POST_SPEECH_HOLD_MS)
            }
        };
        let desired_comfort_end = speech_end_ms
            .saturating_add(hold_ms)
            .max(desired_min_end)
            .min(max_allowed_end);

        let end_ms = if let Some(next_word) = cleaned_words.get(end_idx + 1) {
            let silence_gap_ms = next_word.start_ms.saturating_sub(speech_end_ms);
            if silence_gap_ms <= bridge_threshold_ms {
                // Short silence: bridge while keeping at least MIN_INTER_CUE_GAP_MS (80 ms) clearance
                let bridge_cap = next_word.start_ms.saturating_sub(MIN_INTER_CUE_GAP_MS);
                bridge_cap.min(max_allowed_end).max(speech_end_ms)
            } else {
                // Longer pause: extend by post-speech comfort hold / min_duration, then leave a clear blank gap before the next cue
                let safe_cap = next_word
                    .start_ms
                    .saturating_sub(MIN_PAUSE_CLEAR_GAP_MS)
                    .max(speech_end_ms);
                desired_comfort_end.min(safe_cap).max(speech_end_ms)
            }
        } else {
            desired_comfort_end
        };

        let asr_stats = AsrConfidenceStats::from_words(&cleaned_words[start_idx..=end_idx]);
        let mut cue = SubtitleCue {
            id: (cues_with_meta.len() + 1) as u32,
            start_ms,
            end_ms,
            source_text: wrapped_text,
            translated_text: String::new(),
            translated_variants: std::collections::BTreeMap::new(),
            cps: 0.0,
            warnings: Vec::new(),
            asr_confidence: None,
            low_confidence_words: Vec::new(),
        };
        asr_stats.apply_to_cue(&mut cue);
        compute_cue_metrics(&mut cue, &rules);
        cues_with_meta.push(CueWithMeta {
            cue,
            speech_end_ms,
            starts_new_speaker: effective_speaker_breaks[start_idx],
            rolled_back_at_clause_boundary,
            asr_stats,
        });

        start_idx = end_idx + 1;
    }

    let meta =
        merge_isolated_leading_conjunction_cues_meta(cues_with_meta, &rules, max_total_chars);
    let meta = deduplicate_consecutive_asr_echoes_meta(meta, &rules, silence_windows);
    let meta = coalesce_same_speaker_micro_cues_meta(meta, &rules, silence_windows);
    let speaker_flags: Vec<bool> = meta.iter().map(|m| m.starts_new_speaker).collect();
    let mut cues: Vec<SubtitleCue> = meta.into_iter().map(|m| m.cue).collect();
    apply_dialogue_dashes_with_flags(&mut cues, &speaker_flags, &rules, dialogue_dashes);
    enforce_min_inter_cue_gap(&mut cues, &rules);
    for (idx, cue) in cues.iter_mut().enumerate() {
        cue.id = (idx + 1) as u32;
    }
    cues
}

fn normalize_wrap_token(word: &str) -> String {
    word.trim_matches(|c: char| !c.is_alphanumeric())
        .replace('’', "'")
        .to_lowercase()
}

fn starts_with_uppercase_alpha(word: &str) -> bool {
    let trimmed = word.trim_start_matches(['"', '\'', '„', '“', '‘', '«', '(', '[']);
    trimmed
        .chars()
        .next()
        .is_some_and(|c| c.is_alphabetic() && c.is_uppercase())
}

fn is_wrap_negation(clean: &str) -> bool {
    matches!(
        clean,
        "ne" | "ni"
            | "niti"
            | "nije"
            | "nisam"
            | "nisi"
            | "nismo"
            | "niste"
            | "nisu"
            | "neću"
            | "necu"
            | "nećeš"
            | "neces"
            | "neće"
            | "nece"
            | "nećemo"
            | "necemo"
            | "nećete"
            | "necete"
            | "nemoj"
            | "nemojte"
            | "nemam"
            | "nema"
            | "nemaju"
            | "не"
            | "ни"
            | "нити"
            | "није"
            | "нисам"
            | "ниси"
            | "нисмо"
            | "нисте"
            | "нису"
            | "нећу"
            | "нећеш"
            | "неће"
            | "нећемо"
            | "нећете"
            | "немој"
            | "немојте"
            | "немам"
            | "нема"
            | "немају"
            | "not"
            | "no"
            | "never"
            | "don't"
            | "doesn't"
            | "didn't"
            | "won't"
            | "wouldn't"
            | "can't"
            | "cannot"
            | "couldn't"
            | "shouldn't"
            | "isn't"
            | "aren't"
            | "wasn't"
            | "weren't"
            | "haven't"
            | "hasn't"
            | "hadn't"
    )
}

fn is_wrap_preposition_or_article(clean: &str) -> bool {
    matches!(
        clean,
        "u" | "na"
            | "za"
            | "sa"
            | "s"
            | "od"
            | "do"
            | "iz"
            | "o"
            | "po"
            | "pri"
            | "ka"
            | "k"
            | "uz"
            | "niz"
            | "nad"
            | "pod"
            | "pred"
            | "među"
            | "medju"
            | "kroz"
            | "kod"
            | "bez"
            | "osim"
            | "prema"
            | "protiv"
            | "oko"
            | "posle"
            | "pre"
            | "у"
            | "на"
            | "за"
            | "са"
            | "с"
            | "од"
            | "до"
            | "из"
            | "о"
            | "по"
            | "при"
            | "ка"
            | "к"
            | "уз"
            | "низ"
            | "над"
            | "под"
            | "пред"
            | "међу"
            | "кроз"
            | "код"
            | "без"
            | "осим"
            | "према"
            | "против"
            | "око"
            | "после"
            | "пре"
            | "a"
            | "an"
            | "the"
            | "in"
            | "on"
            | "at"
            | "to"
            | "of"
            | "for"
            | "with"
            | "from"
            | "by"
            | "into"
            | "onto"
            | "upon"
            | "about"
            | "against"
            | "between"
            | "through"
            | "during"
            | "without"
            | "within"
            | "under"
            | "over"
    )
}

fn is_wrap_auxiliary_or_enclitic(clean: &str) -> bool {
    matches!(
        clean,
        "sam" | "si"
            | "je"
            | "smo"
            | "ste"
            | "su"
            | "ću"
            | "cu"
            | "ćeš"
            | "ces"
            | "će"
            | "ce"
            | "ćemo"
            | "cemo"
            | "ćete"
            | "cete"
            | "bih"
            | "bi"
            | "bismo"
            | "biste"
            | "se"
            | "li"
            | "bio"
            | "bila"
            | "bilo"
            | "bili"
            | "bile"
            | "сам"
            | "си"
            | "је"
            | "смо"
            | "сте"
            | "су"
            | "ћу"
            | "ћеш"
            | "ће"
            | "ћемо"
            | "ћете"
            | "бих"
            | "би"
            | "бисмо"
            | "бисте"
            | "се"
            | "ли"
            | "био"
            | "била"
            | "било"
            | "били"
            | "биле"
            | "is"
            | "am"
            | "are"
            | "was"
            | "were"
            | "be"
            | "been"
            | "being"
            | "has"
            | "have"
            | "had"
            | "do"
            | "does"
            | "did"
            | "will"
            | "would"
            | "shall"
            | "should"
            | "can"
            | "could"
            | "may"
            | "might"
            | "must"
    )
}

fn is_wrap_conjunction(clean: &str) -> bool {
    matches!(
        clean,
        "i" | "a"
            | "ali"
            | "ili"
            | "da"
            | "pa"
            | "te"
            | "jer"
            | "što"
            | "sto"
            | "ako"
            | "dok"
            | "kad"
            | "kada"
            | "nego"
            | "već"
            | "vec"
            | "kako"
            | "gde"
            | "gdje"
            | "koji"
            | "koja"
            | "koje"
            | "čiji"
            | "ciji"
            | "и"
            | "а"
            | "али"
            | "или"
            | "да"
            | "па"
            | "те"
            | "јер"
            | "што"
            | "ако"
            | "док"
            | "кад"
            | "када"
            | "него"
            | "већ"
            | "како"
            | "где"
            | "гдје"
            | "који"
            | "која"
            | "које"
            | "чији"
            | "and"
            | "or"
            | "but"
            | "so"
            | "yet"
            | "nor"
            | "that"
            | "which"
            | "who"
            | "whom"
            | "whose"
            | "where"
            | "when"
            | "while"
            | "because"
            | "although"
            | "since"
            | "until"
            | "unless"
            | "if"
            | "whether"
    )
}

fn is_wrap_pronoun(clean: &str) -> bool {
    matches!(
        clean,
        "ja" | "ti"
            | "on"
            | "ona"
            | "ono"
            | "mi"
            | "vi"
            | "oni"
            | "one"
            | "moj"
            | "moja"
            | "moje"
            | "tvoj"
            | "tvoja"
            | "tvoje"
            | "njegov"
            | "njen"
            | "naš"
            | "nas"
            | "vaš"
            | "vas"
            | "njihov"
            | "svoj"
            | "svoja"
            | "svoje"
            | "ovaj"
            | "ova"
            | "ovo"
            | "taj"
            | "ta"
            | "to"
            | "onaj"
            | "mu"
            | "joj"
            | "ga"
            | "ih"
            | "nam"
            | "vam"
            | "ја"
            | "ти"
            | "он"
            | "она"
            | "оно"
            | "ми"
            | "ви"
            | "они"
            | "оне"
            | "мој"
            | "моја"
            | "моје"
            | "твој"
            | "твоја"
            | "твоје"
            | "његов"
            | "њен"
            | "наш"
            | "ваш"
            | "њихов"
            | "свој"
            | "своја"
            | "своје"
            | "овај"
            | "ова"
            | "ово"
            | "тај"
            | "та"
            | "то"
            | "онај"
            | "му"
            | "јој"
            | "га"
            | "их"
            | "нам"
            | "вам"
            | "i"
            | "you"
            | "he"
            | "she"
            | "it"
            | "we"
            | "they"
            | "my"
            | "your"
            | "his"
            | "her"
            | "its"
            | "our"
            | "their"
            | "this"
            | "that"
            | "these"
            | "those"
    )
}

fn is_sentence_opening_non_name(clean: &str) -> bool {
    matches!(
        clean,
        "danas"
            | "sada"
            | "sad"
            | "ovde"
            | "ovdje"
            | "tamo"
            | "tada"
            | "tad"
            | "kada"
            | "kad"
            | "ali"
            | "međutim"
            | "medjutim"
            | "ipak"
            | "dakle"
            | "zato"
            | "potom"
            | "zatim"
            | "onda"
            | "juče"
            | "juce"
            | "sutra"
            | "uvek"
            | "uvijek"
            | "nikad"
            | "nikada"
            | "možda"
            | "mozda"
            | "naravno"
            | "zapravo"
            | "inače"
            | "inace"
            | "dok"
            | "ako"
            | "pošto"
            | "posto"
            | "iako"
            | "čim"
            | "cim"
            | "već"
            | "vec"
            | "samo"
            | "čak"
            | "cak"
            | "baš"
            | "bas"
            | "i"
            | "a"
            | "pa"
            | "da"
            | "ne"
            | "ovaj"
            | "ova"
            | "ovo"
            | "taj"
            | "ta"
            | "to"
            | "onaj"
            | "ona"
            | "ono"
            | "on"
            | "mi"
            | "vi"
            | "oni"
            | "one"
            | "ja"
            | "ti"
            | "svi"
            | "sve"
            | "neko"
            | "niko"
            | "šta"
            | "sta"
            | "ko"
            | "kako"
            | "zašto"
            | "zasto"
            | "gde"
            | "gdje"
            | "koliko"
            | "данас"
            | "сада"
            | "сад"
            | "овде"
            | "овдје"
            | "тамо"
            | "тада"
            | "тад"
            | "када"
            | "кад"
            | "али"
            | "међутим"
            | "ипак"
            | "дакле"
            | "зато"
            | "потом"
            | "затим"
            | "онда"
            | "јуче"
            | "сутра"
            | "увек"
            | "увијек"
            | "никад"
            | "никада"
            | "можда"
            | "наравно"
            | "заправо"
            | "иначе"
            | "док"
            | "ако"
            | "пошто"
            | "иако"
            | "чим"
            | "већ"
            | "само"
            | "чак"
            | "баш"
            | "и"
            | "а"
            | "па"
            | "да"
            | "не"
            | "овај"
            | "ова"
            | "ово"
            | "тај"
            | "та"
            | "то"
            | "онај"
            | "она"
            | "оно"
            | "он"
            | "ми"
            | "ви"
            | "они"
            | "оне"
            | "ја"
            | "ти"
            | "сви"
            | "све"
            | "неко"
            | "нико"
            | "шта"
            | "ко"
            | "како"
            | "зашто"
            | "где"
            | "гдје"
            | "колико"
            | "when"
            | "today"
            | "tomorrow"
            | "yesterday"
            | "here"
            | "there"
            | "then"
            | "now"
            | "however"
            | "therefore"
            | "meanwhile"
            | "otherwise"
            | "suddenly"
            | "actually"
            | "maybe"
            | "perhaps"
            | "always"
            | "never"
            | "often"
            | "sometimes"
            | "already"
            | "still"
            | "just"
            | "only"
            | "even"
            | "also"
            | "but"
            | "and"
            | "or"
            | "so"
            | "yet"
            | "because"
            | "although"
            | "though"
            | "while"
            | "since"
            | "until"
            | "unless"
            | "if"
            | "whether"
            | "after"
            | "before"
            | "during"
            | "why"
            | "how"
            | "what"
            | "where"
            | "who"
            | "this"
            | "that"
            | "these"
            | "those"
            | "they"
            | "we"
            | "he"
            | "she"
            | "it"
            | "you"
            | "everyone"
            | "someone"
            | "nobody"
            | "finally"
            | "first"
            | "next"
            | "later"
    )
}

fn is_proper_name_pair(words: &[&str], k: usize, prev_clean: &str) -> bool {
    if k == 0 || k >= words.len() {
        return false;
    }
    if !starts_with_uppercase_alpha(words[k - 1]) || !starts_with_uppercase_alpha(words[k]) {
        return false;
    }
    let is_sentence_start = k == 1 || ends_with_sentence_punct(words[k - 2]);
    !(is_sentence_start && is_sentence_opening_non_name(prev_clean))
}

fn linguistic_split_penalty(words: &[&str], k: usize) -> i64 {
    if k == 0 || k >= words.len() {
        return 0;
    }
    let prev = words[k - 1];
    if prev == "-" || prev == "–" || prev == "—" {
        return 100;
    }
    if ends_with_sentence_punct(prev) || ends_with_clause_punct(prev) {
        return 0;
    }
    let clean = normalize_wrap_token(prev);
    let mut penalty: i64 = 0;
    if k >= 2 && ends_with_clause_punct(words[k - 2]) {
        penalty = penalty.max(32);
    }
    if is_bound_prefix_token(prev) {
        penalty = penalty.max(2_500);
    }
    if is_wrap_negation(&clean) {
        penalty = penalty.max(42);
    }
    if is_wrap_preposition_or_article(&clean) {
        penalty = penalty.max(38);
    }
    if is_proper_name_pair(words, k, &clean) {
        penalty = penalty.max(36);
    }
    if is_wrap_auxiliary_or_enclitic(&clean) {
        penalty = penalty.max(34);
    }
    if is_wrap_conjunction(&clean) {
        penalty = penalty.max(30);
    }
    if is_wrap_pronoun(&clean) {
        penalty = penalty.max(28);
    }
    penalty
}

fn punct_break_bonus(word: &str) -> i64 {
    if ends_with_sentence_punct(word) {
        14
    } else if ends_with_clause_punct(word) {
        10
    } else {
        0
    }
}

fn solve_exact_line_count_dp(
    prefix_chars: &[usize],
    boundary_costs: &[i64],
    total_single_line_chars: usize,
    max_chars: usize,
    line_count: usize,
    first_line_overhead: usize,
) -> (i64, Vec<usize>) {
    let n = prefix_chars.len() - 1;
    let l = line_count as i64;
    let total_lines_chars =
        (total_single_line_chars + first_line_overhead - (line_count - 1)) as i64;
    let max_chars_i64 = max_chars as i64;

    let line_len = |a: usize, b: usize| -> i64 {
        ((prefix_chars[b] - prefix_chars[a]) + (b - a - 1)) as i64
            + if a == 0 {
                first_line_overhead as i64
            } else {
                0
            }
    };

    let inf_ov = i64::MAX / 4;
    let inf_sc = i64::MAX / 4;

    // dp_ov[r][i], dp_sc[r][i]: optimal (total_overflow, scaled_score) for words[i..n] in r lines.
    let mut dp_ov = vec![vec![inf_ov; n + 1]; line_count + 1];
    let mut dp_sc = vec![vec![inf_sc; n + 1]; line_count + 1];
    let mut next_split = vec![vec![n; n + 1]; line_count + 1];

    // Base case: r = 1 (words[i..n] on a single line)
    for i in 0..n {
        let len = line_len(i, n);
        let ov = (len - max_chars_i64).max(0);
        let balance = (l * len - total_lines_chars).abs();
        dp_ov[1][i] = ov;
        dp_sc[1][i] = ov * 1000 * l + balance;
        next_split[1][i] = n;
    }

    // Transitions: r = 2..=line_count
    for r in 2..=line_count {
        let i_start = if r == line_count { 0 } else { 1 };
        let i_end = if r == line_count { 0 } else { n - r };
        for i in i_start..=i_end {
            let mut best_ov = inf_ov;
            let mut best_sc = inf_sc;
            let mut best_k = i + 1;

            for k in (i + 1)..=(n - (r - 1)) {
                let tail_ov = dp_ov[r - 1][k];
                if tail_ov >= inf_ov {
                    continue;
                }
                let len = line_len(i, k);
                let ov = (len - max_chars_i64).max(0);
                let prefix_break_ov = if boundary_costs[k] >= 2_500 { 10 } else { 0 };
                let balance = (l * len - total_lines_chars).abs();
                let cand_ov = ov + prefix_break_ov + tail_ov;
                let cand_sc = ov * 1000 * l + balance + boundary_costs[k] * l + dp_sc[r - 1][k];

                if cand_ov < best_ov || (cand_ov == best_ov && cand_sc < best_sc) {
                    best_ov = cand_ov;
                    best_sc = cand_sc;
                    best_k = k;
                }
            }

            dp_ov[r][i] = best_ov;
            dp_sc[r][i] = best_sc;
            next_split[r][i] = best_k;
        }
    }

    let mut splits = Vec::with_capacity(line_count - 1);
    let mut cur = 0usize;
    for r in (2..=line_count).rev() {
        let k = next_split[r][cur];
        splits.push(k);
        cur = k;
    }

    (dp_ov[line_count][0], splits)
}

/// Balances text with an optional first-line prefix (such as `"- "` dialogue dashes),
/// accounting for the prefix character count during `max_chars_per_line` DP wrapping.
pub fn wrap_balanced_lines_with_prefix(
    prefix: &str,
    text: &str,
    max_chars_per_line: u32,
    max_lines: u32,
) -> String {
    let words: Vec<&str> = text.split_whitespace().collect();
    if words.is_empty() {
        return String::new();
    }

    let prefix_chars_len = prefix.chars().count();
    let single_line = words.join(" ");
    let single_line_chars = single_line.chars().count();
    let max_chars = max_chars_per_line.max(1) as usize;
    let clamped_max_lines = max_lines.clamp(1, 4) as usize;

    if clamped_max_lines <= 1
        || single_line_chars + prefix_chars_len <= max_chars
        || words.len() == 1
    {
        return format!("{prefix}{single_line}");
    }

    let n = words.len();
    let effective_max_lines = clamped_max_lines.min(n);

    let mut prefix_chars = Vec::with_capacity(n + 1);
    prefix_chars.push(0usize);
    for w in &words {
        let prev = *prefix_chars.last().unwrap_or(&0);
        prefix_chars.push(prev + w.chars().count());
    }

    let mut boundary_costs = vec![0i64; n];
    for k in 1..n {
        boundary_costs[k] = linguistic_split_penalty(&words, k) - punct_break_bonus(words[k - 1]);
    }

    let mut best_overflow = i64::MAX;
    let mut best_splits: Vec<usize> = Vec::new();

    for line_count in 2..=effective_max_lines {
        let (ov, splits) = solve_exact_line_count_dp(
            &prefix_chars,
            &boundary_costs,
            single_line_chars,
            max_chars,
            line_count,
            prefix_chars_len,
        );
        if ov < best_overflow {
            best_overflow = ov;
            best_splits = splits;
            if ov == 0 {
                break;
            }
        }
    }

    let mut lines = Vec::with_capacity(best_splits.len() + 1);
    let mut start = 0usize;
    for (idx, end) in best_splits.into_iter().enumerate() {
        if idx == 0 && !prefix.is_empty() {
            lines.push(format!("{prefix}{}", words[start..end].join(" ")));
        } else {
            lines.push(words[start..end].join(" "));
        }
        start = end;
    }
    if lines.is_empty() && !prefix.is_empty() {
        lines.push(format!("{prefix}{}", words[start..].join(" ")));
    } else {
        lines.push(words[start..].join(" "));
    }
    lines.join("\n")
}

/// Balances text into at most `max_lines` (`1..=4`) linguistically-clean lines using
/// exact dynamic programming (minimizing overflow first, then smallest feasible line count,
/// then length balance + linguistic split penalties - punctuation break bonuses).
/// Behaviorally 1:1 identical to TypeScript `wrapBalancedLines`.
pub fn wrap_balanced_lines(text: &str, max_chars_per_line: u32, max_lines: u32) -> String {
    wrap_balanced_lines_with_prefix("", text, max_chars_per_line, max_lines)
}

/// Computes `cue.cps` (rounded to 1 decimal place) and populates `cue.warnings` using
/// the canonical warning IDs (`"critical_cps"`, `"high_cps"`, `"line_too_long"`,
/// `"too_many_lines"`, `"duration_too_short"`, `"duration_too_long"`), while preserving
/// existing `"low_asr_confidence"` and `"translation_fallback"` warnings.
pub fn compute_cue_metrics(cue: &mut SubtitleCue, rules: &SegmentRules) {
    let preserve_low_asr = cue.warnings.iter().any(|w| w == LOW_ASR_CONFIDENCE_WARNING);
    let preserve_translation_fallback = cue
        .warnings
        .iter()
        .any(|w| w == TRANSLATION_FALLBACK_WARNING);

    let raw_visible = if !cue.translated_text.trim().is_empty() {
        cue.translated_text.as_str()
    } else {
        cue.source_text.as_str()
    };
    let normalized = raw_visible.replace("\r\n", "\n").replace('\r', "\n");
    let visible = normalized.trim();

    let char_count = visible.chars().filter(|&c| c != '\n').count();
    let duration_ms = cue.end_ms.saturating_sub(cue.start_ms);

    let cps = if duration_ms == 0 {
        if char_count > 0 {
            999.0
        } else {
            0.0
        }
    } else {
        let raw = (char_count as f64) / (duration_ms as f64 / 1000.0);
        (raw * 10.0).round() / 10.0
    };
    cue.cps = cps;

    let mut warnings = Vec::new();
    if cps > rules.max_cps + 4.0 {
        warnings.push("critical_cps".to_string());
    } else if cps > rules.max_cps {
        warnings.push("high_cps".to_string());
    }

    let max_chars = rules.max_chars_per_line as usize;
    let lines: Vec<&str> = if visible.is_empty() {
        Vec::new()
    } else {
        visible.split('\n').collect()
    };
    if lines.iter().any(|l| l.chars().count() > max_chars) {
        warnings.push("line_too_long".to_string());
    }
    if lines.len() > rules.max_lines as usize {
        warnings.push("too_many_lines".to_string());
    }

    if duration_ms < rules.min_duration_ms && char_count > 0 {
        warnings.push("duration_too_short".to_string());
    } else if duration_ms > rules.max_duration_ms {
        warnings.push("duration_too_long".to_string());
    }

    if preserve_low_asr {
        warnings.push(LOW_ASR_CONFIDENCE_WARNING.to_string());
    }
    if preserve_translation_fallback {
        warnings.push(TRANSLATION_FALLBACK_WARNING.to_string());
    }

    cue.warnings = warnings;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(start_ms: u64, end_ms: u64, text: &str) -> TimedWord {
        TimedWord {
            start_ms,
            end_ms,
            text: text.to_string(),
            probability: 0.99,
            speaker_change: false,
        }
    }

    #[test]
    fn splits_on_sentence_punctuation_and_enforces_min_duration() {
        let words = vec![
            word(0, 200, "Zdravo"),
            word(200, 450, "svima."),
            word(1200, 1500, "Kako"),
            word(1500, 1800, "ste"),
            word(1800, 2200, "danas?"),
        ];
        let rules = SegmentRules::default(); // min_duration_ms = 1000
        let cues = segment_words(&words, &rules);

        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].id, 1);
        assert_eq!(cues[0].source_text, "Zdravo svima.");
        // Extended from 450ms to 1000ms since next word starts at 1200ms
        assert_eq!(cues[0].start_ms, 0);
        assert_eq!(cues[0].end_ms, 1000);

        assert_eq!(cues[1].id, 2);
        assert_eq!(cues[1].source_text, "Kako ste danas?");
        assert_eq!(cues[1].start_ms, 1200);
        // Final cue gets 350ms post-speech hold (2200 + 350 = 2550)
        assert_eq!(cues[1].end_ms, 2550);
    }

    #[test]
    fn splits_on_speech_pause_and_clause_punctuation() {
        // Genuine pause >= 950ms between "ovde" (end 800) and "idemo" (start 1800)
        let words = vec![
            word(0, 400, "Čekaj"),
            word(400, 800, "ovde"),
            word(1800, 2200, "idemo"),
            word(2200, 2600, "dalje."),
        ];
        let rules = SegmentRules::default();
        let cues = segment_words(&words, &rules);
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].source_text, "Čekaj ovde");
        assert_eq!(cues[1].source_text, "idemo dalje.");
    }

    #[test]
    fn reels_preset_produces_short_single_line_cues() {
        let words = vec![
            word(0, 300, "Ovo"),
            word(300, 600, "je"),
            word(600, 900, "kratak"),
            word(900, 1200, "Reels"),
            word(1200, 1500, "titl"),
            word(1500, 1800, "za"),
            word(1800, 2200, "društvene"),
            word(2200, 2600, "mreže."),
        ];
        let rules = SegmentRules {
            preset: SegmentPreset::Reels,
            max_chars_per_line: 20,
            max_lines: 1,
            min_duration_ms: 500,
            max_duration_ms: 3000,
            max_cps: 18.0,
            split_on_speaker_change: true,
            dialogue_dashes: false,
        };
        let cues = segment_words(&words, &rules);
        assert!(cues.len() >= 2);
        for cue in &cues {
            assert!(!cue.source_text.contains('\n'));
            assert!(cue.source_text.chars().count() <= 20);
        }
    }

    #[test]
    fn wrap_balanced_lines_splits_near_midpoint() {
        let text = "Ovo je jedna prilično dugačka rečenica koja mora da se podeli u dva reda.";
        let wrapped = wrap_balanced_lines(text, 42, 2);
        let lines: Vec<&str> = wrapped.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].chars().count() <= 42);
        assert!(lines[1].chars().count() <= 42);
        let diff = (lines[0].chars().count() as isize - lines[1].chars().count() as isize).abs();
        assert!(diff <= 12, "lines should be balanced: {:?}", lines);
    }

    #[test]
    fn compute_cue_metrics_flags_high_cps_and_line_too_long() {
        let rules = SegmentRules::default(); // max_cps = 17.0, max_chars_per_line = 42, max_lines = 2
        let mut critical_cue = SubtitleCue {
            id: 1,
            start_ms: 0,
            end_ms: 500, // 0.5s -> duration_too_short & critical_cps
            source_text: "Kratko".to_string(),
            translated_text:
                "Ово је превод који је превише дугачак за једну линију од четрдесет два карактера.\nДруги ред.\nТрећи ред."
                    .to_string(),
            translated_variants: std::collections::BTreeMap::new(),
            cps: 0.0,
            warnings: Vec::new(),
            asr_confidence: None,
            low_confidence_words: Vec::new(),
        };
        compute_cue_metrics(&mut critical_cue, &rules);
        assert!(critical_cue.cps > rules.max_cps + 4.0);
        assert!(critical_cue.warnings.contains(&"critical_cps".to_string()));
        assert!(!critical_cue.warnings.contains(&"high_cps".to_string()));
        assert!(critical_cue.warnings.contains(&"line_too_long".to_string()));
        assert!(critical_cue
            .warnings
            .contains(&"too_many_lines".to_string()));
        assert!(critical_cue
            .warnings
            .contains(&"duration_too_short".to_string()));

        // High (non-critical) CPS: 38 chars over 2.0s = 19.0 CPS (17 < 19 <= 21)
        let mut high_cue = SubtitleCue {
            id: 2,
            start_ms: 0,
            end_ms: 2000,
            source_text: "Ovo je malo brži titl sa trideset osam".to_string(),
            translated_text: String::new(),
            translated_variants: std::collections::BTreeMap::new(),
            cps: 0.0,
            warnings: Vec::new(),
            asr_confidence: None,
            low_confidence_words: Vec::new(),
        };
        compute_cue_metrics(&mut high_cue, &rules);
        assert_eq!(high_cue.cps, 19.0);
        assert_eq!(high_cue.warnings, vec!["high_cps".to_string()]);

        // Long duration (> 7000ms)
        let mut long_cue = SubtitleCue {
            id: 3,
            start_ms: 0,
            end_ms: 8500,
            source_text: "Dugačak prikaz na ekranu.".to_string(),
            translated_text: String::new(),
            translated_variants: std::collections::BTreeMap::new(),
            cps: 0.0,
            warnings: Vec::new(),
            asr_confidence: None,
            low_confidence_words: Vec::new(),
        };
        compute_cue_metrics(&mut long_cue, &rules);
        assert_eq!(long_cue.warnings, vec!["duration_too_long".to_string()]);
    }

    #[test]
    fn avoids_splitting_after_dangling_function_words() {
        let words = vec![
            word(0, 300, "Villages"),
            word(300, 600, "were"),
            word(600, 900, "forced"),
            word(900, 1100, "to"),
            // 420ms BPE timestamp jitter right after "to"
            word(1520, 1900, "fly"),
            word(1900, 2300, "away."),
        ];
        let rules = SegmentRules::default();
        let cues = segment_words(&words, &rules);
        assert_eq!(cues.len(), 1);
        assert_eq!(cues[0].source_text, "Villages were forced to fly away.");
    }

    #[test]
    fn avoids_micro_orphan_prefix_on_hard_limit_lookback_and_dangling_relatives() {
        let words = vec![
            word(0, 400, "This"),
            word(400, 800, "report,"),
            word(960, 1300, "which"),
            word(1300, 1700, "explains"),
            word(1700, 2100, "everything"),
            word(2100, 2600, "about"),
            word(2600, 3000, "the"),
            word(3000, 3500, "situation"),
            word(3500, 4000, "clearly"),
            word(4000, 4500, "today"),
            word(4500, 5000, "should"),
            word(5000, 5400, "help"),
            word(5400, 5800, "us"),
            word(5800, 6200, "decide"),
            word(6200, 6600, "soon."),
        ];
        let rules = SegmentRules::default(); // max_total_chars = 84
        let cues = segment_words(&words, &rules);
        assert!(cues.len() >= 2);
        // Must NOT split into tiny "This report," (12 chars < min_prefix_chars)
        assert!(
            cues[0].source_text.replace('\n', " ").chars().count() >= 28,
            "first cue should not be an orphan fragment: {:?}",
            cues[0].source_text
        );
        // Must NOT leave relative pronoun "which" dangling at end of a cue
        for cue in &cues {
            let last_word = cue.source_text.split_whitespace().last().unwrap_or("");
            assert!(
                !last_word.eq_ignore_ascii_case("which"),
                "cue ended with dangling relative pronoun 'which': {:?}",
                cue.source_text
            );
        }
    }

    #[test]
    fn bridges_short_silence_and_adds_comfort_hold_before_longer_pause() {
        let words = vec![
            // Cue 1: 0..1400ms, followed by 320ms silence (<= 500ms -> bridges to 1720 - 80 = 1640ms)
            word(0, 700, "Prva"),
            word(700, 1400, "rečenica."),
            // Cue 2: 1720..3200ms, followed by 1100ms pause (> 500ms -> holds +350ms to 3550ms)
            word(1720, 2400, "Druga"),
            word(2400, 3200, "rečenica."),
            // Cue 3: 4300..5600ms (final cue -> holds +350ms to 5950ms)
            word(4300, 4900, "Treća"),
            word(4900, 5600, "rečenica."),
        ];
        let rules = SegmentRules::default();
        let cues = segment_words(&words, &rules);

        assert_eq!(cues.len(), 3);
        assert_eq!(cues[0].start_ms, 0);
        assert_eq!(cues[0].end_ms, 1640);
        assert_eq!(cues[1].start_ms, 1720);
        assert!(
            cues[1].start_ms - cues[0].end_ms >= MIN_INTER_CUE_GAP_MS,
            "expected >= 80ms breathing gap"
        );
        assert_eq!(cues[1].end_ms, 3550);
        assert_eq!(cues[2].start_ms, 4300);
        assert_eq!(cues[2].end_ms, 5950);
    }

    fn continuous_words(sentence: &str, start_ms: u64, step_ms: u64) -> Vec<TimedWord> {
        sentence
            .split_whitespace()
            .enumerate()
            .map(|(i, token)| {
                let s = start_ms + (i as u64) * step_ms;
                word(s, s + step_ms, token)
            })
            .collect()
    }

    #[test]
    fn splits_long_continuous_sentence_right_after_comma_without_pauses() {
        // 102 chars total (> 84 max_total_chars), zero pauses between words.
        // Prefix before comma is 39 chars (>= 22), remainder after comma is 62 chars (>= 12).
        let sentence = "Kada smo stigli na glavni ulaz stadiona, odmah smo primetili veliku gužvu ispred samih kapija večeras.";
        assert!(sentence.chars().count() > 90);
        let words = continuous_words(sentence, 0, 250);
        let rules = SegmentRules::default();
        let cues = segment_words(&words, &rules);

        assert_eq!(cues.len(), 2, "expected clean 2-cue split at comma: {:?}", cues);
        let flat0 = cues[0].source_text.replace('\n', " ");
        let flat1 = cues[1].source_text.replace('\n', " ");
        assert_eq!(flat0, "Kada smo stigli na glavni ulaz stadiona,");
        assert_eq!(
            flat1,
            "odmah smo primetili veliku gužvu ispred samih kapija večeras."
        );
    }

    #[test]
    fn keeps_short_sentence_with_comma_intact_in_single_cue() {
        // 51 chars (<= 60), contains a comma with zero pause.
        let sentence = "Kada dođeš kući, javi mi se odmah porukom na telefon.";
        assert!(sentence.chars().count() <= 60);
        let words = continuous_words(sentence, 0, 250);
        let rules = SegmentRules::default();
        let cues = segment_words(&words, &rules);

        assert_eq!(cues.len(), 1, "short sentence should stay intact: {:?}", cues);
        assert_eq!(cues[0].source_text.replace('\n', " "), sentence);
    }

    #[test]
    fn does_not_strand_short_one_word_tail_after_comma_on_overflow() {
        // 90 chars total (> 84), comma appears near the end leaving only "danas." (6 chars < 12).
        let sentence = "Pripremili smo detaljan izveštaj za sve članove tima koji učestvuju u novom projektu, danas.";
        assert!(sentence.chars().count() > 84);
        let words = continuous_words(sentence, 0, 250);
        let rules = SegmentRules::default();
        let cues = segment_words(&words, &rules);

        assert_eq!(cues.len(), 2, "expected balanced 2-cue split: {:?}", cues);
        let tail = cues[1].source_text.replace('\n', " ");
        assert_ne!(tail, "danas.", "must not strand 1-word tail after comma");
        assert!(
            tail.chars().count() >= 12,
            "second cue should be substantive, got: {:?}",
            tail
        );
    }

    #[test]
    fn balanced_mid_split_prefers_comma_on_duration_hard_limit() {
        // 74 chars (<= 84 so forward comma-overflow split does not fire), but slow speech
        // exceeds max_duration_ms (7000 ms), forcing balanced_mid_split lookback.
        // Comma is near midpoint and should win via +24 clause bonus.
        let sentence = "Nakon dugog razgovora sa svim partnerima, odlučili smo da nastavimo sutra.";
        assert!(sentence.chars().count() <= 84);
        let words = continuous_words(sentence, 0, 700); // 11 words * 700ms = 7700ms > 7000ms
        let rules = SegmentRules::default();
        let cues = segment_words(&words, &rules);

        assert_eq!(cues.len(), 2, "expected comma-preferred split: {:?}", cues);
        assert_eq!(
            cues[0].source_text.replace('\n', " "),
            "Nakon dugog razgovora sa svim partnerima,"
        );
        assert_eq!(
            cues[1].source_text.replace('\n', " "),
            "odlučili smo da nastavimo sutra."
        );
    }

    #[test]
    fn attaches_leading_conjunction_with_comma_across_pause() {
        let words = vec![
            word(0, 200, "I,"),
            // 600 ms hesitation pause
            word(800, 1100, "onda"),
            word(1100, 1400, "smo"),
            word(1400, 1800, "otišli."),
        ];
        let rules = SegmentRules::default();
        let cues = segment_words(&words, &rules);

        assert_eq!(cues.len(), 1, "leading 'I,' should attach: {:?}", cues);
        assert_eq!(cues[0].source_text, "I onda smo otišli.");
        assert_eq!(cues[0].start_ms, 0);
    }

    #[test]
    fn attaches_leading_conjunction_with_spurious_period_across_pause() {
        let words = vec![
            word(0, 200, "I."),
            // 500 ms hesitation pause
            word(700, 1000, "zatim"),
            word(1000, 1200, "je"),
            word(1200, 1500, "počeo"),
            word(1500, 1900, "film."),
        ];
        let rules = SegmentRules::default();
        let cues = segment_words(&words, &rules);

        assert_eq!(cues.len(), 1, "leading 'I.' should attach: {:?}", cues);
        assert_eq!(cues[0].source_text, "I zatim je počeo film.");
    }

    #[test]
    fn tightens_start_when_leading_conjunction_has_long_hesitation_pause() {
        let words = vec![
            word(0, 200, "I..."),
            // 1600 ms hesitation pause (<= 2200 ms, > 600 ms)
            word(1800, 2100, "onda"),
            word(2100, 2400, "smo"),
            word(2400, 2800, "otišli."),
        ];
        let rules = SegmentRules::default();
        let cues = segment_words(&words, &rules);

        assert_eq!(cues.len(), 1);
        assert_eq!(cues[0].source_text, "I onda smo otišli.");
        // Tightened from 0ms to 1800 - (200 + 350) = 1250ms so cue doesn't sit silently for 1.6s
        assert_eq!(cues[0].start_ms, 1250);
    }

    #[test]
    fn keeps_exclamations_and_long_pause_conjunctions_standalone() {
        let rules = SegmentRules::default();

        // Explicit emphatic exclamation "Da!" stays standalone even with short 500 ms pause.
        let excl_da = vec![
            word(0, 300, "Da!"),
            word(800, 1200, "Idemo"),
            word(1200, 1600, "odmah."),
        ];
        let cues_da = segment_words(&excl_da, &rules);
        assert_eq!(cues_da.len(), 2, "'Da!' must stay standalone: {:?}", cues_da);
        assert_eq!(cues_da[0].source_text, "Da!");
        assert_eq!(cues_da[1].source_text, "Idemo odmah.");

        // Explicit exclamation "Ne!" stays standalone.
        let excl_ne = vec![
            word(0, 300, "Ne!"),
            word(700, 1100, "Nema"),
            word(1100, 1500, "šanse."),
        ];
        let cues_ne = segment_words(&excl_ne, &rules);
        assert_eq!(cues_ne.len(), 2, "'Ne!' must stay standalone: {:?}", cues_ne);
        assert_eq!(cues_ne[0].source_text, "Ne!");

        // Conjunction followed by > 2.5 s pause (with period) stays standalone.
        let long_pause_period = vec![
            word(0, 200, "I."),
            word(2800, 3100, "onda"),
            word(3100, 3400, "smo"),
            word(3400, 3800, "otišli."),
        ];
        let cues_lp1 = segment_words(&long_pause_period, &rules);
        assert_eq!(
            cues_lp1.len(),
            2,
            "'I.' + 2.6s pause must stay standalone: {:?}",
            cues_lp1
        );
        assert_eq!(cues_lp1[0].source_text, "I.");
        assert_eq!(cues_lp1[1].source_text, "onda smo otišli.");

        // Conjunction followed by > 2.5 s pause (with comma) also stays standalone.
        let long_pause_comma = vec![
            word(0, 200, "I,"),
            word(2900, 3200, "onda"),
            word(3200, 3500, "smo"),
            word(3500, 3900, "otišli."),
        ];
        let cues_lp2 = segment_words(&long_pause_comma, &rules);
        assert_eq!(
            cues_lp2.len(),
            2,
            "'I,' + 2.7s pause must stay standalone: {:?}",
            cues_lp2
        );
        assert_eq!(cues_lp2[0].source_text, "I,");
        assert_eq!(cues_lp2[1].source_text, "onda smo otišli.");
    }

    #[test]
    fn post_pass_merges_isolated_leading_conjunction_and_respects_guards() {
        let rules = normalize_rules(&SegmentRules::default());
        let max_total_chars = (rules.max_chars_per_line * rules.max_lines) as usize;

        let make_meta = |id: u32, start_ms: u64, speech_end_ms: u64, end_ms: u64, text: &str, sb: bool| {
            let mut cue = SubtitleCue {
                id,
                start_ms,
                end_ms,
                source_text: text.to_string(),
                translated_text: String::new(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 0.0,
                warnings: Vec::new(),
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            };
            compute_cue_metrics(&mut cue, &rules);
            CueWithMeta {
                cue,
                speech_end_ms,
                starts_new_speaker: sb,
                rolled_back_at_clause_boundary: false,
                asr_stats: AsrConfidenceStats::default(),
            }
        };

        // 1. Isolated "I," + 1500ms pause -> merges with tightened start & renumbered IDs
        let merged = merge_isolated_leading_conjunction_cues(
            vec![
                make_meta(1, 0, 200, 1000, "I,", false),
                make_meta(2, 1700, 2600, 2950, "onda smo krenuli kući.", false),
            ],
            &rules,
            max_total_chars,
        );
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].id, 1);
        assert_eq!(merged[0].source_text, "I onda smo krenuli kući.");
        // Tightened from 0ms to 1700 - (200 + 350) = 1150ms
        assert_eq!(merged[0].start_ms, 1150);
        assert_eq!(merged[0].end_ms, 2950);

        // 2. Speaker change between k and k + 1 prevents merge
        let blocked_speaker = merge_isolated_leading_conjunction_cues(
            vec![
                make_meta(1, 0, 200, 600, "I,", false),
                make_meta(2, 600, 1500, 1850, "onda smo krenuli kući.", true),
            ],
            &rules,
            max_total_chars,
        );
        assert_eq!(blocked_speaker.len(), 2);
        assert_eq!(blocked_speaker[0].source_text, "I,");
        assert_eq!(blocked_speaker[1].source_text, "onda smo krenuli kući.");

        // 3. True speech gap > 2200ms prevents merge even if cue[0].end_ms was min-duration padded
        let blocked_gap = merge_isolated_leading_conjunction_cues(
            vec![
                make_meta(1, 0, 200, 1000, "I.", false),
                make_meta(2, 2600, 3500, 3850, "Onda smo krenuli.", false),
            ],
            &rules,
            max_total_chars,
        );
        assert_eq!(blocked_gap.len(), 2);
    }

    #[test]
    fn speaker_change_forces_cue_break_and_blocks_leading_conjunction_merge() {
        let rules = SegmentRules::default();

        // Two speakers with 0ms gap and no punctuation between word 1 and word 2
        let words = vec![
            word(0, 300, "Zdravo"),
            word(300, 600, "svima"),
            word(600, 900, "hvala"),
            word(900, 1200, "lepo."),
        ];

        let split_cues = segment_words_with_speaker_changes(&words, &rules, &[2], true);
        assert_eq!(split_cues.len(), 2, "must split at speaker change: {:?}", split_cues);
        assert_eq!(split_cues[0].source_text, "Zdravo svima");
        assert_eq!(split_cues[1].source_text, "hvala lepo.");
        assert!(split_cues[0].end_ms <= split_cues[1].start_ms);

        // When split_on_speaker_change == false, speaker-change marker is ignored
        let unsplit_cues = segment_words_with_speaker_changes(&words, &rules, &[2], false);
        assert_eq!(unsplit_cues.len(), 1);
        assert_eq!(unsplit_cues[0].source_text, "Zdravo svima hvala lepo.");

        // Leading conjunction "I," on Speaker A must NOT merge into Speaker B across speaker change
        let conj_across_speakers = vec![
            word(0, 200, "I,"),
            word(600, 900, "onda"),
            word(900, 1200, "smo"),
            word(1200, 1600, "otišli."),
        ];
        let separated =
            segment_words_with_speaker_changes(&conj_across_speakers, &rules, &[1], true);
        assert_eq!(
            separated.len(),
            2,
            "must not merge leading conjunction across speaker change: {:?}",
            separated
        );
        assert_eq!(separated[0].source_text, "I,");
        assert_eq!(separated[1].source_text, "onda smo otišli.");

        // With split_on_speaker_change == false, it merges normally
        let merged =
            segment_words_with_speaker_changes(&conj_across_speakers, &rules, &[1], false);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].source_text, "I onda smo otišli.");
    }

    #[test]
    fn speaker_change_indices_survive_empty_word_tokens_and_bound_lookahead() {
        let rules = SegmentRules::default();

        // Empty token at index 1; speaker change marked at index 2 ("Dobro")
        let words = vec![
            word(0, 300, "Ćao"),
            word(300, 350, "   "),
            word(400, 700, "Dobro"),
            word(700, 1000, "veče."),
        ];
        let cues = segment_words_with_speaker_changes(&words, &rules, &[2], true);
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].source_text, "Ćao");
        assert_eq!(cues[1].source_text, "Dobro veče.");

        // Speaker A's short sentence with a comma (45 chars) must NOT split early even when
        // Speaker B immediately follows with a long 80-char sentence.
        let mut combined = continuous_words("Kada završimo ovaj kratak test, bićemo gotovi", 0, 200);
        let speaker_b_idx = combined.len();
        let next_start = combined.last().unwrap().end_ms + 100;
        combined.extend(continuous_words(
            "Ovo je potpuno nova dugačka rečenica drugog govornika koja ima mnogo više od sedamdeset karaktera.",
            next_start,
            200,
        ));
        let turn_cues =
            segment_words_with_speaker_changes(&combined, &rules, &[speaker_b_idx], true);
        assert_eq!(
            turn_cues[0].source_text.replace('\n', " "),
            "Kada završimo ovaj kratak test, bićemo gotovi"
        );
    }

    #[test]
    fn preserves_comma_on_sentence_capable_fillers_and_keeps_standalone_da_period_separate() {
        let rules = SegmentRules::default();

        // 1. "Da," + 500ms + "idemo sutra." -> single cue preserving the comma ("Yes, we're going tomorrow.")
        let da_comma = vec![
            word(0, 250, "Da,"),
            word(750, 1100, "idemo"),
            word(1100, 1500, "sutra."),
        ];
        let cues_da_comma = segment_words(&da_comma, &rules);
        assert_eq!(
            cues_da_comma.len(),
            1,
            "'Da,' + 500ms should stay in 1 cue: {:?}",
            cues_da_comma
        );
        assert_eq!(cues_da_comma[0].source_text, "Da, idemo sutra.");

        // 2. "Well," + 500ms + "we decided to leave." -> single cue preserving comma
        let well_comma = vec![
            word(0, 250, "Well,"),
            word(750, 1000, "we"),
            word(1000, 1300, "decided"),
            word(1300, 1500, "to"),
            word(1500, 1800, "leave."),
        ];
        let cues_well_comma = segment_words(&well_comma, &rules);
        assert_eq!(cues_well_comma.len(), 1);
        assert_eq!(cues_well_comma[0].source_text, "Well, we decided to leave.");

        // 3. "Da." + 1500ms + "Idemo sutra." (capitalized new sentence) -> stays 2 distinct cues
        let da_period_upper = vec![
            word(0, 300, "Da."),
            word(1800, 2150, "Idemo"),
            word(2150, 2550, "sutra."),
        ];
        let cues_da_upper = segment_words(&da_period_upper, &rules);
        assert_eq!(
            cues_da_upper.len(),
            2,
            "'Da.' + 1500ms + capitalized 'Idemo sutra.' must stay 2 cues: {:?}",
            cues_da_upper
        );
        assert_eq!(cues_da_upper[0].source_text, "Da.");
        assert_eq!(cues_da_upper[0].start_ms, 0);
        assert_eq!(cues_da_upper[1].source_text, "Idemo sutra.");
        assert_eq!(cues_da_upper[1].start_ms, 1800);

        // 4. "Da." + 500ms + lowercase "vidimo šta ćemo." -> attaches & strips spurious period
        let da_period_lower = vec![
            word(0, 250, "Da."),
            word(750, 1100, "vidimo"),
            word(1100, 1350, "šta"),
            word(1350, 1700, "ćemo."),
        ];
        let cues_da_lower = segment_words(&da_period_lower, &rules);
        assert_eq!(cues_da_lower.len(), 1);
        assert_eq!(cues_da_lower[0].source_text, "Da vidimo šta ćemo.");

        // 5. "Da..." + 500ms + "Idemo sutra." (ellipsis hesitation, not single period) -> attaches
        let da_ellipsis = vec![
            word(0, 250, "Da..."),
            word(750, 1100, "Idemo"),
            word(1100, 1500, "sutra."),
        ];
        let cues_da_ellipsis = segment_words(&da_ellipsis, &rules);
        assert_eq!(cues_da_ellipsis.len(), 1);
        assert_eq!(cues_da_ellipsis[0].source_text, "Da... Idemo sutra.");

        // 6. Pure conjunction "I." + 500ms + capitalized "Zatim je počeo film." -> attaches & strips period
        let i_period_upper = vec![
            word(0, 200, "I."),
            word(700, 1000, "Zatim"),
            word(1000, 1200, "je"),
            word(1200, 1500, "počeo"),
            word(1500, 1900, "film."),
        ];
        let cues_i_upper = segment_words(&i_period_upper, &rules);
        assert_eq!(cues_i_upper.len(), 1);
        assert_eq!(cues_i_upper[0].source_text, "I Zatim je počeo film.");

        // 7. Post-pass merge safety net also keeps "Da." + "Idemo sutra." separate and preserves "Da," comma
        let norm = normalize_rules(&rules);
        let max_chars = (norm.max_chars_per_line * norm.max_lines) as usize;
        let mk = |id: u32, start_ms: u64, speech_end_ms: u64, end_ms: u64, text: &str| {
            let mut cue = SubtitleCue {
                id,
                start_ms,
                end_ms,
                source_text: text.to_string(),
                translated_text: String::new(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 0.0,
                warnings: Vec::new(),
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            };
            compute_cue_metrics(&mut cue, &norm);
            CueWithMeta {
                cue,
                speech_end_ms,
                starts_new_speaker: false,
                rolled_back_at_clause_boundary: false,
                asr_stats: AsrConfidenceStats::default(),
            }
        };

        let kept_separate = merge_isolated_leading_conjunction_cues(
            vec![
                mk(1, 0, 300, 1000, "Da."),
                mk(2, 1800, 2550, 2900, "Idemo sutra."),
            ],
            &norm,
            max_chars,
        );
        assert_eq!(kept_separate.len(), 2);
        assert_eq!(kept_separate[0].source_text, "Da.");
        assert_eq!(kept_separate[1].source_text, "Idemo sutra.");

        let kept_comma = merge_isolated_leading_conjunction_cues(
            vec![
                mk(1, 0, 250, 750, "Da,"),
                mk(2, 750, 1500, 1850, "idemo sutra."),
            ],
            &norm,
            max_chars,
        );
        assert_eq!(kept_comma.len(), 1);
        assert_eq!(kept_comma[0].source_text, "Da, idemo sutra.");
    }

    #[test]
    fn segment_words_breaks_on_timed_word_speaker_change_and_respects_rule_toggle() {
        // Verify normalize_rules preserves split_on_speaker_change across all presets
        for preset in [
            SegmentPreset::Standard,
            SegmentPreset::Reels,
            SegmentPreset::Custom,
        ] {
            for flag in [true, false] {
                let normalized = normalize_rules(&SegmentRules {
                    preset,
                    split_on_speaker_change: flag,
                    ..SegmentRules::default()
                });
                assert_eq!(
                    normalized.split_on_speaker_change, flag,
                    "normalize_rules must preserve split_on_speaker_change={flag} for {preset:?}"
                );
            }
        }

        // Words with no sentence punctuation and a short 120ms gap (below inter-segment pause
        // threshold), so splitting occurs solely because of `TimedWord.speaker_change == true`.
        let mut words = vec![
            word(0, 300, "Mislim"),
            word(320, 620, "da"),
            word(740, 1050, "jeste"),
            word(1070, 1400, "tako."),
        ];
        words[2].speaker_change = true;

        let enabled_rules = SegmentRules {
            split_on_speaker_change: true,
            ..SegmentRules::default()
        };
        let split_cues = segment_words(&words, &enabled_rules);
        assert_eq!(
            split_cues.len(),
            2,
            "segment_words must break on TimedWord.speaker_change when enabled: {:?}",
            split_cues
        );
        assert_eq!(split_cues[0].source_text, "Mislim da");
        assert_eq!(split_cues[1].source_text, "jeste tako.");

        let disabled_rules = SegmentRules {
            split_on_speaker_change: false,
            ..SegmentRules::default()
        };
        let merged_cues = segment_words(&words, &disabled_rules);
        assert_eq!(
            merged_cues.len(),
            1,
            "segment_words must ignore TimedWord.speaker_change when disabled: {:?}",
            merged_cues
        );
        assert_eq!(merged_cues[0].source_text, "Mislim da jeste tako.");
    }

    #[test]
    fn strip_vocal_hesitations_removes_non_lexical_fillers_and_cleans_punctuation() {
        // Standalone hesitations with mixed case/punctuation are stripped, while lexical tokens stay intact.
        let words = vec![
            word(0, 200, "Um,"),
            word(250, 500, "we"),
            word(500, 800, "were,"),
            word(800, 1000, "uh,"),
            word(1000, 1200, "erm..."),
            word(1200, 1400, "ER?"),
            word(1400, 1600, "(hmm)"),
            word(1600, 1800, "mm,"),
            word(1800, 2000, "Uhm,"),
            word(2000, 2400, "going"),
            word(2400, 2800, "home"),
            word(2800, 3200, "umesto"),
            word(3200, 3600, "summer"),
            word(3600, 4000, "error"),
            word(4000, 4400, "uh-huh."),
        ];
        let stripped = strip_vocal_hesitations(&words);
        let tokens: Vec<&str> = stripped.iter().map(|w| w.text.as_str()).collect();
        assert_eq!(
            tokens,
            vec!["we", "were,", "going", "home", "umesto", "summer", "error", "uh-huh."]
        );

        // Orphan standalone commas before/after hesitations and doubled commas are cleaned cleanly.
        let orphan_commas = vec![
            word(0, 200, "We"),
            word(200, 400, "went"),
            word(400, 450, ","),
            word(450, 600, "um"),
            word(600, 650, ","),
            word(650, 900, "home."),
        ];
        let cleaned_orphans: Vec<String> = strip_vocal_hesitations(&orphan_commas)
            .into_iter()
            .map(|w| w.text)
            .collect();
        assert_eq!(cleaned_orphans, vec!["We", "went", "home."]);

        // Doubled trailing comma + leading comma on next surviving word
        let doubled = vec![
            word(0, 200, "Well,,"),
            word(200, 400, "uh,"),
            word(400, 700, ",okay."),
        ];
        let cleaned_doubled: Vec<String> = strip_vocal_hesitations(&doubled)
            .into_iter()
            .map(|w| w.text)
            .collect();
        assert_eq!(cleaned_doubled, vec!["Well,", "okay."]);

        // All-hesitation input yields empty vector
        let only_fillers = vec![word(0, 200, "Um,"), word(250, 500, "uh...")];
        assert!(strip_vocal_hesitations(&only_fillers).is_empty());
    }

    #[test]
    fn strip_vocal_hesitations_propagates_speaker_change_and_aligns_segment_options() {
        let rules = SegmentRules::default();

        // Speaker change marked directly on a stripped hesitation propagates to next surviving word.
        let mut tagged_words = vec![
            word(0, 300, "Zdravo"),
            word(300, 600, "svima"),
            word(650, 850, "um,"),
            word(900, 1200, "dobro"),
            word(1200, 1500, "veče."),
        ];
        tagged_words[2].speaker_change = true;

        let stripped = strip_vocal_hesitations(&tagged_words);
        assert_eq!(stripped.len(), 4);
        assert_eq!(stripped[2].text, "dobro");
        assert!(
            stripped[2].speaker_change,
            "speaker_change from stripped hesitation must propagate to next surviving word"
        );

        let cues_removed = segment_words_with_options(&tagged_words, &rules, &[], true, true);
        assert_eq!(cues_removed.len(), 2);
        assert_eq!(cues_removed[0].source_text, "Zdravo svima");
        assert_eq!(cues_removed[1].source_text, "dobro veče.");

        // Explicit speaker_change_indices pointing AFTER a stripped hesitation must stay aligned.
        let plain_words = vec![
            word(0, 300, "Zdravo"),
            word(300, 500, "uh,"),
            word(550, 850, "svima"),
            word(900, 1200, "dobro"),
            word(1200, 1500, "veče."),
        ];
        let cues_idx_after =
            segment_words_with_options(&plain_words, &rules, &[3], true, true);
        assert_eq!(cues_idx_after.len(), 2);
        assert_eq!(cues_idx_after[0].source_text, "Zdravo svima");
        assert_eq!(cues_idx_after[1].source_text, "dobro veče.");

        // Explicit speaker_change_indices pointing ON the stripped hesitation propagates forward too.
        let cues_idx_on = segment_words_with_options(&plain_words, &rules, &[1], true, true);
        assert_eq!(cues_idx_on.len(), 2);
        assert_eq!(cues_idx_on[0].source_text, "Zdravo");
        assert_eq!(cues_idx_on[1].source_text, "svima dobro veče.");

        // remove_fillers == false preserves the hesitation verbatim.
        let cues_verbatim = segment_words_with_options(&plain_words, &rules, &[3], true, false);
        assert_eq!(cues_verbatim.len(), 2);
        assert_eq!(cues_verbatim[0].source_text, "Zdravo uh, svima");
        assert_eq!(cues_verbatim[1].source_text, "dobro veče.");
    }

    #[test]
    fn eliminates_trailing_orphan_interrogatives_and_rolls_back_unpunctuated_starters() {
        let rules = SegmentRules::default();

        // Workstream 2 plan test #1: "Okay, alright, what" + 520 ms pause + "are we doing now?"
        let en_words = vec![
            word(0, 300, "Okay,"),
            word(300, 650, "alright,"),
            word(650, 900, "what"),
            word(1420, 1620, "are"),
            word(1620, 1800, "we"),
            word(1800, 2100, "doing"),
            word(2100, 2400, "now?"),
        ];
        let en_cues = segment_words(&en_words, &rules);
        assert_eq!(en_cues.len(), 2, "expected clean split: {:?}", en_cues);
        assert_eq!(en_cues[0].source_text, "Okay, alright,");
        assert_eq!(en_cues[1].source_text, "what are we doing now?");
        assert_eq!(en_cues[1].start_ms, 650);
        assert!(en_cues[1].start_ms - en_cues[0].end_ms >= MIN_INTER_CUE_GAP_MS);

        // Serbian Latin & Cyrillic interrogatives ("šta", "шта")
        let sr_lat = vec![
            word(0, 350, "Dobro,"),
            word(350, 500, "u"),
            word(500, 800, "redu,"),
            word(800, 1050, "šta"),
            word(1570, 1850, "ćemo"),
            word(1850, 2100, "sada"),
            word(2100, 2300, "da"),
            word(2300, 2650, "radimo?"),
        ];
        let sr_lat_cues = segment_words(&sr_lat, &rules);
        assert_eq!(sr_lat_cues.len(), 2);
        assert_eq!(sr_lat_cues[0].source_text, "Dobro, u redu,");
        assert_eq!(sr_lat_cues[1].source_text, "šta ćemo sada da radimo?");

        let sr_cyr = vec![
            word(0, 350, "Добро,"),
            word(350, 500, "у"),
            word(500, 800, "реду,"),
            word(800, 1050, "шта"),
            word(1570, 1850, "ћемо"),
            word(1850, 2100, "сада"),
            word(2100, 2300, "да"),
            word(2300, 2650, "радимо?"),
        ];
        let sr_cyr_cues = segment_words(&sr_cyr, &rules);
        assert_eq!(sr_cyr_cues.len(), 2);
        assert_eq!(sr_cyr_cues[0].source_text, "Добро, у реду,");
        assert_eq!(sr_cyr_cues[1].source_text, "шта ћемо сада да радимо?");

        // Workstream 2 plan test #2: General Structural Rollback on non-function starter "danas"
        let rollback_words = vec![
            word(0, 400, "Završili"),
            word(400, 650, "smo"),
            word(650, 900, "to,"),
            word(900, 1200, "danas"),
            word(2200, 2580, "krećemo"),
            word(2580, 3080, "ispočetka."),
        ];
        let rollback_cues = segment_words(&rollback_words, &rules);
        assert_eq!(rollback_cues.len(), 2, "expected structural rollback: {:?}", rollback_cues);
        assert_eq!(rollback_cues[0].source_text, "Završili smo to,");
        assert_eq!(rollback_cues[1].source_text, "danas krećemo ispočetka.");
        assert_eq!(rollback_cues[1].start_ms, 900);
        assert!(rollback_cues[1].start_ms - rollback_cues[0].end_ms >= MIN_INTER_CUE_GAP_MS);

        // Complete closing vocative with terminal punctuation stays intact!
        let vocative_words = vec![
            word(0, 350, "Hvala"),
            word(350, 600, "ti,"),
            word(600, 950, "brate."),
            word(1500, 1850, "Vidimo"),
            word(1850, 2050, "se"),
            word(2050, 2400, "sutra."),
        ];
        let vocative_cues = segment_words(&vocative_words, &rules);
        assert_eq!(vocative_cues.len(), 2);
        assert_eq!(vocative_cues[0].source_text, "Hvala ti, brate.");
        assert_eq!(vocative_cues[1].source_text, "Vidimo se sutra.");

        // Verify expanded interrogative/starter coverage (EN + SR Latin + SR Cyrillic)
        for token in [
            "what", "why", "how", "if", "whether", "who", "where", "when", "šta", "sta", "ko",
            "koga", "kom", "kome", "čemu", "cemu", "zašto", "zasto", "kako", "gde", "gdje", "kuda",
            "odakle", "otkud", "koliko", "zar", "li", "kad", "kada", "dok", "ako", "шта", "ко",
            "кога", "ком", "коме", "чему", "зашто", "како", "где", "гдје", "куда", "одакле",
            "откуд", "колико", "зар", "ли", "кад", "када", "док", "ако",
        ] {
            assert!(
                is_dangling_function_word(token),
                "expected '{token}' to be recognized as dangling function word"
            );
        }
    }

    #[test]
    fn enforces_min_80ms_inter_cue_gap_across_0ms_40ms_and_250ms_boundaries() {
        let rules = SegmentRules::default();
        let words = vec![
            // Cue 1: 0..1000ms -> 0ms gap to Cue 2
            word(0, 500, "Prva"),
            word(500, 1000, "rečenica."),
            // Cue 2: 1000..2000ms -> 40ms gap to Cue 3
            word(1000, 1500, "Druga"),
            word(1500, 2000, "rečenica."),
            // Cue 3: 2040..3000ms -> 250ms gap to Cue 4
            word(2040, 2500, "Treća"),
            word(2500, 3000, "rečenica."),
            // Cue 4: 3250..4200ms
            word(3250, 3700, "Četvrta"),
            word(3700, 4200, "rečenica."),
        ];

        let cues = segment_words(&words, &rules);
        assert_eq!(cues.len(), 4);
        for k in 0..(cues.len() - 1) {
            assert!(
                cues[k].end_ms > cues[k].start_ms,
                "cue {} must have positive duration",
                k + 1
            );
            let gap = cues[k + 1].start_ms.saturating_sub(cues[k].end_ms);
            assert!(
                gap >= MIN_INTER_CUE_GAP_MS,
                "expected >= 80ms gap between cue {} ({}..{}) and cue {} ({}..{}), got {}ms",
                k + 1,
                cues[k].start_ms,
                cues[k].end_ms,
                k + 2,
                cues[k + 1].start_ms,
                cues[k + 1].end_ms,
                gap
            );
        }
        assert!(cues.last().unwrap().end_ms > cues.last().unwrap().start_ms);
    }

    #[test]
    fn enforce_min_inter_cue_gap_handles_short_cues_symmetrically_without_zero_length() {
        let rules = SegmentRules::default();
        let mk = |id: u32, start_ms: u64, end_ms: u64, text: &str| {
            let mut cue = SubtitleCue {
                id,
                start_ms,
                end_ms,
                source_text: text.to_string(),
                translated_text: String::new(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 0.0,
                warnings: Vec::new(),
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            };
            compute_cue_metrics(&mut cue, &rules);
            cue
        };

        // 1. Short Cue 1 (0..260ms, pulling back 80ms would drop below 300ms) -> symmetric -40/+40 split
        let mut sym = vec![mk(1, 0, 260, "Da."), mk(2, 260, 700, "Idemo.")];
        enforce_min_inter_cue_gap(&mut sym, &rules);
        assert_eq!(sym[0].end_ms, 220);
        assert_eq!(sym[1].start_ms, 300);
        assert_eq!(sym[1].start_ms - sym[0].end_ms, MIN_INTER_CUE_GAP_MS);
        assert!(sym[0].end_ms - sym[0].start_ms >= MIN_GAP_SPLIT_DURATION_MS);
        assert!(sym[1].end_ms - sym[1].start_ms >= MIN_GAP_SPLIT_DURATION_MS);

        // 2. Tight Cue 1 (0..180ms, only 20ms slack above 160ms) -> takes 20ms from left, 60ms from right
        let mut asym = vec![mk(1, 0, 180, "Da."), mk(2, 180, 700, "Idemo.")];
        enforce_min_inter_cue_gap(&mut asym, &rules);
        assert_eq!(asym[0].end_ms, 160);
        assert_eq!(asym[1].start_ms, 240);
        assert_eq!(asym[1].start_ms - asym[0].end_ms, MIN_INTER_CUE_GAP_MS);

        // 3. Ultra-short cues (< 160ms each) never shrink to zero-length or invert
        let mut tiny = vec![mk(1, 0, 120, "A."), mk(2, 120, 240, "B.")];
        enforce_min_inter_cue_gap(&mut tiny, &rules);
        assert_eq!(tiny[0].start_ms, 0);
        assert_eq!(tiny[0].end_ms, 120);
        assert_eq!(tiny[1].start_ms, 120);
        assert_eq!(tiny[1].end_ms, 240);
    }

    #[test]
    fn wrap_balanced_lines_guards_negations_prepositions_auxiliaries_and_proper_names() {
        // Negation guard: never leave "ne" at end of Line 1
        let neg = wrap_balanced_lines("Rekao mi je da ne dolazim sutra na posao.", 28, 2);
        let neg_lines: Vec<&str> = neg.lines().collect();
        assert_eq!(neg_lines.len(), 2);
        assert_ne!(
            neg_lines[0].split_whitespace().last().unwrap_or("").to_lowercase(),
            "ne"
        );
        assert_ne!(
            neg_lines[0].split_whitespace().last().unwrap_or("").to_lowercase(),
            "da"
        );

        // Preposition & auxiliary guard: never end Line 1 on "sa", "smo", or "o"
        assert_eq!(
            wrap_balanced_lines("Danas smo razgovarali sa našim kolegama o planu.", 42, 2),
            "Danas smo razgovarali\nsa našim kolegama o planu."
        );

        // Proper-name pair guard keeps "Nikola Tesla" intact on one line
        let proper = wrap_balanced_lines(
            "Ovaj projekat predvodi Nikola Tesla u glavnoj laboratoriji.",
            42,
            2,
        );
        assert!(
            proper.contains("Nikola Tesla"),
            "expected 'Nikola Tesla' intact on one line, got: {proper:?}"
        );

        // Sentence-opening adverb exclusion vs genuine proper-name pair
        assert_eq!(
            wrap_balanced_lines("Međutim Marko radi.", 14, 2),
            "Međutim\nMarko radi."
        );
        assert_eq!(
            wrap_balanced_lines("Aleksandar Tesla radi.", 18, 2),
            "Aleksandar Tesla\nradi."
        );

        // Hard line-width limit (overflow_penalty = 1000/char) wins when unavoidable
        assert_eq!(
            wrap_balanced_lines(
                "Danas Marko dolazi ranije u kancelariju da završi izveštaj.",
                30,
                2
            ),
            "Danas Marko dolazi ranije u\nkancelariju da završi izveštaj."
        );
    }

    #[test]
    fn parity_corpus_15_sentences_and_canonical_warnings_match_typescript() {
        let corpus: [(&str, u32, [&str; 4]); 15] = [
            (
                "Rekao mi je da ne dolazim sutra na posao.",
                28,
                [
                    "Rekao mi je da ne dolazim sutra na posao.",
                    "Rekao mi je da ne dolazim\nsutra na posao.",
                    "Rekao mi je da ne dolazim\nsutra na posao.",
                    "Rekao mi je da ne dolazim\nsutra na posao.",
                ],
            ),
            (
                "Danas smo razgovarali sa našim kolegama o planu.",
                42,
                [
                    "Danas smo razgovarali sa našim kolegama o planu.",
                    "Danas smo razgovarali\nsa našim kolegama o planu.",
                    "Danas smo razgovarali\nsa našim kolegama o planu.",
                    "Danas smo razgovarali\nsa našim kolegama o planu.",
                ],
            ),
            (
                "Ovaj projekat predvodi Nikola Tesla u glavnoj laboratoriji.",
                38,
                [
                    "Ovaj projekat predvodi Nikola Tesla u glavnoj laboratoriji.",
                    "Ovaj projekat predvodi Nikola Tesla\nu glavnoj laboratoriji.",
                    "Ovaj projekat predvodi Nikola Tesla\nu glavnoj laboratoriji.",
                    "Ovaj projekat predvodi Nikola Tesla\nu glavnoj laboratoriji.",
                ],
            ),
            (
                "Danas Marko dolazi ranije u kancelariju da završi izveštaj.",
                30,
                [
                    "Danas Marko dolazi ranije u kancelariju da završi izveštaj.",
                    "Danas Marko dolazi ranije u\nkancelariju da završi izveštaj.",
                    "Danas Marko dolazi\nranije u kancelariju\nda završi izveštaj.",
                    "Danas Marko dolazi\nranije u kancelariju\nda završi izveštaj.",
                ],
            ),
            (
                "Овај пројекат предводи Никола Тесла у главној лабораторији у Београду.",
                34,
                [
                    "Овај пројекат предводи Никола Тесла у главној лабораторији у Београду.",
                    "Овај пројекат предводи Никола Тесла\nу главној лабораторији у Београду.",
                    "Овај пројекат предводи\nНикола Тесла у главној\nлабораторији у Београду.",
                    "Овај пројекат предводи\nНикола Тесла у главној\nлабораторији у Београду.",
                ],
            ),
            (
                "Нисам сигуран да нећемо морати да кренемо раније него што смо планирали.",
                30,
                [
                    "Нисам сигуран да нећемо морати да кренемо раније него што смо планирали.",
                    "Нисам сигуран да нећемо морати\nда кренемо раније него што смо планирали.",
                    "Нисам сигуран да нећемо морати\nда кренемо раније\nнего што смо планирали.",
                    "Нисам сигуран да нећемо морати\nда кренемо раније\nнего што смо планирали.",
                ],
            ),
            (
                "We didn't expect to meet San Francisco engineers at the conference today.",
                30,
                [
                    "We didn't expect to meet San Francisco engineers at the conference today.",
                    "We didn't expect to meet San Francisco\nengineers at the conference today.",
                    "We didn't expect to meet\nSan Francisco engineers\nat the conference today.",
                    "We didn't expect to meet\nSan Francisco engineers\nat the conference today.",
                ],
            ),
            (
                "Today John arrives early, because he wants to review the entire draft before noon.",
                30,
                [
                    "Today John arrives early, because he wants to review the entire draft before noon.",
                    "Today John arrives early, because he wants\nto review the entire draft before noon.",
                    "Today John arrives early,\nbecause he wants to review\nthe entire draft before noon.",
                    "Today John arrives early,\nbecause he wants to review\nthe entire draft before noon.",
                ],
            ),
            (
                "First sentence ends here. Second sentence opens cleanly! Third part wraps onto line three.",
                36,
                [
                    "First sentence ends here. Second sentence opens cleanly! Third part wraps onto line three.",
                    "First sentence ends here. Second sentence opens\ncleanly! Third part wraps onto line three.",
                    "First sentence ends here.\nSecond sentence opens cleanly!\nThird part wraps onto line three.",
                    "First sentence ends here.\nSecond sentence opens cleanly!\nThird part wraps onto line three.",
                ],
            ),
            (
                "Profesor dr. Marko Petrović je objasnio zašto ne smemo da preskočimo ovaj važan korak u analizi podataka.",
                32,
                [
                    "Profesor dr. Marko Petrović je objasnio zašto ne smemo da preskočimo ovaj važan korak u analizi podataka.",
                    "Profesor dr. Marko Petrović je objasnio zašto ne smemo\nda preskočimo ovaj važan korak u analizi podataka.",
                    "Profesor dr. Marko Petrović je objasnio\nzašto ne smemo da preskočimo ovaj\nvažan korak u analizi podataka.",
                    "Profesor dr. Marko Petrović\nje objasnio zašto ne smemo\nda preskočimo ovaj važan\nkorak u analizi podataka.",
                ],
            ),
            (
                "Када смо стигли у Нови Сад, одмах смо отишли на састанак са колегама из централног тима за развој софтвера.",
                32,
                [
                    "Када смо стигли у Нови Сад, одмах смо отишли на састанак са колегама из централног тима за развој софтвера.",
                    "Када смо стигли у Нови Сад, одмах смо отишли на састанак\nса колегама из централног тима за развој софтвера.",
                    "Када смо стигли у Нови Сад, одмах\nсмо отишли на састанак са колегама\nиз централног тима за развој софтвера.",
                    "Када смо стигли у Нови Сад,\nодмах смо отишли на састанак\nса колегама из централног\nтима за развој софтвера.",
                ],
            ),
            (
                "She told us that she can't join the meeting in New York without her manager's final approval.",
                30,
                [
                    "She told us that she can't join the meeting in New York without her manager's final approval.",
                    "She told us that she can't join the meeting\nin New York without her manager's final approval.",
                    "She told us that she can't join\nthe meeting in New York without\nher manager's final approval.",
                    "She told us that she can't\njoin the meeting in New York\nwithout her manager's\nfinal approval.",
                ],
            ),
            (
                "Međutim Marko radi bez prestanka na ovom zadatku.",
                18,
                [
                    "Međutim Marko radi bez prestanka na ovom zadatku.",
                    "Međutim Marko radi\nbez prestanka na ovom zadatku.",
                    "Međutim Marko\nradi bez prestanka\nna ovom zadatku.",
                    "Međutim Marko\nradi bez prestanka\nna ovom zadatku.",
                ],
            ),
            (
                "Aleksandar Tesla radi svakog dana u laboratoriji.",
                20,
                [
                    "Aleksandar Tesla radi svakog dana u laboratoriji.",
                    "Aleksandar Tesla radi\nsvakog dana u laboratoriji.",
                    "Aleksandar Tesla\nradi svakog dana\nu laboratoriji.",
                    "Aleksandar Tesla\nradi svakog dana\nu laboratoriji.",
                ],
            ),
            (
                "Kratak titl u jednom redu.",
                42,
                [
                    "Kratak titl u jednom redu.",
                    "Kratak titl u jednom redu.",
                    "Kratak titl u jednom redu.",
                    "Kratak titl u jednom redu.",
                ],
            ),
        ];

        for (idx, (text, max_chars, expected_by_lines)) in corpus.iter().enumerate() {
            for max_lines in 1u32..=4u32 {
                let actual = wrap_balanced_lines(text, *max_chars, max_lines);
                assert_eq!(
                    actual,
                    expected_by_lines[(max_lines - 1) as usize],
                    "Parity mismatch on sentence #{} (max_lines={max_lines})",
                    idx + 1
                );
                assert_eq!(
                    actual.replace('\n', " "),
                    *text,
                    "Wrapped text must preserve all words on sentence #{}",
                    idx + 1
                );
            }
        }

        // Canonical cue warning IDs & thresholds parity matrix (1:1 with subtitleUtils.test.ts)
        let standard_rules = SegmentRules::default();
        let warning_cases: [(u64, u64, &str, f64, &[&str]); 6] = [
            (1000, 4000, "Dobro došli u EasySRT Studio.", 9.7, &[]),
            (
                0,
                2000,
                "Ovo je malo brži titl sa trideset osam",
                19.0,
                &["high_cps"],
            ),
            (
                0,
                500,
                "Ovaj prvi red ima mnogo više od četrdeset dva karaktera u jednom redu titla.\nDrugi red.\nTreći red.",
                192.0,
                &[
                    "critical_cps",
                    "line_too_long",
                    "too_many_lines",
                    "duration_too_short",
                ],
            ),
            (0, 8500, "Dugačak prikaz na ekranu.", 2.9, &["duration_too_long"]),
            (
                0,
                3000,
                "Prvi red.\nDrugi red.\nTreći red.",
                9.7,
                &["too_many_lines"],
            ),
            (0, 200, "   ", 0.0, &[]),
        ];

        for (start_ms, end_ms, source_text, expected_cps, expected_warnings) in warning_cases {
            let mut cue = SubtitleCue {
                id: 1,
                start_ms,
                end_ms,
                source_text: source_text.to_string(),
                translated_text: String::new(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 0.0,
                warnings: Vec::new(),
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            };
            compute_cue_metrics(&mut cue, &standard_rules);
            assert_eq!(cue.cps, expected_cps);
            let expected: Vec<String> = expected_warnings.iter().map(|s| (*s).to_string()).collect();
            assert_eq!(cue.warnings, expected);
        }
    }

    #[test]
    fn keeps_leading_discourse_fillers_like_znaci_ovaj_attached_to_continuing_clause() {
        let rules = SegmentRules::default();

        let en_words = vec![
            word(9_830, 10_120, "Like,"),
            word(10_550, 10_800, "you"),
            word(10_820, 11_100, "know,"),
            word(11_150, 11_400, "you"),
            word(11_420, 11_650, "got"),
            word(11_670, 11_800, "to"),
            word(11_820, 12_100, "take"),
            word(12_120, 12_400, "care"),
            word(12_420, 12_550, "of"),
            word(12_570, 12_800, "your"),
            word(12_820, 13_300, "bodies."),
        ];
        let en_cues = segment_words(&en_words, &rules);
        assert_eq!(en_cues.len(), 1, "isolated 'Like,' should not become its own cue: {en_cues:?}");
        assert!(en_cues[0].source_text.starts_with("Like, you know,"));

        let sr_words = vec![
            word(1_000, 1_300, "Znači,"),
            word(1_900, 2_300, "krećemo"),
            word(2_350, 2_800, "sutra"),
            word(2_850, 3_300, "ujutru."),
        ];
        let sr_cues = segment_words(&sr_words, &rules);
        assert_eq!(sr_cues.len(), 1, "isolated 'Znači,' should stay attached: {sr_cues:?}");
        assert!(sr_cues[0].source_text.starts_with("Znači, krećemo"));
    }

    #[test]
    fn coalesces_same_speaker_micro_cues_and_keeps_standalone_replies_intact() {
        let rules = SegmentRules::default();
        let mk_cue = |id: u32, start_ms: u64, end_ms: u64, text: &str| -> SubtitleCue {
            let mut cue = SubtitleCue {
                id,
                start_ms,
                end_ms,
                source_text: text.to_string(),
                translated_text: String::new(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 0.0,
                warnings: Vec::new(),
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            };
            compute_cue_metrics(&mut cue, &rules);
            cue
        };

        // 1. Short same-speaker fragments (< 900 ms / 1-2 words, gap <= 700 ms) coalesce and keep >= 80 ms gap
        let mut cues = vec![
            mk_cue(1, 0, 500, "Prosto"),
            mk_cue(2, 700, 1400, "nisam siguran"),
            mk_cue(3, 1600, 2200, "u to."),
            // Gap > 700ms -> stays separate
            mk_cue(4, 3100, 4200, "Idemo dalje."),
        ];
        coalesce_same_speaker_micro_cues(&mut cues, &[], &rules);
        assert_eq!(cues.len(), 2, "expected coalescence into 2 cues: {cues:?}");
        assert_eq!(cues[0].source_text, "Prosto nisam siguran u to.");
        assert_eq!(cues[0].start_ms, 0);
        assert_eq!(cues[0].end_ms, 2200);
        assert_eq!(cues[1].source_text, "Idemo dalje.");
        assert!(cues[1].start_ms.saturating_sub(cues[0].end_ms) >= MIN_INTER_CUE_GAP_MS);

        // 2. Standalone short replies ("Da.", "Ne.", "Vau.", "Yes.", "No.") bounded by clear pauses stay separate
        for reply in ["Da.", "Ne.", "Vau.", "Yes.", "No."] {
            let mut reply_cues = vec![
                mk_cue(1, 0, 1500, "Razumeš li šta kažem?"),
                mk_cue(2, 1900, 2300, reply),
                mk_cue(3, 2700, 4200, "Nastavljamo sa radom sutra."),
            ];
            coalesce_same_speaker_micro_cues(&mut reply_cues, &[], &rules);
            assert_eq!(
                reply_cues.len(),
                3,
                "standalone reply '{reply}' bounded by pauses must stay separate: {reply_cues:?}"
            );
            assert_eq!(reply_cues[1].source_text, reply);
        }

        // 3. Speaker change boundary blocks coalescence even when fragment is < 900 ms
        let mut speaker_blocked = vec![
            mk_cue(1, 0, 500, "Sigurno"),
            mk_cue(2, 650, 1800, "dolazimo sutra."),
        ];
        coalesce_same_speaker_micro_cues(&mut speaker_blocked, &[650], &rules);
        assert_eq!(speaker_blocked.len(), 2);

        // 4. Respects max_duration_ms and max_chars_per_line * max_lines budgets
        let tight_rules = SegmentRules {
            max_chars_per_line: 20,
            max_lines: 1,
            max_duration_ms: 2000,
            ..SegmentRules::default()
        };
        let mut budget_blocked = vec![
            mk_cue(1, 0, 500, "Prvi kratak"),
            mk_cue(2, 650, 2200, "nastavak rečenice."),
        ];
        coalesce_same_speaker_micro_cues(&mut budget_blocked, &[], &tight_rules);
        assert_eq!(budget_blocked.len(), 2);

        // 5. End-to-end via segment_words: single-word non-reply fragment merges cleanly
        let words = vec![
            word(0, 300, "Bio"),
            word(320, 600, "sam"),
            word(900, 1250, "siguran."),
        ];
        let seg_cues = segment_words(&words, &rules);
        assert_eq!(seg_cues.len(), 1);
        assert_eq!(seg_cues[0].source_text, "Bio sam siguran.");
    }

    #[test]
    fn bound_prefix_tokens_never_split_across_cues_or_wrapped_lines() {
        for tok in [
            "naj", "ne", "pre", "pod", "nad", "anti", "ultra", "нај", "пре", "под",
        ] {
            assert!(
                is_bound_prefix_token(tok),
                "expected '{tok}' to be recognized as a bound prefix token"
            );
        }
        assert!(!is_bound_prefix_token("Ne."));
        assert!(!is_bound_prefix_token("Ne,"));

        // Hard character limit landing right on separated Whisper token "naj" must roll back
        // so "naj" stays with "turističkijim" in the next cue.
        let rules = SegmentRules {
            preset: SegmentPreset::Custom,
            max_chars_per_line: 20,
            max_lines: 1,
            min_duration_ms: 600,
            max_duration_ms: 5000,
            max_cps: 18.0,
            split_on_speaker_change: true,
            dialogue_dashes: false,
        };
        let words = vec![
            word(0, 350, "Bio"),
            word(350, 650, "sam"),
            word(650, 800, "u"),
            word(800, 1100, "onim"),
            word(1100, 1300, "naj"),
            word(1300, 2100, "turističkijim"),
            word(2100, 2700, "gradovima."),
        ];
        let cues = segment_words(&words, &rules);
        assert!(cues.len() >= 2);
        assert!(
            !cues[0].source_text.ends_with("naj"),
            "cue 0 must not end on separated bound prefix 'naj': {:?}",
            cues
        );
        assert!(
            cues.iter().any(|c| c.source_text.contains("naj turističkijim")),
            "bound prefix 'naj' must remain paired with stem 'turističkijim': {:?}",
            cues
        );

        // Line wrapping also keeps "naj" + "turističkijim" on the same line (both within budget and under tight limit)
        for limit in [32, 26] {
            let wrapped =
                wrap_balanced_lines("Bio sam u onim naj turističkijim gradovima.", limit, 2);
            assert!(
                !wrapped.lines().next().unwrap_or("").ends_with("naj"),
                "line 1 (limit={limit}) must not end on bound prefix 'naj': {wrapped:?}"
            );
        }
    }

    #[test]
    fn deduplicates_consecutive_asr_echoes_without_speaker_change() {
        let rules = SegmentRules::default();
        let mk_cue = |id: u32, start_ms: u64, end_ms: u64, text: &str| -> SubtitleCue {
            let mut cue = SubtitleCue {
                id,
                start_ms,
                end_ms,
                source_text: text.to_string(),
                translated_text: String::new(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 0.0,
                warnings: Vec::new(),
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            };
            compute_cue_metrics(&mut cue, &rules);
            cue
        };

        // 1. Consecutive echo (< 600ms, case/punct-insensitive, >= 3 words) merges span cleanly
        let mut cues = vec![
            mk_cue(1, 0, 1500, "Imamo prave igrače u napadu."),
            mk_cue(2, 1800, 3200, "imamo prave igrače u napadu!"),
            // Echo separated by >= 600ms is NOT dropped
            mk_cue(3, 3900, 5200, "Imamo prave igrače u napadu."),
            // Echo across speaker change is NOT dropped
            mk_cue(4, 5400, 6600, "Imamo prave igrače u napadu."),
        ];
        deduplicate_consecutive_asr_echoes(&mut cues, &[5400], &rules);
        assert_eq!(cues.len(), 3, "expected echo #2 dropped: {cues:?}");
        assert_eq!(cues[0].start_ms, 0);
        assert_eq!(cues[0].end_ms, 3200);
        assert_eq!(cues[1].start_ms, 3900);
        assert_eq!(cues[2].start_ms, 5400);

        // 2. Short < 3 words & < 12 chars (e.g. "Da, da.") is NOT treated as an echo
        let mut short_cues = vec![
            mk_cue(1, 0, 500, "Da, da."),
            mk_cue(2, 700, 1200, "Da, da."),
        ];
        deduplicate_consecutive_asr_echoes(&mut short_cues, &[], &rules);
        assert_eq!(short_cues.len(), 2);

        // 3. Integrated into segment_words pipeline
        let words = vec![
            word(0, 400, "Imamo"),
            word(400, 800, "prave"),
            word(800, 1200, "igrače"),
            word(1200, 1600, "danas."),
            word(1900, 2300, "Imamo"),
            word(2300, 2700, "prave"),
            word(2700, 3100, "igrače"),
            word(3100, 3500, "danas."),
        ];
        let seg_cues = segment_words(&words, &rules);
        assert_eq!(seg_cues.len(), 1, "expected ASR echo deduplicated: {seg_cues:?}");
        assert_eq!(seg_cues[0].source_text, "Imamo prave igrače danas.");
    }

    #[test]
    fn applies_dialogue_dashes_and_accounts_for_prefix_width_in_wrapping() {
        let rules = SegmentRules::default(); // 42 chars x 2 lines

        // 1. Rapid short back-and-forth exchange formats as "- Line A\n- Line B"
        let rapid_words = vec![
            word(0, 350, "Kako"),
            word(350, 700, "si?"),
            word(880, 1250, "Odlično,"),
            word(1250, 1650, "hvala."),
        ];
        let rapid_proj = segment_words_with_dialogue_dashes(
            "job-rapid",
            "/tmp/test.wav",
            &rapid_words,
            "sr",
            &rules,
            &[],
            &[880],
            true,
        )
        .unwrap();
        assert_eq!(rapid_proj.cues.len(), 1);
        assert_eq!(rapid_proj.cues[0].source_text, "- Kako si?\n- Odlično, hvala.");
        assert!(rapid_proj.cues[0].warnings.is_empty());

        // 2. Separate speaker-change turn (gap <= 1500ms) gets "- " prefix and wraps accounting for 2 chars
        let turn_text = "Mislim da možemo da završimo sve na vreme."; // exactly 42 chars
        assert_eq!(turn_text.chars().count(), 42);
        let mut words = vec![
            word(0, 500, "Šta"),
            word(500, 1000, "misliš"),
            word(1000, 1600, "o"),
            word(1600, 2200, "ovom"),
            word(2200, 2800, "velikom"),
            word(2800, 3400, "zajedničkom"),
            word(3400, 4000, "planu?"),
        ];
        let mut turn2 = continuous_words(turn_text, 4700, 250); // 700ms gap (> 500ms rapid pair, <= 1500ms)
        let boundary_ms = turn2[0].start_ms;
        words.append(&mut turn2);

        let proj_dashed = segment_words_with_dialogue_dashes(
            "job-dash",
            "/tmp/test.wav",
            &words,
            "sr",
            &rules,
            &[],
            &[boundary_ms],
            true,
        )
        .unwrap();
        assert_eq!(proj_dashed.cues.len(), 2);
        assert!(proj_dashed.cues[1].source_text.starts_with("- "));
        assert!(
            proj_dashed.cues[1].source_text.contains('\n'),
            "42-char turn + 2-char '- ' prefix (=44 > 42) must wrap onto 2 lines: {:?}",
            proj_dashed.cues[1].source_text
        );
        for line in proj_dashed.cues[1].source_text.lines() {
            assert!(
                line.chars().count() <= 42,
                "line exceeds 42 chars: {line:?}"
            );
        }
        assert!(!proj_dashed.cues[1]
            .warnings
            .contains(&"line_too_long".to_string()));

        // 3. When dialogue_dashes == false, no dashes are added
        let proj_plain = segment_words_with_dialogue_dashes(
            "job-plain",
            "/tmp/test.wav",
            &words,
            "sr",
            &rules,
            &[],
            &[boundary_ms],
            false,
        )
        .unwrap();
        assert_eq!(proj_plain.cues.len(), 2);
        assert!(!proj_plain.cues[1].source_text.starts_with("- "));
    }

    #[test]
    fn keeps_short_unfinished_sentences_and_paused_clauses_intact_across_brief_pauses() {
        let rules = SegmentRules::default();

        // Short paused clause ("Igrate agresivno," + 450ms + "brzim tempom." = 31 chars) -> 1 cue
        let paused_clause = vec![
            word(0, 400, "Igrate"),
            word(400, 850, "agresivno,"),
            word(1300, 1650, "brzim"),
            word(1650, 2100, "tempom."),
        ];
        let cues_clause = segment_words(&paused_clause, &rules);
        assert_eq!(cues_clause.len(), 1, "short paused clause should stay 1 cue: {cues_clause:?}");
        assert_eq!(cues_clause[0].source_text, "Igrate agresivno, brzim tempom.");

        // Non-clause 620ms mid-sentence pause in a short sentence -> 1 cue
        let paused_mid = vec![
            word(0, 400, "Igrate"),
            word(400, 850, "agresivno"),
            word(1470, 1820, "brzim"),
            word(1820, 2250, "tempom."),
        ];
        let cues_mid = segment_words(&paused_mid, &rules);
        assert_eq!(cues_mid.len(), 1, "short mid-sentence pause should stay 1 cue: {cues_mid:?}");
        assert_eq!(cues_mid[0].source_text, "Igrate agresivno brzim tempom.");

        // Coalesce post-pass merges unfinished lowercase continuation up to 900ms,
        // even when neither half is < 900ms, while respecting >= 950ms pauses and terminal punct.
        let mk_cue = |id: u32, start_ms: u64, end_ms: u64, text: &str| -> SubtitleCue {
            let mut cue = SubtitleCue {
                id,
                start_ms,
                end_ms,
                source_text: text.to_string(),
                translated_text: String::new(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 0.0,
                warnings: Vec::new(),
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            };
            compute_cue_metrics(&mut cue, &rules);
            cue
        };
        let mut cont_cues = vec![
            mk_cue(1, 0, 1000, "Igrate agresivno,"),
            mk_cue(2, 1850, 2850, "brzim tempom."),
        ];
        coalesce_same_speaker_micro_cues(&mut cont_cues, &[], &rules);
        assert_eq!(cont_cues.len(), 1, "unfinished lowercase continuation <= 900ms should merge: {cont_cues:?}");
        assert_eq!(cont_cues[0].source_text, "Igrate agresivno, brzim tempom.");

        let mut long_gap_cues = vec![
            mk_cue(1, 0, 1000, "Igrate agresivno,"),
            mk_cue(2, 1950, 2950, "brzim tempom."),
        ];
        coalesce_same_speaker_micro_cues(&mut long_gap_cues, &[], &rules);
        assert_eq!(long_gap_cues.len(), 2, "pause >= 950ms must stay split: {long_gap_cues:?}");
    }

    #[test]
    fn keeps_genuine_long_pauses_speaker_changes_and_standalone_replies_split() {
        let rules = SegmentRules::default();

        // 1. Long pause (>= 1100 ms) still splits cleanly
        let long_pause = vec![
            word(0, 400, "Igrate"),
            word(400, 850, "agresivno,"),
            word(2000, 2350, "brzim"),
            word(2350, 2750, "tempom."),
        ];
        let long_cues = segment_words(&long_pause, &rules);
        assert_eq!(long_cues.len(), 2, "pause >= 1100ms must split: {long_cues:?}");
        assert_eq!(long_cues[0].source_text, "Igrate agresivno,");
        assert_eq!(long_cues[1].source_text, "brzim tempom.");

        // 2. Speaker change still forces split on short clause
        let mut speaker_words = vec![
            word(0, 400, "Igrate"),
            word(400, 850, "agresivno,"),
            word(1050, 1400, "brzim"),
            word(1400, 1800, "tempom."),
        ];
        speaker_words[2].speaker_change = true;
        let speaker_cues = segment_words(&speaker_words, &rules);
        assert_eq!(speaker_cues.len(), 2, "speaker change must split: {speaker_cues:?}");

        // 3. Standalone replies ("Da.", "Ne!") stay separate
        let replies = vec![
            word(0, 300, "Da."),
            word(800, 1200, "Idemo"),
            word(1200, 1600, "dalje."),
            word(2200, 2500, "Ne!"),
            word(3000, 3400, "Čekaj"),
            word(3400, 3800, "ovde."),
        ];
        let reply_cues = segment_words(&replies, &rules);
        assert_eq!(reply_cues.len(), 4, "standalone replies must stay split: {reply_cues:?}");
        assert_eq!(reply_cues[0].source_text, "Da.");
        assert_eq!(reply_cues[2].source_text, "Ne!");
    }

    #[test]
    fn long_block_splits_cleanly_at_comma_and_rolls_back_two_word_post_comma_starters() {
        // 1. Standard 84-char budget with a 21-char comma prefix (21 >= 84/4 = 21, < 84/3 = 28)
        //    and >= 24 remaining chars after last_fit_idx so hit_hard_limit breaks right at comma.
        let std_rules = SegmentRules::default();
        let long_sentence = "Sutra ujutru stižemo, a onda ćemo zajedno obići sve nove velike radionice i laboratorije, pa ćemo razgovarati sa celim timom iz Beograda.";
        let words = continuous_words(long_sentence, 0, 150);
        let cues = segment_words(&words, &std_rules);
        assert!(cues.len() >= 2, "expected multi-cue split: {cues:?}");
        assert_eq!(
            cues[0].source_text.replace('\n', " "),
            "Sutra ujutru stižemo,",
            "hard-limit lookback should split right at 21-char comma: {cues:?}"
        );

        // 2. 2-word post-comma clause-starter rollback: when hard limit lands on ", <conj> <word>",
        //    roll back to the comma so "<conj> <word>" starts block 2.
        let slow_words = vec![
            word(0, 1500, "Stigli"),
            word(1500, 3000, "smo"),
            word(3000, 4500, "brzo,"), // 16 chars (< 21 min_clause_prefix_chars)
            word(4500, 5500, "ali"),
            word(5500, 6800, "Marko"), // cue_dur = 6800 <= 7000
            word(6800, 8200, "odmah"), // > 7000 -> hit_hard_limit!
            word(8200, 9000, "nastavlja"),
            word(9000, 9800, "svoj"),
            word(9800, 10600, "veliki"),
            word(10600, 11400, "posao."),
        ];
        let slow_cues = segment_words(&slow_words, &std_rules);
        assert!(slow_cues.len() >= 2, "expected split on duration limit: {slow_cues:?}");
        assert_eq!(
            slow_cues[0].source_text.replace('\n', " "),
            "Stigli smo brzo,",
            "2-word post-comma starter rollback should move 'ali Marko' to cue 2: {slow_cues:?}"
        );
        assert!(
            slow_cues[1].source_text.replace('\n', " ").starts_with("ali Marko"),
            "cue 2 should start with 'ali Marko': {slow_cues:?}"
        );
    }

    #[test]
    fn wrap_balanced_lines_avoids_one_word_post_comma_orphan_on_line_one() {
        let text = "Oni znaju, prijatelju svi dolaze večeras.";
        let wrapped = wrap_balanced_lines(text, 30, 2);
        assert_eq!(
            wrapped,
            "Oni znaju,\nprijatelju svi dolaze večeras."
        );
    }

    #[test]
    fn keeps_english_degree_modifiers_with_following_head_across_cue_boundaries() {
        for mod_word in ["most", "more", "less", "least", "very", "too"] {
            assert!(
                is_dangling_function_word(mod_word),
                "expected degree modifier '{mod_word}' to be guarded from dangling"
            );
        }

        // Tight char limit near "the most" must push "the most" onto cue 2 with "important"
        let rules = SegmentRules {
            preset: SegmentPreset::Custom,
            max_chars_per_line: 22,
            max_lines: 1,
            min_duration_ms: 600,
            max_duration_ms: 5000,
            max_cps: 18.0,
            split_on_speaker_change: true,
            dialogue_dashes: false,
        };
        let words = vec![
            word(0, 350, "This"),
            word(350, 550, "is"),
            word(550, 800, "really"),
            word(800, 1000, "the"),
            word(1000, 1250, "most"),
            word(1250, 1800, "important"),
            word(1800, 2300, "decision."),
        ];
        let cues = segment_words(&words, &rules);
        assert!(cues.len() >= 2, "expected multiple cues: {cues:?}");
        assert!(
            !cues[0].source_text.ends_with("most"),
            "cue 0 must not end on degree modifier 'most': {cues:?}"
        );
        assert!(
            cues.iter().any(|c| c.source_text.contains("most important")),
            "'most important' must stay paired in the same cue: {cues:?}"
        );
    }

    #[test]
    fn collapses_spoken_stutters_while_preserving_intentional_emphases_and_speaker_turns() {
        // 1. 3+ consecutive identical words collapse to 1 preserving widest start..end timing span
        //    and leading capitalization while dropping intermediate stutter commas.
        let words = vec![
            word(100, 300, "I've,"),
            word(320, 520, "I've,"),
            word(550, 780, "I've"),
            word(800, 1050, "seen"),
            word(1050, 1250, "the"),
            word(1260, 1450, "the"),
            word(1470, 1700, "game"),
            word(1700, 1900, "to"),
            word(1920, 2100, "to"),
            word(2120, 2400, "win."),
        ];
        let collapsed = collapse_spoken_stutters(&words);
        let texts: Vec<&str> = collapsed.iter().map(|w| w.text.as_str()).collect();
        assert_eq!(texts, vec!["I've", "seen", "the", "game", "to", "win."]);
        assert_eq!(collapsed[0].start_ms, 100);
        assert_eq!(collapsed[0].end_ms, 780);
        assert_eq!(collapsed[2].start_ms, 1050);
        assert_eq!(collapsed[2].end_ms, 1450);

        // 2. Serbian short function word stutters collapse, while intentional emphases stay intact
        let sr_words = vec![
            word(0, 200, "Nego,"),
            word(220, 420, "nego"),
            word(450, 700, "te"),
            word(710, 900, "te"),
            word(920, 1200, "stvari,"),
            word(1300, 1500, "Da,"),
            word(1520, 1750, "da,"),
            word(1800, 2000, "ne,"),
            word(2020, 2250, "ne."),
        ];
        let sr_collapsed = collapse_spoken_stutters(&sr_words);
        let sr_texts: Vec<&str> = sr_collapsed.iter().map(|w| w.text.as_str()).collect();
        assert_eq!(
            sr_texts,
            vec!["Nego", "te", "stvari,", "Da,", "da,", "ne,", "ne."]
        );

        let en_emph = vec![
            word(0, 200, "No,"),
            word(220, 420, "no,"),
            word(500, 700, "yes,"),
            word(720, 950, "yes."),
        ];
        let en_collapsed = collapse_spoken_stutters(&en_emph);
        let en_texts: Vec<&str> = en_collapsed.iter().map(|w| w.text.as_str()).collect();
        assert_eq!(en_texts, vec!["No,", "no,", "yes,", "yes."]);

        // 3. Never collapse across speaker_change boundaries
        let mut cross_speaker = vec![word(0, 200, "the"), word(300, 500, "the")];
        cross_speaker[1].speaker_change = true;
        assert_eq!(collapse_spoken_stutters(&cross_speaker).len(), 2);

        // 4. Wired into segment_words_with_options when remove_fillers == true, bypassed when false
        let rules = SegmentRules::default();
        let clean_cues = segment_words_with_options(&words, &rules, &[], false, true);
        assert_eq!(clean_cues.len(), 1);
        assert_eq!(clean_cues[0].source_text, "I've seen the game to win.");

        let verbatim_cues = segment_words_with_options(&words, &rules, &[], false, false);
        assert_eq!(verbatim_cues.len(), 1);
        assert_eq!(
            verbatim_cues[0].source_text.replace('\n', " "),
            "I've, I've, I've seen the the game to to win."
        );
    }

    #[test]
    fn does_not_apply_dialogue_dashes_mid_sentence_or_before_lowercase() {
        let rules = SegmentRules {
            dialogue_dashes: true,
            ..SegmentRules::default()
        };

        // 1. Mid-sentence speaker change where previous cue has no terminal punctuation
        //    and next starts lowercase must NEVER get "- "
        let mut cues = vec![
            SubtitleCue {
                id: 1,
                start_ms: 0,
                end_ms: 1400,
                source_text: "To je nešto što".to_string(),
                translated_text: String::new(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 10.0,
                warnings: vec![],
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            },
            SubtitleCue {
                id: 2,
                start_ms: 1600,
                end_ms: 3000,
                source_text: "verujem da možemo.".to_string(),
                translated_text: String::new(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 10.0,
                warnings: vec![],
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            },
            // 2. Genuine sentence-terminal boundary + uppercase next cue gets "- "
            SubtitleCue {
                id: 3,
                start_ms: 3400,
                end_ms: 4800,
                source_text: "Da li se slažeš?".to_string(),
                translated_text: String::new(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 10.0,
                warnings: vec![],
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            },
            SubtitleCue {
                id: 4,
                start_ms: 5100,
                end_ms: 6500,
                source_text: "Naravno, potpuno se slažem.".to_string(),
                translated_text: String::new(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 10.0,
                warnings: vec![],
                asr_confidence: None,
                low_confidence_words: Vec::new(),
            },
        ];

        apply_dialogue_dashes_with_flags(&mut cues, &[false, true, false, true], &rules, true);
        assert_eq!(cues.len(), 3, "rapid genuine dialogue pair merges cues 3+4");
        assert!(!cues[1].source_text.starts_with("- "));
        assert_eq!(cues[1].source_text, "verujem da možemo.");
        assert_eq!(
            cues[2].source_text,
            "- Da li se slažeš?\n- Naravno, potpuno se slažem."
        );
    }

    fn word_p(start_ms: u64, end_ms: u64, text: &str, probability: f64) -> TimedWord {
        TimedWord {
            start_ms,
            end_ms,
            text: text.to_string(),
            probability,
            speaker_change: false,
        }
    }

    #[test]
    fn asr_confidence_high_prob_cue_has_rounded_mean_and_no_warning() {
        let words = vec![
            word_p(0, 300, "Zdravo", 0.9124),
            word_p(300, 650, "svima,", 0.9556),
            word_p(650, 1000, "dobrodošli.", 0.9812),
        ];
        let cues = segment_words(&words, &SegmentRules::default());
        assert_eq!(cues.len(), 1);
        assert_eq!(cues[0].asr_confidence, Some(0.95));
        assert!(cues[0].low_confidence_words.is_empty());
        assert!(!cues[0].warnings.contains(&"low_asr_confidence".to_string()));

        // Empty or non-finite probabilities -> None
        let empty = AsrConfidenceStats::from_words(&[]);
        assert_eq!(empty.prob_count, 0);
        let nan_stats = AsrConfidenceStats::from_words(&[word_p(0, 200, "test", f64::NAN)]);
        assert_eq!(nan_stats.prob_count, 0);
        let mut cue = cues[0].clone();
        nan_stats.apply_to_cue(&mut cue);
        assert_eq!(cue.asr_confidence, None);
        assert!(cue.low_confidence_words.is_empty());
    }

    #[test]
    fn asr_confidence_flags_single_low_prob_word_and_low_mean() {
        // High mean (> 0.68), but single word < 0.45 triggers warning + low_confidence_words
        let single_low = vec![
            word_p(0, 300, "We", 0.99),
            word_p(300, 600, "watched", 0.98),
            word_p(600, 900, "great", 0.97),
            word_p(900, 1300, "Efes,", 0.40),
            word_p(1300, 1700, "tonight.", 0.99),
        ];
        let cues = segment_words(&single_low, &SegmentRules::default());
        assert_eq!(cues.len(), 1);
        assert_eq!(cues[0].asr_confidence, Some(0.866));
        assert_eq!(cues[0].low_confidence_words, vec!["Efes".to_string()]);
        assert!(cues[0].warnings.contains(&"low_asr_confidence".to_string()));

        // No single word < 0.45, but mean < 0.68 triggers warning
        let low_mean = vec![
            word_p(0, 300, "Maybe", 0.60),
            word_p(300, 600, "this", 0.65),
            word_p(600, 900, "phrase", 0.70),
            word_p(900, 1200, "works.", 0.61),
        ];
        let cues_mean = segment_words(&low_mean, &SegmentRules::default());
        assert_eq!(cues_mean.len(), 1);
        assert_eq!(cues_mean[0].asr_confidence, Some(0.64));
        assert!(cues_mean[0]
            .warnings
            .contains(&"low_asr_confidence".to_string()));
        assert!(cues_mean[0].low_confidence_words.is_empty());
    }

    #[test]
    fn asr_confidence_excludes_punctuation_and_short_words_and_caps_at_five() {
        let words = vec![
            word_p(0, 100, "a", 0.20),
            word_p(100, 200, "I", 0.25),
            word_p(200, 300, "...", 0.10),
            word_p(300, 400, "—", 0.15),
            word_p(400, 600, "alpha,", 0.40),
            word_p(600, 800, "Alpha.", 0.41), // case-insensitive dup of alpha
            word_p(800, 1000, "bravo", 0.42),
            word_p(1000, 1200, "charlie", 0.43),
            word_p(1200, 1400, "delta", 0.44),
            word_p(1400, 1600, "echo", 0.50),
            word_p(1600, 1800, "foxtrot", 0.51),
            word_p(1800, 2000, "golf", 0.54),
        ];
        let stats = AsrConfidenceStats::from_words(&words);
        assert_eq!(
            stats.low_words,
            vec!["alpha", "bravo", "charlie", "delta", "echo"]
        );
        assert_eq!(stats.low_words.len(), 5);
    }

    #[test]
    fn compute_cue_metrics_preserves_low_asr_and_translation_fallback_warnings() {
        let rules = SegmentRules::default();
        let mut cue = SubtitleCue {
            id: 1,
            start_ms: 0,
            end_ms: 2000,
            source_text: "Ovo je malo brži titl sa trideset osam".to_string(),
            translated_text: String::new(),
            translated_variants: std::collections::BTreeMap::new(),
            cps: 0.0,
            warnings: vec![
                "low_asr_confidence".to_string(),
                "translation_fallback".to_string(),
            ],
            asr_confidence: Some(0.55),
            low_confidence_words: vec!["brži".to_string()],
        };
        compute_cue_metrics(&mut cue, &rules);
        assert!(cue.warnings.contains(&"high_cps".to_string()));
        assert!(cue.warnings.contains(&"low_asr_confidence".to_string()));
        assert!(cue.warnings.contains(&"translation_fallback".to_string()));

        // Calling again does not duplicate preserved warnings
        compute_cue_metrics(&mut cue, &rules);
        assert_eq!(
            cue.warnings
                .iter()
                .filter(|w| w.as_str() == "low_asr_confidence")
                .count(),
            1
        );
        assert_eq!(
            cue.warnings
                .iter()
                .filter(|w| w.as_str() == "translation_fallback")
                .count(),
            1
        );
    }

    #[test]
    fn asr_confidence_recomputes_across_micro_cue_coalescence_and_leading_conj_merge() {
        let rules = SegmentRules::default();

        // 1. Public coalesce_same_speaker_micro_cues merges confidence + low words + warning
        let mut micro_cues = vec![
            SubtitleCue {
                id: 1,
                start_ms: 0,
                end_ms: 600,
                source_text: "We".to_string(),
                translated_text: String::new(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 0.0,
                warnings: vec![],
                asr_confidence: Some(0.95),
                low_confidence_words: vec![],
            },
            SubtitleCue {
                id: 2,
                start_ms: 750,
                end_ms: 1500,
                source_text: "visited Singapur yesterday.".to_string(),
                translated_text: String::new(),
                translated_variants: std::collections::BTreeMap::new(),
                cps: 0.0,
                warnings: vec!["low_asr_confidence".to_string()],
                asr_confidence: Some(0.71),
                low_confidence_words: vec!["Singapur".to_string()],
            },
        ];
        coalesce_same_speaker_micro_cues(&mut micro_cues, &[], &rules);
        assert_eq!(micro_cues.len(), 1);
        // Weighted by word counts (1 * 0.95 + 3 * 0.71) / 4 = 3.08 / 4 = 0.77
        assert_eq!(micro_cues[0].asr_confidence, Some(0.77));
        assert_eq!(micro_cues[0].low_confidence_words, vec!["Singapur".to_string()]);
        assert!(micro_cues[0]
            .warnings
            .contains(&"low_asr_confidence".to_string()));

        // 2. Leading conjunction merge via CueWithMeta recomputes exact word-weighted mean
        let curr_words = vec![word_p(0, 200, "I,", 0.40)];
        let next_words = vec![
            word_p(1200, 1500, "zatim", 0.90),
            word_p(1500, 1800, "smo", 0.95),
            word_p(1800, 2100, "otišli.", 0.95),
        ];
        let curr_stats = AsrConfidenceStats::from_words(&curr_words);
        let next_stats = AsrConfidenceStats::from_words(&next_words);

        let mut curr_cue = SubtitleCue {
            id: 1,
            start_ms: 0,
            end_ms: 1000,
            source_text: "I,".to_string(),
            translated_text: String::new(),
            translated_variants: std::collections::BTreeMap::new(),
            cps: 0.0,
            warnings: vec![],
            asr_confidence: None,
            low_confidence_words: Vec::new(),
        };
        curr_stats.apply_to_cue(&mut curr_cue);
        compute_cue_metrics(&mut curr_cue, &rules);

        let mut next_cue = SubtitleCue {
            id: 2,
            start_ms: 1200,
            end_ms: 2450,
            source_text: "zatim smo otišli.".to_string(),
            translated_text: String::new(),
            translated_variants: std::collections::BTreeMap::new(),
            cps: 0.0,
            warnings: vec![],
            asr_confidence: None,
            low_confidence_words: Vec::new(),
        };
        next_stats.apply_to_cue(&mut next_cue);
        compute_cue_metrics(&mut next_cue, &rules);

        let merged = merge_isolated_leading_conjunction_cues(
            vec![
                CueWithMeta {
                    cue: curr_cue,
                    speech_end_ms: 200,
                    starts_new_speaker: false,
                    rolled_back_at_clause_boundary: false,
                    asr_stats: curr_stats,
                },
                CueWithMeta {
                    cue: next_cue,
                    speech_end_ms: 2100,
                    starts_new_speaker: false,
                    rolled_back_at_clause_boundary: false,
                    asr_stats: next_stats,
                },
            ],
            &rules,
            84,
        );
        assert_eq!(merged.len(), 1);
        // Exact mean: (0.40 + 0.90 + 0.95 + 0.95) / 4 = 0.8
        assert_eq!(merged[0].asr_confidence, Some(0.8));
        // "I," is 1 char so excluded from low_confidence_words, while min_prob 0.40 < 0.45 triggers warning
        assert!(merged[0].low_confidence_words.is_empty());
        assert!(merged[0]
            .warnings
            .contains(&"low_asr_confidence".to_string()));
    }
}
