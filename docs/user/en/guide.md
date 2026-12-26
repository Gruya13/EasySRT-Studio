🌐 **English** | [Srpski](../sr/guide.md) · [← Back to README](../../../README.md) · [Troubleshooting & FAQ](troubleshooting.md)

# EasySRT Studio — User Guide

Everything you need to install EasySRT Studio, choose the right AI workflow for your hardware, edit subtitles on the interactive waveform timeline, and export clean broadcast files.

---

## 1. Installation & First Launch

### Windows 10 / 11 (x64)
1. Download **`EasySRT.Studio_<version>_x64-setup.exe`** from [GitHub Releases](https://github.com/Gruya13/EasySRT-Studio/releases/latest) and run the installer.
2. During setup, EasySRT Studio automatically provisions FFmpeg, hardware-matched Whisper speech binaries (CUDA 12.4 GPU or CPU), Silero VAD, and the default **Whisper Large V3 Turbo (Q5_0)** transcription model.
3. On first launch, the **Setup Wizard** detects your GPU VRAM, lets you download a free local translation model or connect a Cloud API key, and presents an explicit **Privacy & Telemetry Opt-In** step (all telemetry toggles unchecked by default, with a live JSON sample inspector).

### Linux (x64)
1. Download **`EasySRT.Studio_<version>_amd64.AppImage`**, mark it executable (`chmod +x EasySRT.Studio_*.AppImage`), and launch it.
2. Ensure `ffmpeg` is installed via your package manager (or install components directly inside **Settings → Setup Wizard**).
3. For cross-vendor GPU acceleration (NVIDIA, AMD, Intel) on Linux, you can select Vulkan runtime binaries in the Setup Wizard or extract the optional `whisper-bin-ubuntu-vulkan-x64.tar.gz` release archive.

---

## 2. Workflow Modes, 12 AI Providers & Cost Ledger

Switch anytime between offline and cloud translation using the **`Local | API`** segmented toggle in the **Settings** header (the `API` side unlocks once at least one cloud provider key is configured, and both lock during active batches). When `2+` cloud providers have saved keys, a compact **Provider Quick-Picker** dropdown appears right beside the toggle.

| Workflow Mode | Best For | Recommended Setup |
| :--- | :--- | :--- |
| **100% Offline (Local AI)** | Confidential client recordings, NDA interviews, zero recurring API cost | **4 GB VRAM:** `Gemma 3 4B (Q4_K_M)` or `Qwen 3 4B` (`3072` ctx / `-fitc 2048` floor)<br>**8 GB VRAM:** `Gemma 4 E4B (QAT Q4_0)` or `Gemma 3 4B (Q8_0)` (`4096` ctx)<br>**12 GB+ VRAM:** `Gemma 4 12B` or `Gemma 3 12B` (`4096` ctx) |
| **Hybrid Turbo (GPU + Cloud API)** | Fast multi-file batches (up to **28x real-time**) & highest idiomatic quality | Local GPU Whisper (`Large V3 Turbo Q5_0`) + any of the **11 cloud providers** below |
| **Transcribe Only (No LLM)** | Same-language captions when no translation or LLM polishing is needed | `Whisper Large V3 Turbo (Q5_0)` on GPU, or `Whisper Medium (Q5_0)` on CPU-only machines |

- **11 Supported Cloud Providers (`Settings → Models`):** **DeepSeek** (`deepseek-chat`), **OpenAI** (`gpt-4.1-mini`), **Anthropic** (native Messages API, `claude-sonnet-4-5`), **Gemini** (`gemini-2.5-flash`), **OpenRouter** (`google/gemini-2.5-flash` with live pricing), **Groq** (`llama-3.3-70b-versatile`), **Mistral** (`mistral-medium-latest`), **xAI** (`grok-3-mini`), **Together** (`meta-llama/Llama-3.3-70B-Instruct-Turbo`), **Fireworks** (`accounts/fireworks/models/deepseek-v3`), and **Custom OpenAI-compatible** HTTPS endpoints. Each provider keeps its own isolated API key, model combobox (curated + live **Refresh Models** via `GET /models` + custom entry), and non-destructive **Test Connection** button.
- **Local Token Usage & Cost Ledger:** Every LLM stage (`Translate`, `Polish`, `Condense CPS`, context brief, and topic probe) is tracked locally in `usage_ledger.json` (`0600` on Unix — never uploaded). View **Today**, **This Month**, **All-Time**, **Avg / 10 min**, per-provider/model breakdowns, custom `$/1M` rate overrides, and **Reset Stats** directly in **Settings → Models**. Each file row also displays its last cost pill (e.g. `~$0.004 • 12.4k tok` or `Local • $0`).
- **Sequential VRAM Protection & 2-Hour Local Resilience:** Offline mode never loads Whisper and the local LLM into VRAM at the same time. Local `llama-server` jobs automatically scale context (`4096` on `8 GB+` VRAM, `3072` with `-fitc 2048` floor on `4 GB`/CPU), cap `batch_size <= 12`, salvage completed cue pairs from truncated JSON responses, and fall back to single-cue plain-text requests (or keep source text with a `translation_fallback` warning) so long recordings never abort on a single cue.
- **Smart Multi-File Batches:** Offline multi-file queues transcribe all files first and reuse a single warm local LLM server; Cloud multi-file queues overlap GPU transcription of file `N+1` with cloud translation of file `N`.

---

## 3. Media Bin, 2-Line Queue Rows & 7-Tab Settings

- **Supported Media Formats:** `.mp3`, `.wav`, `.m4a`, `.flac`, `.ogg`, `.aac`, `.opus`, `.mp4`, `.mkv`, `.webm`.
- **Direct Subtitle Import:** Drag in existing `.srt` or `.vtt` files to translate, polish Serbian grammar, convert scripts, condense reading speed, or adjust timing on the timeline.
- **Media Bin Staging, 2-Line Queue Rows & `Sequence` vs. `Batch` Workflows:**
  - Dropped media files enter the **Media Bin** (top-left panel) and run the preemptible background **Intake Probe** **without auto-loading onto an empty timeline**. Each compact **2-line row** shows status/filename on Line 1 and metadata, probe pills, cost pill, ASR review count (`⚠ N`), and optional **`SR → SR • Polishing`** quick-switch on Line 2 — with a solid-backed floating `:hover` action toolbar so idle rows stay uncluttered.
  - When `4+` files are listed, a compact filter/search/**`Clear completed`** bar appears automatically.
  - **`Sequence` Workflow (Multi-Clip Magnetic Timeline):** Multi-select files (`Click`, `Ctrl+Click`, `Shift+Click`) and drag them by their grip handle — or click **`+ Timeline`** — to place multi-part recordings back-to-back on Track 1, then click **`Run Sequence`** for seamless single-stream transcription/translation across clip cuts.
  - **`Batch` Workflow (Independent Files):** Switch the Media Bin header to **`Batch`** when processing unrelated recordings that should each produce their own independent project and subtitle file.
- **7-Tab Settings Panel (`Processing`, `Subtitles`, `Models`, `Export`, `Shortcuts`, `General`, `Privacy`):**
  - **`Processing`:** Source/Target languages, Serbian Script (`Latin` / `Ćirilica`), Translation Style (`Natural` / `Formal`), 3-way **Address Form** (`Auto` | `Polite Vi` | `Informal ti` with `Probe: Vi`/`ti`), toggle grid (**LLM Polish**, **Split on speaker**, **Correct source ASR**, **Remove fillers**, **Dialogue dashes (`- `)** defaulting to on), and the **`SR → SR • Polishing`** alert badge with 1-click **`Translate to EN`** whenever detected source language matches target language.
  - **Unified 3-Layer Glossary System:** Opens inside **`Processing`** with strict priority: **(1) Your manual glossary / saved profile** (including terms added via the 1-click **`+ Glossary`** self-learning pill after editing a cue), **(2) Global Read-Only Domain Pack** (8 curated Serbian Ekavian packs: *Basketball, Football, Tennis, Tech/AI, Automotive, Gaming, Medical, Business & Finance*; matched automatically to the topic/transcript and filtered to `<= 20` active terms with a badge such as `Global: Basketball • 8 terms`, plus an **"Import starter pack ▾"** menu for offline templates), and **(3) Dynamic AI Pre-Translation Mini-Glossary** (`<= 15` terms).
  - **`Subtitles`:** `Standard` (`2 × 42`), `Reels / Shorts` (`1 × 20`), or `Custom` (`1–4` balanced lines), numeric character/line/CPS/duration limits, `Fit CPS (N)`, and the **`Auto-condense high-CPS cues`** toggle (`autoCondenseHighCps`, enabled by default for Cloud presets).
  - **`Models`:** 11-provider selector with green configured-key dots, live model discovery, **Test Connection**, per-provider API key vault controls, and the **Usage & Cost** ledger card.
  - **`Export`:** `.SRT`/`.VTT`/`.TXT`, UTF-8 BOM, dual source `.srt`, and **`Unified Sequence` vs. `Split Per Clip`** export mode. When cues exceed `max_cps`, the Export modal shows a non-blocking amber banner with a 1-click **`Fit CPS`** action.
  - **`Shortcuts`:** Full interactive recorder for all **22 studio actions** with search filter, single/all reset, `×` clear to unbound, text-safety validation, automatic conflict reassignment, and **physical `KeyboardEvent.code` matching** for Serbian Cyrillic layouts.
  - **`General`:** UI language, default script, storage/checkpoints, saved sessions, **3 Workspace Layout Presets** (`Balanced`, `Editor Focus`, `Timeline Focus`) + **Reset to default**, update checks, and bug reporting.
  - **`Privacy`:** Explicit GDPR/ZZPL opt-in telemetry toggles, live JSON Payload Inspector, **24h automatic update check** toggle, and **`Sync global domain glossaries (Read-Only)`** toggle + **Sync now** button showing cached pack count and last sync timestamp.

---

## 4. Flat `1px` NLE Workspace, 4-Line Resizable Splitters & 22 Shortcuts

The workspace uses a flat dark-night `#06070a` NLE aesthetic with crisp `1px` structural borders, container-responsive cards, `600 ms` automatic checkpoint saving, a streaming **Magnetic Waveform Timeline** (`100%–2000%` cursor-anchored zoom), and **4 independent drag splitters**:

- **4 Independent Resizable Splitters:** Drag between **(1) Files ↔ Settings**, **(2) Top Row ↔ Dual Editor**, **(3) Original ↔ Translation**, and **(4) Dual Editor ↔ Timeline**. Each handle supports `Arrow` keys (`16 px` step), **double-click** to reset that single divider, viewport resize clamping, and `localStorage` persistence. Apply **`Balanced`**, **`Editor Focus`**, or **`Timeline Focus`** presets anytime from **Settings → General**.
- **Fast ASR Risk Review (`Check: N` & Timeline Pips):** Whisper word probabilities compute each cue's confidence score (`asrConfidence`) and flag suspect words (`lowConfidenceWords`, up to `5` words). Use the amber **`Check: N`** pill and **`<` / `>`** arrows in the editor header to jump strictly between flagged cues, inspect highlighted suspect words in **Source**, click **`Mark OK`** (`Alt + Enter`) — or edit the cue — to clear the warning. Flagged cues also display crisp **`4×4px` amber corner pips** on the timeline.
- **Self-Learning `+ Glossary` Pill:** Manually correcting a proper noun or repeated term in **Translation** surfaces a dismissible 1-click **`+ Glossary: "FS" → "Efes" [Add] [×]`** pill right above the editor so future batches adopt the correction automatically.
- **Inline Address Switch & Exclusive `Space` Transport:** Toggle `Auto | Vi | ti` directly beside `Natural | Formal` in the **Translation** header. `Space` always controls timeline playback outside text inputs (and yields cleanly when a modal dialog is open).

All **22 shortcuts** are matched by physical key code (`KeyboardEvent.code`), so they keep working identically on **Serbian Cyrillic (`ЉЊЕРТЗ`)** keyboard layouts and can be rebound in **Settings → Shortcuts**:

| Group | Action | Default Shortcut | Effect |
| :--- | :--- | :--- | :--- |
| Playback | Play / Pause | `Space` | Toggle playback at the current playhead marker |
| Playback | Step Backward / Forward | `←` / `→` | Step playhead by 1 frame (`40 ms`) |
| Playback | Jump Backward / Forward | `Shift + ←` / `Shift + →` | Jump playhead by `1 second` |
| Navigation | Previous / Next Cue | `↓` / `↑` | Jump to and play the previous / next subtitle cue |
| Navigation | Prev / Next Flagged Cue | `Alt + ↑` / `Alt + ↓` | Jump between cues flagged for ASR review (`Check: N`) |
| Navigation | Focus Editor | `Alt + 2` | Focus the **Translation** editor box for the active cue |
| Navigation | Focus Search | `Ctrl + F` | Focus queue / cue search |
| Editing | Split Cue | `C` | Split the cue under the playhead (`80 ms` breathing gap) |
| Editing | Merge Cue | `Alt + M` | Merge the active cue with the next cue |
| Editing | Delete Cue | `Alt + Backspace` | Delete the active cue |
| Editing | Mark Cue Reviewed | `Alt + Enter` | Clear `low_asr_confidence` warning (`Mark OK`) |
| Editing | Undo / Redo | `Ctrl + Z` / `Ctrl + Y` | Undo / Redo cue text and timeline edits |
| Workflow | Toggle Follow Playhead | `Alt + F` | Toggle auto-scroll follow mode on the timeline |
| Workflow | Fit CPS | `Alt + C` | Run targeted condensation on high-CPS cues |
| Workflow | Translate Project | `Alt + T` | Run translation / polishing on the active project |
| Workflow | Save Project | `Ctrl + S` | Save active edits immediately to checkpoint |
| Workflow | Export Subtitles | `Ctrl + E` | Open the Export modal |

---

## 5. Serbian Studio Features & Exporting

- **Two-Window Podcast Intake Probe (`> 5 min`):** For recordings longer than `5 minutes`, the background probe samples two compact windows — **`[Intro]`** (`0–18 s`) and **`[Main conversation]`** (`25 s` centered at `20%` of duration) — so polite broadcast intros never bias informal long-form podcasts toward `Polite Vi`.
- **Expanded Serbian Filler Cleanup & Stronger `SR → SR` Polish:** With **Remove fillers** enabled, Serbian spoken fillers (`kako da kažem`, `da kažem`, `hoću da kažem`, `mislim da kažem`, `u suštini`, `na neki način`, `znači`, `ovaj`, `onaj`, `kako se zove`, etc.) are omitted cleanly for both `SR → SR` and `SR → EN` while keeping literal meanings intact. `PolishSerbian` repairs corrupted Whisper gender/case/number agreement while preserving natural spoken Ekavian, and accent-aware **Correct source ASR** fixes phonetic mishearings in non-native English press-room audio.
- **Instant `Natural` ↔ `Formal` Switch (`0 ms`) & Ekavian / Script Rules:** Compare or switch dual styles with independent edit tracking, enforce strict Ekavian forms, and convert **Latin ↔ Cyrillic** deterministically with proper digraph casing (`Ljubav` ↔ `Љубав`, `LJUBAV` ↔ `ЉУБАВ`) and prefix-boundary exceptions (`injekcija` → `инјекција`, `konjugacija` → `конјугација`, `Tanjug` → `Танјуг`).
- **Auto-Fit CPS & Export Guard:** Enable **`Auto-condense high-CPS cues`** in **Settings → Subtitles** to condense only non-compliant batches automatically after translation, or trigger 1-click **`Fit CPS`** from the non-blocking amber banner inside the **Export Modal**.
- **Multi-Format & Multi-Clip Export (`Unified Sequence` vs. `Split Per Clip`):** Export **`.SRT`**, **`.VTT`**, or **`.TXT`** with optional **UTF-8 BOM** and dual source + translated `.srt`, either as one continuous timeline or split cleanly per source clip (`00:00:00,000`, `1..N`). If Level 3 anonymized edit-pair sharing is enabled, the Export modal offers a 1-click **"Skip for this export"** pill.

---

## 6. Privacy, Opt-In Telemetry, Glossary Sync & Automatic Updates

EasySRT Studio keeps audio, video, full transcripts, API keys, and local token/cost ledgers strictly on your device (see [`PRIVACY.md`](../../../PRIVACY.md) for complete schemas and retention limits):

- **Explicit Opt-In Consent & Upgrade Safety:** All three optional telemetry toggles (**Crash Reports**, **Anonymous Usage & Quality Metrics**, and **Anonymized Translation Edit Pairs**) start **off by default**. Legacy upgrades (`privacyConsentVersion: 0`) must confirm their preferences in **Settings → Privacy** before any crash reports are sent.
- **Settings (`Privacy`) & Live JSON Payload Inspector:** Manage the three telemetry toggles, **24-hour automatic update checks**, and **Read-Only Global Domain Glossary Sync** anytime in **Settings → Privacy**. Click **"View Exact JSON Sample"** to inspect sanitized payloads and verify whether `DO_NOT_TRACK=1` or `EASYSRT_TELEMETRY_URL=off` is active.
- **Read-Only SHA-256 Glossary Sync:** Downloads only curated public Ekavian domain packs via `GET`/`HEAD` (`SHA-256` verified before saving; zero user data uploaded). Offline bundled seeds (`basketball`, `medical`, `tech_ai`) work even before any network sync or when kill-switches disable background requests.
- **24h Signed Auto-Updater (Auto-Open Notice):** Checks once every 24 hours from the Rust backend (`easysrt-telemetry.ig-systems.rs/v1/update/latest.json` with automatic GitHub Releases fallback) using `minisign` verification and zero IP storage. When a new release is detected on startup (and the Setup Wizard is closed), the **Updater Modal** opens automatically once per 24-hour cycle.
