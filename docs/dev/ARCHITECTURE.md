# EasySRT Studio — System Architecture & Technical Design

**EasySRT Studio** is an offline-first desktop application built on **Tauri v2**, **Rust**, **React 19**, **TypeScript**, and **Tailwind CSS v4**. It orchestrates local audio/video normalization, speech-to-text transcription, word-level subtitle segmentation, context-aware translation, Serbian Ekavian linguistic polishing, deterministic Serbian Cyrillic ↔ Latin script conversion, and multi-format subtitle import/export.

---

## 1. End-to-End Data Flow

EasySRT Studio supports two primary entry paths into its unified `SubtitleProject` data model:
1. **Media Bin & Multi-Clip Sequence / Batch Pipeline (`.mp3`, `.wav`, `.m4a`, `.flac`, `.ogg`, `.aac`, `.opus`, `.mp4`, `.mkv`, `.webm`)**: Stages imported files in the decoupled **Media Bin** with a preemptible background intake probe (`pipeline::probe`). Users either assemble multi-part clips magnetically onto Track 1 (`TimelineAudioClip[]`) for single-stream `ffmpeg::concat_clips_to_16khz_mono_wav` concatenation and unified cross-boundary transcription/translation (`Sequence`), or run independent `Batch` jobs — followed by Whisper ASR + Silero VAD, pure-Rust acoustic speaker-turn detection (`pipeline::diarizer`), and the word-level linguistic segmenter.
2. **Direct Subtitle Import (`.srt`, `.vtt`)**: Parses existing SubRip or WebVTT files (`pipeline::importer` / `parseSubtitleFileText`) directly into `SubtitleProject` cues for translation, dual-style Serbian switching, Ekavian polishing, script conversion, re-wrapping, Undo/Redo (`Ctrl+Z`/`Ctrl+Y`), and multi-format export.

```mermaid
flowchart TD
    subgraph Input["1. Media Bin, Intake Probe & Sequence Assembly"]
        A["Audio / Video Files (Media Bin)"] --> P["Preemptible Intake Probe (pipeline::probe)"]
        A -->|"Magnetic Sequence (TimelineAudioClip[])"| B["FFmpeg 16 kHz Mono PCM WAV / concat_clips_to_16khz_mono_wav (pipeline::ffmpeg)"]
        S["Existing .SRT / .VTT File"] --> I["Direct Subtitle Importer (pipeline::importer)"]
    end

    subgraph ASR["2. ASR, Diarization & Linguistic Segmentation (VRAM Stage 1)"]
        B --> C["whisper.cpp + Silero VAD v6.2.0 + Shared Glossary & Filename Hints Prompt"]
        C -->|"Process exits & releases 100% VRAM"| D1["Acoustic Speaker-Turn Diarizer (pipeline::diarizer)"]
        D1 --> D["Linguistic Word Segmenter (pipeline::segmenter)"]
    end

    I --> E
    D --> E["Checkpoint Saved (<data_dir>/checkpoints/<job_id>.easysrt.json)"]

    subgraph LLM["3. VRAM Handoff / Cloud Pipeline & LLM Processing"]
        E --> F{"Translation / Polishing Provider"}
        F -->|"Offline (LocalLlama): Two-Phase single warm guard"| G["LlamaServerGuard (127.0.0.1:<port>/v1, ephemeral token)"]
        F -->|"Online (DeepSeek / CustomOpenAi): HTTPS/SSRF guard"| H["HTTPS OpenAI-Compatible API"]
        P -.->|"Probed topic & suggestedAddress"| J
        G --> J["ID-Locked Context-Window Batch Engine (Natural/Formal + Project-Locked Vi/ti)"]
        H --> J
    end

    subgraph Post["4. Deterministic Post-Processing & Export"]
        J -->|"LlamaServerGuard::drop kills & reaps llama-server"| K["Ekavian Normalizer, Capitalization & Script Converter"]
        K --> L["1-4 Line Linguistic Wrapper, Dual-Style Cache & CPS Metrics"]
        L --> M["Cinema Studio UI (DualEditorBand + Magnetic WaveformTimeline 100%-2000%)"]
        M --> N["Exporter (.SRT, .VTT, .TXT — Unified Sequence or SplitPerClip)"]
    end
```

### Module Breakdown (`src-tauri/src/` & `src/components/`)

| Module | Responsibility |
| :--- | :--- |
| `models.rs` | Canonical `camelCase` data contract shared 1:1 with `src/types/models.ts` (including `SegmentRules.dialogue_dashes` defaulting to `true`, `GlossaryProfile` (`id`, `name`, `terms`), `AppConfig.glossary_profiles` & `active_glossary_profile_id`, `TimelineAudioClip`, `SubtitleProject.timeline_clips`, `effective_timeline_clips`, `recompute_magnetic_clip_offsets`, `MultiClipExportMode` (`Unified` / `SplitPerClip`), `JobOptions.correct_source_asr`, `address_form` (`Auto` / `PoliteVi` / `InformalTi`), `split_on_speaker_change`, `remove_fillers`, `translation_style`, `AppConfig` explicit consent fields, `UpdateCheckResult`, `JobMetricsPayload`, dual-style cue caches, `MediaProbeResult`, and diagnostics payloads). |
| `hardware.rs` | Canonical system-path `nvidia-smi` GPU probing (`CREATE_NO_WINDOW` on Windows, bounded timeouts), multi-GPU max-VRAM selection, Windows `nvcuda.dll` CUDA 12.4 readiness check (`driver >= 550.54`), and `VramTier` classification. |
| `storage.rs` | Canonical Installed path resolution (`%LOCALAPPDATA%\com.easysrt.studio` / `~/.local/share/com.easysrt.studio`), atomic `config.json` and checkpoint persistence (`<job_id>.easysrt.json`, backward-compatible with single-file checkpoints via `effective_timeline_clips`), decoupled AI baseline sidecars (`<job_id>.baseline.json` via `save_baseline_cues` / `load_baseline_cues`, cleaned up on job deletion so 600 ms autosave checkpoints stay lean), startup stale-temp sweep (`cleanup_stale_temp_files` across `<data_dir>/temp/` and `<data_dir>/temp/playback/`), and hardened API key storage (OS Keyring primary, RAM `SESSION_VAULT` fallback, and explicit opt-in encrypted local vault `v2:` / Windows `dpapi1:`). |
| `setup_manager.rs` | Curated catalog loader (`resources/catalog.json`), headless NSIS `--install-runtime` bootstrapper, HTTPS host allowlist + SHA-256 verification, safe archive extraction (blocking path traversal and non-symlink collisions while preserving valid same-dir `.so` SONAME symlinks), and resumable HTTP `Range` downloads. |
| `diagnostics.rs` | Rolling `data/logs/app.log`, Rust panic hook, subprocess failure recording, strict secret/PII/username/API-key redaction, offline local report export, `DO_NOT_TRACK=1` / `EASYSRT_TELEMETRY_URL=off` kill-switches (`is_telemetry_disabled_by_env`), `privacy_consent_version >= 1` gating, rotating monthly cohort salt (`ensure_monthly_cohort_salt`), live JSON sample generator (`build_telemetry_sample_payloads`), and fail-silent async dispatch (`<= 5 s` timeout) to `https://easysrt-telemetry.ig-systems.rs`. |
| `commands.rs` | Tauri IPC boundary including multi-clip `transcribe_audio` / `run_full_pipeline` (`timeline_clips`, `suggested_address`) and `translate_project` (`suggested_address`), loopback media stream registration (`prepare_audio_playback_url` with lossless MP3 `Xing`/`Info` remuxing into private `<data_dir>/temp/playback/`), `(job_id, exported_hash)` export telemetry deduplication, `get_project_modified_cue_count`, `get_telemetry_sample_payloads`, and Rust-side `check_app_update(force)` + `install_app_update` (enforcing `DO_NOT_TRACK=1` / `EASYSRT_TELEMETRY_URL=off` parity and keeping WebView `"updater:default"` removed under strict `connect-src 'self'` CSP). |
| `media_server.rs` | Ephemeral `127.0.0.1:0` HTTP/1.1 byte-range (`206 Partial Content` / `Accept-Ranges: bytes`) streaming server (`MAX_REGISTERED_ENTRIES = 16`, `MAX_TEMP_CACHE_BYTES = 512 MiB` temp cache cap, `Semaphore(32)` concurrency cap, `15s` per-chunk write timeout, `16 KiB` / `5 s` header limits, single `Host: 127.0.0.1:<port>` DNS-rebinding check, `constant_time_eq` per-session URL token, release-only `Origin` validation allowing absent Origin for `<audio>`/GStreamer and `tauri://localhost`/`http(s)://tauri.localhost` while scoping `http://localhost[:1420]` to `cfg!(debug_assertions)` and rejecting third-party Origins with `403`, duplicate `Range` `416` rejection, ASCII-digit `parse_byte_range`, and `TempCleanupGuard` / RAII `Drop` cleanup) serving validated media files and private `<data_dir>/temp/playback/` (`0700`/`0600`) temporary Xing-indexed MP3 remuxes. |
| `pipeline/probe.rs` | Preemptible, serialized 3-stage Background Media Intake Probe (`acoustic` speaker count & speech ratio → `asr` 35s language/snippet → `topic` classification + `suggested_address` mapping), instantly cancelled with clean teardown whenever a pipeline run starts. |
| `pipeline/ffmpeg.rs` | Spawns `ffmpeg -y -i <input> -vn -acodec pcm_s16le -ar 16000 -ac 1 <temp.16k.wav>`, multi-clip `concat_clips_to_16khz_mono_wav` (`MAX_TIMELINE_CLIPS = 64`, `MAX_TOTAL_SEQUENCE_GAP_MS = 3_600_000`, `1 GiB` sequence WAV cap, validating every clip via `validate_approved_media_file`, index-only `-filter_complex` `concat=n=K:v=0:a=1`, optional `anullsrc` delay when `gap_before_ms > 0`), lossless MP3 `Xing`/`Info` remuxing & playback transcoding into private `<data_dir>/temp/playback/` (`0700`/`0600`), and streaming waveform peak extraction with cancellation polling and WAV header validation. |
| `pipeline/whisper.rs` | Runs `whisper-cli -ojf` (`<= 64 MiB` JSON size limit + lossless invalid UTF-8 BPE byte reassembly) with Silero VAD (`--vad -vm`), generic filename proper-noun/acronym extraction (`extract_filename_hints`) merged behind explicit shared project glossary + topic context (`build_whisper_prompt_for_lang_with_topic` sanitized `<= 400` chars, no leading `-`), constrained `Auto (EN / SR)` language pre-probing (`-dl` + EN/SR confidence scoring), concurrent stderr draining, and pre-flight CPU fallback. |
| `pipeline/diarizer.rs` | Pure-Rust, zero-VRAM acoustic speaker-turn boundary detector computing 12-coeff MFCC formant distances and MPM pitch (`75–350 Hz`) autocorrelation across inter-word gaps on 16 kHz mono PCM WAV audio. |
| `pipeline/segmenter.rs` | Groups `TimedWord`s into `SubtitleCue`s via `segment_words_with_options` / `segment_words_with_dialogue_dashes`, enforcing `is_bound_prefix_token` guards (`naj`, `ne`, `pre`, `pod`, `nad`, `anti`, `ultra`), English degree-modifier guards (`most`, `more`, `less`, `least`, `very`, `too`) in `is_dangling_function_word`, input-side ASR stutter collapsing when `remove_fillers` is enabled, `coalesce_same_speaker_micro_cues` (`<= 2` words or `< 900 ms` within `<= 700 ms` gap, preserving standalone short replies), `deduplicate_consecutive_asr_echoes`, `apply_dialogue_dashes` (default-on `- ` prefixing / two-line `- A\n- B` budget-aware wrapping when `dialogue_dashes` is enabled), `80 ms` breathing gaps, and `1–4` line balanced wrapping (`Standard` 2×42, `Reels` 1×20, `Custom`). |
| `pipeline/llama_server.rs` | RAII `LlamaServerGuard` binding an ephemeral `127.0.0.1:<port>` with per-launch random bearer `--api-key`, restricted private logs, 4 GB VRAM auto-fit (`-np 1 -fitc 2048 -fitt 128 -ctk q8_0 -ctv q8_0`), automatic `-ngl 0` CPU fallback, `/health` polling, and `Drop` process reaping. |
| `pipeline/translator.rs` | ID-locked sliding context-window batch engine with domain-neutral `build_serbian_style_guidelines`, project-locked `AddressForm` (`Auto` resolved via `suggested_address` / `PoliteVi` / `InformalTi` held constant across every batch), Serbian verb transitivity/case & impersonal `trebati` & title/foreign `-k/-g/-h` vocative & `-ov/-ev/-in` possessive rules, `AUDIO TOPIC & DOMAIN CONTEXT` domain-register guidance, Cross-Batch Entity Memory (`extract_established_entities` forwarding `established_names` from prior/resumed batches into `build_user_prompt`), Pre-Translation Domain Mini-Glossary extraction (`<= 15` sanitized terms, user glossary precedence), `correct_source_asr` dual-column output, `PolishSerbian`, targeted `CondenseCps`, chained-filler/double-`da` cleanup + `sr_script::collapse_spoken_stutters` & `normalize_serbian_vocatives`, `fix_cross_cue_sentence_capitalization`, expanded dangling-word shift (including Serbian `naj`-prefix fusion), direct-speech quotation formatting, strict HTTPS/SSRF validation (zero redirects), keyed `json_schema` decoding, and recursive subdivision retry. |
| `pipeline/mod.rs` | Top-level pipeline orchestration supporting single-file and multi-clip sequence concatenation (`<job_id>.seq.16k.wav` RAII cleanup), `extract_filename_hints` forwarding to Whisper `--prompt` and `topic_context`, `segment_words_with_dialogue_dashes`, `suggested_address` forwarding, `fix_cross_cue_sentence_capitalization`, and Two-Phase Local Offline Batch (`run_local_llm_batch`) reusing a single warm `LlamaServerGuard`. |
| `pipeline/sr_script.rs` | Deterministic Ijekavian→Ekavian lexical/stem normalizer (`normalize_ekavian`), conservative sentence-initial/mid-sentence conjunction-comma hygiene (`clean_serbian_conjunction_commas`), `collapse_spoken_stutters` (collapsing consecutive spoken repetitions and `Tako da da` while preserving intentional two-word emphases like `Da, da` and protected spans), `normalize_serbian_vocatives`, and Serbian Cyrillic ↔ Latin converter with smart digraph casing (`Љ`/`Њ`/`Џ`) and morphological prefix-boundary exception handling. |
| `pipeline/importer.rs` | Parses `.srt` and `.vtt` files (UTF-8 BOM, CRLF/LF, comma/dot timestamps, WebVTT headers and cue settings) into `SubtitleProject` instances. |
| `pipeline/exporter.rs` | Formats `.srt`, `.vtt`, and `.txt` outputs supporting `MultiClipExportMode::Unified` and `MultiClipExportMode::SplitPerClip` (partitioning cues across `TimelineAudioClip` boundaries, shifting timestamps by `-clip.timeline_start_ms`, renumbering `1..=M`, `sanitize_output_stem` preserving single dots while blocking path traversal), optional UTF-8 BOM (`\u{FEFF}`), and dual source + translated `.srt` export (`includeSourceSrt`). |
| `pipeline/telemetry_diff.rs` | Local `< 5 ms` export-triggered diff engine: snapshots `AiBaselineCue`s, aligns baseline ↔ final cues (`1:1`, `1:N` split, `N:1` merge, boundary orphan shifts), computes Level 2A zero-text structural/Serbian classifiers, extracts Level 2B lowercase `1–3` word n-grams (strictly rejecting uppercase, digits, symbols, and glossary terms; keyed with rotating monthly `cohortProof`), and sanitizes up to 25 Level 3 `[NAME]`/`[NUM]`-masked edit pairs using project-wide proper-noun detection. |
| `src/components/` | Refreshed Cinema 3-row workspace: `TopBar` (deduplicated bug icon, Win11 `onMouseDown` `startDragging()` + double-click maximize, `720 px` unmaximized height clamp in `tauri.conf.json`), `FilesPanel` (decoupled **Media Bin** with `Sequence` vs. `Batch` workflows, multi-select, drag-to-timeline, and probe address hints), 6-tab `SettingsPanel` (`Obrada`, `Titlovi`, `Modeli`, `Izvoz`, `Opšte`, and dedicated `Privatnost` tab, `.s-seg.three` Address Form, `Dialogue dashes (- )` toggle defaulting to `true`, collapsible **Shared Glossary (Whisper + LLM)** with saved `GlossaryProfile` selection/save/update/delete and comma/newline multi-term paste, `Unified`/`SplitPerClip` export mode, and live JSON payload inspector), `DualEditorBand` (borderless dark-night cinema cards, `.has-overflow` scrollbar fix, `< 1120px` responsive footer, `0 ms` `Natural`/`Formal` switch, `600 ms` autosave), `WaveformTimeline` (magnetic multi-clip Track 1 with Web Audio lookahead + loopback HTTP/1.1 Range playback, `DENSE_TIMELINE_DOM_CLIP_LIMIT = 180` canvas virtualization, `100%–2000%` cursor-anchored wheel zoom, and `shouldCaptureTimelineSpace` `code === "Space" \|\| key === " "`), plus unified borderless `#090b12` modals (`SetupWizard`, `ExportModal`, `OnlineConfirmModal`, `UpdaterModal`, `BugReportModal`) and `ErrorBoundary`. |
| `worker/` (`easysrt-telemetry.ig-systems.rs`) | Cloudflare Worker + D1 (`DB`, `easysrt-telemetry-db`, `worker/schema.sql`) + daily Cron Trigger (`0 3 * * *`): Zero-IP Cache API rate limiting (including `admin: 20` / 10 min on `/v1/admin/digest`), GitHub Issue bug/crash deduplication, `GET /v1/update/latest.json` edge-cached manifest proxy + `daily_update_checks` DAU counter, `/v1/telemetry/{job-metrics,export,training-pairs}` with monthly-scoped `YYYY-MM` fail-closed `SUBNET_HMAC_SECRET` (`>= 32` chars, skipping `ngram_cohorts` insert if missing/weak) `/24`/`/48` Sybil guard, constant-time `GET /v1/admin/digest` (`TELEMETRY_ADMIN_TOKEN >= 32` chars, `cohort_count >= 5 AND subnet_count >= 3`), and 30d/90d TTL purge. |

---

## 2. Sequential VRAM Management

Consumer laptops and desktops frequently ship with **4 GB to 8 GB of dedicated VRAM** (e.g., NVIDIA RTX 3050 4 GB, RTX 4060 8 GB). Loading a high-accuracy Whisper model (`Large V3 Turbo Q5_0` ~0.6–1.2 GB VRAM with KV/compute buffers) and a 4B–12B LLM (`Gemma 3 4B Q4_K_M` ~2.8 GB VRAM or `Gemma 4 E4B QAT` ~5.5 GB VRAM) **simultaneously** would trigger CUDA Out-Of-Memory (OOM) errors or severe PCIe system-RAM thrashing.

EasySRT Studio eliminates VRAM contention through strict **Sequential Process Lifecycle Isolation**:

1. **Stage 1 — Transcription (`whisper-cli`)**:
   - `pipeline::whisper::run_whisper_cli` spawns `whisper-cli` as an isolated child process.
   - The process loads the Whisper GGML weights and Silero VAD model into CUDA VRAM, writes the `-ojf` JSON transcript to disk, and **terminates completely** before `run_whisper_cli` returns.
   - Operating system process teardown guarantees that **100% of Whisper's CUDA context and VRAM allocations are freed**.
2. **Checkpoint Boundary**:
   - The segmented `SubtitleProject` (with `words` and source `cues`) is atomically saved to `<data_dir>/checkpoints/<job_id>.easysrt.json`.
3. **Stage 2 — Translation / Serbian Polishing (`llama-server`)**:
   - Only after `whisper-cli` has exited does `pipeline::run_project_llm_stage` instantiate `LlamaServerGuard::start`.
   - `llama-server` binds to an ephemeral `127.0.0.1:<port>` with `-np 1 -fitc 2048 -fitt 128 -ctk q8_0 -ctv q8_0 -c <contextWindow>` (and automatically retries with `-ngl 0` CPU fallback if GPU layer fitting fails on constrained cards), having the entire GPU VRAM budget exclusively to itself.
   - The moment batch translation or polishing finishes (or if the user cancels the job or an error occurs), `LlamaServerGuard::stop()` and `Drop` explicitly `kill()` and `wait()` on the child process, immediately returning all GPU VRAM to the OS.

### 2.1 Two-Phase Local Offline Batch & Pipelined Cloud Batch Overlap
EasySRT Studio optimizes multi-file batch pipelines separately for offline and online backends inside `appStore::startBatchPipeline`:
- **Two-Phase Local Offline Batch (`LocalLlama`, `runnable.length > 1`)**:
  - **Phase 1 (ASR)**: Runs `transcribeAudio` sequentially across every queued file (`whisper-cli` exits and releases 100% VRAM after each file, saving each transcribed checkpoint).
  - **Phase 2 (Single Warm LLM)**: Invokes `commands::run_local_llm_batch` -> `pipeline::run_local_llm_batch`, which registers per-project cancel flags, starts `LlamaServerGuard::start` **once** for the entire batch, processes every project needing `Translate` or `PolishSerbian` against the single warm `127.0.0.1:<port>/v1` server (checkpointing and emitting `JobProgressEvent`s per `job_id`), and stops `LlamaServerGuard` once at the end (even on error).
- **Pipelined Cloud Batch (`DeepSeek` / `CustomOpenAi`, `runnable.length > 1`)**:
  - **`transcribeAudio` (Stage 1)** runs sequentially on the local GPU across queued audio files while each completed file's **cloud `translateProject` / `polishProject` call (Stage 2)** runs concurrently over HTTPS, reducing multi-file cloud wall time to roughly $\max(\sum T_{\text{whisper}}, T_{\text{cloud}})$.

### 2.2 Linux Whisper Binary Probe & Vulkan CI Artifact
- In `.github/workflows/release.yml`, the Linux (`ubuntu-22.04`) job pins `whisper.cpp` tag `b5907` to its verified 40-char commit SHA (`5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec`), builds with `-DGGML_VULKAN=ON`, and publishes `whisper-bin-ubuntu-vulkan-x64.tar.gz`.
- At runtime, `pipeline::whisper::probe_whisper_binary_runnable()` runs a fast pre-flight `whisper-cli --help` check via `configure_command_env`. When a GPU or custom binary fails due to missing shared libraries (e.g., `libvulkan.so.1` or CUDA DLLs), `run_whisper_cli` automatically searches for a runnable sibling/`PATH` CPU binary fallback or returns an actionable diagnostic.

### Hardware Tier Matrix

| Tier (`VramTier`) | `nvidia-smi` Threshold | Recommended Whisper Model | Recommended Local LLM |
| :--- | :--- | :--- | :--- |
| **`vram12GbPlus`** | `>= 11,000 MiB` | `Whisper Large V3 Turbo (FP16)` (1.62 GB) | `Gemma 4 12B IT (Official QAT Q4_0)` (6.98 GB) or `Gemma 3 12B IT (Q4_K_M)` (7.30 GB) |
| **`vram8Gb`** | `5,500 – 10,999 MiB` | `Whisper Large V3 Turbo (Q5_0)` (574 MB) | `Gemma 4 E4B IT (Official QAT Q4_0)` (5.15 GB) or `Gemma 3 4B IT (Q8_0)` (4.13 GB) |
| **`vram4Gb`** | `3,500 – 5,499 MiB` | `Whisper Large V3 Turbo (Q5_0)` (574 MB) | `Gemma 3 4B IT (Q4_K_M)` (2.49 GB) or `Qwen 3 4B Instruct 2507 (Q4_K_M)` (2.50 GB) |
| **`cpuOnly`** | `< 3,500 MiB` or No NVIDIA GPU | `Whisper Medium (Q5_0)` (539 MB) | `Gemma 3 4B IT (Q4_K_M)` (CPU inference) or Cloud DeepSeek API |

---

## 3. Windows CUDA 12.4 Binary & DLL Isolation

Both `ggml-org/whisper.cpp` (`b5907`) and `ggml-org/llama.cpp` (`b12633`) compile against `ggml.dll`, `ggml-base.dll`, and `ggml-cuda.dll`, and `whisper.cpp` even bundles its own internal `llama.dll`. Extracting both tools into a single shared `bin/` directory on Windows would cause ABI/symbol collisions across incompatible `ggml*.dll` versions.

Furthermore, end users should **never** be required to install the multi-gigabyte NVIDIA CUDA Toolkit SDK—only a standard NVIDIA Game Ready or Studio display driver (`nvidia-smi`).

EasySRT Studio solves both problems via **Per-Engine Directory Isolation** and **Bundled CUDA 12.4 Runtime DLLs**:

```text
<root_dir>/
└── bin/
    ├── ffmpeg/
    │   ├── .installed-ffmpeg-win-x64
    │   └── ffmpeg-9.1-essentials_build/bin/ffmpeg.exe
    ├── whisper/
    │   ├── .installed-whisper-win-cuda
    │   └── Release/
    │       ├── whisper-cli.exe
    │       ├── ggml.dll / ggml-cuda.dll / ggml-base.dll
    │       └── cublas64_12.dll / cublasLt64_12.dll / cudart64_12.dll
    └── llama/
        ├── .installed-llama-win-cuda
        ├── .installed-cudart-win-cuda12.4
        ├── llama-server.exe
        ├── ggml.dll / ggml-cuda.dll / ggml-base.dll / llama.dll
        └── cublas64_12.dll / cublasLt64_12.dll / cudart64_12.dll
```

1. **`targetSubdir: "whisper"`**: `whisper-bin-win-cuda-12.4.0-x64.zip` extracts into `bin/whisper/Release/`, which is self-contained with its own `ggml*.dll` and CUDA 12.4 runtime DLLs.
2. **`targetSubdir: "llama"`**: Both `llama-b12633-bin-win-cuda-12.4-x64.zip` and `cudart-llama-bin-win-cuda-12.4-x64.zip` extract into the root of `bin/llama/`, placing `cublas64_12.dll`, `cublasLt64_12.dll`, and `cudart64_12.dll` directly beside `llama-server.exe`.
3. **Process Environment Injection (`configure_command_env`)**: Whenever `whisper-cli` or `llama-server` is spawned, EasySRT Studio sets the child working directory (`current_dir`) to the executable's parent directory and prepends that directory to `PATH` (and `LD_LIBRARY_PATH` on Linux), ensuring dynamic linker isolation.
4. **Linux GPU Acceleration**: On Linux x64, `llama-linux-vulkan` uses the official `llama-b12633-bin-ubuntu-vulkan-x64.tar.gz` build (36.9 MB), providing cross-vendor GPU acceleration (NVIDIA, AMD, Intel) without requiring a 594 MB CUDA runtime tarball.

---

## 4. ID-Locked Context-Window Batch Translation & Serbian Polishing Protocol

Translating or polishing subtitles cue-by-cue lacks sentence context across cue boundaries, whereas sending an entire 1,500-cue movie in one prompt overflows context windows and causes LLMs to merge, skip, or hallucinate subtitle timings.

`pipeline::translator` implements a deterministic **ID-Locked Overlapping Context-Window Batch Protocol** shared identically across local `llama-server` (`http://127.0.0.1:<port>/v1`), **DeepSeek API** (`https://api.deepseek.com/v1`), and custom OpenAI-compatible endpoints:

### 4.1 Sliding Context Window (`3 Before + N Target + 3 After`), Entity Memory & CPS Budget
For every batch `all_cues[start..end]` (default `batch_size = 25`):
- `context_before`: Up to **3 preceding cues** (`all_cues[start.saturating_sub(3)..start]`) provided read-only so the model sees how an ongoing sentence started.
- `translate_cues`: The target slice `all_cues[start..end]`, each carrying its immutable 1-based `{ "id": u32, "text": "...", "max_chars": u32 }` where `max_chars` encodes the per-cue character budget (`clamp(floor(duration_sec * max_cps), 12, max_chars_per_line * max_lines)`).
- `context_after`: Up to **3 following cues** (`all_cues[end..(end + 3).min(len)]`) provided read-only so the model knows how a split clause continues.
- `established_names` (**Cross-Batch Entity Memory**): `extract_established_entities` scans completed (and checkpoint-resumed) translated cues for mid-sentence capitalized proper nouns (capped at 25 case-insensitive unique entries) and serializes them into `build_user_prompt` when non-empty so multi-batch recordings retain consistent proper-noun transliteration without inflating the system prompt.

### 4.2 Operations, Dual-Column Source ASR Correction, Ekavian & Constrained JSON Schema
- **Translation (`BatchOperation::Translate`)**: When `target_language == "sr"`, the system prompt mandates idiomatic Serbian in strict **Ekavian standard** (*mleko*, *devojka*, *vreme*, *gde*, *lepo* — never Ijekavian/Croatian forms) and injects user glossary pairs (`source => target`) under `MANDATORY GLOSSARY TERMS`.
- **Dual-Column Source ASR Correction (`JobOptions.correct_source_asr`)**: When enabled during `BatchOperation::Translate`, the LLM also fixes obvious phonetic/homophone speech-to-text mistakes in `source_text` (e.g., *"Aesip"* → *"Aesop"*) without rewriting the speaker's words, returning `{"1": {"source": "...", "text": "..."}}`. `parse_and_validate_batch_response()` returns `ParsedCueText { source: Option<String>, text: String }` accepting both plain string values and `{source, text}` objects; `run_batch_operation()` wraps any non-empty `source` via `segmenter::wrap_balanced_lines` into `cue.source_text` before updating `cue.translated_text` and recomputing cue metrics.
- **Serbian ASR Polishing (`BatchOperation::PolishSerbian`)**: When the audio is already in Serbian (or `sr`/`hr`/`bs` -> `sr` with `polish_serbian: true`), the LLM proofreads speech-to-text errors, restores punctuation/capitalization, and normalizes Ijekavian/Croatian transcripts into Serbian Ekavian without altering speaker meaning or cue timestamps.
- **Targeted CPS Condensing (`BatchOperation::CondenseCps`)**: Invoked via `"Sažmi preduge (CPS)" / "Auto-Fit CPS"` (`condense_project_cps`) when cues trigger `high_cps` or `line_too_long`. Batches with zero warning cues are skipped without calling the LLM, and only offending cues are sent with their exact `max_chars` budget to tighten phrasing by ~15–30%.
- **Structured Output (`build_response_format`)**: Local `llama-server` endpoints receive a strict keyed JSON Schema (`{ "type": "json_schema", "schema": { "required": ["1", "2", ...], "additionalProperties": false } }`) — using `{ "type": "string" }` per cue by default, or `{ "type": "object", "properties": { "source": { "type": "string" }, "text": { "type": "string" } }, "required": ["source", "text"], "additionalProperties": false }` when `correct_source_asr && operation == BatchOperation::Translate`. Cloud endpoints use `{"type": "json_object"}`.

### 4.3 `<think>` Tag & Markdown Fence Stripping
Reasoning and instruct models occasionally wrap JSON output in `<think>...</think>` blocks or ```` ```json ... ``` ```` fences. `clean_llm_json_response()` strips all `(?is)<think>.*?</think>` spans, removes markdown fences, parses either a keyed `{"1": "...", ...}` object or legacy `[{ "id": 1, "text": "..." }]` array/envelope, and validates that **every expected cue `id` in `translate_cues` is present and non-empty**.

### 4.4 Recursive Sub-Batch Subdivision Retry
If an LLM omits or merges a cue ID in a batch of size $K > 1$:
1. `translate_slice_with_subdivision()` automatically splits the failed slice `[start..end]` at `mid = start + K / 2` into two smaller sub-batches `[start..mid]` and `[mid..end]` (each retaining its own 3-cue sliding context window).
2. Subdivision continues recursively down to single-cue requests (`K == 1`, which retries up to 2 times), guaranteeing **100% 1:1 cue ID and timestamp preservation**.

### 4.5 Per-Batch Atomic Checkpointing & Resume
After each batch succeeds:
1. When the target is Serbian, each cue's output passes through **`sr_script::normalize_ekavian`** (deterministic Ijekavian → Ekavian exact + stem dictionary preserving case and valid prefixes like `sjedinjenje`) followed by `sr_script::convert_script` (Latin ↔ Cyrillic).
2. Text is re-wrapped into balanced lines via `segmenter::wrap_balanced_lines`, and re-scored for CPS and warnings (`high_cps`, `line_too_long`, `duration_too_short`, `duration_too_long`).
3. For `Translate` and `PolishSerbian`, `project.completed_translation_batches` is incremented and `storage::save_checkpoint` writes `<data_dir>/checkpoints/<job_id>.easysrt.json` atomically (`write to .tmp.<pid>` + `rename`). `CondenseCps` checkpoints updated cues without overwriting `completed_translation_batches`.
4. If a translation/polish job is interrupted or cancelled, resuming from the checkpoint skips all completed batches where `batch_idx < completed_translation_batches` and `translated_text` is populated.

> For empirical 10-file benchmark measurements (CPU vs. CUDA Whisper, Local `Gemma 3 4B` vs. `DeepSeek API` sequential and pipelined), see [`docs/dev/BENCHMARKS.md`](BENCHMARKS.md).

---

## 5. Deterministic Serbian Cyrillic ↔ Latin Transliteration

LLMs are non-deterministic when asked to output pure Serbian Cyrillic or pure Serbian Latin—frequently mixing scripts or mishandling digraphs. EasySRT Studio performs all script normalization deterministically in Rust (`src-tauri/src/pipeline/sr_script.rs`) and mirrors the exact algorithm on the frontend (`src/lib/subtitleUtils.ts`).

### 5.1 Digraph Capitalization Rules (`Љ` / `Њ` / `Џ`)
When converting **Cyrillic → Latin** (`to_latin`), the three uppercase Cyrillic letters that map to two-character Latin digraphs (`Љ` → `Lj`/`LJ`, `Њ` → `Nj`/`NJ`, `Џ` → `Dž`/`DŽ`) inspect their surrounding word context (`is_all_caps_context`):
- **Title Case**: `"Љубав"` → `"Ljubav"`, `"Његош"` → `"Njegoš"`, `"Џеп"` → `"Džep"`
- **ALL-CAPS Context** (next letter is uppercase, or end-of-word after an uppercase letter): `"ЉУБАВ"` → `"LJUBAV"`, `"ЊЕГОШ"` → `"NJEGOŠ"`, `"ЏЕП"` → `"DŽEP"`, `"КОЊ"` → `"KONJ"`

### 5.2 Morphological Prefix-Boundary Exception Dictionary
When converting **Latin → Cyrillic** (`to_cyrillic`), greedily merging every `nj` → `њ` and `dž` → `џ` corrupts words where `n+j` or `d+ž` straddle a morphological prefix boundary (`in-`, `kon-`, `ad-`, `nad-`, `od-`, `pod-`, `pred-`, `Tan-jug`).

`DIGRAPH_EXCEPTION_PREFIXES` prevents digraph merging on words matching:
- `injekc*` / `injekt*`: `injekcija` → `инјекција` (`Инјекција` → `Инјекција`, `INJEKCIJA` → `ИНЈЕКЦИЈА`)
- `konjug*` / `konjunk*`: `konjugacija` → `конјугација`, `konjunkcija` → `конјункција`
- `adjekt*`: `adjektiv` → `адјектив`
- `nadživ*` / `nadziv*`: `nadživeti` → `надживети`
- `odživ*` / `odziv*`: `odživeti` → `одживети`
- `podžanr*` / `podžup*`: `podžanr` → `поджанр`, `podžupan` → `поджупан`
- `predživot*` / `predzivot*`: `predživot` → `предживот`
- `tanjug*`: `Tanjug` → `Танјуг`

### 5.3 Protected Span Preservation
`protected_span_regex()` isolates and preserves non-prose tokens untouched during Latin → Cyrillic conversion:
- HTML and SubRip formatting tags (`<i>`, `</i>`, `<b>`, `<font color="...">`)
- ASS/SSA override tags (`{\an8}`, `{\pos(x,y)}`)
- Bracketed sound/SDH markers (`[SMEH]`, `[MUZIKA]`)
- HTTP/HTTPS/WWW URLs (`https://example.com/ljubav`) and email addresses (`info@primer.rs`)

---

## 6. Installed Storage Layout, Security Hardening & Telemetry

`src-tauri/src/storage.rs` resolves paths canonically via Tauri's `app_local_data_dir()` (`Installed` mode) alongside strict WebView and network boundaries:

| Component | Path & Behavior |
| :--- | :--- |
| **Root Directory (`root_dir`)** | Windows: `%LOCALAPPDATA%\com.easysrt.studio`<br>Linux: `~/.local/share/com.easysrt.studio` |
| **Binaries (`bin_dir`)** | `<root_dir>/bin/{ffmpeg,whisper,llama}` (seeded automatically on Windows via NSIS `--install-runtime` + bundled MSVC runtime DLLs; verified via HTTPS host allowlist + SHA-256) |
| **Models (`models_dir`)** | `<root_dir>/models/{vad,whisper,llm}` (or custom `models_dir_override` in `config.json`) |
| **Checkpoints, Temp & Logs (`data_dir`)** | `<root_dir>/data/checkpoints/<job_id>.easysrt.json`, `<root_dir>/data/checkpoints/<job_id>.baseline.json` (decoupled AI baseline sidecar deleted on job cleanup), `<root_dir>/data/temp/playback/` (`0700` dir / `0600` temp playback files, `512 MiB` temp cache cap, startup stale-temp sweep via `cleanup_stale_temp_files`), `<root_dir>/data/logs/app.log` (`0600` permissions), `<root_dir>/data/reports/` |
| **Config (`config_path`)** | `<root_dir>/config.json` |
| **API Key Storage** | Primary: Native OS Keyring (`keyring` crate v3: Windows Credential Manager / Linux Keyutils / macOS Keychain) with read-after-write verification. Fallback: ephemeral in-memory `SESSION_VAULT` (RAM only), or explicit user opt-in encrypted local vault (`dpapi1:` on Windows DPAPI / `v2:` authenticated encryption with `0600` `.vault.key` on Unix). |
| **WebView & Network Isolation** | Strict Tauri v2 Content Security Policy (`default-src 'self'`, `connect-src 'self'` with zero browser `api.github.com` fetches, no `fs`/`shell` frontend plugins, and `"updater:default"` removed from WebView capabilities), dynamically allowlisted `assetProtocol` media streaming, hardened loopback `media_server.rs` (`Host: 127.0.0.1:<port>`, release-only `Origin` rules, `Semaphore(32)`, `15s` write timeout), ephemeral bearer auth on local `llama-server`, and `CustomOpenAi` HTTPS/SSRF validation with zero redirects. |
| **Privacy-First Telemetry & Worker D1 (`easysrt-telemetry`)** | `diagnostics.rs` + `pipeline/telemetry_diff.rs` enforce `privacyConsentVersion >= 1`, `DO_NOT_TRACK=1` / `EASYSRT_TELEMETRY_URL=off` kill-switches, and `<= 5 s` fail-silent uploads to `https://easysrt-telemetry.ig-systems.rs`. Cloudflare Worker + D1 (`worker/schema.sql`: `daily_update_checks`, `job_and_edit_metrics`, `ngram_candidates`, `ngram_cohorts`, `training_edit_pairs`) handles `/v1/report/{bug,crash}`, `GET /v1/update/latest.json`, `POST /v1/telemetry/{job-metrics,export,training-pairs}` (Zero-IP rate limiting + monthly `YYYY-MM` fail-closed `SUBNET_HMAC_SECRET >= 32` chars `/24`/`/48` Sybil guard), rate-limited (`20` / 10 min) constant-time `GET /v1/admin/digest` (`TELEMETRY_ADMIN_TOKEN >= 32` chars, `cohort_count >= 5 AND subnet_count >= 3`), and daily `0 3 * * *` Cron purge (30d unpromoted n-grams, 90d training pairs). |

---

## 7. Tauri v2 Auto-Updater & CI/CD Release Signing

EasySRT Studio integrates `tauri-plugin-updater` configured in `src-tauri/tauri.conf.json`:
- `"createUpdaterArtifacts": true` instructs Tauri's bundler to sign updater artifacts and generate `latest.json`.
- Dual-endpoint `"endpoints"` list `https://easysrt-telemetry.ig-systems.rs/v1/update/latest.json?target={{target}}&arch={{arch}}&current={{current_version}}` (300s edge-cached manifest proxy + Zero-IP DAU counter) with automatic fallback to `https://github.com/Gruya13/EasySRT-Studio/releases/latest/download/latest.json`.
- **Rust-Side `check_app_update(force)` & `install_app_update`:** Startup 24h checks (`auto_check_updates`, `last_update_check_epoch_sec`), manual checks, and update downloads/installs run exclusively in Rust via `app.updater_builder()`, with `"updater:default"` removed from `src-tauri/capabilities/default.json` to preserve the strict `connect-src 'self'` WebView CSP and prevent unguarded JS checks. Both `check_app_update` and `install_app_update` enforce `DO_NOT_TRACK=1` / `EASYSRT_TELEMETRY_URL=off` parity: background checks are suppressed and manual `force` checks / installs bypass the telemetry proxy to query GitHub Releases directly.

### Key Generation & GitHub Actions Wiring
1. **Generate Minisign Keypair**:
   ```bash
   npx tauri signer generate -w ~/.tauri/easysrt-studio.key
   ```
2. **Embed Public Key**: Copy the contents of `~/.tauri/easysrt-studio.key.pub` into `plugins.updater.pubkey` inside `src-tauri/tauri.conf.json`.
3. **Configure GitHub Actions Secrets**:
   - `TAURI_SIGNING_PRIVATE_KEY`: Contents of `~/.tauri/easysrt-studio.key`
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: Password used when generating the keypair
4. **Automated Verification & Publishing (`.github/workflows/release.yml`, see [`RELEASE_WORKFLOW.md`](RELEASE_WORKFLOW.md))**:
   - Triggered automatically when a PR from `staging` merges a new untagged `package.json` version onto `main` (or via manual `workflow_dispatch` on `staging` for safe pre-release builds with `includeUpdaterJson: false`).
   - Pins third-party GitHub Actions to full commit SHAs, verifies `npm run version:check`, `npm run typecheck`, `npm test`, and `cargo test --manifest-path src-tauri/Cargo.toml` **before** building bundles.
   - Stages MSVC x64 runtime DLLs (`vcruntime140.dll`, `msvcp140.dll`, `vcomp140.dll`, etc.) on Windows and builds SHA-pinned `whisper.cpp` (`b5907`, `5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec`) with `-DGGML_VULKAN=ON` using SHA-256-verified LunarG Vulkan SDK on Ubuntu `22.04`.
   - Publishes signed Windows NSIS installer (`EasySRT.Studio_<ver>_x64-setup.exe`), Linux AppImage, `latest.json` (`releaseDraft: false`, `includeUpdaterJson: true`), and `whisper-bin-ubuntu-vulkan-x64.tar.gz` directly to the GitHub Release.
