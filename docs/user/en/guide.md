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

## 2. Workflow Modes & Hardware Recommendations

Switch modes anytime from the **Settings** panel (`Processing` / `Cloud API`):

| Workflow Mode | Best For | Recommended Setup |
| :--- | :--- | :--- |
| **100% Offline (Local AI)** | Confidential client recordings, NDA interviews, zero recurring API cost | **4 GB VRAM:** `Gemma 3 4B (Q4_K_M)` or `Qwen 3 4B`<br>**8 GB VRAM:** `Gemma 4 E4B (QAT Q4_0)` or `Gemma 3 4B (Q8_0)`<br>**12 GB+ VRAM:** `Gemma 4 12B` or `Gemma 3 12B` |
| **Hybrid Turbo (GPU + Cloud API)** | Fast multi-file batches (up to **28x real-time**) & highest idiomatic quality | Local GPU Whisper (`Large V3 Turbo Q5_0`) + **DeepSeek API** (`deepseek-chat`) or any OpenAI-compatible HTTPS endpoint |
| **Transcribe Only (No LLM)** | Same-language captions when no translation or LLM polishing is needed | `Whisper Large V3 Turbo (Q5_0)` on GPU, or `Whisper Medium (Q5_0)` on CPU-only machines |

- **Sequential VRAM Protection:** Offline mode never loads Whisper and the local LLM into VRAM at the same time — Whisper finishes and releases 100% of GPU memory before `llama-server` starts.
- **Smart Multi-File Batches:** Offline multi-file queues transcribe all files first and then reuse a single warm local LLM server; Cloud multi-file queues overlap GPU transcription of file `N+1` with cloud translation of file `N`.

---

## 3. Media Bin, Multi-Clip Magnetic Timeline & 6-Tab Settings

- **Supported Media Formats:** `.mp3`, `.wav`, `.m4a`, `.flac`, `.ogg`, `.aac`, `.opus`, `.mp4`, `.mkv`, `.webm`.
- **Direct Subtitle Import:** Drag in existing `.srt` or `.vtt` files to translate, polish Serbian grammar, convert scripts, condense reading speed, or adjust timing on the timeline.
- **Media Bin Staging & `Sequence` vs. `Batch` Workflows:**
  - Dropped media files enter the **Media Bin** (top-left panel) and run the preemptible background **Intake Probe** (estimating speaker count, language, topic, and suggested address register) **without auto-loading onto an empty timeline**.
  - **`Sequence` Workflow (Multi-Clip Magnetic Timeline):** Multi-select files (`Click`, `Ctrl+Click`, `Shift+Click`) and drag them by their grip handle—or click **`+ Timeline`**—to place multi-part recordings (`01.mp3`, `02.mp3`, …) back-to-back on Track 1. Drag blocks on Track 1 to reorder magnetically (with zero-gap snapping by default and `Delete`/`×` to remove), then run **`Run Sequence`** so FFmpeg concatenates the clips into one seamless `16 kHz` stream and transcribes/translates across file cuts without losing sentence context.
  - **`Batch` Workflow (Independent Files):** Switch the Media Bin header to **`Batch`** when processing unrelated recordings that should each produce their own independent project and subtitle file.
- **Background Media Intake Probe:** Quietly analyzes speaker count, spoken language, topic context, and address register (`Vi` vs. `ti`) in the background and pauses immediately the moment you start a job.
- **6-Tab Settings Panel (`Processing`, `Subtitles`, `Models`, `Export`, `General`, `Privacy`):**
  - **`Processing`:** Clean 2-column layout for Source/Target languages, Serbian Script (`Latin` / `Ćirilica`), Translation Style (`Natural` / `Formal`), the 3-way **Address Form** (`Auto` | `Polite Vi` | `Informal ti` with an inline `Probe: Vi` / `Probe: ti` hint when `Auto` is active), a compact toggle grid (**LLM Polish**, **Split on speaker**, **Correct source ASR**, **Remove fillers**, and **Dialogue dashes (`- `)** which is **enabled by default** and toggleable anytime), plus a collapsible **Shared Glossary (Whisper + LLM)** drawer.
  - **Shared Glossary, Saved Profiles & Filename Hints:** Enter or paste comma/newline-separated proper names, brands, or `Source => Target` pairs once so both Whisper's initial prompt (preventing phonetic name corruption) and the LLM translator follow the same terminology. Save reusable **Glossary Profiles** (select, save/update, or delete directly inside the Shared Glossary drawer) across recurring shows or clients. EasySRT Studio also automatically extracts proper nouns and uppercase acronyms from imported media filenames (`extract_filename_hints`) and passes them at lower priority behind your explicit glossary to both Whisper and the translator.
  - **`Subtitles`:** `Standard` (`2 × 42`), `Reels / Shorts` (`1 × 20`), or `Custom` (`1–4` balanced lines), numeric character/line/CPS/duration limits, and `Fit CPS (N)`.
  - **`Models` & `Export`:** Switch Offline vs. Cloud AI in **`Models`**, and choose `.SRT`/`.VTT`/`.TXT`, UTF-8 BOM, dual source `.srt`, and **`Unified Sequence` vs. `Split Per Clip`** export mode in **`Export`**.
  - **`General` & `Privacy`:** UI language, default script, storage/checkpoints, saved sessions, update checks, and bug reporting live in **`General`**, while all GDPR/ZZPL opt-in telemetry toggles and the live JSON Payload Inspector live in the dedicated **`Privacy`** tab.

---

## 4. Cinema Dual-Pane Editor, Timeline & Keyboard Shortcuts

The workspace combines a side-by-side **Source (`Original`)** and **Translation (`Prevod`)** editor (borderless dark-night cinema cards with zero stray scrollbars, independent font-size controls, and `600 ms` automatic checkpoint saving) with a 3-track streaming **Magnetic Waveform Timeline**:

- **Magnetic Track 1 (`MP3 / Audio`) & Sample-Accurate Playback:** Drag clips from the Media Bin onto Track 1 to assemble multi-part recordings back-to-back, reorder them magnetically, or remove a clip (`Delete` / `×`). Playback transitions across clip seams seamlessly via Web Audio lookahead scheduling (short clips) or the local `127.0.0.1` HTTP/1.1 Range streaming server (long audio/video).
- **Follow Playhead (`Prati plejhed`) & Gap-Hold Selection:** Enabled by default in the timeline toolbar, **Follow Playhead** keeps the viewport auto-scrolling when zoomed in (`100%–2000%`) and holds the nearest subtitle selected across inter-cue breathing pauses so editor boxes never flicker to *"No cue selected"*.
- **Exclusive `Space` Transport:** Pressing `Space` / `Shift+Space` outside text inputs always controls timeline playback (even if a toolbar button was focused or via virtual/on-screen keyboards), while yielding cleanly whenever a modal dialog is open.

| Shortcut / Action | Effect |
| :--- | :--- |
| `Space` | Play / Pause audio at the current playhead marker |
| `Shift + Space` | Play from the very beginning (`00:00.000`) |
| `←` / `→` | Step playhead backward / forward by 1 frame (`40 ms`) |
| `Shift + ←` / `Shift + →` | Jump playhead backward / forward by `1 second` |
| `↑` / `↓` | Jump to and play the next / previous subtitle cue |
| `C` | Split the subtitle cue under the playhead marker (leaves a clean `80 ms` breathing gap) |
| `Alt + 1` / `Alt + 2` | Focus the **Original** (`Alt+1`) or **Translation** (`Alt+2`) text box for the active cue |
| `Ctrl + S` / `Ctrl + Enter` | Save edits in the active text box (`Ctrl + Enter` also returns focus to the timeline) |
| `Esc` | Exit text box focus back to timeline shortcuts |
| `Ctrl + Z` / `Ctrl + Y` | Undo / Redo cue text and timeline edits (`Ctrl + Shift + Z` also redoes) |
| **Mouse Wheel on Timeline** | Smooth cursor-anchored zoom from **100% up to 2000%** |
| **Drag Cue Left / Right Handles** | Trim exact subtitle start and end timestamps directly against the audio waveform |

---

## 5. Serbian Studio Features & Exporting

- **Project-Locked Address Register (`Auto` / `Polite Vi` / `Informal ti`):** Choose `Natural` vs. `Formal` linguistic tone independently from polite `Vi` vs. informal `ti` addressing. When `Auto` is selected, the Intake Probe badge (`Probe: Vi` / `Probe: ti`) locks the chosen register across every translation batch so long interviews or podcasts never drift between `Vi` and `ti`.
- **Micro-Cue Merging, Bound-Prefix Guard & Anti-Calque Polishing:** Automatically coalesces short same-speaker micro-fragments, keeps bound prefixes attached to stems, removes consecutive ASR echoes, fixes cross-cue sentence capitalization, and enforces natural Serbian verb transitivity, foreign vocatives, and punctuation (`I,`, `Tako da,`).
- **Instant `Natural` ↔ `Formal` Style Switch (`0 ms`):** Compare or switch between living spoken Serbian (`Natural`) and broadcast/official phrasing (`Formal`). Cached dual-style variants swap instantaneously while keeping independent manual edits per style.
- **Ekavian Standard & Deterministic `Latin ↔ Cyrillic`:** Built-in linguistic normalization enforces clean Ekavian forms and converts between Latin and Cyrillic with proper digraph casing (`Ljubav` ↔ `Љубав`, `LJUBAV` ↔ `ЉУБАВ`), prefix-boundary exceptions (`injekcija` → `инјекција`, `konjugacija` → `конјугација`, `Tanjug` → `Танјуг`), and untouched HTML/ASS tags and URLs.
- **1-Click Auto-Fit CPS:** Tightens only cues flagged for excessive reading speed (`high_cps` / `line_too_long`) while leaving compliant subtitles untouched.
- **Multi-Format & Multi-Clip Export (`Unified Sequence` vs. `Split Per Clip`):** Export **`.SRT`**, **`.VTT`**, or plain **`.TXT`** transcripts with optional **UTF-8 BOM** and optional dual source + translated `.srt`. When a timeline sequence contains multiple clips, choose **Unified Sequence** (one continuous file starting at `00:00:00,000`) or **Split Per Clip** (automatic per-clip partitioning reset to `00:00:00,000` and renumbered `1..N`). If you opted into anonymized edit-pair sharing, the Export modal shows how many modified cues will be shared (`[NAME]`/`[NUM]`-masked) along with a 1-click **"Skip for this export"** pill.

---

## 6. Privacy, Opt-In Telemetry & Automatic Updates

EasySRT Studio keeps audio, video, full transcripts, and API keys strictly on your device (see [`PRIVACY.md`](../../../PRIVACY.md) for complete schemas and retention limits):

- **Setup Wizard & `v0.4.0` Upgrade Consent:** All three optional telemetry toggles (**Crash Reports**, **Anonymous Usage & Quality Metrics**, and **Anonymized Translation Edit Pairs**) start **off by default**. Users upgrading from `v0.4.0` must explicitly confirm their preferences in **Settings → Privacy** before any crash reports are sent.
- **Settings (`Privacy`) & Live JSON Payload Inspector:** Adjust the three telemetry toggles or the **24-hour automatic update check** toggle anytime in **Settings → Privacy**. Click **"View Exact JSON Sample"** to inspect the exact sanitized JSON format sent for each tier (and verify whether `DO_NOT_TRACK=1` or `EASYSRT_TELEMETRY_URL=off` is active).
- **Per-Export Skip Pill:** Even if you opt into Level 3 anonymized edit-pair donation, you can click **"Skip for this export"** inside the **Export Modal** whenever working on NDA or confidential client files.
- **24h Signed Auto-Updater:** Checks once every 24 hours from the Rust backend (`easysrt-telemetry.ig-systems.rs/v1/update/latest.json` with automatic GitHub Releases fallback) using `minisign` signature verification and zero IP storage.
