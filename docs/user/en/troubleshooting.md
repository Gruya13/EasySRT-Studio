🌐 **English** | [Srpski](../sr/troubleshooting.md) · [← Back to README](../../../README.md) · [User Guide](guide.md)

# EasySRT Studio — Troubleshooting & FAQ

Quick solutions for GPU acceleration, local AI memory limits, API key security, media playback, and crash diagnostics.

---

## 1. GPU Acceleration (Windows CUDA & Linux Vulkan)

- **Windows NVIDIA GPU runs on CPU instead of CUDA:**
  - EasySRT Studio bundles CUDA 12.4 runtime libraries automatically — you do **not** need the multi-gigabyte NVIDIA CUDA Toolkit, only a modern **NVIDIA Game Ready or Studio Driver (`>= 550.54`)**.
  - Update your NVIDIA display driver, restart EasySRT Studio, and check **Settings → System / Hardware** to confirm your VRAM tier is detected.
- **Linux GPU acceleration fails with missing shared libraries (`libvulkan.so.1`) or reports CPU unexpectedly:**
  - Install your distribution's Vulkan loader package (for example `sudo apt install libvulkan1 mesa-vulkan-drivers` on Ubuntu/Debian or `vulkan-icd-loader` on Arch).
  - Linux CUDA detection now checks both `libggml-cuda.so` and versioned `libggml-cuda.so.*` siblings (as well as `libggml-vulkan.so*`). If a GPU binary still cannot launch, EasySRT Studio's pre-flight check automatically falls back to a runnable CPU binary so your transcription job still completes safely.

---

## 2. Offline Local AI Memory (VRAM), Long-Job Resilience & Speed

- **4 GB Laptop GPUs (e.g. RTX 3050 4 GB) running out of VRAM:**
  - Select **`Gemma 3 4B IT (Q4_K_M)`** or **`Qwen 3 4B (Q4_K_M)`** in the Setup Wizard.
  - EasySRT Studio automatically scales `llama-server` context by GPU tier (`4096` with `-fitc 4096` on `8 GB+` VRAM; `3072` with `-fitc 2048` floor on `4 GB` VRAM and CPU) alongside quantized KV cache (`-ctk q8_0 -ctv q8_0`). Legacy `2048` configs upgrade automatically on `8 GB+` cards. If another heavy app is consuming GPU memory, EasySRT Studio falls back to CPU (`-ngl 0`) automatically.
- **Preventing truncated JSON failures on 2-hour local LLM jobs:**
  - Effective `localLlama` `batch_size` is automatically clamped to `1..=12` (Cloud remains `1..=50`, default `25`). If a local model still truncates mid-response, EasySRT Studio salvages every completed cue pair, retries only missing IDs, runs a single-cue plain-text fallback on persistent JSON failure, and preserves source text with a `"translation_fallback"` warning instead of aborting a multi-hour run.
- **My Serbian audio ran `SR → SR` polish instead of translating to English:**
  - When `Auto-detect` detects the same language as your selected **Target** (e.g. `sr` == `sr`), EasySRT Studio displays an inline **`SR → SR • Polishing`** badge in both the Media Bin and **Settings → Processing** with a 1-click **`Translate to EN`** button.
- **Slow offline processing on CPU-only computers:**
  - Switch to **`Hybrid Turbo (GPU/CPU + Cloud API)`** for instant cloud translation, or choose **`Whisper Medium (Q5_0)`** when transcribing on machines without a dedicated GPU.

---

## 3. Cloud API Keys, 11 Providers, Cost Ledger & Custom Endpoints

- **Where are my API keys stored?**
  - Keys are stored separately per provider across all **11 cloud providers** (preserving legacy `DeepSeek` and `CustomOpenAi` keyring entries on upgrade) primarily in your operating system's native credential manager (**Windows Credential Manager**, **Linux Keyring**, or **macOS Keychain**).
  - If an OS keyring is unavailable, keys stay in RAM for the current session unless you explicitly opt in to the encrypted local vault (`.credentials.json` protected via Windows DPAPI or authenticated local encryption).
- **Anthropic (`Claude`) or live `/models` discovery fails:**
  - Anthropic uses its native Messages API (`x-api-key` + `anthropic-version: 2023-06-01`). Use **Test Connection** in **Settings → Models** to measure latency and diagnose HTTP errors safely without exposing keys. OpenRouter also caches live per-token pricing locally in `model_pricing_cache.json`.
- **A custom model shows `— (unpriced)` in the Usage & Cost card:**
  - Unknown custom models never invent a fake price. Enter your own input/output `$/1M` rates inside **Settings → Models → Usage & Cost** (stored locally in `config.json`) to track estimates accurately. All cost ledgers (`usage_ledger.json`) stay strictly on-device (`0600` on Unix) and are never transmitted.
- **My Custom OpenAI-compatible URL was rejected:**
  - For security (`SEC-H2` SSRF and credential protection), remote endpoints must use **`https://`** (loopback `http://127.0.0.1` / `localhost` is permitted for local servers like Ollama or LM Studio), cannot embed credentials in the URL (`user:pass@host`), block private/link-local/IMDS ranges, and do not follow HTTP redirects.

---

## 4. Audio Playback, Multi-Clip Timeline & Window Controls

- **Long MP3 / audio playback stalls or refuses to seek on Linux WebKitGTK:**
  - Long audio and video files stream from an ephemeral `127.0.0.1` HTTP/1.1 byte-range (`206 Partial Content`) server protected by a per-session token and Origin validation rather than `blob:` URLs or full-file IPC copies.
  - MP3 files encoded without a `Xing` / `Info` / `VBRI` seek header are losslessly remuxed via FFmpeg (`-c:a copy -write_xing 1`) so GStreamer `playbin3` seeks accurately without dropping past ~25 minutes. Make sure `ffmpeg` is installed on Linux (or run **Settings → Models → Manager**).
- **Waveform or audio playback does not start or triggers unexpected background resume:**
  - Ensure system `ffmpeg` is installed. EasySRT Studio uses lazy `<audio>` attachment, clears `navigator.mediaSession` when paused (`MPRIS` / Windows `SMTC` isolation), and suspends its Web `AudioContext` on pause so external media keys or dictation tools cannot resume background audio unexpectedly.
- **Multi-clip sequence boundaries, reordering, or Split Per Clip export:**
  - Multi-part clips (`01.mp3`, `02.mp3`, …) placed on Track 1 snap magnetically (`gapBeforeMs = 0`) and are concatenated into one unified `16 kHz` WAV during transcription so sentences spanning file cuts are preserved intact.
  - If you reorder or remove clips *after* cues were already generated, confirm the timeline prompt (or re-run **Run Sequence**) so timestamps stay aligned with Track 1. For separate per-file subtitles starting at `00:00:00,000`, switch Export Mode to **`Split Per Clip`**.
  - On dense projects (`> 180` visible cues), the timeline automatically virtualizes DOM cue nodes onto the HiDPI canvas overview—zoom in with the mouse wheel or toolbar zoom slider to inspect individual handles smoothly.
- **Windows 11 borderless dragging, taskbar fit, or timeline zoom / `Space` shortcuts:**
  - Drag any empty region of the custom frameless top bar (`38 px`) with the left mouse button to move the window, or double-click empty header space to maximize/restore. Restored windows clamp default height (`720 px`) so they fit cleanly above the Windows 11 taskbar on `1366×768` / `1280×800` laptops.
  - Zoom the timeline from **100% to 2000%** using the **mouse wheel** over the timeline or the **`-` / `+` buttons and zoom slider** in the timeline toolbar. Pressing `Space` / `Shift+Space` outside text fields (including virtual/on-screen keyboards) always controls timeline playback.
- **Keyboard shortcuts do not fire on Serbian Cyrillic (`ЉЊЕРТЗ`) or split panels look cramped:**
  - All **22 studio shortcuts** match physical `KeyboardEvent.code` positions, so bindings work identically on Latin and Serbian Cyrillic keyboard layouts. Rebind, search, clear, or reset shortcuts in **Settings → Shortcuts**.
  - Double-click any of the 4 splitter lines to reset that divider individually, or select **`Balanced`**, **`Editor Focus`**, or **`Timeline Focus`** (or **Reset to default**) in **Settings → General**.
- **What happens if the app closes or my PC restarts mid-job?**
  - Every transcription and every translated batch is saved atomically to your local `checkpoints/` folder (and manual cue edits autosave after `600 ms`). Reopen EasySRT Studio and resume your project from **Settings → General → Saved Sessions** without re-running finished batches.

---

## 5. Reporting Bugs & Privacy Guarantees

- **How do I report a problem or request a feature?**
  - Click the **Bug / Feedback** button in the bottom footer of the app.
- **Are my audio files, subtitle texts, API keys, or usage ledgers ever included in bug reports?**
  - **Never.** Diagnostics automatically redact local usernames, file paths, bearer tokens, `x-api-key` headers, and API keys for all supported providers (`sk-ant-`, `sk-or-`, `sk-`, `gsk_`, `xai-`, `fw_`, `tgp_v1_`, `AIza...`, `hf_`, and GitHub tokens), never attach your media recordings or subtitle content, and never include `usage_ledger.json` or `model_pricing_cache.json`. If you are offline, you can export the sanitized diagnostic report locally to inspect every line before sharing. See [`PRIVACY.md`](../../../PRIVACY.md) for full details.

---

## 6. Auto-Updater, Glossary Sync & Telemetry Kill-Switches (`DO_NOT_TRACK` / `EASYSRT_TELEMETRY_URL`)

- **How do I disable all telemetry, glossary sync, and background update checks at the OS/environment level?**
  - Launch EasySRT Studio with either **`DO_NOT_TRACK=1`** or **`EASYSRT_TELEMETRY_URL=off`** (also accepts `""`, `none`, or `disabled`).
  - Both kill-switches immediately block all crash, performance, structural, and edit-pair uploads, suppress automatic 24-hour startup update checks and background read-only global glossary syncs (bundled offline seeds remain available), and route manual **Check for Updates** requests directly to GitHub Releases (`github.com`) instead of `easysrt-telemetry.ig-systems.rs`.
- **How do I turn off automatic 24-hour update checks or global glossary sync in the UI?**
  - Open **Settings → Privacy** to toggle off **Automatically check for updates on startup (once every 24h)** (`autoCheckUpdates`) or **Sync global domain glossaries (Read-Only)** (`autoSyncGlobalGlossaries`). When an update is available on startup (and the Setup Wizard is closed), the **Updater Modal** opens automatically once per 24-hour cycle.
- **Why did automatic crash reporting turn off after upgrading from a legacy install?**
  - Explicit opt-in consent (`privacyConsentVersion >= 1`) is required for all crash reports and telemetry tiers. Open **Settings → Privacy** to review the live JSON sample inspector and enable only the tiers you wish to share.
- **What if the telemetry proxy is unreachable on my network?**
  - The Rust backend updater automatically falls back from `easysrt-telemetry.ig-systems.rs/v1/update/latest.json` to `https://github.com/Gruya13/EasySRT-Studio/releases/latest/download/latest.json` and verifies `minisign` signatures identically. Global domain glossaries fall back gracefully to the local cache and bundled offline seed packs (`basketball`, `medical`, `tech_ai`).
