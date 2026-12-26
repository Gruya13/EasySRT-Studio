# EasySRT Studio — Empirical Benchmarks & Engineering Summary

This document records the real-world 10-file performance and translation quality benchmarks conducted on **EasySRT Studio**, alongside a summary of the core performance, linguistic, and security capabilities shipped through `v0.4.0`.

---

## 1. Benchmark Environment & Corpus

All tests were executed on a constrained laptop GPU target to validate consumer hardware viability:
- **GPU**: NVIDIA GeForce RTX 3050 Laptop (**4,096 MiB VRAM**, `computeCapability 8.6 / sm_86`)
- **Whisper ASR Model**: `ggml-large-v3-turbo-q5_0.bin` (574 MB) + Silero VAD `ggml-silero-v6.2.0.bin`
- **Local LLM**: `gemma-3-4b-it-Q4_K_M.gguf` (2.49 GB) via `llama-server` Vulkan (`b12633`, `-np 1 -fitc 2048 -fitt 128 -ctk q8_0 -ctv q8_0`)
- **Cloud LLM**: DeepSeek API (`deepseek-chat`, `batch_size = 25`)
- **Test Corpus (`~/Downloads/voice_samples/*.mp3`)**: **10 diverse audio tracks** totaling **1,039.8 seconds (17.3 minutes)** and **234 subtitle cues** across US political speech, BBC news, Shakespearean monologues, humorous verse, Australian/Scottish accents, fables, Serbian Ijekavian poetry, and German poetry.

---

## 2. Empirical Benchmark Results

### 2.1 ASR Engine Optimization (Single Clip: `01_political_speech_en_us.mp3`, `89.2 s`)

| Whisper Configuration | Execution Time | Speedup vs. Untuned CPU | Notes |
| :--- | :---: | :---: | :--- |
| Prebuilt Linux CPU `whisper-cli` (default flags) | `73.90 s` | `1.0x` | Hyperthreading contention + beam search (`-bs 5`) overhead |
| CPU `whisper-cli` tuned (`-t 8 -bs 1 -bo 1 -nf`) | `43.63 s` | `1.69x` | Greedy decoding + physical core cap (`pipeline::whisper`) |
| Locally compiled CUDA `whisper-cli` (`sm_86`, tuned) | `3.28 s` | **`22.5x`** | `~27–34x` real-time ASR on RTX 3050 4 GB |

### 2.2 End-to-End 10-File Pipeline Progression (`1,039.8 s` Audio, `234` Cues)

| Run | Mode & Stack | Whisper ASR | LLM Inference | Warm Time (RTF) | Cold Wall Time (RTF) | Warning Cues |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **Run 1** | **Offline Local Baseline** (`Gemma 3 4B`, JSON array, untuned) | `30.3 s` | `570.7 s` | — | **`602.6 s` (`0.58x`)** | — |
| **Run 2** | **Offline Local Optimized** (`Gemma 3 4B`, keyed `json_schema` + `normalize_ekavian`) | `30.2 s` | `261.2 s` (`297.6 s` w/ startup) | `291.4 s` (`0.28x`) | **`329.2 s` (`0.32x`)** | `61 / 234` (`26.1%`) |
| **Run 3** | **Hybrid Sequential** (CUDA Whisper + `DeepSeek API`) | `29.5 s` | `44.4 s` | `73.8 s` (`0.07x`) | **`75.2 s` (`0.07x`)** | `46 / 234` (`19.7%`) |
| **Run 4** | **Hybrid Pipelined + CPS Budget** (`BENCH_PIPELINED=1`, GPU `i+1` overlaps DeepSeek `i`) | `30.2 s` | `41.7 s` (`73.5 s` per-file sum) | `72.0 s` (`0.07x`) | **`36.64 s` (`0.04x`)** | **`39 / 234` (`16.7%`)** |

> **Key Takeaway:** Enabling keyed `json_schema` + GPU layer auto-fit cut offline local latency nearly in half (`602.6 s → 329.2 s`, saving `273.4 s`). Switching translation to DeepSeek with the **Pipelined Cloud Batch Engine** compressed all 17.3 minutes of audio into **36.64 seconds wall clock (`28.4x` faster than real-time)** — an **`8.98x` speedup** over Run 2 and **`16.4x` speedup** over Run 1 — while per-cue `max_chars` budgets reduced high-CPS warnings by **15.2%** (`46 → 39`) prior to running Auto-Fit CPS.

### 2.3 Per-File Breakdown: Local Optimized (Run 2) vs. DeepSeek Pipelined (Run 4)

| File | Audio (s) | Lang / Op | Cues | Local Run 2 Cold (s) | DeepSeek Run 4 Per-File (s) | Local → DeepSeek Warnings |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `01_political_speech_en_us.mp3` | `89.2` | `en` → `sr` | `17` | `22.66` (`0.25x`) | `6.59` (`0.07x`) | `3` → `4` |
| `02_bbc_radio_news_en_uk.mp3` | `117.8` | `en` → `sr` | `29` | `37.57` (`0.32x`) | `8.70` (`0.07x`) | `12` → `8` |
| `03_dramatic_monologue_male_en.mp3` | `88.8` | `en` → `sr` | `19` | `27.33` (`0.31x`) | `5.92` (`0.07x`) | `7` → `1` |
| `04_dramatic_monologue_female_en.mp3` | `113.1` | `en` → `sr` | `19` | `23.24` (`0.21x`) | `5.74` (`0.05x`) | `4` → `1` |
| `05_humorous_nonsense_en.mp3` | `93.4` | `en` → `sr` | `18` | `27.91` (`0.30x`) | `6.22` (`0.07x`) | `2` → `2` |
| `06_australian_verse_en_au.mp3` | `112.6` | `en` → `sr` | `29` | `42.00` (`0.37x`) | `9.82` (`0.09x`) | `11` → `10` |
| `07_scottish_dialect_en_scots.mp3` | `69.4` | `en` → `sr` | `16` | `37.19` (`0.54x`) | `4.91` (`0.07x`) | `6` → `5` |
| `08_calm_prose_fable_en.mp3` | `118.0` | `en` → `sr` | `34` | `44.06` (`0.37x`) | `10.17` (`0.09x`) | `14` → `7` |
| `09_serbian_poetry_sr.mp3` | `121.9` | `hr/sr` polish | `25` | `34.07` (`0.28x`) | `7.23` (`0.06x`) | `0` → `0` |
| `10_german_poetry_de.mp3` | `115.6` | `de` → `sr` | `28` | `33.15` (`0.29x`) | `8.17` (`0.07x`) | `2` → `1` |
| **Total** | **`1,039.8`** | — | **`234`** | **`329.2` (`0.32x`)** | **`73.5` sum / `36.64 s` wall (`0.04x`)** | **`61` → `39`** |

---

## 3. Translation & Linguistic Quality Comparison (`Gemma 3 4B` vs. `DeepSeek API`)

Spot inspection across the generated `.sr.srt` tracks revealed clear behavioral differences:

| Dimension | Local `gemma-3-4b-it-Q4_K_M` (4 GB Offline) | Cloud `deepseek-chat` (Online) |
| :--- | :--- | :--- |
| **Whisper ASR Homophone Recovery** | Translates phonetic mistakes literally (`08` Cue 1: *"Section 37 of the Aesip for Children"* → `"Sekcija 37 Aesipa za Decu"`). | Infers intended meaning contextually (`08` Cue 1 → **`"Odeljak 37 Ezopovih basni za decu"`**; `09` Cue 5 *"Grki su tamo zaloga"* → **`"Gorki su tamo zalogaj"`**). |
| **Natural Serbian Grammar & Cases** | Occasional gender/case agreement errors (`01` Cue 1: `"Moja časna građanima"`, `02` Cue 2: `"jedna od najstranije stvari"`). | Consistently natural grammar and vocative/genitive inflection (`01` Cue 1: **`"Moji sugrađani,"`**, `02` Cue 1: **`"Ova potera za Nemcima koji u zbrci beže s obala Rajne"`**). |
| **Archaic / Poetic English (`04`)** | Struggles with Early Modern English, repeating source fragments verbatim (`"O Romeo, Romeo, o romeo, \| wherefore art thou romeo?"`, Cue 19 hallucinated line). | Translates accurately and idiomatically (`"O Romeo, Romeo"` / `"zašto si"` / `"druga. Ovaj snimak je u javnom domenu"`). |
| **Ekavian Standard Enforcement** | Pre-dictionary runs leaked Ijekavian words such as `potjeralo`, `grijati`, `posjetite`, `cvjetala`. Deterministic `normalize_ekavian()` now normalizes these automatically. | Follows strict Ekavian strongly by default; deterministic `normalize_ekavian()` guarantees uniformity on remaining slips (e.g., `09` Cue 4 `"grejati"`). |
| **German → Serbian (`10`)** | Mixed literal errors (`"pročeti na nemačkom"`). | Fluent phrasing while occasionally keeping song/poem titles in original German (`"Walküren von Heinrich Heine"`). |

---

## 4. Shipped Architecture & Quality Capabilities (`v0.3.2` → `v0.4.0`)

1. **4 GB VRAM Auto-Fit & Crash Recovery (`pipeline::llama_server`, `appStore`)**: `llama-server` launches with `-np 1 -fitc 2048 -fitt 128 -ctk q8_0 -ctv q8_0`, falls back automatically to CPU (`-ngl 0`) on GPU OOM, and checkpoints progress per batch.
2. **CUDA / Tuned Whisper Execution (`pipeline::whisper`)**: Caps threads to physical CPU cores and runs greedy fast decoding (`-bs 1 -bo 1 -nf -fa` or DTW preset alignment) with concurrent stderr pipe draining.
3. **Keyed `json_schema` Constrained Decoding (`pipeline::translator`)**: Enforces strict keyed `json_schema` (`{"1": "...", "2": "..."}`, `additionalProperties: false`) on local `llama-server` to guarantee 1:1 cue ID alignment and eliminate dropped-ID subdivision retries.
4. **Linguistic Segmentation & `1–4` Line Balanced Wrapping (`pipeline::segmenter`)**: Combines comma-first long-sentence lookahead, leading conjunction and discourse-filler attachment, configurable spoken filler stripping, orphan-starter rollback/shift, `80 ms` inter-cue breathing gaps, and balanced `1–4` line wrapping with negation/preposition/auxiliary guards.
5. **Pure-Rust Acoustic Speaker-Turn Diarizer & Background Media Probe (`pipeline::diarizer`, `pipeline::probe`)**: Zero-VRAM MFCC + MPM pitch autocorrelation speaker-change boundary detector (`0 MB` extra model download) paired with a preemptible 3-stage background intake probe estimating speaker count, language, and topic context.
6. **Dual Serbian Translation Style (`Natural` vs. `Formal`) & Ekavian Normalizer (`pipeline::translator`, `pipeline::sr_script`)**: Instant `0 ms` dual-style switching with independent per-style edit preservation, idiomatic Ekavian register prompts, 140+ exact/stem deterministic Ijekavian→Ekavian normalizations, and smart Cyrillic ↔ Latin conversion.
7. **Per-Cue `max_chars` CPS Budget & 1-Click "Auto-Fit CPS" (`CondenseCps`)**: Embeds calculated per-cue `max_chars` limits inside LLM payloads and provides targeted rewriting (`condense_project_cps`) that skips compliant batches.
8. **Pipelined Cloud Batch & Two-Phase Local Offline Batch (`appStore`, `pipeline::run_local_llm_batch`)**: Overlaps GPU Whisper transcription of file `i + 1` with asynchronous Cloud API translation of file `i` (`28.4x` real-time), while offline batches transcribe all queued files first and reuse a single warm `LlamaServerGuard`.
9. **Dual-Column Source ASR Correction (`JobOptions.correct_source_asr`, `pipeline::translator`)**: Single-pass structured translation mode (`{"1": {"source": "...", "text": "..."}}`) fixing obvious phonetic/homophone speech-to-text slips in `cue.source_text` alongside `cue.translated_text`.
10. **Cinema Dual-Pane Editor & `100%–2000%` Streaming Timeline (`DualEditorBand`, `WaveformTimeline`)**: Side-by-side Source & Translation editing with independent font-size controls, `600 ms` debounced checkpoint autosave, zero-base64 Web Audio + loopback HTTP/1.1 Range streaming (`127.0.0.1` `206 Partial Content` + lossless MP3 `Xing`/`Info` remuxing) across Linux WebKitGTK and Windows WebView2, `DENSE_TIMELINE_DOM_CLIP_LIMIT = 180` canvas virtualization, and cursor-anchored wheel zoom up to `2000%`.
11. **Defense-in-Depth Security & Supply-Chain Hardening (`storage.rs`, `setup_manager.rs`, `media_server.rs`, `ci.yml`, `release.yml`)**: Strict Tauri v2 CSP, OS Keyring + RAM session / opt-in DPAPI & encrypted local vault, `CustomOpenAi` HTTPS/SSRF validation with zero redirects, ephemeral `llama-server` bearer auth, `MediaServer` `MAX_REGISTERED_ENTRIES = 16` + Origin/Range hardening, SHA-256 + HTTPS download allowlists, SHA-pinned GitHub Actions, and `npm audit` + `cargo audit` CI gates.

---

## 5. Multi-Genre Serbian Linguistic Quality & Regression Rubric

To evaluate prompt updates, segmenter changes, and local GGUF (`gemma-3-4b-it-Q4_K_M` or newer) vs. Cloud (`deepseek-chat`) translation parity without overfitting to any single sample clip, EasySRT Studio defines a standardized **6-Axis Serbian Linguistic Quality & Regression Rubric** across **4 representative genres**.

### Evaluation Genres (Local Gitignored Corpus)
Reference human subtitles and multi-genre test recordings are stored strictly outside tracked source, prompt, and documentation files (e.g., under gitignored `test/`). Production prompts, dictionaries, and docs must **never** embed verbatim test-clip sentences.

| # | Genre | Key Evaluation Focus |
| :-: | :--- | :--- |
| **1** | **Broadcast Interview** | Press-conference / sports Q&A combining polite `Vi` addressing with living contemporary Ekavian spoken syntax (`da` + present). |
| **2** | **Long-Form Podcast** | `45–60` min peer `ti` dialogue testing zero cross-batch `Vi`/`ti` drift, micro-cue coalescence, ASR echo dedupe, filler cleanup, and domain proper nouns. |
| **3** | **Documentary / News** | Standard Ekavian broadcast register, impersonal/reflexive constructions, and zero English semantic calques. |
| **4** | **Narrative Monologue** | Expressive cadence, Wackernagel enclitic rhythm, cross-cue capitalization, and natural Serbian clause wrapping. |

### 6-Axis Quality Rubric (`1–5` Score per Axis per Clip)

| Axis | Evaluation Criteria |
| :--- | :--- |
| **1. Register & Address Consistency** | Accurate project-locked `Vi` vs. `ti` selection (`Auto` probe or explicit override) with zero intra-turn or cross-batch address drift. |
| **2. Ekavian Purity & Morphology** | Zero Ijekavian/Croatian lexical leakage; correct Serbian verb transitivity, case government, `-ov/-ev/-in` possessive capitalization, and unpalatalized foreign masculine `-k/-g/-h` vocatives. |
| **3. Anti-Calque & Idiomatic Naturalness** | Pragmatic idiomatic Serbian instead of literal English verb/phrase calques or stacked adverb pleonasms. |
| **4. Enclitic Placement & Segmentation Integrity** | Wackernagel second-slot enclitic fidelity, micro-cue coalescence (`coalesce_same_speaker_micro_cues`), bound-prefix protection (`is_bound_prefix_token`), dangling function-word shifting, and zero ASR echo duplicates. |
| **5. Serbian Orthography & Punctuation** | Clean Serbian punctuation with zero English initial-conjunction commas (`I,`, `Tako da,`), accurate cross-cue sentence capitalization (`fix_cross_cue_sentence_capitalization`), and consistent direct-speech quotes / optional dialogue dashes (`- `). |
| **6. Subtitle Readability & CPS Compliance** | Balanced `1–4` line wrapping (`<= 42` chars Standard / `<= 20` chars Reels), `>= 80 ms` inter-cue breathing gaps, and comfortable reading speed within target CPS budgets. |

---

## 6. `v0.6.0` Production Telemetry Findings & 14-Metric Regression Harness

### 6.1 Empirical Production Telemetry Baseline (`easysrt-telemetry-db`: `v0.5.0` / `v0.5.1`)
Before `v0.6.0` implementation, analysis of **`44` completed jobs**, **`25` exports**, and **`9` DAU days** surfaced concrete reliability, UX, and measurement gaps (zero fabricated estimates — exact observed counts from production telemetry and user reports):

| Finding | Observed Evidence | `v0.6.0` Engineering Response |
| :--- | :--- | :--- |
| **2-Hour Local LLM Truncation** | `job id: 69` (Windows `vram8Gb`, `llm-gemma3-4b-q8`, `2:04:15`, `2,003` cues) aborted at cue `#494–497` with truncated JSON under hardcoded `-c 2048 -fitc 2048` and `batch_size = 25`. | GPU-tier context scaling (`4096` / `-fitc 4096` on `8 GB+`, `3072` / `-fitc 2048` floor on `4 GB`/CPU), `localLlama` `batch_size.clamp(1, 12)`, `salvage_truncated_json_map()`, and single-cue plain-text / `"translation_fallback"` recovery. |
| **Same-Language `SR → SR` Trap** | `job id: 69` left `Auto-detect (EN / SR)` + default `Target: sr`, silently running `PolishSerbian` (`SR → SR`) instead of `SR → EN`. | Inline **`SR → SR • Polishing`** badge in Media Bin & `SettingsPanel → Processing` + 1-click **`Translate to EN`** action. |
| **High CPS Leakage** | **`27.3%`** (`1,836 / 6,731`) of exported `en → sr` cues and **`45.7%`** of `sr → sr` cues carried `high_cps` warnings, while `condense_used == 0` across all `25` exports. On `sr → sr`, mean CPS was **`24.49`** and **`40%` (`14/35`)** of cues required manual edits (primarily corrupted Whisper inflections/case endings). | Selective `auto_condense_high_cps` option, non-blocking amber `high_cps` banner with 1-click `Fit CPS` in `ExportModal`, and strengthened `PolishSerbian` grammatical agreement rules. |
| **Telemetry Blind Spots** | All **`33` Linux CUDA runs** (`asr_rtf = 0.05`) logged `whisper_backend = "cpu"` because `detect_whisper_backend()` omitted `libggml-cuda.so*`. `oom_cpu_fallback` (`false`) and `batch_subdivision_retries` (`0`) were hardcoded literals; 2-stage frontend runs emitted before LLM (`llm_elapsed_ms = 0`, `llm_rtf = 0`); `resolve_whisper_model_label()` logged `"unknown"` when `active_whisper_model_id` was `None`. | Check `libggml-cuda.so` / `libggml-cuda.so.*` & `libggml-vulkan.so*`, plumb real `used_cpu_fallback` & `subdivision_retries`, cache `WhisperStageStats` for merged 2-stage emission, and derive model label from resolved file stem. |

### 6.2 `v0.5.1` 10-File Linguistic Benchmark Baseline (`170` min)
On the local gitignored 10-file corpus (`3,149` AI cues vs. `1,529` human reference cues):
- **Passed with near-zero regressions:** `0` Ekavian/Ijekavian leaks, `0` `Tako da da`, `0` personal *trebati*, `0` wrong *Trenere* vocatives, `1` stutter across `3,149` cues, and `0.5%` lines `> 42` chars.
- **Targeted gaps driving `v0.6.0`:** Empty glossaries (`glossary = 0`) and non-native English accent Whisper homophones, intro-biased `AddressForm::Auto` on long podcasts, **`487` cues `> 20 CPS`** (vs. `190` human), and slow manual review of `1,000+`-cue files where only ~`1–3%` of cues contain low-probability Whisper tokens.

*(Post-`v0.6.0` re-run delta numbers against the local gitignored corpus are not recorded here until measured empirically via `scripts/linguistic-eval.mjs`.)*

### 6.3 Local 14-Metric Linguistic Evaluation Harness (`scripts/linguistic-eval.mjs`)
To prevent regressions across prompt, glossary, segmenter, and model updates without storing copyrighted media or verbatim transcripts in Git, `v0.6.0` ships a zero-dependency Node CLI (`scripts/linguistic-eval.mjs`, covered by `scripts/__tests__/linguistic-eval.test.mjs`):

```bash
node scripts/linguistic-eval.mjs \
  --input <output-dir-or-file> \
  --baseline <optional-baseline-dir> \
  --reference <optional-human-ref-dir> \
  --format markdown   # or: json
```

Supported inputs: `.sr.srt`, `.easysrt.json`, and `.srt` files (all test corpora stay strictly inside gitignored `test/`). The harness transliterates Serbian Cyrillic → Latin uniformly and reports **14 deterministic metrics**:

1. `cueCount` (total cues)
2. `totalWordCount` (total words)
3. `medianDurationMs` (median cue duration)
4. `shortCuesUnder1s` / `shortCuesUnder1sPct` (cues `< 1.0 s`)
5. `oneWordCues` / `oneWordCuesPct` (1-word cues)
6. `maxLineLength` (maximum line character count)
7. `linesOver42` / `linesOver42Pct` (lines `> 42` chars)
8. `cpsOver20` / `cpsOver20Pct` (cues `> 20 CPS`)
9. `gapsUnder80ms` (inter-cue gaps `< 80 ms`)
10. `addressFormDistribution` (`vi`, `ti`, `dominant`, `viRatio`)
11. `midSentenceLowercaseDialogueDashes` (lines starting with a dash + lowercase letter)
12. `fillerDensity` (`count`, `per100Words` across Serbian & English spoken fillers)
13. `linguisticDefects` (`stutters`, `takoDaDa`, `personalTrebati`, `hangingTails`, `total`)
14. `ekavianPurity` (`nonEkavianCount`, `isPure` against unambiguous Ijekavian/Croatian terms)
