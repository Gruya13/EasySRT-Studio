<div align="center">

🌐 **English** | [Srpski](README.sr.md)

# EasySRT Studio

**Fast, Private AI Subtitle Studio for Video Editors, Podcasters & Creators**

*Turn any audio or video into clean, broadcast-ready subtitles in a dual-pane cinema workspace — with 1-click setup, 100% offline AI privacy, or up to **28x real-time** hybrid speed.*

[![Release v0.5.1](https://img.shields.io/badge/release-v0.5.1-38bdf8?style=for-the-badge&logo=github)](https://github.com/Gruya13/EasySRT-Studio/releases/latest)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-10b981?style=for-the-badge)](LICENSE)
[![Platforms](https://img.shields.io/badge/platform-Windows%2010%2F11%20%7C%20Linux-6366f1?style=for-the-badge)](https://github.com/Gruya13/EasySRT-Studio/releases/latest)

### [Download EasySRT Studio v0.5.1](https://github.com/Gruya13/EasySRT-Studio/releases/latest)

[User Guide](docs/user/en/guide.md) · [Troubleshooting & FAQ](docs/user/en/troubleshooting.md) · [Privacy Policy](PRIVACY.md) · [Changelog](CHANGELOG.md)

</div>

---

## Why Creators Choose EasySRT Studio

- **Zero Setup Hassle**: The Windows installer sets up FFmpeg, GPU acceleration, and speech recognition automatically in one step — launch the app, choose a free offline translator or plug in a Cloud API key, and start captioning.
- **12 AI Providers, Live Model Discovery & Local Cost Ledger**: Run 100% offline with `localLlama` (auto-scaled `4096`/`3072` context, truncated-JSON salvage, and single-cue fallback so 2-hour jobs never abort) or switch instantly via the **`Local | API`** toggle to **11 cloud providers** — DeepSeek, OpenAI, Anthropic (native Messages API), Gemini, OpenRouter, Groq, Mistral, xAI, Together, Fireworks, and Custom OpenAI-compatible — with live `/models` discovery, connection testing, and an on-device **Usage & Cost** ledger.
- **Unified 3-Layer Glossaries & Self-Learning Pill**: Combine your manual glossary profile, **8 read-only SHA-256-verified Serbian Ekavian domain packs** (Basketball, Football, Tennis, Tech/AI, Automotive, Gaming, Medical, Business & Finance — with offline bundled seeds), and AI pre-translation mini-glossaries, plus a 1-click **`+ Glossary`** chip whenever you manually correct a term.
- **Flat `1px` Studio UI, 4-Line Resizable Splitters & 22 Cyrillic-Resilient Shortcuts**: Edit side-by-side in a borderless dark-night NLE workspace with **4 independent drag splitters**, **3 layout presets**, **7-tab Settings** (including a dedicated **Shortcuts** recorder matching physical key codes so Serbian Cyrillic layouts work effortlessly), 2-line queue rows with floating hover toolbars, `600 ms` autosave, and `2000%` cursor-anchored streaming timeline zoom.
- **Media Bin & Multi-Clip Magnetic Timeline**: Stage files in the Media Bin without cluttering the workspace, drag multi-part recordings (`01.mp3`, `02.mp3`, …) into one seamless magnetic sequence with zero-gap cross-boundary transcription/translation, or run independent **Batch** jobs and export either a **Unified Sequence** or **Split Per Clip** subtitles.
- **Studio-Grade Serbian, Two-Window Podcast Probe & Fast ASR Review**: Switch `Natural` ↔ `Formal` in `0 ms`, lock `Auto` / `Polite Vi` / `Informal ti` (with a two-window `[Intro]` + `[Main conversation]` probe for recordings over 5 minutes), spot suspect Whisper words via **`Check: N`** pills and **`4×4px` amber timeline pips**, enable automatic high-CPS condensation, avoid accidental same-language edits with the **`SR → SR • Polishing`** guard and 1-click **`Translate to EN`** button, and toggle **Latin ↔ Cyrillic** deterministically.

---

## Choose Your Workflow Mode

| Mode | Privacy | Speed | Hardware Needed |
| :--- | :--- | :--- | :--- |
| **100% Offline (Local AI)** | Zero cloud traffic — everything stays on disk | ~3x real-time | 4 GB+ NVIDIA GPU (or Vulkan / CPU fallback) |
| **Hybrid Turbo (GPU + Cloud API)** | Audio stays local; only text cues go to your chosen provider | Up to **28x real-time** | Any GPU/CPU + key for DeepSeek, OpenAI, Anthropic, Gemini, OpenRouter, Groq, Mistral, xAI, Together, Fireworks, or Custom |
| **Transcribe Only (No LLM)** | 100% local speech-to-text & timing | ~27–34x real-time on GPU | Any modern Windows 10/11 or Linux PC |

---

## Get Started in 3 Steps

1. **Install**: Download the **Windows Setup `.exe`** or **Linux `.AppImage`** from **[GitHub Releases](https://github.com/Gruya13/EasySRT-Studio/releases/latest)**.
2. **Pick Your Mode**: Select a free local offline AI model matched to your graphics card, or connect any of the **11 supported cloud providers** (including DeepSeek, OpenAI, Anthropic, Gemini, and OpenRouter).
3. **Drop Media & Export**: Drag in `.mp3`, `.mp4`, `.mkv`, `.webm`, `.wav`, `.m4a`, `.opus`, `.flac`, or existing `.srt`/`.vtt` subtitles, fine-tune on the timeline, and export studio-ready **`.SRT`**, **`.VTT`**, or **`.TXT`**.

Need keyboard shortcuts, GPU tips, or setup help? Read the **[User Guide](docs/user/en/guide.md)** and **[Troubleshooting & FAQ](docs/user/en/troubleshooting.md)**.

---

## Privacy, Security & Updates

- **Zero-PII Offline-First Core:** Audio, video, raw transcripts, API keys, and local token/cost ledgers (`usage_ledger.json`, `model_pricing_cache.json`) never leave your computer to IG-Systems. API keys are isolated per provider in your OS keyring (or an optional encrypted local vault) and redacted across diagnostics (`sk-ant-`, `sk-or-`, `gsk_`, `xai-`, `fw_`, `tgp_v1_`, `AIza...`, and more).
- **Explicit GDPR & Serbian ZZPL Opt-In Telemetry:** Crash reporting, performance/structural metrics, K-anonymous (`k >= 5`) lowercase lexical diffs, and `[NAME]`/`[NUM]`-masked edit-pair donations are **off by default** and include a live **"View Exact JSON Sample"** inspector in the Setup Wizard and **Settings → Privacy** (plus `DO_NOT_TRACK=1` / `EASYSRT_TELEMETRY_URL=off` kill-switches).
- **Read-Only SHA-256 Glossary Sync & Signed 24h Auto-Updater:** Optional 24-hour sync downloads only SHA-256-verified read-only Ekavian domain packs (zero user data sent; opt-out anytime or via kill-switches). Built-in `minisign`-verified updates auto-open once per 24 hours when a new release is available via our zero-IP proxy (`easysrt-telemetry.ig-systems.rs` with GitHub Releases fallback).

Read the full **[Privacy Policy (`PRIVACY.md`)](PRIVACY.md)** for exact schemas, retention periods, and opt-out controls.

---

## License

Licensed under the **[Apache License 2.0](LICENSE)** — Copyright © 2026 **IG-Systems**.

<p><sub>Engineering documentation: <a href="docs/dev/ARCHITECTURE.md">System Architecture</a> · <a href="docs/dev/BENCHMARKS.md">Empirical Benchmarks</a> · <a href="docs/dev/CONTRIBUTING.md">Contributing</a></sub></p>
