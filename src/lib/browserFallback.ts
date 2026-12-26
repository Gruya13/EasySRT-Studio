import type { UnlistenFn } from "@tauri-apps/api/event";
import type {
  AddressForm,
  ApiKeyStatus,
  AppConfig,
  BugReportRequest,
  CatalogItem,
  CatalogItemKind,
  CatalogManifest,
  CrashReportRequest,
  CustomModelEntry,
  DiagnosticsPreview,
  DownloadProgressEvent,
  ExportOptions,
  ExportResult,
  GlobalGlossaryPackSummary,
  GlobalGlossarySyncStatus,
  InstalledComponentStatus,
  JobOptions,
  JobProgressEvent,
  MediaProbeResult,
  ProviderConnectionTestResult,
  ProviderDescriptorDto,
  ProviderModelOption,
  ReportSubmitResult,
  SegmentRules,
  SerbianScript,
  SetupStatus,
  SubtitleCue,
  SubtitleProject,
  TelemetrySamplePayloads,
  TimelineAudioClip,
  TranslationProviderKind,
  TranslationStyle,
  UpdateCheckResult,
  UsageLedgerSummary,
  UsageTotals,
  WaveformPreviewData,
} from "../types/models.ts";
import {
  convertSerbianScriptText,
  getPresetSegmentRules,
  normalizeSegmentRules,
  normalizeTranslationStyle,
  parseSubtitleFileText,
  recalculateCue,
} from "./subtitleUtils.ts";
import { APP_VERSION } from "./version.ts";

const FALLBACK_CATALOG_ITEMS: CatalogItem[] = [
  {
    id: "ffmpeg-win-x64",
    name: "FFmpeg 9.1 Essentials (Windows x64)",
    kind: "ffmpeg",
    platform: "windows-x64",
    version: "9.1",
    url: "https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip",
    sha256: "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd",
    sizeBytes: 119467219,
    vramTier: null,
    targetSubdir: "ffmpeg",
    executableName: "ffmpeg-9.1-essentials_build/bin/ffmpeg.exe",
    archiveType: "zip",
    description:
      "Static FFmpeg 9.1 essentials build for extracting 16 kHz mono WAV audio.",
    required: true,
  },
  {
    id: "whisper-win-cuda",
    name: "whisper.cpp b5907 CUDA 12.4 (Windows x64)",
    kind: "whisperBin",
    platform: "windows-x64",
    version: "b5907-cuda12.4",
    url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-win-cuda-12.4.0-x64.zip",
    sha256: "34f872ce724ca1ff0a4afca481853e5ee74250f8cb22153e499f953562846039",
    sizeBytes: 735571214,
    vramTier: "vram4Gb",
    targetSubdir: "whisper",
    executableName: "Release/whisper-cli.exe",
    archiveType: "zip",
    description:
      "NVIDIA CUDA 12.4 accelerated whisper-cli.exe (self-contained with CUDA DLLs in Release/).",
    required: true,
  },
  {
    id: "cudart-win-cuda12.4",
    name: "CUDA 12.4 Runtime DLLs for llama.cpp (Windows x64)",
    kind: "cudaRuntime",
    platform: "windows-x64",
    version: "b12633-cuda12.4",
    url: "https://github.com/ggml-org/llama.cpp/releases/download/b12633/cudart-llama-bin-win-cuda-12.4-x64.zip",
    sha256: "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6",
    sizeBytes: 391443627,
    vramTier: "vram4Gb",
    targetSubdir: "llama",
    executableName: "cudart64_12.dll",
    archiveType: "zip",
    description:
      "Companion cublas64_12.dll, cublasLt64_12.dll, and cudart64_12.dll extracted alongside llama-server.exe.",
    required: true,
  },
  {
    id: "llama-win-cuda",
    name: "llama.cpp b12633 CUDA 12.4 (Windows x64)",
    kind: "llamaBin",
    platform: "windows-x64",
    version: "b12633-cuda12.4",
    url: "https://github.com/ggml-org/llama.cpp/releases/download/b12633/llama-b12633-bin-win-cuda-12.4-x64.zip",
    sha256: "8c872e7fe215dcee32465051031454699b24967bebe0c2b746c50809472be0f0",
    sizeBytes: 357973767,
    vramTier: "vram4Gb",
    targetSubdir: "llama",
    executableName: "llama-server.exe",
    archiveType: "zip",
    description:
      "NVIDIA CUDA 12.4 accelerated llama-server.exe (requires cudart-win-cuda12.4 in the same folder).",
    required: true,
  },
  {
    id: "vad-silero-v6.2.0",
    name: "Silero VAD v6.2.0 (GGML)",
    kind: "vadModel",
    platform: "all",
    version: "6.2.0",
    url: "https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin",
    sha256: "2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987",
    sizeBytes: 885098,
    vramTier: null,
    targetSubdir: "vad",
    executableName: null,
    archiveType: "raw",
    description:
      "Official Silero VAD v6.2.0 model for whisper.cpp --vad to prevent silence hallucinations.",
    required: true,
  },
  {
    id: "whisper-large-v3-turbo-q5_0",
    name: "Whisper Large V3 Turbo (Q5_0)",
    kind: "whisperModel",
    platform: "all",
    version: "large-v3-turbo-q5_0",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
    sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
    sizeBytes: 574041195,
    vramTier: "vram4Gb",
    targetSubdir: "whisper",
    executableName: null,
    archiveType: "raw",
    description:
      "Recommended default Whisper model for 4-8 GB VRAM: fast, high accuracy across 99 languages.",
    required: true,
  },
  {
    id: "whisper-large-v3-turbo",
    name: "Whisper Large V3 Turbo (FP16)",
    kind: "whisperModel",
    platform: "all",
    version: "large-v3-turbo-fp16",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin",
    sha256: "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69",
    sizeBytes: 1624555275,
    vramTier: "vram12GbPlus",
    targetSubdir: "whisper",
    executableName: null,
    archiveType: "raw",
    description:
      "Full-precision FP16 Large V3 Turbo for maximum transcription fidelity on 12+ GB VRAM.",
    required: false,
  },
  {
    id: "whisper-medium-q5_0",
    name: "Whisper Medium (Q5_0)",
    kind: "whisperModel",
    platform: "all",
    version: "medium-q5_0",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium-q5_0.bin",
    sha256: "19fea4b380c3a618ec4723c3eef2eb785ffba0d0538cf43f8f235e7b3b34220f",
    sizeBytes: 539212467,
    vramTier: "cpuOnly",
    targetSubdir: "whisper",
    executableName: null,
    archiveType: "raw",
    description: "Lightweight fallback Whisper model for CPU-only systems.",
    required: false,
  },
  {
    id: "llm-gemma3-4b-q4km",
    name: "Gemma 3 4B IT (Q4_K_M)",
    kind: "llmModel",
    platform: "all",
    version: "gemma-3-4b-it-Q4_K_M",
    url: "https://huggingface.co/ggml-org/gemma-3-4b-it-GGUF/resolve/main/gemma-3-4b-it-Q4_K_M.gguf",
    sha256: "882e8d2db44dc554fb0ea5077cb7e4bc49e7342a1f0da57901c0802ea21a0863",
    sizeBytes: 2489757856,
    vramTier: "vram4Gb",
    targetSubdir: "llm",
    executableName: null,
    archiveType: "raw",
    description:
      "Recommended 4 GB VRAM translator (2.49 GB): strong Serbian & multilingual fluency, fits RTX 3050 4 GB cleanly.",
    required: false,
  },
  {
    id: "llm-qwen3-4b-instruct-q4km",
    name: "Qwen 3 4B Instruct 2507 (Q4_K_M)",
    kind: "llmModel",
    platform: "all",
    version: "Qwen3-4B-Instruct-2507-Q4_K_M",
    url: "https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
    sha256: "3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597",
    sizeBytes: 2497281120,
    vramTier: "vram4Gb",
    targetSubdir: "llm",
    executableName: null,
    archiveType: "raw",
    description:
      "Alternative 4 GB VRAM non-thinking instruct model (2.50 GB) with strong structured JSON compliance.",
    required: false,
  },
  {
    id: "llm-gemma4-e4b-qat",
    name: "Gemma 4 E4B IT (Official QAT Q4_0)",
    kind: "llmModel",
    platform: "all",
    version: "gemma-4-E4B-it-qat-q4_0",
    url: "https://huggingface.co/google/gemma-4-E4B-it-qat-q4_0-gguf/resolve/main/gemma-4-E4B_q4_0-it.gguf",
    sha256: "676c35070db6dbe52f93e9c864ee0fba4eddea94b9c875d9cb10daff453fbaee",
    sizeBytes: 5154941280,
    vramTier: "vram8Gb",
    targetSubdir: "llm",
    executableName: null,
    archiveType: "raw",
    description:
      "Recommended 8 GB VRAM translator (5.15 GB): Apache 2.0 ungated Google QAT, native system prompt, 140+ languages.",
    required: false,
  },
  {
    id: "llm-gemma4-12b-qat",
    name: "Gemma 4 12B IT (Official QAT Q4_0)",
    kind: "llmModel",
    platform: "all",
    version: "gemma-4-12b-it-qat-q4_0",
    url: "https://huggingface.co/google/gemma-4-12B-it-qat-q4_0-gguf/resolve/main/gemma-4-12b-it-qat-q4_0.gguf",
    sha256: "93567e57a8fe10b23569b9d9ec38cd005deedf71e29477c421a4b83f418a538b",
    sizeBytes: 6975879296,
    vramTier: "vram12GbPlus",
    targetSubdir: "llm",
    executableName: null,
    archiveType: "raw",
    description:
      "Recommended 12+ GB VRAM translator (6.98 GB): Apache 2.0 ungated Google QAT preserving BF16 Serbian & translation quality.",
    required: false,
  },
];

let mockInstalledIds = new Set<string>([
  "ffmpeg-win-x64",
  "whisper-win-cuda",
  "cudart-win-cuda12.4",
  "llama-win-cuda",
  "vad-silero-v6.2.0",
  "whisper-large-v3-turbo-q5_0",
  "llm-gemma4-e4b-qat",
]);

const CLOUD_PROVIDER_IDS: TranslationProviderKind[] = [
  "deepSeek",
  "openAi",
  "anthropic",
  "gemini",
  "openRouter",
  "groq",
  "mistral",
  "xai",
  "together",
  "fireworks",
  "customOpenAi",
];

function createEmptyProviderKeys(): Partial<Record<TranslationProviderKind, boolean>> {
  const keys: Partial<Record<TranslationProviderKind, boolean>> = {};
  for (const id of CLOUD_PROVIDER_IDS) {
    keys[id] = false;
  }
  return keys;
}

const FALLBACK_PROVIDER_DESCRIPTORS: ProviderDescriptorDto[] = [
  {
    id: "localLlama",
    displayName: "Local (llama.cpp)",
    wireProtocol: "openAiChatCompletions",
    defaultBaseUrl: null,
    defaultModel: null,
    requiresApiKey: false,
    supportsModelDiscovery: false,
    apiKeyUrl: null,
    curatedModels: [],
  },
  {
    id: "deepSeek",
    displayName: "DeepSeek",
    wireProtocol: "openAiChatCompletions",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    requiresApiKey: true,
    supportsModelDiscovery: true,
    apiKeyUrl: "https://platform.deepseek.com/api_keys",
    curatedModels: [
      {
        id: "deepseek-chat",
        label: "DeepSeek V3 (Chat)",
        tier: "balanced",
        contextWindow: 64_000,
        pricing: { inputUsdPer1m: 0.27, cachedInputUsdPer1m: 0.07, outputUsdPer1m: 1.1 },
        isCurated: true,
      },
      {
        id: "deepseek-reasoner",
        label: "DeepSeek R1 (Reasoner)",
        tier: "flagship",
        contextWindow: 64_000,
        pricing: { inputUsdPer1m: 0.55, cachedInputUsdPer1m: 0.14, outputUsdPer1m: 2.19 },
        isCurated: true,
      },
    ],
  },
  {
    id: "openAi",
    displayName: "OpenAI",
    wireProtocol: "openAiChatCompletions",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1-mini",
    requiresApiKey: true,
    supportsModelDiscovery: true,
    apiKeyUrl: "https://platform.openai.com/api-keys",
    curatedModels: [
      {
        id: "gpt-4.1-mini",
        label: "GPT-4.1 mini",
        tier: "balanced",
        contextWindow: 1_047_576,
        pricing: { inputUsdPer1m: 0.4, cachedInputUsdPer1m: 0.1, outputUsdPer1m: 1.6 },
        isCurated: true,
      },
      {
        id: "gpt-4.1-nano",
        label: "GPT-4.1 nano",
        tier: "fast",
        contextWindow: 1_047_576,
        pricing: { inputUsdPer1m: 0.1, cachedInputUsdPer1m: 0.025, outputUsdPer1m: 0.4 },
        isCurated: true,
      },
      {
        id: "gpt-4.1",
        label: "GPT-4.1",
        tier: "flagship",
        contextWindow: 1_047_576,
        pricing: { inputUsdPer1m: 2.0, cachedInputUsdPer1m: 0.5, outputUsdPer1m: 8.0 },
        isCurated: true,
      },
      {
        id: "gpt-4o-mini",
        label: "GPT-4o mini",
        tier: "fast",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 0.15, cachedInputUsdPer1m: 0.075, outputUsdPer1m: 0.6 },
        isCurated: true,
      },
      {
        id: "gpt-4o",
        label: "GPT-4o",
        tier: "flagship",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 2.5, cachedInputUsdPer1m: 1.25, outputUsdPer1m: 10.0 },
        isCurated: true,
      },
    ],
  },
  {
    id: "anthropic",
    displayName: "Anthropic (Claude)",
    wireProtocol: "anthropicMessages",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-4-5",
    requiresApiKey: true,
    supportsModelDiscovery: true,
    apiKeyUrl: "https://console.anthropic.com/settings/keys",
    curatedModels: [
      {
        id: "claude-sonnet-4-5",
        label: "Claude Sonnet 4.5",
        tier: "balanced",
        contextWindow: 200_000,
        pricing: { inputUsdPer1m: 3.0, cachedInputUsdPer1m: 0.3, outputUsdPer1m: 15.0 },
        isCurated: true,
      },
      {
        id: "claude-haiku-4-5",
        label: "Claude Haiku 4.5",
        tier: "fast",
        contextWindow: 200_000,
        pricing: { inputUsdPer1m: 1.0, cachedInputUsdPer1m: 0.1, outputUsdPer1m: 5.0 },
        isCurated: true,
      },
      {
        id: "claude-opus-4-1",
        label: "Claude Opus 4.1",
        tier: "flagship",
        contextWindow: 200_000,
        pricing: { inputUsdPer1m: 15.0, cachedInputUsdPer1m: 1.5, outputUsdPer1m: 75.0 },
        isCurated: true,
      },
      {
        id: "claude-3-5-haiku-latest",
        label: "Claude 3.5 Haiku",
        tier: "fast",
        contextWindow: 200_000,
        pricing: { inputUsdPer1m: 0.8, cachedInputUsdPer1m: 0.08, outputUsdPer1m: 4.0 },
        isCurated: true,
      },
    ],
  },
  {
    id: "gemini",
    displayName: "Google Gemini",
    wireProtocol: "openAiChatCompletions",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-flash",
    requiresApiKey: true,
    supportsModelDiscovery: true,
    apiKeyUrl: "https://aistudio.google.com/app/apikey",
    curatedModels: [
      {
        id: "gemini-2.5-flash",
        label: "Gemini 2.5 Flash",
        tier: "fast",
        contextWindow: 1_048_576,
        pricing: { inputUsdPer1m: 0.3, cachedInputUsdPer1m: 0.075, outputUsdPer1m: 2.5 },
        isCurated: true,
      },
      {
        id: "gemini-2.5-flash-lite",
        label: "Gemini 2.5 Flash-Lite",
        tier: "fast",
        contextWindow: 1_048_576,
        pricing: { inputUsdPer1m: 0.1, cachedInputUsdPer1m: 0.025, outputUsdPer1m: 0.4 },
        isCurated: true,
      },
      {
        id: "gemini-2.5-pro",
        label: "Gemini 2.5 Pro",
        tier: "flagship",
        contextWindow: 1_048_576,
        pricing: { inputUsdPer1m: 1.25, cachedInputUsdPer1m: 0.3125, outputUsdPer1m: 10.0 },
        isCurated: true,
      },
    ],
  },
  {
    id: "openRouter",
    displayName: "OpenRouter",
    wireProtocol: "openAiChatCompletions",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "google/gemini-2.5-flash",
    requiresApiKey: true,
    supportsModelDiscovery: true,
    apiKeyUrl: "https://openrouter.ai/keys",
    curatedModels: [
      {
        id: "google/gemini-2.5-flash",
        label: "Gemini 2.5 Flash (OpenRouter)",
        tier: "fast",
        contextWindow: 1_048_576,
        pricing: { inputUsdPer1m: 0.3, cachedInputUsdPer1m: null, outputUsdPer1m: 2.5 },
        isCurated: true,
      },
      {
        id: "deepseek/deepseek-chat-v3-0324",
        label: "DeepSeek V3 0324 (OpenRouter)",
        tier: "balanced",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 0.28, cachedInputUsdPer1m: null, outputUsdPer1m: 0.88 },
        isCurated: true,
      },
      {
        id: "anthropic/claude-sonnet-4.5",
        label: "Claude Sonnet 4.5 (OpenRouter)",
        tier: "flagship",
        contextWindow: 200_000,
        pricing: { inputUsdPer1m: 3.0, cachedInputUsdPer1m: null, outputUsdPer1m: 15.0 },
        isCurated: true,
      },
      {
        id: "openai/gpt-4.1-mini",
        label: "GPT-4.1 mini (OpenRouter)",
        tier: "balanced",
        contextWindow: 1_047_576,
        pricing: { inputUsdPer1m: 0.4, cachedInputUsdPer1m: null, outputUsdPer1m: 1.6 },
        isCurated: true,
      },
    ],
  },
  {
    id: "groq",
    displayName: "Groq",
    wireProtocol: "openAiChatCompletions",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "llama-3.3-70b-versatile",
    requiresApiKey: true,
    supportsModelDiscovery: true,
    apiKeyUrl: "https://console.groq.com/keys",
    curatedModels: [
      {
        id: "llama-3.3-70b-versatile",
        label: "Llama 3.3 70B Versatile",
        tier: "balanced",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 0.59, cachedInputUsdPer1m: null, outputUsdPer1m: 0.79 },
        isCurated: true,
      },
      {
        id: "llama-3.1-8b-instant",
        label: "Llama 3.1 8B Instant",
        tier: "fast",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 0.05, cachedInputUsdPer1m: null, outputUsdPer1m: 0.08 },
        isCurated: true,
      },
      {
        id: "meta-llama/llama-4-scout-17b-16e-instruct",
        label: "Llama 4 Scout 17B",
        tier: "fast",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 0.11, cachedInputUsdPer1m: null, outputUsdPer1m: 0.34 },
        isCurated: true,
      },
      {
        id: "qwen/qwen3-32b",
        label: "Qwen 3 32B",
        tier: "balanced",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 0.29, cachedInputUsdPer1m: null, outputUsdPer1m: 0.59 },
        isCurated: true,
      },
    ],
  },
  {
    id: "mistral",
    displayName: "Mistral",
    wireProtocol: "openAiChatCompletions",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    defaultModel: "mistral-medium-latest",
    requiresApiKey: true,
    supportsModelDiscovery: true,
    apiKeyUrl: "https://console.mistral.ai/api-keys",
    curatedModels: [
      {
        id: "mistral-medium-latest",
        label: "Mistral Medium",
        tier: "balanced",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 0.4, cachedInputUsdPer1m: null, outputUsdPer1m: 2.0 },
        isCurated: true,
      },
      {
        id: "mistral-small-latest",
        label: "Mistral Small",
        tier: "fast",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 0.1, cachedInputUsdPer1m: null, outputUsdPer1m: 0.3 },
        isCurated: true,
      },
      {
        id: "mistral-large-latest",
        label: "Mistral Large",
        tier: "flagship",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 2.0, cachedInputUsdPer1m: null, outputUsdPer1m: 6.0 },
        isCurated: true,
      },
    ],
  },
  {
    id: "xai",
    displayName: "xAI (Grok)",
    wireProtocol: "openAiChatCompletions",
    defaultBaseUrl: "https://api.x.ai/v1",
    defaultModel: "grok-3-mini",
    requiresApiKey: true,
    supportsModelDiscovery: true,
    apiKeyUrl: "https://console.x.ai",
    curatedModels: [
      {
        id: "grok-3-mini",
        label: "Grok 3 mini",
        tier: "fast",
        contextWindow: 131_072,
        pricing: { inputUsdPer1m: 0.3, cachedInputUsdPer1m: 0.075, outputUsdPer1m: 0.5 },
        isCurated: true,
      },
      {
        id: "grok-3",
        label: "Grok 3",
        tier: "flagship",
        contextWindow: 131_072,
        pricing: { inputUsdPer1m: 3.0, cachedInputUsdPer1m: 0.75, outputUsdPer1m: 15.0 },
        isCurated: true,
      },
    ],
  },
  {
    id: "together",
    displayName: "Together AI",
    wireProtocol: "openAiChatCompletions",
    defaultBaseUrl: "https://api.together.xyz/v1",
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    requiresApiKey: true,
    supportsModelDiscovery: true,
    apiKeyUrl: "https://api.together.ai/settings/api-keys",
    curatedModels: [
      {
        id: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
        label: "Llama 3.3 70B Turbo",
        tier: "balanced",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 0.88, cachedInputUsdPer1m: null, outputUsdPer1m: 0.88 },
        isCurated: true,
      },
      {
        id: "meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo",
        label: "Llama 3.1 8B Turbo",
        tier: "fast",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 0.18, cachedInputUsdPer1m: null, outputUsdPer1m: 0.18 },
        isCurated: true,
      },
      {
        id: "deepseek-ai/DeepSeek-V3",
        label: "DeepSeek V3",
        tier: "flagship",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 1.25, cachedInputUsdPer1m: null, outputUsdPer1m: 1.25 },
        isCurated: true,
      },
    ],
  },
  {
    id: "fireworks",
    displayName: "Fireworks AI",
    wireProtocol: "openAiChatCompletions",
    defaultBaseUrl: "https://api.fireworks.ai/inference/v1",
    defaultModel: "accounts/fireworks/models/deepseek-v3",
    requiresApiKey: true,
    supportsModelDiscovery: true,
    apiKeyUrl: "https://fireworks.ai/account/api-keys",
    curatedModels: [
      {
        id: "accounts/fireworks/models/deepseek-v3",
        label: "DeepSeek V3",
        tier: "balanced",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 0.9, cachedInputUsdPer1m: 0.45, outputUsdPer1m: 0.9 },
        isCurated: true,
      },
      {
        id: "accounts/fireworks/models/llama-v3p3-70b-instruct",
        label: "Llama 3.3 70B Instruct",
        tier: "balanced",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 0.9, cachedInputUsdPer1m: null, outputUsdPer1m: 0.9 },
        isCurated: true,
      },
      {
        id: "accounts/fireworks/models/llama-v3p1-8b-instruct",
        label: "Llama 3.1 8B Instruct",
        tier: "fast",
        contextWindow: 128_000,
        pricing: { inputUsdPer1m: 0.2, cachedInputUsdPer1m: null, outputUsdPer1m: 0.2 },
        isCurated: true,
      },
    ],
  },
  {
    id: "customOpenAi",
    displayName: "Custom OpenAI-Compatible",
    wireProtocol: "openAiChatCompletions",
    defaultBaseUrl: null,
    defaultModel: null,
    requiresApiKey: false,
    supportsModelDiscovery: true,
    apiKeyUrl: null,
    curatedModels: [],
  },
];

function emptyUsageTotals(): UsageTotals {
  return {
    jobCount: 0,
    audioDurationMs: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    estimatedCostUsd: 0,
    unpricedJobCount: 0,
  };
}

function createEmptyUsageLedger(): UsageLedgerSummary {
  return {
    today: emptyUsageTotals(),
    month: emptyUsageTotals(),
    allTime: emptyUsageTotals(),
    avgCostPer10MinUsd: null,
    byProviderModel: [],
    entryCount: 0,
    archivedEntryCount: 0,
  };
}

const FALLBACK_SEED_GLOSSARY_PACKS: GlobalGlossaryPackSummary[] = [
  {
    id: "basketball",
    nameEn: "Basketball & Sports Interviews",
    nameSr: "Košarka i sportski intervjui",
    version: "1.0.0",
    keywords: ["basketball", "nba", "euroleague", "coach", "rebound", "košarka"],
    sha256: "0".repeat(64),
    termCount: 15,
  },
  {
    id: "medical",
    nameEn: "Medical, Rehab & Fitness",
    nameSr: "Medicina, rehabilitacija i fitnes",
    version: "1.0.0",
    keywords: ["medical", "injury", "rehab", "health", "medicina", "povreda"],
    sha256: "0".repeat(64),
    termCount: 12,
  },
  {
    id: "tech_ai",
    nameEn: "Tech, Software & AI",
    nameSr: "Tehnologija, softver i AI",
    version: "1.0.0",
    keywords: ["software", "ai", "llm", "model", "gpu", "softver"],
    sha256: "0".repeat(64),
    termCount: 12,
  },
];

let mockUsageLedger: UsageLedgerSummary = createEmptyUsageLedger();

let mockGlobalGlossaryStatus: GlobalGlossarySyncStatus = {
  enabled: true,
  cachedPackCount: FALLBACK_SEED_GLOSSARY_PACKS.length,
  lastSyncedAt: null,
  packs: FALLBACK_SEED_GLOSSARY_PACKS.map((p) => ({ ...p })),
};

let mockConfig: AppConfig = {
  uiLanguage: "en",
  modelsDirOverride: null,
  activeWhisperModelId: "whisper-large-v3-turbo-q5_0",
  activeLlmModelId: "llm-gemma4-e4b-qat",
  customModels: [],
  translation: {
    provider: "localLlama",
    deepseekModel: "deepseek-chat",
    customBaseUrl: "https://api.openai.com/v1",
    customModel: "gpt-4o-mini",
    providerModels: {},
    customPricingPer1m: {},
    batchSize: 20,
    contextWindow: 4096,
  },
  defaultSegmentRules: {
    ...getPresetSegmentRules("standard"),
    dialogueDashes: true,
  },
  defaultScript: "latin",
  export: {
    outputDir: null,
    saveBesideAudio: true,
    includeSourceSrt: true,
    formats: ["srt"],
    utf8Bom: true,
    multiClipMode: "unified",
  },
  hasCompletedSetup: true,
  privacyConsentVersion: 0,
  autoSendCrashReports: false,
  shareAnonymousUsageMetrics: false,
  shareAnonymizedTranslationEdits: false,
  autoCheckUpdates: true,
  lastUpdateCheckEpochSec: 0,
  editorSourceFontSize: 19,
  editorTranslatedFontSize: 22,
  autoProbeOnImport: true,
  autoCheckpoints: true,
  allowLocalEncryptedVault: false,
  glossaryProfiles: [],
  activeGlossaryProfileId: null,
  shortcuts: {},
  autoSyncGlobalGlossaries: true,
};

let mockApiKeyStatus: ApiKeyStatus = {
  hasDeepSeekKey: false,
  hasCustomApiKey: false,
  providerKeys: createEmptyProviderKeys(),
  storageBackend: "memory-session",
};

const downloadListeners = new Set<(event: DownloadProgressEvent) => void>();
const jobListeners = new Set<(event: JobProgressEvent) => void>();
const probeListeners = new Set<(event: MediaProbeResult) => void>();
let activeProbeControl: { jobId: string; cancelled: boolean } | null = null;

function convertTranslatedVariantsScript(
  variants: Partial<Record<TranslationStyle, string>> | undefined,
  targetScript: SerbianScript,
): Partial<Record<TranslationStyle, string>> | undefined {
  if (!variants) return undefined;
  const next: Partial<Record<TranslationStyle, string>> = {};
  for (const style of ["natural", "formal"] as const) {
    const val = variants[style];
    if (typeof val === "string") {
      next[style] = convertSerbianScriptText(val, targetScript);
    }
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

export function createDemoProject(
  audioPath = "C:/Media/Podcast_Ep14_AI_Production.mp3",
  options?: JobOptions,
  jobId = "demo-session-01",
): SubtitleProject {
  const effectiveOptions: JobOptions = options
    ? {
        ...options,
        segmentRules: normalizeSegmentRules(options.segmentRules),
        correctSourceAsr: options.correctSourceAsr ?? false,
        translationStyle: normalizeTranslationStyle(options.translationStyle),
        removeFillers: options.removeFillers ?? true,
        autoCondenseHighCps: options.autoCondenseHighCps ?? false,
        useGlobalDomainGlossary: options.useGlobalDomainGlossary ?? true,
      }
    : {
        sourceLanguage: "en",
        targetLanguage: "sr",
        script: mockConfig.defaultScript,
        segmentRules: mockConfig.defaultSegmentRules,
        glossary: {
          "EasySRT Studio": "EasySRT Studio",
          "whisper.cpp": "whisper.cpp",
          "NVIDIA RTX": "NVIDIA RTX",
        },
        polishSerbian: true,
        correctSourceAsr: false,
        translationStyle: "natural",
        removeFillers: true,
        autoCondenseHighCps: false,
        useGlobalDomainGlossary: true,
        providerOverride: null,
      };

  const rawCues: Array<Omit<SubtitleCue, "cps" | "warnings">> = [
    {
      id: 1,
      startMs: 400,
      endMs: 3900,
      sourceText:
        "Welcome back to the studio! Today we test offline subtitles.",
      translatedText:
        "Dobro došli nazad u studio! Danas testiramo offline titlove.",
    },
    {
      id: 2,
      startMs: 4200,
      endMs: 8100,
      sourceText:
        "With whisper.cpp and CUDA, transcription runs on NVIDIA RTX.",
      translatedText:
        "Uz whisper.cpp i CUDA ubrzanje, radi na NVIDIA RTX kartici.",
    },
    {
      id: 3,
      startMs: 8400,
      endMs: 10500,
      sourceText: "Fast speech segment for CPS check.",
      translatedText: "Brz govor za proveru CPS indikatora.",
    },
    {
      id: 4,
      startMs: 10900,
      endMs: 14900,
      sourceText:
        "Switch between Serbian Latin and Cyrillic with a single click.",
      translatedText:
        "Menjajte latinicu i ćirilicu jednim klikom u svakom trenutku.",
    },
    {
      id: 5,
      startMs: 15300,
      endMs: 19400,
      sourceText:
        "Custom glossary terms like Njegoš and Tanjug stay accurate.",
      translatedText:
        "Pojmovi poput Njegoš i Tanjug ostaju tačni pri promeni pisma.",
    },
    {
      id: 6,
      startMs: 19800,
      endMs: 23500,
      sourceText:
        "Export clean SRT, VTT, or plain text ready for editing.",
      translatedText:
        "Izvezite čist SRT, VTT ili tekst spreman za montažu.",
    },
  ];

  const activeStyle = normalizeTranslationStyle(effectiveOptions.translationStyle);
  const cues = rawCues.map((c) => {
    const baseText =
      activeStyle === "formal"
        ? c.translatedText.replace("Danas testiramo", "Danas ispitujemo")
        : c.translatedText;
    const text =
      effectiveOptions.script === "cyrillic"
        ? convertSerbianScriptText(baseText, "cyrillic")
        : baseText;
    const finalTranslated =
      effectiveOptions.targetLanguage === "none" ? "" : text;
    return recalculateCue(
      {
        ...c,
        translatedText: finalTranslated,
        translatedVariants: finalTranslated
          ? { [activeStyle]: finalTranslated }
          : undefined,
        cps: 0,
        warnings: [],
      },
      effectiveOptions.segmentRules,
    );
  });

  const fileName =
    audioPath.split(/[\\/]/).pop() || "Podcast_Ep14_AI_Production.mp3";

  return {
    jobId,
    audioPath,
    audioFileName: fileName,
    durationMs: 24000,
    detectedLanguage:
      effectiveOptions.sourceLanguage === "auto"
        ? "en"
        : effectiveOptions.sourceLanguage,
    options: effectiveOptions,
    words: [],
    cues,
    phase: "completed",
    completedTranslationBatches: 1,
    completedTranslationStyle:
      effectiveOptions.targetLanguage === "none" ? null : activeStyle,
    topicContext: null,
    errorMessage: null,
    updatedAt: new Date().toISOString(),
  };
}

let mockCheckpoints: SubtitleProject[] = [createDemoProject()];

function buildSetupStatus(): SetupStatus {
  const components: InstalledComponentStatus[] = FALLBACK_CATALOG_ITEMS.map(
    (item) => ({
      id: item.id,
      installed: mockInstalledIds.has(item.id),
      path: mockInstalledIds.has(item.id)
        ? `C:/EasySRT Studio/${item.targetSubdir}/${item.executableName ?? item.id}`
        : null,
      sizeBytes: item.sizeBytes,
    }),
  );
  const coreRequiredIds = [
    "ffmpeg-win-x64",
    "whisper-win-cuda",
    "cudart-win-cuda12.4",
    "llama-win-cuda",
    "vad-silero-v6.2.0",
    "whisper-large-v3-turbo-q5_0",
  ];
  const hasLlmModel =
    FALLBACK_CATALOG_ITEMS.some(
      (i) => i.kind === "llmModel" && mockInstalledIds.has(i.id),
    ) || mockConfig.customModels.some((cm) => cm.kind === "llmModel");
  const missingCore = coreRequiredIds.filter(
    (id) => !mockInstalledIds.has(id),
  );
  const coreRuntimeReady = missingCore.length === 0;
  const missingRequired = hasLlmModel
    ? missingCore
    : [...missingCore, "llm-gemma4-e4b-qat"];

  return {
    platform: "windows-x64",
    gpu: {
      hasNvidia: true,
      gpuName: "NVIDIA GeForce RTX 3060",
      vramMb: 8192,
      recommendedTier: "vram8Gb",
      driverVersion: "560.94",
      cudaSupported: true,
      cudaStatusNote: null,
    },
    storage: {
      mode: "installed",
      rootDir: "C:/Users/gru/AppData/Local/com.easysrt.studio",
      binDir: "C:/Users/gru/AppData/Local/com.easysrt.studio/bin",
      modelsDir:
        mockConfig.modelsDirOverride ??
        "C:/Users/gru/AppData/Local/com.easysrt.studio/models",
      dataDir: "C:/Users/gru/AppData/Local/com.easysrt.studio/data",
      configPath: "C:/Users/gru/AppData/Local/com.easysrt.studio/config.json",
    },
    components,
    coreRuntimeReady,
    hasLlmModel,
    readyForOffline: coreRuntimeReady && hasLlmModel,
    missingRequired,
  };
}

export const browserFallback = {
  async getSetupStatus(): Promise<SetupStatus> {
    return buildSetupStatus();
  },

  async getCatalog(): Promise<CatalogManifest> {
    return {
      schemaVersion: 1,
      updatedAt: "2026-11-22T18:30:00Z",
      items: FALLBACK_CATALOG_ITEMS,
    };
  },

  async installComponent(itemId: string): Promise<InstalledComponentStatus> {
    const item = FALLBACK_CATALOG_ITEMS.find((i) => i.id === itemId);
    const total = item?.sizeBytes ?? 50_000_000;
    for (const pct of [25, 65, 100]) {
      await new Promise((r) => setTimeout(r, 120));
      const evt: DownloadProgressEvent = {
        itemId,
        downloadedBytes: Math.round((total * pct) / 100),
        totalBytes: total,
        percent: pct,
        stage: pct < 100 ? "downloading" : "completed",
        message: `${pct}%`,
      };
      downloadListeners.forEach((fn) => fn(evt));
    }
    mockInstalledIds.add(itemId);
    return {
      id: itemId,
      installed: true,
      path: `C:/EasySRT Studio/${item?.targetSubdir ?? "models"}/${itemId}`,
      sizeBytes: total,
    };
  },

  async installCoreRuntime(): Promise<SetupStatus> {
    const coreIds = [
      "ffmpeg-win-x64",
      "whisper-win-cuda",
      "cudart-win-cuda12.4",
      "llama-win-cuda",
      "vad-silero-v6.2.0",
      "whisper-large-v3-turbo-q5_0",
    ];
    for (const id of coreIds) {
      if (!mockInstalledIds.has(id)) {
        await this.installComponent(id);
      }
    }
    return buildSetupStatus();
  },

  async installRecommendedBundle(): Promise<SetupStatus> {
    const bundleIds = [
      "ffmpeg-win-x64",
      "whisper-win-cuda",
      "cudart-win-cuda12.4",
      "llama-win-cuda",
      "vad-silero-v6.2.0",
      "whisper-large-v3-turbo-q5_0",
      "llm-gemma4-e4b-qat",
    ];
    for (const id of bundleIds) {
      if (!mockInstalledIds.has(id)) {
        await this.installComponent(id);
      }
    }
    mockConfig = {
      ...mockConfig,
      activeWhisperModelId: "whisper-large-v3-turbo-q5_0",
      activeLlmModelId: "llm-gemma4-e4b-qat",
      hasCompletedSetup: true,
    };
    return buildSetupStatus();
  },

  async importCustomModel(
    sourcePath: string,
    kind: CatalogItemKind,
    name?: string | null,
  ): Promise<CustomModelEntry> {
    const fileName = sourcePath.split(/[\\/]/).pop() || "custom-model.gguf";
    const entry: CustomModelEntry = {
      id: `custom-${Date.now()}`,
      name: name?.trim() || fileName,
      kind,
      path: sourcePath,
      sizeBytes: 2_500_000_000,
    };
    mockConfig = {
      ...mockConfig,
      customModels: [...mockConfig.customModels, entry],
    };
    return entry;
  },

  async deleteModel(modelId: string): Promise<void> {
    mockInstalledIds.delete(modelId);
    mockConfig = {
      ...mockConfig,
      customModels: mockConfig.customModels.filter((m) => m.id !== modelId),
    };
  },

  async getConfig(): Promise<AppConfig> {
    return mockConfig;
  },

  async saveConfig(config: AppConfig): Promise<AppConfig> {
    mockConfig = {
      ...config,
      translation: {
        ...config.translation,
        providerModels: { ...(config.translation.providerModels ?? {}) },
        customPricingPer1m: { ...(config.translation.customPricingPer1m ?? {}) },
      },
      defaultSegmentRules: {
        ...normalizeSegmentRules(config.defaultSegmentRules),
        dialogueDashes: config.defaultSegmentRules?.dialogueDashes ?? true,
      },
      export: {
        ...config.export,
        multiClipMode: config.export?.multiClipMode ?? "unified",
      },
      glossaryProfiles: Array.isArray(config.glossaryProfiles)
        ? config.glossaryProfiles
        : [],
      activeGlossaryProfileId: config.activeGlossaryProfileId ?? null,
      shortcuts: { ...(config.shortcuts ?? {}) },
      autoSyncGlobalGlossaries: config.autoSyncGlobalGlossaries ?? true,
    };
    mockApiKeyStatus = {
      ...mockApiKeyStatus,
      storageBackend: mockConfig.allowLocalEncryptedVault
        ? "local-vault"
        : "memory-session",
    };
    mockGlobalGlossaryStatus = {
      ...mockGlobalGlossaryStatus,
      enabled: mockConfig.autoSyncGlobalGlossaries !== false,
    };
    return mockConfig;
  },

  async getApiKeyStatus(): Promise<ApiKeyStatus> {
    return {
      ...mockApiKeyStatus,
      providerKeys: {
        ...createEmptyProviderKeys(),
        ...(mockApiKeyStatus.providerKeys ?? {}),
        deepSeek: mockApiKeyStatus.hasDeepSeekKey,
        customOpenAi: mockApiKeyStatus.hasCustomApiKey,
      },
    };
  },

  async setApiKey(
    provider: TranslationProviderKind,
    apiKey: string,
  ): Promise<ApiKeyStatus> {
    const hasKey = apiKey.trim().length > 0;
    const nextProviderKeys = {
      ...createEmptyProviderKeys(),
      ...(mockApiKeyStatus.providerKeys ?? {}),
    };
    if (provider !== "localLlama") {
      nextProviderKeys[provider] = hasKey;
    }
    mockApiKeyStatus = {
      ...mockApiKeyStatus,
      hasDeepSeekKey:
        provider === "deepSeek" ? hasKey : Boolean(nextProviderKeys.deepSeek),
      hasCustomApiKey:
        provider === "customOpenAi"
          ? hasKey
          : Boolean(nextProviderKeys.customOpenAi),
      providerKeys: nextProviderKeys,
    };
    return {
      ...mockApiKeyStatus,
      providerKeys: { ...nextProviderKeys },
    };
  },

  async clearApiKey(
    provider: TranslationProviderKind,
  ): Promise<ApiKeyStatus> {
    const nextProviderKeys = {
      ...createEmptyProviderKeys(),
      ...(mockApiKeyStatus.providerKeys ?? {}),
    };
    if (provider !== "localLlama") {
      nextProviderKeys[provider] = false;
    }
    mockApiKeyStatus = {
      ...mockApiKeyStatus,
      hasDeepSeekKey:
        provider === "deepSeek" ? false : Boolean(nextProviderKeys.deepSeek),
      hasCustomApiKey:
        provider === "customOpenAi"
          ? false
          : Boolean(nextProviderKeys.customOpenAi),
      providerKeys: nextProviderKeys,
    };
    return {
      ...mockApiKeyStatus,
      providerKeys: { ...nextProviderKeys },
    };
  },

  async listCheckpoints(): Promise<SubtitleProject[]> {
    return mockCheckpoints;
  },

  async loadCheckpoint(jobId: string): Promise<SubtitleProject> {
    const found = mockCheckpoints.find((c) => c.jobId === jobId);
    return found ?? createDemoProject(undefined, undefined, jobId);
  },

  async saveProjectCheckpoint(project: SubtitleProject): Promise<void> {
    mockCheckpoints = [
      project,
      ...mockCheckpoints.filter((c) => c.jobId !== project.jobId),
    ];
  },

  async deleteCheckpoint(jobId: string): Promise<void> {
    mockCheckpoints = mockCheckpoints.filter((c) => c.jobId !== jobId);
  },

  async transcribeAudio(
    audioPath: string,
    options: JobOptions,
    jobId?: string | null,
    topicContext?: string | null,
    timelineClips?: TimelineAudioClip[] | null,
    _suggestedAddress?: AddressForm | null,
  ): Promise<SubtitleProject> {
    const id = jobId ?? `job-${Date.now()}`;
    const phases: Array<{ phase: JobProgressEvent["phase"]; pct: number; detail: string }> = [
      { phase: "convertingAudio", pct: 20, detail: "FFmpeg 16 kHz mono WAV" },
      { phase: "transcribing", pct: 65, detail: "Whisper ASR CUDA" },
      { phase: "segmenting", pct: 95, detail: "CPS & line segmentation" },
    ];
    for (const step of phases) {
      await new Promise((r) => setTimeout(r, 150));
      jobListeners.forEach((fn) =>
        fn({
          jobId: id,
          phase: step.phase,
          percent: step.pct,
          detail: step.detail,
        }),
      );
    }
    const baseProject = createDemoProject(audioPath, options, id);
    const hasClips = Boolean(timelineClips && timelineClips.length > 0);
    const clipsDurationMs = hasClips
      ? timelineClips!.reduce(
          (max, c) => Math.max(max, c.timelineStartMs + c.durationMs),
          0,
        )
      : 0;
    const project: SubtitleProject = {
      ...baseProject,
      durationMs: clipsDurationMs > 0 ? clipsDurationMs : baseProject.durationMs,
      timelineClips: hasClips ? timelineClips! : undefined,
      topicContext: topicContext ?? baseProject.topicContext ?? null,
      options: {
        ...baseProject.options,
        ...options,
      },
      cues: baseProject.cues.map((cue) =>
        recalculateCue({ ...cue, translatedText: "" }, options.segmentRules),
      ),
    };
    mockCheckpoints = [
      project,
      ...mockCheckpoints.filter((c) => c.jobId !== id),
    ];
    return project;
  },

  async resegmentProject(
    project: SubtitleProject,
    rules: SegmentRules,
  ): Promise<SubtitleProject> {
    const normalizedRules = normalizeSegmentRules(rules);
    const updatedCues = project.cues.map((cue) =>
      recalculateCue(cue, normalizedRules),
    );
    const updated: SubtitleProject = {
      ...project,
      options: {
        ...project.options,
        segmentRules: normalizedRules,
      },
      cues: updatedCues,
      updatedAt: new Date().toISOString(),
    };
    return updated;
  },

  async translateProject(
    project: SubtitleProject,
    _suggestedAddress?: AddressForm | null,
  ): Promise<SubtitleProject> {
    jobListeners.forEach((fn) =>
      fn({
        jobId: project.jobId,
        phase: "translating",
        percent: 50,
        detail: "Translating batch 1/1",
      }),
    );
    await new Promise((r) => setTimeout(r, 180));
    const activeStyle = normalizeTranslationStyle(
      project.options.translationStyle,
    );
    const demo = createDemoProject(
      project.audioPath,
      {
        ...project.options,
        translationStyle: activeStyle,
        targetLanguage:
          project.options.targetLanguage === "none"
            ? "sr"
            : project.options.targetLanguage,
      },
      project.jobId,
    );
    return {
      ...project,
      cues: project.cues.map((c, idx) => {
        const existingVariant = c.translatedVariants?.[activeStyle]?.trim();
        const fallbackTranslated =
          demo.cues[idx]?.translatedText ||
          convertSerbianScriptText(c.sourceText, project.options.script);
        const translatedText = existingVariant || fallbackTranslated;
        return recalculateCue(
          {
            ...c,
            translatedText,
            translatedVariants: {
              ...(c.translatedVariants ?? {}),
              [activeStyle]: translatedText,
            },
          },
          project.options.segmentRules,
        );
      }),
      phase: "completed",
      completedTranslationBatches: 1,
      completedTranslationStyle: activeStyle,
      updatedAt: new Date().toISOString(),
    };
  },

  async polishProject(project: SubtitleProject): Promise<SubtitleProject> {
    jobListeners.forEach((fn) =>
      fn({
        jobId: project.jobId,
        phase: "polishing",
        percent: 60,
        detail: "LLM Serbian transcript polishing",
      }),
    );
    await new Promise((r) => setTimeout(r, 160));
    const activeStyle = normalizeTranslationStyle(
      project.options.translationStyle,
    );
    return {
      ...project,
      cues: project.cues.map((c) => {
        const polished = convertSerbianScriptText(
          c.translatedText.trim() || c.sourceText,
          project.options.script,
        );
        return recalculateCue(
          {
            ...c,
            translatedText: polished,
            translatedVariants: {
              ...(c.translatedVariants ?? {}),
              [activeStyle]: polished,
            },
          },
          project.options.segmentRules,
        );
      }),
      phase: "completed",
      completedTranslationStyle: activeStyle,
      updatedAt: new Date().toISOString(),
    };
  },

  async condenseProjectCps(project: SubtitleProject): Promise<SubtitleProject> {
    jobListeners.forEach((fn) =>
      fn({
        jobId: project.jobId,
        phase: "polishing",
        percent: 65,
        detail: "Condensing high-CPS subtitle cues",
      }),
    );
    await new Promise((r) => setTimeout(r, 140));
    const rules = project.options.segmentRules;
    const condenseTextToBudget = (text: string, maxChars: number): string => {
      const single = text.replace(/\s+/g, " ").trim();
      if (single.length <= maxChars) return single;
      const words = single.split(" ");
      let out = "";
      for (const w of words) {
        const candidate = out ? `${out} ${w}` : w;
        if (candidate.length > maxChars - 1 && out) break;
        out = candidate;
      }
      if (!out || out.length > maxChars) {
        return single.slice(0, Math.max(4, maxChars - 1)).trimEnd() + "…";
      }
      return `${out.replace(/[,;:\-]+$/, "")}.`;
    };

    const nextCues = project.cues.map((c) => {
      const needsFix =
        c.cps > rules.maxCps ||
        c.warnings.includes("high_cps") ||
        c.warnings.includes("line_too_long");
      if (!needsFix) return c;
      const durSec = Math.max(0.2, (c.endMs - c.startMs) / 1000);
      const maxChars = Math.min(
        rules.maxCharsPerLine * rules.maxLines,
        Math.max(12, Math.floor(durSec * rules.maxCps)),
      );
      const hasTranslated = c.translatedText.trim().length > 0;
      const raw = hasTranslated ? c.translatedText : c.sourceText;
      const condensed = condenseTextToBudget(raw, maxChars);
      const activeStyle = normalizeTranslationStyle(
        project.options.translationStyle,
      );
      return recalculateCue(
        hasTranslated
          ? {
              ...c,
              translatedText: condensed,
              translatedVariants: {
                ...(c.translatedVariants ?? {}),
                [activeStyle]: condensed,
              },
            }
          : { ...c, sourceText: condensed },
        rules,
      );
    });

    const nextProject: SubtitleProject = {
      ...project,
      cues: nextCues,
      phase: "completed",
      updatedAt: new Date().toISOString(),
    };
    mockCheckpoints = [
      nextProject,
      ...mockCheckpoints.filter((c) => c.jobId !== project.jobId),
    ];
    return nextProject;
  },

  async runFullPipeline(
    audioPath: string,
    options: JobOptions,
    jobId?: string | null,
    topicContext?: string | null,
    timelineClips?: TimelineAudioClip[] | null,
    _suggestedAddress?: AddressForm | null,
  ): Promise<SubtitleProject> {
    const id = jobId ?? `job-${Date.now()}`;
    const phases: Array<{ phase: JobProgressEvent["phase"]; pct: number; detail: string }> = [
      { phase: "convertingAudio", pct: 15, detail: "FFmpeg 16 kHz WAV" },
      { phase: "transcribing", pct: 50, detail: "Whisper CUDA ASR" },
      { phase: "segmenting", pct: 70, detail: "Segmenting cues" },
      { phase: "translating", pct: 90, detail: "LLM contextual translation" },
    ];
    for (const step of phases) {
      await new Promise((r) => setTimeout(r, 130));
      jobListeners.forEach((fn) =>
        fn({
          jobId: id,
          phase: step.phase,
          percent: step.pct,
          detail: step.detail,
        }),
      );
    }
    const baseProject = createDemoProject(audioPath, options, id);
    const hasClips = Boolean(timelineClips && timelineClips.length > 0);
    const clipsDurationMs = hasClips
      ? timelineClips!.reduce(
          (max, c) => Math.max(max, c.timelineStartMs + c.durationMs),
          0,
        )
      : 0;
    const project: SubtitleProject = {
      ...baseProject,
      durationMs: clipsDurationMs > 0 ? clipsDurationMs : baseProject.durationMs,
      timelineClips: hasClips ? timelineClips! : undefined,
      topicContext: topicContext ?? baseProject.topicContext ?? null,
    };
    mockCheckpoints = [
      project,
      ...mockCheckpoints.filter((c) => c.jobId !== id),
    ];
    return project;
  },

  async runLocalLlmBatch(
    projects: SubtitleProject[],
  ): Promise<SubtitleProject[]> {
    const results: SubtitleProject[] = [];
    for (let i = 0; i < projects.length; i++) {
      const p = projects[i];
      const rawSrc =
        p.detectedLanguage && p.detectedLanguage !== "auto"
          ? p.detectedLanguage
          : p.options.sourceLanguage;
      const srcLang = rawSrc.trim().toLowerCase();
      const dstLang = p.options.targetLanguage.trim().toLowerCase();
      const isSameSerbian =
        (srcLang === "sr" || srcLang === "hr" || srcLang === "bs") &&
        dstLang === "sr";
      const needsTranslate =
        Boolean(dstLang) &&
        dstLang !== "none" &&
        srcLang !== dstLang &&
        !isSameSerbian;
      const needsPolish =
        !needsTranslate &&
        p.options.polishSerbian &&
        (srcLang === "sr" ||
          srcLang === "hr" ||
          srcLang === "bs" ||
          dstLang === "sr");

      let updated: SubtitleProject;
      if (needsTranslate) {
        jobListeners.forEach((fn) =>
          fn({
            jobId: p.jobId,
            phase: "translating",
            percent: 15,
            detail: `Local LLM batch (${i + 1}/${projects.length})`,
          }),
        );
        updated = await this.translateProject(p);
      } else if (needsPolish || p.phase === "polishing") {
        jobListeners.forEach((fn) =>
          fn({
            jobId: p.jobId,
            phase: "polishing",
            percent: 15,
            detail: `Local LLM batch polish (${i + 1}/${projects.length})`,
          }),
        );
        updated = await this.polishProject(p);
      } else if (p.phase === "translating") {
        jobListeners.forEach((fn) =>
          fn({
            jobId: p.jobId,
            phase: "translating",
            percent: 15,
            detail: `Local LLM batch (${i + 1}/${projects.length})`,
          }),
        );
        updated = await this.translateProject(p);
      } else {
        updated = {
          ...p,
          phase: "completed",
          updatedAt: new Date().toISOString(),
        };
      }

      jobListeners.forEach((fn) =>
        fn({
          jobId: updated.jobId,
          phase: "completed",
          percent: 100,
          detail: "Batch LLM stage completed",
        }),
      );
      mockCheckpoints = [
        updated,
        ...mockCheckpoints.filter((c) => c.jobId !== updated.jobId),
      ];
      results.push(updated);
    }
    return results;
  },

  async cancelJob(_jobId: string): Promise<void> {
    return;
  },

  async importSubtitleFile(
    subtitlePath: string,
    options: JobOptions,
  ): Promise<SubtitleProject> {
    const fileName =
      subtitlePath.split(/[\\/]/).pop() || "Imported_Subtitles.srt";
    const demo = createDemoProject(subtitlePath, options, `import-${Date.now()}`);
    const parsedCues = parseSubtitleFileText(
      `1\n00:00:00,500 --> 00:00:03,800\n${demo.cues[0]?.sourceText ?? "Imported subtitle segment."}\n\n2\n00:00:04,200 --> 00:00:08,100\n${demo.cues[1]?.sourceText ?? "Ready for translation or Serbian script conversion."}\n`,
      options.segmentRules,
    ).map((c) =>
      options.sourceLanguage === "sr"
        ? recalculateCue(
            {
              ...c,
              sourceText: convertSerbianScriptText(
                c.sourceText,
                options.script,
              ),
            },
            options.segmentRules,
          )
        : c,
    );
    const durationMs = parsedCues.reduce((max, c) => Math.max(max, c.endMs), 0);
    const project: SubtitleProject = {
      ...demo,
      audioPath: subtitlePath,
      audioFileName: fileName,
      durationMs,
      cues: parsedCues,
      phase: "completed",
      updatedAt: new Date().toISOString(),
    };
    mockCheckpoints = [
      project,
      ...mockCheckpoints.filter((c) => c.jobId !== project.jobId),
    ];
    return project;
  },

  async convertCuesScript(
    cues: SubtitleCue[],
    targetScript: SerbianScript,
  ): Promise<SubtitleCue[]> {
    return cues.map((cue) => ({
      ...cue,
      sourceText: convertSerbianScriptText(cue.sourceText, targetScript),
      translatedText: convertSerbianScriptText(
        cue.translatedText,
        targetScript,
      ),
      translatedVariants: convertTranslatedVariantsScript(
        cue.translatedVariants,
        targetScript,
      ),
    }));
  },

  async exportSubtitles(
    project: SubtitleProject,
    options: ExportOptions,
    _skipTrainingDonation?: boolean,
  ): Promise<ExportResult> {
    const baseDir = options.saveBesideAudio
      ? project.audioPath.replace(/[\\/][^\\/]+$/, "") || "C:/Exports"
      : options.outputDir || "C:/Exports";
    const targetLang = project.options.targetLanguage || "sr";
    if (
      options.multiClipMode === "splitPerClip" &&
      project.timelineClips &&
      project.timelineClips.length > 1
    ) {
      const writtenFiles: string[] = [];
      for (const clip of project.timelineClips) {
        const clipDir = options.saveBesideAudio
          ? clip.audioPath.replace(/[\\/][^\\/]+$/, "") || baseDir
          : options.outputDir || "C:/Exports";
        const clipStem = clip.audioFileName.replace(/\.[^.]+$/, "");
        for (const fmt of options.formats) {
          writtenFiles.push(`${clipDir}/${clipStem}.${targetLang}.${fmt}`);
        }
        if (options.includeSourceSrt && options.formats.includes("srt")) {
          writtenFiles.push(`${clipDir}/${clipStem}.source.srt`);
        }
      }
      return { writtenFiles };
    }
    const stem = project.audioFileName.replace(/\.[^.]+$/, "");
    const writtenFiles = options.formats.map(
      (fmt) => `${baseDir}/${stem}.${targetLang}.${fmt}`,
    );
    if (options.includeSourceSrt && options.formats.includes("srt")) {
      writtenFiles.push(`${baseDir}/${stem}.source.srt`);
    }
    return { writtenFiles };
  },

  async prepareAudioWaveform(
    audioPath: string,
    targetBuckets = 2000,
  ): Promise<WaveformPreviewData> {
    const durationMs = 24000;
    const count = Math.max(64, Math.min(4096, Math.round(targetBuckets || 2000)));
    const speechSpans: Array<[number, number]> = [
      [400, 3900],
      [4200, 8100],
      [8400, 10500],
      [10900, 14900],
      [15300, 19400],
      [19800, 23500],
    ];
    const peaks: number[] = new Array(count);
    for (let i = 0; i < count; i += 1) {
      const tMs = (i / count) * durationMs;
      const span = speechSpans.find(([s, e]) => tMs >= s && tMs <= e);
      if (span) {
        const [s, e] = span;
        const pos = (tMs - s) / Math.max(1, e - s);
        const env = Math.sin(Math.min(1, Math.min(pos * 7, (1 - pos) * 7)) * (Math.PI / 2));
        const mod =
          0.5 +
          0.26 * Math.sin(tMs * 0.017) +
          0.16 * Math.cos(tMs * 0.043) +
          0.08 * Math.sin(tMs * 0.097);
        peaks[i] = Number(
          Math.max(0.08, Math.min(0.96, mod * (0.45 + 0.55 * env))).toFixed(4),
        );
      } else {
        peaks[i] = 0.025;
      }
    }
    return {
      canonicalPath: audioPath,
      durationMs,
      peaks,
    };
  },

  async readAudioPlaybackBytes(_audioPath: string): Promise<ArrayBuffer> {
    const sampleRate = 16000;
    const numSamples = 16000; // 1s minimal valid silent RIFF/WAVE
    const dataSize = numSamples * 2;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);
    const writeAscii = (offset: number, text: string) => {
      for (let i = 0; i < text.length; i += 1) {
        view.setUint8(offset + i, text.charCodeAt(i));
      }
    };
    writeAscii(0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    writeAscii(8, "WAVE");
    writeAscii(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeAscii(36, "data");
    view.setUint32(40, dataSize, true);
    return buffer;
  },

  async prepareAudioPlaybackUrl(audioPath: string) {
    const wavBuf = await this.readAudioPlaybackBytes(audioPath);
    const blob = new Blob([wavBuf], { type: "audio/wav" });
    return {
      streamUrl: URL.createObjectURL(blob),
      mimeType: "audio/wav",
      byteLength: wavBuf.byteLength,
      canUseWebAudio: true,
    };
  },

  async probeMediaFile(
    jobId: string,
    audioPath: string,
  ): Promise<MediaProbeResult> {
    const token = { jobId, cancelled: false };
    activeProbeControl = token;

    const emit = (result: MediaProbeResult) => {
      probeListeners.forEach((fn) => fn(result));
    };

    const base: MediaProbeResult = {
      jobId,
      audioPath,
      stage: "acoustic",
      durationMs: 24000,
      speechRatio: 0.78,
      estimatedSpeakers: 2,
      detectedLanguage: null,
      topic: null,
      suggestedStyle: null,
      error: null,
    };

    await new Promise((r) => setTimeout(r, 90));
    if (token.cancelled) {
      const cancelled: MediaProbeResult = { ...base, stage: "cancelled" };
      emit(cancelled);
      return cancelled;
    }
    emit(base);

    await new Promise((r) => setTimeout(r, 110));
    if (token.cancelled) {
      const cancelled: MediaProbeResult = { ...base, stage: "cancelled" };
      emit(cancelled);
      return cancelled;
    }
    const asrStage: MediaProbeResult = {
      ...base,
      stage: "asr",
      detectedLanguage: "en",
    };
    emit(asrStage);

    await new Promise((r) => setTimeout(r, 110));
    if (token.cancelled) {
      const cancelled: MediaProbeResult = { ...asrStage, stage: "cancelled" };
      emit(cancelled);
      return cancelled;
    }
    const completed: MediaProbeResult = {
      ...asrStage,
      stage: "completed",
      topic: "AI & subtitle production studio",
      suggestedStyle: "natural",
    };
    emit(completed);
    if (activeProbeControl === token) {
      activeProbeControl = null;
    }
    return completed;
  },

  async cancelMediaProbe(jobId?: string | null): Promise<boolean> {
    if (!activeProbeControl) {
      return false;
    }
    if (jobId && activeProbeControl.jobId !== jobId) {
      return false;
    }
    activeProbeControl.cancelled = true;
    activeProbeControl = null;
    return true;
  },

  async collectDiagnosticsPreview(): Promise<DiagnosticsPreview> {
    const installedComponents = Array.from(mockInstalledIds);
    return {
      appVersion: APP_VERSION,
      platform: "windows-x64",
      osInfo: "Windows 11 x86_64 (Browser Preview Mode)",
      gpuSummary: "NVIDIA GeForce RTX 3060 (8192 MB VRAM, Driver 560.94, CUDA supported)",
      installedComponents,
      logExcerpt:
        `[INFO] EasySRT Studio v${APP_VERSION} initialized\n[INFO] Browser preview fallback active — diagnostics sanitized (<user> masked, no API keys or subtitle text).`,
      telemetryEndpoint: null,
    };
  },

  async submitBugReport(request: BugReportRequest): Promise<ReportSubmitResult> {
    await new Promise((r) => setTimeout(r, 180));
    const safeSlug =
      request.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 32) || "report";
    return {
      sent: false,
      deduplicated: false,
      issueNumber: null,
      issueUrl: null,
      savedLocalPath: `C:/Users/<user>/AppData/Local/com.easysrt.studio/reports/bug-${safeSlug}.json`,
      error: "Browser preview mode — report saved locally instead of sending online.",
    };
  },

  async submitCrashReport(
    _request: CrashReportRequest,
  ): Promise<ReportSubmitResult> {
    return {
      sent: false,
      deduplicated: false,
      issueNumber: null,
      issueUrl: null,
      savedLocalPath:
        "C:/Users/<user>/AppData/Local/com.easysrt.studio/reports/crash-preview.json",
      error: "Browser preview mode — crash report stored locally.",
    };
  },

  async flushPendingCrashReports(): Promise<number> {
    return 0;
  },

  async saveDiagnosticsLocal(): Promise<string> {
    await new Promise((r) => setTimeout(r, 120));
    return `C:/Users/<user>/AppData/Local/com.easysrt.studio/reports/diagnostics-${APP_VERSION}.txt`;
  },

  async checkAppUpdate(force: boolean): Promise<UpdateCheckResult> {
    const nowSec = Math.floor(Date.now() / 1000);
    const lastSec = mockConfig.lastUpdateCheckEpochSec ?? 0;
    if (!force && mockConfig.autoCheckUpdates === false) {
      return {
        checked: false,
        skippedReason: "auto_check_disabled",
        updateAvailable: false,
        currentVersion: APP_VERSION,
        latestVersion: null,
        releaseNotes: null,
        releaseDate: null,
        lastUpdateCheckEpochSec: lastSec,
      };
    }
    if (!force && nowSec - lastSec < 86_400) {
      return {
        checked: false,
        skippedReason: "cooldown_24h",
        updateAvailable: false,
        currentVersion: APP_VERSION,
        latestVersion: null,
        releaseNotes: null,
        releaseDate: null,
        lastUpdateCheckEpochSec: lastSec,
      };
    }
    mockConfig = { ...mockConfig, lastUpdateCheckEpochSec: nowSec };
    return {
      checked: true,
      skippedReason: null,
      updateAvailable: false,
      currentVersion: APP_VERSION,
      latestVersion: APP_VERSION,
      releaseNotes: null,
      releaseDate: null,
      lastUpdateCheckEpochSec: nowSec,
    };
  },

  async installAppUpdate(): Promise<boolean> {
    return false;
  },

  async getTelemetrySamplePayloads(): Promise<TelemetrySamplePayloads> {
    return {
      telemetryDisabledByEnv: false,
      crashReport: {
        appVersion: APP_VERSION,
        platform: "windows-x64",
        crashKind: "panic",
        message: "Sample panic at pipeline/mod.rs:123 (<user> masked)",
        stackTrace: "0: pipeline::run_stage (path redacted)",
        source: "rust-panic-hook",
      },
      jobAndEditMetrics: {
        appVersion: APP_VERSION,
        os: "windows",
        gpuTier: "vram8Gb",
        whisperBackend: "cuda",
        whisperModelId: "whisper-large-v3-turbo-q5_0",
        llmProvider: "localLlama",
        llmModelId: "llm-gemma4-e4b-qat",
        audioDurationMs: 180000,
        whisperElapsedMs: 9200,
        llmElapsedMs: 14500,
        asrRtf: 0.051,
        llmRtf: 0.081,
        oomCpuFallback: false,
        batchSubdivisionRetries: 0,
        cueCount: 48,
        sourceLang: "en",
        targetLang: "sr",
        translationStyle: "natural",
        addressForm: "auto",
        preset: "standard",
        unchangedCuesCount: 41,
        textEditedCuesCount: 7,
        editRatePct: 14.6,
        encliticReorderedCount: 1,
        ngramDiffs: [
          {
            langPair: "en-sr",
            oldSpan: "tijekom",
            newSpan: "tokom",
            cohortProof: "a1b2c3d4e5f60718293a4b5c",
          },
        ],
      },
      trainingPair: {
        sourceLang: "en",
        targetLang: "sr",
        style: "natural",
        addressForm: "auto",
        sourceText: "We spoke with [NAME] at [NUM] yesterday.",
        initialAiText: "Razgovarali smo sa [NAME] u [NUM] juče.",
        finalHumanText: "Juče smo u [NUM] razgovarali sa [NAME].",
      },
    };
  },

  async getProjectModifiedCueCount(jobId: string): Promise<number> {
    const found = mockCheckpoints.find((c) => c.jobId === jobId);
    if (!found) return 0;
    return found.cues.filter(
      (c) => c.translatedText.trim().length > 0 && c.translatedText !== c.sourceText,
    ).length > 0
      ? 2
      : 0;
  },

  async listProviderDescriptors(): Promise<ProviderDescriptorDto[]> {
    return FALLBACK_PROVIDER_DESCRIPTORS.map((desc) => ({
      ...desc,
      curatedModels: desc.curatedModels.map((m) => ({
        ...m,
        pricing: m.pricing ? { ...m.pricing } : null,
      })),
    }));
  },

  async fetchProviderModels(
    provider: TranslationProviderKind,
  ): Promise<ProviderModelOption[]> {
    const desc = FALLBACK_PROVIDER_DESCRIPTORS.find((d) => d.id === provider);
    if (!desc) return [];
    return desc.curatedModels.map((m) => ({
      ...m,
      pricing: m.pricing ? { ...m.pricing } : null,
    }));
  },

  async testProviderConnection(
    provider: TranslationProviderKind,
    _modelOverride?: string | null,
  ): Promise<ProviderConnectionTestResult> {
    const desc = FALLBACK_PROVIDER_DESCRIPTORS.find((d) => d.id === provider);
    if (!desc) {
      return {
        ok: false,
        latencyMs: 0,
        modelCount: null,
        error: `Unknown provider: ${provider}`,
      };
    }
    if (desc.requiresApiKey && !mockApiKeyStatus.providerKeys?.[provider]) {
      return {
        ok: false,
        latencyMs: 32,
        modelCount: null,
        error: `${desc.displayName} API key is not configured.`,
      };
    }
    return {
      ok: true,
      latencyMs: 118,
      modelCount: desc.curatedModels.length || null,
      error: null,
    };
  },

  async getUsageLedgerSummary(): Promise<UsageLedgerSummary> {
    return {
      ...mockUsageLedger,
      today: { ...mockUsageLedger.today },
      month: { ...mockUsageLedger.month },
      allTime: { ...mockUsageLedger.allTime },
      byProviderModel: mockUsageLedger.byProviderModel.map((r) => ({ ...r })),
    };
  },

  async resetUsageLedger(): Promise<void> {
    mockUsageLedger = createEmptyUsageLedger();
  },

  async getGlobalGlossaryStatus(): Promise<GlobalGlossarySyncStatus> {
    return {
      ...mockGlobalGlossaryStatus,
      enabled: mockConfig.autoSyncGlobalGlossaries !== false,
      packs: mockGlobalGlossaryStatus.packs.map((p) => ({ ...p })),
    };
  },

  async syncGlobalGlossaries(force: boolean): Promise<GlobalGlossarySyncStatus> {
    const enabled = mockConfig.autoSyncGlobalGlossaries !== false;
    if (force || enabled) {
      mockGlobalGlossaryStatus = {
        ...mockGlobalGlossaryStatus,
        enabled,
        cachedPackCount: FALLBACK_SEED_GLOSSARY_PACKS.length,
        lastSyncedAt: new Date().toISOString(),
        packs: FALLBACK_SEED_GLOSSARY_PACKS.map((p) => ({ ...p })),
      };
    } else {
      mockGlobalGlossaryStatus = {
        ...mockGlobalGlossaryStatus,
        enabled,
      };
    }
    return {
      ...mockGlobalGlossaryStatus,
      packs: mockGlobalGlossaryStatus.packs.map((p) => ({ ...p })),
    };
  },

  async onDownloadProgress(
    handler: (event: DownloadProgressEvent) => void,
  ): Promise<UnlistenFn> {
    downloadListeners.add(handler);
    return () => {
      downloadListeners.delete(handler);
    };
  },

  async onJobProgress(
    handler: (event: JobProgressEvent) => void,
  ): Promise<UnlistenFn> {
    jobListeners.add(handler);
    return () => {
      jobListeners.delete(handler);
    };
  },

  async onProbeProgress(
    handler: (event: MediaProbeResult) => void,
  ): Promise<UnlistenFn> {
    probeListeners.add(handler);
    return () => {
      probeListeners.delete(handler);
    };
  },
};
