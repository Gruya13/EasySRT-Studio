🌐 **English** | [Srpski](../sr/troubleshooting.md) · [← Back to README](../../../README.md) · [User Guide](guide.md)

# EasySRT Studio — Troubleshooting & FAQ

Quick solutions for GPU acceleration, local AI memory limits, API key security, media playback, and crash diagnostics.

---

## 1. GPU Acceleration (Windows CUDA & Linux Vulkan)

- **Windows NVIDIA GPU runs on CPU instead of CUDA:**
  - EasySRT Studio bundles CUDA 12.4 runtime libraries automatically — you do **not** need the multi-gigabyte NVIDIA CUDA Toolkit, only a modern **NVIDIA Game Ready or Studio Driver (`>= 550.54`)**.
  - Update your NVIDIA display driver, restart EasySRT Studio, and check **Settings → System / Hardware** to confirm your VRAM tier is detected.
- **Linux GPU acceleration fails with missing shared libraries (`libvulkan.so.1`):**
  - Install your distribution's Vulkan loader package (for example `sudo apt install libvulkan1 mesa-vulkan-drivers` on Ubuntu/Debian or `vulkan-icd-loader` on Arch).
  - If a GPU binary still cannot launch, EasySRT Studio's pre-flight check automatically falls back to a runnable CPU binary so your transcription job still completes safely.

---

## 2. Offline Local AI Memory (VRAM) & Speed

- **4 GB Laptop GPUs (e.g. RTX 3050 4 GB) running out of VRAM:**
  - Select **`Gemma 3 4B IT (Q4_K_M)`** or **`Qwen 3 4B (Q4_K_M)`** in the Setup Wizard.
  - EasySRT Studio automatically launches `llama-server` with quantized KV cache and layer auto-fitting (`-fitc 2048 -ctk q8_0 -ctv q8_0`). If another heavy app is consuming GPU memory, close GPU-intensive apps or let EasySRT Studio fall back to CPU (`-ngl 0`) automatically.
- **Slow offline processing on CPU-only computers:**
  - Switch to **`Hybrid Turbo (GPU/CPU + DeepSeek API)`** for instant cloud translation, or choose **`Whisper Medium (Q5_0)`** when transcribing on machines without a dedicated GPU.

---

## 3. Cloud API Keys & Custom OpenAI Endpoints

- **Where are my API keys stored?**
  - Keys are stored primarily in your operating system's native credential manager (**Windows Credential Manager**, **Linux Keyring**, or **macOS Keychain**).
  - If an OS keyring is unavailable in your environment, keys stay in RAM for the current session unless you explicitly opt in to the encrypted local vault (`.credentials.json` protected via Windows DPAPI or authenticated local encryption).
- **My Custom OpenAI-compatible URL was rejected:**
  - For security (SSRF and credential protection), remote endpoints must use **`https://`** (loopback `http://127.0.0.1` / `localhost` is permitted for local servers like Ollama or LM Studio), cannot embed credentials in the URL (`user:pass@host`), and do not follow cross-host HTTP redirects.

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
- **What happens if the app closes or my PC restarts mid-job?**
  - Every transcription and every translated batch is saved atomically to your local `checkpoints/` folder (and manual cue edits autosave after `600 ms`). Reopen EasySRT Studio and resume your project from **Settings → General → Saved Sessions** without re-running finished batches.

---

## 5. Reporting Bugs & Privacy Guarantees

- **How do I report a problem or request a feature?**
  - Click the **Bug / Feedback** button in the bottom footer of the app.
- **Are my audio files or subtitle texts ever included in bug reports?**
  - **Never.** Diagnostics automatically redact local usernames, file paths, API keys, and bearer tokens, and never attach your media recordings or subtitle content. If you are offline, you can also export the sanitized diagnostic report locally to inspect every line yourself before sharing. See [`PRIVACY.md`](../../../PRIVACY.md) for full details.

---

## 6. Auto-Updater & Telemetry Kill-Switches (`DO_NOT_TRACK` / `EASYSRT_TELEMETRY_URL`)

- **How do I disable all telemetry and background update checks at the OS/environment level?**
  - Launch EasySRT Studio with either **`DO_NOT_TRACK=1`** or **`EASYSRT_TELEMETRY_URL=off`** (also accepts `""`, `none`, or `disabled`).
  - Both kill-switches immediately block all crash, performance, structural, and edit-pair uploads, suppress automatic 24-hour startup update checks, and route manual **Check for Updates** requests directly to GitHub Releases (`github.com`) instead of `easysrt-telemetry.ig-systems.rs`.
- **How do I turn off automatic 24-hour update checks in the UI?**
  - Open **Settings → Privacy** and toggle off **Automatically check for updates on startup (once every 24h)** (`autoCheckUpdates`). You can still check manually anytime from **Settings → General → Updates** or the version pill in the top bar.
- **Why did automatic crash reporting turn off after upgrading from `v0.4.0`?**
  - Starting in `v0.5.0`, crash reports and all telemetry tiers require explicit opt-in consent (`privacyConsentVersion >= 1`). Open **Settings → Privacy** to review the live JSON sample inspector and enable only the tiers you wish to share.
- **What if the telemetry update proxy is unreachable on my network?**
  - The Rust backend updater automatically falls back from `easysrt-telemetry.ig-systems.rs/v1/update/latest.json` to `https://github.com/Gruya13/EasySRT-Studio/releases/latest/download/latest.json` and verifies `minisign` signatures identically.
