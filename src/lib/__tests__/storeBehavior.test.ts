// @ts-ignore Node built-in strict assert without @types/node
import assert from "node:assert/strict";
// @ts-ignore Node built-in fs without @types/node
import { readFileSync } from "node:fs";
// @ts-ignore Node built-in test runner without @types/node
import { describe, it } from "node:test";
import {
  CHECKPOINT_AUTOSAVE_DEBOUNCE_MS,
  CLOUD_PROVIDER_KINDS,
  DEFAULT_SEGMENT_RULES,
  createAppStore,
  getTranslationStyleCacheStatus,
  hasAnyConfiguredCloudKey,
  hasConfiguredProviderKey,
  isCloudTranslationProvider,
  isSameLanguagePolish,
  sanitizeGlossaryTermInput,
  type AppStoreDeps,
} from "../../stores/appStore.ts";
import { browserFallback } from "../browserFallback.ts";
import {
  MIN_INTER_CUE_GAP_MS,
  convertSerbianScriptText,
  getPresetSegmentRules,
} from "../subtitleUtils.ts";
import type {
  AppConfig,
  GlobalGlossarySyncStatus,
  MediaProbeResult,
  ProviderDescriptorDto,
  SetupStatus,
  SubtitleProject,
  UsageLedgerSummary,
} from "../../types/models.ts";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeBaseConfig(overrides?: Partial<AppConfig>): AppConfig {
  return {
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
      batchSize: 20,
      contextWindow: 4096,
    },
    defaultSegmentRules: getPresetSegmentRules("standard"),
    defaultScript: "latin",
    export: {
      outputDir: null,
      saveBesideAudio: true,
      includeSourceSrt: true,
      formats: ["srt"],
      utf8Bom: true,
    },
    hasCompletedSetup: true,
    privacyConsentVersion: 1,
    autoSendCrashReports: true,
    shareAnonymousUsageMetrics: false,
    shareAnonymizedTranslationEdits: false,
    autoCheckUpdates: true,
    lastUpdateCheckEpochSec: 0,
    editorSourceFontSize: 19,
    editorTranslatedFontSize: 22,
    autoProbeOnImport: true,
    autoCheckpoints: true,
    allowLocalEncryptedVault: false,
    ...overrides,
  };
}

function makeSetupStatus(): SetupStatus {
  return {
    platform: "linux-x64",
    gpu: {
      hasNvidia: true,
      gpuName: "NVIDIA GeForce RTX 4070",
      vramMb: 12288,
      recommendedTier: "vram12GbPlus",
    },
    storage: {
      mode: "installed",
      rootDir: "/tmp/easysrt",
      binDir: "/tmp/easysrt/bin",
      modelsDir: "/tmp/easysrt/models",
      dataDir: "/tmp/easysrt/data",
      configPath: "/tmp/easysrt/config.json",
    },
    components: [],
    coreRuntimeReady: true,
    hasLlmModel: true,
    readyForOffline: true,
    missingRequired: [],
  };
}

function makeSampleProject(
  overrides?: Partial<SubtitleProject>,
): SubtitleProject {
  const rules = getPresetSegmentRules("standard");
  return {
    jobId: "job-test-01",
    audioPath: "/media/sample.mp3",
    audioFileName: "sample.mp3",
    durationMs: 12000,
    detectedLanguage: "en",
    options: {
      sourceLanguage: "en",
      targetLanguage: "sr",
      script: "latin",
      segmentRules: rules,
      glossary: {},
      polishSerbian: true,
      correctSourceAsr: false,
      translationStyle: "natural",
      removeFillers: true,
      providerOverride: "localLlama",
    },
    words: [],
    cues: [
      {
        id: 1,
        startMs: 500,
        endMs: 2500,
        sourceText: "Hey friend, how are you doing today?",
        translatedText: "Hej brate, kako si danas?",
        translatedVariants: {
          natural: "Hej brate, kako si danas?",
          formal: "Poštovani, kako se osećate danas u studiju?",
        },
        cps: 12.5,
        warnings: [],
      },
      {
        id: 2,
        startMs: 3000,
        endMs: 6000,
        sourceText: "Let us review the studio workflow.",
        translatedText: "Hajde da prođemo kroz rad u studiju.",
        translatedVariants: {
          natural: "Hajde da prođemo kroz rad u studiju.",
          formal: "Pogledajmo zajedno postupak rada u studiju.",
        },
        cps: 12.0,
        warnings: [],
      },
    ],
    phase: "completed",
    completedTranslationBatches: 1,
    completedTranslationStyle: "natural",
    topicContext: null,
    errorMessage: null,
    updatedAt: "2026-11-25T09:00:00Z",
    ...overrides,
  };
}

function makeNoopDeps(overrides?: Partial<AppStoreDeps>): Partial<AppStoreDeps> {
  const baseConfig = makeBaseConfig();
  return {
    getSetupStatus: async () => makeSetupStatus(),
    getCatalog: async () => ({
      schemaVersion: 1,
      updatedAt: "2026-11-25T00:00:00Z",
      items: [],
    }),
    getConfig: async () => baseConfig,
    saveConfig: async (cfg) => cfg,
    getApiKeyStatus: async () => ({
      hasDeepSeekKey: false,
      hasCustomApiKey: false,
      storageBackend: "keyring",
    }),
    listCheckpoints: async () => [],
    loadCheckpoint: async () => makeSampleProject(),
    saveProjectCheckpoint: async () => {},
    tryLoadCompanionSubtitles: async () => null,
    flushPendingCrashReports: async () => 0,
    checkAppUpdate: async () => ({
      checked: false,
      skippedReason: "cooldown_24h",
      updateAvailable: false,
      currentVersion: "0.4.0",
      latestVersion: null,
      releaseNotes: null,
      releaseDate: null,
      lastUpdateCheckEpochSec: 0,
    }),
    probeMediaFile: async (jobId, audioPath) => ({
      jobId,
      audioPath,
      stage: "completed",
      durationMs: 12000,
      speechRatio: 0.8,
      estimatedSpeakers: 1,
      detectedLanguage: "en",
      topic: "Tech interview",
      suggestedStyle: "natural",
      error: null,
    }),
    cancelMediaProbe: async () => false,
    onDownloadProgress: async () => () => {},
    onJobProgress: async () => () => {},
    onProbeProgress: async () => () => {},
    getAppVersion: async () => "0.4.0",
    ...overrides,
  };
}

describe("appStore v0.4.0 behaviors", () => {
  it("debounces saveProjectCheckpoint by 600 ms after updateCue and flushes on job switch / export (BUG-H1)", async () => {
    assert.equal(CHECKPOINT_AUTOSAVE_DEBOUNCE_MS, 600);
    const saved: SubtitleProject[] = [];
    const store = createAppStore(
      makeNoopDeps({
        saveProjectCheckpoint: async (project) => {
          saved.push(project);
        },
        exportSubtitles: async () => ({ writtenFiles: ["/media/sample.sr.srt"] }),
      }),
    );

    const project = makeSampleProject();
    store.setState({
      activeJobId: project.jobId,
      activeProject: project,
      batchQueue: [
        {
          jobId: project.jobId,
          audioPath: project.audioPath,
          audioFileName: project.audioFileName,
          phase: "completed",
          percent: 100,
          detail: "completed",
          project,
          errorMessage: null,
        },
      ],
    });

    // Rapid edits coalesce into a single debounced checkpoint save after 600 ms
    store.getState().updateCue(1, { translatedText: "Prva izmena" });
    await delay(150);
    store.getState().updateCue(1, { translatedText: "Druga izmena" });
    await delay(200);
    assert.equal(
      saved.length,
      0,
      "Checkpoint must not save before 600 ms debounce elapses",
    );

    await delay(500);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].cues[0].translatedText, "Druga izmena");
    assert.equal(saved[0].cues[0].translatedVariants?.natural, "Druga izmena");

    // Immediate flush on export (without waiting 600 ms)
    store.getState().updateCue(1, { translatedText: "Pre izvoza" });
    assert.equal(saved.length, 1);
    await store.getState().runExportSubtitles(store.getState().config.export);
    assert.equal(saved.length, 2);
    assert.equal(saved[1].cues[0].translatedText, "Pre izvoza");

    // Disabled autoCheckpoints suppresses disk saves
    await store.getState().updateConfig({ autoCheckpoints: false });
    store.getState().updateCue(1, { translatedText: "Bez autosave" });
    await delay(700);
    assert.equal(saved.length, 2);
  });

  it("preserves backend-written activeWhisperModelId and activeLlmModelId after runInstallRecommendedBundle (BUG-H2)", async () => {
    let diskConfig = makeBaseConfig({
      activeWhisperModelId: null,
      activeLlmModelId: null,
      hasCompletedSetup: false,
    });
    let saveConfigCalls = 0;

    const store = createAppStore(
      makeNoopDeps({
        getConfig: async () => diskConfig,
        saveConfig: async (cfg) => {
          saveConfigCalls += 1;
          diskConfig = cfg;
          return cfg;
        },
        installRecommendedBundle: async () => {
          // Simulate Rust backend atomically setting active models + has_completed_setup = true on disk
          diskConfig = {
            ...diskConfig,
            activeWhisperModelId: "whisper-large-v3-turbo-q5_0",
            activeLlmModelId: "llm-gemma4-12b-qat",
            hasCompletedSetup: true,
          };
          return makeSetupStatus();
        },
      }),
    );

    // Pre-populate stale in-memory config with null active models
    store.setState({
      config: makeBaseConfig({
        activeWhisperModelId: null,
        activeLlmModelId: null,
        hasCompletedSetup: false,
      }),
    });

    await store.getState().runInstallRecommendedBundle();

    assert.equal(
      saveConfigCalls,
      0,
      "Must NOT overwrite freshly written disk config with stale in-memory config",
    );
    assert.equal(
      store.getState().config.activeWhisperModelId,
      "whisper-large-v3-turbo-q5_0",
    );
    assert.equal(
      store.getState().config.activeLlmModelId,
      "llm-gemma4-12b-qat",
    );
    assert.equal(store.getState().config.hasCompletedSetup, true);
  });

  it("halts a 3-item batch queue cleanly on stopProcessingQueue() preserving cancelled item and queued remainder (BUG-M1)", async () => {
    const startedJobs: string[] = [];
    const cancelledJobs: string[] = [];
    let localLlmBatchCalled = false;
    const rejectFirstJobRef: { current: ((err: Error) => void) | null } = {
      current: null,
    };
    let firstJobStartedResolve: (() => void) | null = null;
    const firstJobStarted = new Promise<void>((resolve) => {
      firstJobStartedResolve = resolve;
    });

    const store = createAppStore(
      makeNoopDeps({
        getConfig: async () => makeBaseConfig({ autoProbeOnImport: false }),
        transcribeAudio: async (_audioPath, _options, jobId) => {
          startedJobs.push(jobId ?? "unknown");
          if (startedJobs.length === 1) {
            firstJobStartedResolve?.();
            return new Promise<SubtitleProject>((_resolve, reject) => {
              rejectFirstJobRef.current = reject;
            });
          }
          return makeSampleProject({ jobId: jobId ?? "unexpected" });
        },
        runLocalLlmBatch: async (projects) => {
          localLlmBatchCalled = true;
          return projects;
        },
        cancelJob: async (jobId) => {
          cancelledJobs.push(jobId);
        },
        loadCheckpoint: async () => {
          throw new Error("no checkpoint");
        },
      }),
    );

    store.setState({
      config: makeBaseConfig({ autoProbeOnImport: false }),
    });

    store
      .getState()
      .enqueueAudioFiles(["/media/1.mp3", "/media/2.mp3", "/media/3.mp3"]);
    const [item1, item2, item3] = store.getState().batchQueue;
    assert.equal(store.getState().batchQueue.length, 3);

    const batchPromise = store.getState().startBatchPipeline("full");
    await firstJobStarted;

    // Click Stop during item 1
    await store.getState().stopProcessingQueue();
    rejectFirstJobRef.current?.(new Error("Job cancelled by user"));
    await batchPromise;

    assert.deepEqual(startedJobs, [item1.jobId]);
    assert.deepEqual(cancelledJobs, [item1.jobId]);
    assert.equal(localLlmBatchCalled, false);

    const queue = store.getState().batchQueue;
    assert.equal(queue.find((q) => q.jobId === item1.jobId)?.phase, "cancelled");
    assert.equal(
      queue.find((q) => q.jobId === item1.jobId)?.errorMessage,
      null,
    );
    assert.equal(queue.find((q) => q.jobId === item2.jobId)?.phase, "queued");
    assert.equal(queue.find((q) => q.jobId === item3.jobId)?.phase, "queued");
    assert.equal(store.getState().isRunningBatch, false);
    assert.equal(store.getState().queueCancelRequested, false);
  });

  it("swaps dual-style variants in 0 ms with CPS recalculation, independent edits per style, and full script conversion (WS3)", async () => {
    const store = createAppStore(
      makeNoopDeps({
        convertCuesScript: async (cues, targetScript) =>
          cues.map((cue) => ({
            ...cue,
            sourceText: convertSerbianScriptText(cue.sourceText, targetScript),
            translatedText: convertSerbianScriptText(
              cue.translatedText,
              targetScript,
            ),
            translatedVariants: cue.translatedVariants
              ? Object.fromEntries(
                  Object.entries(cue.translatedVariants).map(([k, v]) => [
                    k,
                    v ? convertSerbianScriptText(v, targetScript) : v,
                  ]),
                )
              : undefined,
          })),
      }),
    );

    const project = makeSampleProject();
    store.setState({
      activeJobId: project.jobId,
      activeProject: project,
    });

    // Switch to formal in 0 ms -> translatedText swaps & CPS recalculates (44 chars / 2s = 22.0 CPS -> critical_cps)
    store.getState().switchTranslationStyle("formal");
    let active = store.getState().activeProject!;
    assert.equal(active.options.translationStyle, "formal");
    assert.equal(
      active.cues[0].translatedText,
      "Poštovani, kako se osećate danas u studiju?",
    );
    assert.equal(active.cues[0].cps, 21.5);
    assert.ok(active.cues[0].warnings.includes("critical_cps"));

    // Edit formal cue manually -> must NOT overwrite natural slot
    store.getState().updateCue(1, { translatedText: "Poštovani, dobar dan." });
    active = store.getState().activeProject!;
    assert.equal(
      active.cues[0].translatedVariants?.formal,
      "Poštovani, dobar dan.",
    );
    assert.equal(
      active.cues[0].translatedVariants?.natural,
      "Hej brate, kako si danas?",
    );

    // Switch back to natural -> original natural text preserved and CPS drops cleanly
    store.getState().switchTranslationStyle("natural");
    active = store.getState().activeProject!;
    assert.equal(active.cues[0].translatedText, "Hej brate, kako si danas?");
    assert.equal(active.cues[0].cps, 12.5);
    assert.deepEqual(active.cues[0].warnings, []);

    // Script conversion converts BOTH natural and formal variants
    await store.getState().convertActiveProjectScript("cyrillic");
    active = store.getState().activeProject!;
    assert.equal(active.cues[0].translatedText, "Хеј брате, како си данас?");
    assert.equal(
      active.cues[0].translatedVariants?.natural,
      "Хеј брате, како си данас?",
    );
    assert.equal(
      active.cues[0].translatedVariants?.formal,
      "Поштовани, добар дан.",
    );

    // Non-destructive switch to uncached style on a legacy single-style project
    const legacyProject = makeSampleProject({
      jobId: "legacy-01",
      cues: [
        {
          id: 1,
          startMs: 500,
          endMs: 3000,
          sourceText: "Hello",
          translatedText: "Zdravo",
          cps: 2.4,
          warnings: [],
        },
      ],
    });
    store.setState({
      activeJobId: legacyProject.jobId,
      activeProject: legacyProject,
    });
    store.getState().switchTranslationStyle("formal");
    const afterUncached = store.getState().activeProject!;
    assert.equal(afterUncached.options.translationStyle, "formal");
    assert.equal(
      afterUncached.cues[0].translatedText,
      "Zdravo",
      "Uncached style switch must preserve visible text non-destructively",
    );
    assert.equal(afterUncached.cues[0].translatedVariants?.natural, "Zdravo");
    assert.deepEqual(getTranslationStyleCacheStatus(afterUncached), {
      natural: true,
      formal: false,
    });
  });

  it("runs sequential background intake probes and preempts them via cancelMediaProbe(null) before Run (WS5)", async () => {
    const callOrder: string[] = [];
    const emitProbeProgressRef: {
      current: ((evt: MediaProbeResult) => void) | null;
    } = { current: null };
    const resolveProbe1Ref: {
      current: ((res: MediaProbeResult) => void) | null;
    } = { current: null };
    let probe1StartedResolve: (() => void) | null = null;
    const probe1Started = new Promise<void>((resolve) => {
      probe1StartedResolve = resolve;
    });

    const store = createAppStore(
      makeNoopDeps({
        onProbeProgress: async (handler) => {
          emitProbeProgressRef.current = handler;
          return () => {
            emitProbeProgressRef.current = null;
          };
        },
        probeMediaFile: async (jobId, audioPath) => {
          callOrder.push(`probe:${jobId}`);
          if (callOrder.length === 1) {
            probe1StartedResolve?.();
            return new Promise<MediaProbeResult>((resolve) => {
              resolveProbe1Ref.current = resolve;
            });
          }
          return {
            jobId,
            audioPath,
            stage: "completed",
            durationMs: 10000,
            speechRatio: 0.7,
            estimatedSpeakers: 1,
            detectedLanguage: "en",
            topic: "Second file topic",
            suggestedStyle: "natural",
            error: null,
          };
        },
        cancelMediaProbe: async (jobId) => {
          callOrder.push(`cancelProbe:${jobId ?? "all"}`);
          resolveProbe1Ref.current?.({
            jobId: store.getState().batchQueue[0]?.jobId ?? "",
            audioPath: "/media/a.mp3",
            stage: "cancelled",
            durationMs: 14220,
            speechRatio: 0.8,
            estimatedSpeakers: 2,
            detectedLanguage: "en",
            topic: "AI podcast",
            suggestedStyle: "natural",
            error: null,
          });
          return true;
        },
        transcribeAudio: async (audioPath, options, jobId) => {
          callOrder.push(`transcribe:${jobId}`);
          return makeSampleProject({
            jobId: jobId ?? "job-x",
            audioPath,
            options,
          });
        },
        runLocalLlmBatch: async (projects) => {
          callOrder.push(`llmBatch:${projects.map((p) => p.topicContext).join(",")}`);
          return projects;
        },
      }),
    );

    await store.getState().initApp();
    store.getState().enqueueAudioFiles(["/media/a.mp3", "/media/b.mp3"]);
    await probe1Started;

    const firstJobId = store.getState().batchQueue[0].jobId;
    // Progressive probe event updates probeResults + attaches topicContext to activeProject
    emitProbeProgressRef.current?.({
      jobId: firstJobId,
      audioPath: "/media/a.mp3",
      stage: "topic",
      durationMs: 14220,
      speechRatio: 0.81,
      estimatedSpeakers: 2,
      detectedLanguage: "en",
      topic: "AI podcast",
      suggestedStyle: "natural",
      error: null,
    });
    assert.equal(
      store.getState().activeProject,
      null,
      "enqueueAudioFiles must stage in Media Bin without auto-loading onto empty timeline",
    );
    assert.equal(store.getState().probeResults[firstJobId]?.estimatedSpeakers, 2);
    assert.equal(store.getState().probeResults[firstJobId]?.topic, "AI podcast");

    // Clicking Run MUST call cancelMediaProbe(null) BEFORE starting transcription
    await store.getState().startBatchPipeline("full");

    const cancelIdx = callOrder.indexOf("cancelProbe:all");
    const firstTranscribeIdx = callOrder.findIndex((c) =>
      c.startsWith("transcribe:"),
    );
    assert.ok(cancelIdx !== -1, "Expected cancelMediaProbe(null) to be called");
    assert.ok(
      firstTranscribeIdx !== -1 && cancelIdx < firstTranscribeIdx,
      `Expected cancelMediaProbe(null) before transcribeAudio, got order: ${callOrder.join(" -> ")}`,
    );
    assert.ok(
      callOrder.some((c) => c.includes("llmBatch:AI podcast")),
      `Expected probe topicContext to flow into LLM translation, got: ${callOrder.join(" -> ")}`,
    );
  });

  it("injects probed topicContext before LLM translation on single-file 1-Click Pipeline runs (WS5)", async () => {
    const observedTopics: Array<string | null | undefined> = [];
    let runFullPipelineCalled = false;

    const store = createAppStore(
      makeNoopDeps({
        getConfig: async () => makeBaseConfig({ autoProbeOnImport: false }),
        runFullPipeline: async () => {
          runFullPipelineCalled = true;
          return makeSampleProject();
        },
        transcribeAudio: async (audioPath, options, jobId) =>
          makeSampleProject({
            jobId: jobId ?? "job-single",
            audioPath,
            options,
            topicContext: null,
          }),
        translateProject: async (project) => {
          observedTopics.push(project.topicContext);
          return { ...project, phase: "completed" };
        },
      }),
    );

    store.setState({
      config: makeBaseConfig({ autoProbeOnImport: false }),
    });
    store.getState().enqueueAudioFiles(["/media/single_doc.mp3"]);
    const singleJobId = store.getState().batchQueue[0].jobId;

    // Seed completed probe metadata for the single queued file
    store.setState({
      probeResults: {
        [singleJobId]: {
          jobId: singleJobId,
          audioPath: "/media/single_doc.mp3",
          stage: "completed",
          durationMs: 42000,
          speechRatio: 0.85,
          estimatedSpeakers: 1,
          detectedLanguage: "en",
          topic: "Medical cardiology lecture",
          suggestedStyle: "formal",
          error: null,
        },
      },
    });

    await store.getState().startBatchPipeline("full");

    assert.equal(
      runFullPipelineCalled,
      false,
      "Single-file 1-Click run with topicContext must use transcribeAudio -> translateProject so topicContext reaches LLM",
    );
    assert.deepEqual(observedTopics, ["Medical cardiology lecture"]);
    assert.equal(
      store.getState().activeProject?.topicContext,
      "Medical cardiology lecture",
    );
    assert.equal(store.getState().batchQueue[0].phase, "completed");
  });

  it("resets queueCancelRequested after stopping standalone translateActiveProject so subsequent errors surface as failed", async () => {
    let attempt = 0;
    const rejectFirstRef: { current: ((err: Error) => void) | null } = {
      current: null,
    };
    let firstTranslateStartedResolve: (() => void) | null = null;
    const firstTranslateStarted = new Promise<void>((resolve) => {
      firstTranslateStartedResolve = resolve;
    });
    const emitJobProgressRef: {
      current: ((evt: {
        jobId: string;
        phase: "translating";
        percent: number;
        detail: string;
      }) => void) | null;
    } = { current: null };

    const store = createAppStore(
      makeNoopDeps({
        onJobProgress: async (handler) => {
          emitJobProgressRef.current = handler;
          return () => {
            emitJobProgressRef.current = null;
          };
        },
        cancelJob: async () => {},
        translateProject: async () => {
          attempt += 1;
          if (attempt === 1) {
            firstTranslateStartedResolve?.();
            return new Promise<SubtitleProject>((_resolve, reject) => {
              rejectFirstRef.current = reject;
            });
          }
          emitJobProgressRef.current?.({
            jobId: "job-test-01",
            phase: "translating",
            percent: 40,
            detail: "Retry batch 1/2",
          });
          throw new Error("Upstream HTTP 500 error");
        },
      }),
    );

    await store.getState().initApp();
    const project = makeSampleProject();
    store.setState({
      activeJobId: project.jobId,
      activeProject: project,
      batchQueue: [
        {
          jobId: project.jobId,
          audioPath: project.audioPath,
          audioFileName: project.audioFileName,
          phase: "completed",
          percent: 100,
          detail: "completed",
          project,
          errorMessage: null,
        },
      ],
    });

    // 1. Start standalone translate and click Stop
    const firstRun = store.getState().translateActiveProject();
    await firstTranslateStarted;
    await store.getState().stopProcessingQueue();
    rejectFirstRef.current?.(new Error("Job cancelled by user"));
    await firstRun;

    assert.equal(store.getState().activeProject?.phase, "cancelled");
    assert.equal(
      store.getState().queueCancelRequested,
      false,
      "queueCancelRequested must be cleared after standalone translate cancellation",
    );

    // 2. Retry standalone translate and hit a real network/API error
    await store.getState().translateActiveProject();
    assert.equal(store.getState().batchQueue[0].percent, 40);
    assert.equal(store.getState().activeProject?.phase, "failed");
    assert.equal(
      store.getState().activeProject?.errorMessage,
      "Upstream HTTP 500 error",
    );
    assert.equal(store.getState().banner?.type, "error");
    assert.equal(store.getState().banner?.message, "Upstream HTTP 500 error");
    assert.equal(store.getState().queueCancelRequested, false);
  });

  it("clamps editor font sizes (WS4) and leaves an 80 ms breathing gap when splitting cues (WS7)", async () => {
    const store = createAppStore(makeNoopDeps());
    await store.getState().setEditorFontSize("source", 99);
    assert.equal(store.getState().config.editorSourceFontSize, 34);
    await store.getState().setEditorFontSize("source", 5);
    assert.equal(store.getState().config.editorSourceFontSize, 13);

    await store.getState().setEditorFontSize("translated", 100);
    assert.equal(store.getState().config.editorTranslatedFontSize, 36);
    await store.getState().setEditorFontSize("translated", 8);
    assert.equal(store.getState().config.editorTranslatedFontSize, 14);

    const project = makeSampleProject();
    store.setState({
      activeJobId: project.jobId,
      activeProject: project,
    });
    store.getState().splitCueAtMidpoint(1, 1500);
    const cues = store.getState().activeProject!.cues;
    assert.equal(cues.length, 3);
    assert.equal(cues[0].endMs, 1460);
    assert.equal(cues[1].startMs, 1540);
    assert.equal(cues[1].startMs - cues[0].endMs, MIN_INTER_CUE_GAP_MS);
    assert.ok(cues[0].translatedVariants?.formal);
    assert.ok(cues[1].translatedVariants?.formal);
  });

  it("keeps EN and SR i18n dictionaries in 100% key parity with canonical cue warning IDs", () => {
    const en = JSON.parse(
      readFileSync(new URL("../../i18n/en.json", import.meta.url), "utf8"),
    ) as Record<string, unknown>;
    const sr = JSON.parse(
      readFileSync(new URL("../../i18n/sr.json", import.meta.url), "utf8"),
    ) as Record<string, unknown>;

    const collectKeys = (obj: Record<string, unknown>, prefix = ""): string[] =>
      Object.keys(obj)
        .sort()
        .flatMap((key) => {
          const val = obj[key];
          const full = prefix ? `${prefix}.${key}` : key;
          if (val && typeof val === "object" && !Array.isArray(val)) {
            return collectKeys(val as Record<string, unknown>, full);
          }
          return [full];
        });

    assert.deepEqual(collectKeys(en), collectKeys(sr));

    const enWarnings = (en.table as { warnings: Record<string, string> })
      .warnings;
    assert.deepEqual(Object.keys(enWarnings).sort(), [
      "critical_cps",
      "duration_too_long",
      "duration_too_short",
      "high_cps",
      "line_too_long",
      "too_many_lines",
    ]);
  });

  it("startBatchPipeline('full') preserves cached style on completed files when translating an uncached style", async () => {
    let transcribeCalls = 0;
    let runFullCalls = 0;
    const translatedInputs: SubtitleProject[] = [];

    const formalOnlyProject = makeSampleProject({
      jobId: "job-formal-01",
      options: {
        ...makeSampleProject().options,
        translationStyle: "formal",
      },
      completedTranslationStyle: "formal",
      completedTranslationBatches: 1,
      cues: [
        {
          id: 1,
          startMs: 500,
          endMs: 2500,
          sourceText: "How did you play?",
          translatedText: "Kako ste odigrali?",
          translatedVariants: { formal: "Kako ste odigrali?" },
          cps: 9.0,
          warnings: [],
        },
      ],
    });

    const store = createAppStore(
      makeNoopDeps({
        transcribeAudio: async () => {
          transcribeCalls += 1;
          return formalOnlyProject;
        },
        runFullPipeline: async () => {
          runFullCalls += 1;
          return formalOnlyProject;
        },
        translateProject: async (project) => {
          translatedInputs.push(project);
          return {
            ...project,
            phase: "completed",
            completedTranslationBatches: 1,
            completedTranslationStyle: "natural",
            cues: project.cues.map((c) => ({
              ...c,
              translatedText: "Kako si odigrao?",
              translatedVariants: {
                ...(c.translatedVariants ?? {}),
                natural: "Kako si odigrao?",
              },
            })),
          };
        },
      }),
    );

    store.setState({
      activeJobId: formalOnlyProject.jobId,
      activeProject: formalOnlyProject,
      batchQueue: [
        {
          jobId: formalOnlyProject.jobId,
          audioPath: formalOnlyProject.audioPath,
          audioFileName: formalOnlyProject.audioFileName,
          phase: "completed",
          percent: 100,
          detail: "completed",
          project: formalOnlyProject,
          errorMessage: null,
        },
      ],
    });

    // Switch style to uncached "natural" and click Run ("full")
    store.getState().switchTranslationStyle("natural");
    await store.getState().startBatchPipeline("full");

    assert.equal(transcribeCalls, 0);
    assert.equal(runFullCalls, 0);
    assert.equal(translatedInputs.length, 1);
    assert.equal(translatedInputs[0].options.translationStyle, "natural");
    assert.equal(translatedInputs[0].completedTranslationBatches, 0);
    assert.equal(
      translatedInputs[0].cues[0].translatedVariants?.formal,
      "Kako ste odigrali?",
    );
    assert.deepEqual(
      getTranslationStyleCacheStatus(store.getState().activeProject),
      { natural: true, formal: true },
    );

    // Switch back to formal -> instant 0 ms swap without losing formal
    store.getState().switchTranslationStyle("formal");
    assert.equal(
      store.getState().activeProject?.cues[0].translatedText,
      "Kako ste odigrali?",
    );

    // Multi-file localLlama batch: both completed files have formal cached, switched to natural
    const batchLlmInputs: SubtitleProject[][] = [];
    const projA = makeSampleProject({
      jobId: "job-batch-a",
      audioPath: "/media/a.mp3",
      audioFileName: "a.mp3",
      options: { ...makeSampleProject().options, translationStyle: "formal" },
      completedTranslationStyle: "formal",
      cues: [
        {
          id: 1,
          startMs: 500,
          endMs: 2500,
          sourceText: "First",
          translatedText: "Prvi formalno.",
          translatedVariants: { formal: "Prvi formalno." },
          cps: 7.0,
          warnings: [],
        },
      ],
    });
    const projB = makeSampleProject({
      jobId: "job-batch-b",
      audioPath: "/media/b.mp3",
      audioFileName: "b.mp3",
      options: { ...makeSampleProject().options, translationStyle: "formal" },
      completedTranslationStyle: "formal",
      cues: [
        {
          id: 1,
          startMs: 500,
          endMs: 2500,
          sourceText: "Second",
          translatedText: "Drugi formalno.",
          translatedVariants: { formal: "Drugi formalno." },
          cps: 7.5,
          warnings: [],
        },
      ],
    });
    let batchTranscribeCalls = 0;
    const localBatchStore = createAppStore(
      makeNoopDeps({
        transcribeAudio: async () => {
          batchTranscribeCalls += 1;
          return projA;
        },
        runLocalLlmBatch: async (projects) => {
          batchLlmInputs.push(projects);
          return projects.map((p) => ({ ...p, phase: "completed" as const }));
        },
      }),
    );
    localBatchStore.setState({
      activeJobId: projA.jobId,
      activeProject: projA,
      jobOptions: { ...localBatchStore.getState().jobOptions, translationStyle: "natural" },
      batchQueue: [
        {
          jobId: projA.jobId,
          audioPath: projA.audioPath,
          audioFileName: projA.audioFileName,
          phase: "completed",
          percent: 100,
          detail: "completed",
          project: projA,
          errorMessage: null,
        },
        {
          jobId: projB.jobId,
          audioPath: projB.audioPath,
          audioFileName: projB.audioFileName,
          phase: "completed",
          percent: 100,
          detail: "completed",
          project: projB,
          errorMessage: null,
        },
      ],
    });

    await localBatchStore.getState().startBatchPipeline("full");
    assert.equal(batchTranscribeCalls, 0);
    assert.equal(batchLlmInputs.length, 1);
    assert.equal(batchLlmInputs[0].length, 2);
    assert.equal(batchLlmInputs[0][0].options.translationStyle, "natural");
    assert.equal(
      batchLlmInputs[0][0].cues[0].translatedVariants?.formal,
      "Prvi formalno.",
    );
    assert.equal(
      batchLlmInputs[0][1].cues[0].translatedVariants?.formal,
      "Drugi formalno.",
    );
  });

  it("translateActiveProject locks isRunningBatch, resets batches on completed projects, and keeps resume on failed projects", async () => {
    let callCount = 0;
    const seenInputs: SubtitleProject[] = [];
    const resolveFirstRef: { current: ((p: SubtitleProject) => void) | null } = {
      current: null,
    };
    let firstStartedResolve: (() => void) | null = null;
    const firstStarted = new Promise<void>((r) => {
      firstStartedResolve = r;
    });

    const refreshedProject = makeSampleProject({
      jobId: "job-lock-01",
      completedTranslationBatches: 3,
    });

    const store = createAppStore(
      makeNoopDeps({
        listCheckpoints: async () => [refreshedProject],
        translateProject: async (project) => {
          callCount += 1;
          seenInputs.push(project);
          if (callCount === 1) {
            firstStartedResolve?.();
            return new Promise<SubtitleProject>((resolve) => {
              resolveFirstRef.current = resolve;
            });
          }
          return { ...project, phase: "completed" };
        },
      }),
    );

    const completedProj = makeSampleProject({
      jobId: "job-lock-01",
      phase: "completed",
      completedTranslationStyle: "natural",
      completedTranslationBatches: 3,
    });
    store.setState({
      activeJobId: completedProj.jobId,
      activeProject: completedProj,
      jobOptions: { ...store.getState().jobOptions, translationStyle: "natural" },
    });

    const p1 = store.getState().translateActiveProject();
    await firstStarted;
    assert.equal(store.getState().isRunningBatch, true);

    // Concurrent invocation must be ignored while locked
    await store.getState().translateActiveProject();
    assert.equal(callCount, 1);
    assert.equal(
      seenInputs[0].completedTranslationBatches,
      0,
      "Completed project re-translation must reset completedTranslationBatches to 0",
    );

    resolveFirstRef.current?.({
      ...seenInputs[0],
      phase: "completed",
      completedTranslationBatches: 3,
    });
    await p1;
    assert.equal(store.getState().isRunningBatch, false);
    assert.equal(store.getState().checkpoints.length, 1);

    // Failed project on the same style preserves completedTranslationBatches for resume
    const failedProj = makeSampleProject({
      jobId: "job-lock-01",
      phase: "failed",
      completedTranslationStyle: "natural",
      completedTranslationBatches: 2,
    });
    store.setState({
      activeJobId: failedProj.jobId,
      activeProject: failedProj,
    });

    await store.getState().translateActiveProject();
    assert.equal(callCount, 2);
    assert.equal(
      seenInputs[1].completedTranslationBatches,
      2,
      "Failed project resume must preserve completedTranslationBatches",
    );
    assert.equal(store.getState().isRunningBatch, false);
  });

  it("defaults followPlayhead to true and auto-enables correctSourceAsr when switching to Cloud providers", async () => {
    const store = createAppStore(
      makeNoopDeps({
        getConfig: async () =>
          makeBaseConfig({
            translation: {
              provider: "deepSeek",
              deepseekModel: "deepseek-chat",
              customBaseUrl: "https://api.openai.com/v1",
              customModel: "gpt-4o-mini",
              batchSize: 20,
              contextWindow: 4096,
            },
          }),
      }),
    );

    await store.getState().initApp();
    assert.equal(store.getState().config.followPlayhead, true);
    assert.equal(store.getState().jobOptions.addressForm, "auto");
    assert.equal(
      store.getState().jobOptions.correctSourceAsr,
      true,
      "Cloud provider active on startup should auto-enable correctSourceAsr",
    );

    await store.getState().setEffectiveProvider("localLlama");
    assert.equal(
      store.getState().jobOptions.correctSourceAsr,
      false,
      "Switching back to localLlama should default correctSourceAsr off",
    );

    await store.getState().setEffectiveProvider("customOpenAi");
    assert.equal(
      store.getState().jobOptions.correctSourceAsr,
      true,
      "Switching to customOpenAi should auto-enable correctSourceAsr",
    );
  });

  it("defaults workflowMode to batch and dialogueDashes to true and export.multiClipMode to unified on initApp", async () => {
    assert.equal(DEFAULT_SEGMENT_RULES.dialogueDashes, true);

    const legacyCfg = makeBaseConfig();
    delete legacyCfg.defaultSegmentRules.dialogueDashes;
    delete legacyCfg.export.multiClipMode;

    const store = createAppStore(
      makeNoopDeps({
        getConfig: async () => legacyCfg,
      }),
    );

    assert.equal(store.getState().workflowMode, "batch");
    await store.getState().initApp();
    assert.equal(store.getState().workflowMode, "batch");
    assert.equal(store.getState().config.defaultSegmentRules.dialogueDashes, true);
    assert.equal(store.getState().jobOptions.segmentRules.dialogueDashes, true);
    assert.equal(store.getState().config.export.multiClipMode, "unified");

    // Switching presets preserves explicit false dialogueDashes setting cleanly
    store.getState().updateSegmentRules({ dialogueDashes: false });
    store.getState().setSegmentPreset("reels");
    assert.equal(store.getState().jobOptions.segmentRules.dialogueDashes, false);

    // Explicit false in persisted config disables dialogueDashes cleanly
    const disabledCfg = makeBaseConfig({
      defaultSegmentRules: {
        ...getPresetSegmentRules("standard"),
        dialogueDashes: false,
      },
    });
    const storeDisabled = createAppStore(
      makeNoopDeps({
        getConfig: async () => disabledCfg,
      }),
    );
    await storeDisabled.getState().initApp();
    assert.equal(
      storeDisabled.getState().config.defaultSegmentRules.dialogueDashes,
      false,
    );
    assert.equal(
      storeDisabled.getState().jobOptions.segmentRules.dialogueDashes,
      false,
    );
  });

  it("stages Media Bin without auto-loading, assembles/reorders magnetic clips, and forwards suggestedAddress", async () => {
    const observedPipelineArgs: Array<{
      fn: string;
      clipCount: number;
      suggestedAddress: string | null | undefined;
    }> = [];

    const store = createAppStore(
      makeNoopDeps({
        getConfig: async () => makeBaseConfig({ autoProbeOnImport: false }),
        runFullPipeline: async (
          audioPath,
          options,
          jobId,
          topicContext,
          timelineClips,
          suggestedAddress,
        ) => {
          observedPipelineArgs.push({
            fn: "runFullPipeline",
            clipCount: timelineClips?.length ?? 0,
            suggestedAddress,
          });
          return makeSampleProject({
            jobId: jobId ?? "seq-01",
            audioPath,
            options,
            topicContext: topicContext ?? null,
            timelineClips: timelineClips ?? undefined,
          });
        },
        translateProject: async (project, suggestedAddress) => {
          observedPipelineArgs.push({
            fn: "translateProject",
            clipCount: project.timelineClips?.length ?? 0,
            suggestedAddress,
          });
          return { ...project, phase: "completed" };
        },
      }),
    );

    await store.getState().initApp();
    store
      .getState()
      .enqueueAudioFiles(["/media/part_01.mp3", "/media/part_02.mp3"]);

    // Decoupled Media Bin: timeline remains empty until explicitly added
    assert.equal(store.getState().batchQueue.length, 2);
    assert.equal(store.getState().activeProject, null);
    assert.equal(store.getState().activeJobId, null);

    const [q1, q2] = store.getState().batchQueue;
    store.setState({
      probeResults: {
        [q1.jobId]: {
          jobId: q1.jobId,
          audioPath: q1.audioPath,
          stage: "completed",
          durationMs: 10000,
          speechRatio: 0.8,
          estimatedSpeakers: 2,
          detectedLanguage: "en",
          topic: "Interview Part 1",
          suggestedStyle: "formal",
          suggestedAddress: "politeVi",
          error: null,
        },
        [q2.jobId]: {
          jobId: q2.jobId,
          audioPath: q2.audioPath,
          stage: "completed",
          durationMs: 15000,
          speechRatio: 0.85,
          estimatedSpeakers: 2,
          detectedLanguage: "en",
          topic: "Interview Part 2",
          suggestedStyle: "formal",
          suggestedAddress: "politeVi",
          error: null,
        },
      },
    });

    // Assemble multi-clip sequence onto timeline
    store.getState().addMediaToTimeline([q1.jobId, q2.jobId]);
    let seqProj = store.getState().activeProject!;
    assert.ok(seqProj);
    assert.equal(seqProj.timelineClips?.length, 2);
    assert.equal(seqProj.durationMs, 25000);
    assert.deepEqual(
      seqProj.timelineClips?.map((c) => [c.audioFileName, c.timelineStartMs]),
      [
        ["part_01.mp3", 0],
        ["part_02.mp3", 10000],
      ],
    );

    // Reorder clips magnetically
    store.getState().reorderTimelineClips(1, 0);
    seqProj = store.getState().activeProject!;
    assert.deepEqual(
      seqProj.timelineClips?.map((c) => [c.audioFileName, c.timelineStartMs]),
      [
        ["part_02.mp3", 0],
        ["part_01.mp3", 15000],
      ],
    );

    // Insert gap before second clip
    const secondClipId = seqProj.timelineClips![1].clipId;
    store.getState().setTimelineClipGap(secondClipId, 500);
    assert.equal(store.getState().activeProject?.timelineClips?.[1].timelineStartMs, 15500);
    assert.equal(store.getState().activeProject?.durationMs, 25500);

    // Run sequence -> forwards timelineClips & suggestedAddress ("politeVi") when addressForm === "auto"
    await store.getState().runTimelineSequence("full");
    assert.equal(observedPipelineArgs[0].fn, "runFullPipeline");
    assert.equal(observedPipelineArgs[0].clipCount, 2);
    assert.equal(observedPipelineArgs[0].suggestedAddress, "politeVi");

    // Explicit user override ("informalTi") suppresses probe suggestedAddress forwarding
    store.getState().setJobOptions({ addressForm: "informalTi" });
    await store.getState().translateActiveProject();
    assert.equal(observedPipelineArgs[1].fn, "translateProject");
    assert.equal(observedPipelineArgs[1].suggestedAddress, null);

    // Remove clip from timeline -> shrinks back to 1 clip, removing last clears activeProject
    const firstClipId = store.getState().activeProject!.timelineClips![0].clipId;
    store.getState().removeTimelineClip(firstClipId);
    assert.equal(store.getState().activeProject?.timelineClips?.length, 1);
    const remainingClipId = store.getState().activeProject!.timelineClips![0].clipId;
    store.getState().removeTimelineClip(remainingClipId);
    assert.equal(store.getState().activeProject, null);
  });

  it("updates source Media Bin items to completed without inserting duplicate seq-... rows after runTimelineSequence + cue edits (QA-051-M2)", async () => {
    const store = createAppStore(
      makeNoopDeps({
        getConfig: async () => makeBaseConfig({ autoProbeOnImport: false }),
        runFullPipeline: async (
          audioPath,
          options,
          jobId,
          topicContext,
          timelineClips,
        ) =>
          makeSampleProject({
            jobId: jobId ?? "seq-01",
            audioPath,
            options,
            topicContext: topicContext ?? null,
            timelineClips: timelineClips ?? undefined,
            durationMs: 25000,
            cues: [
              {
                id: 1,
                startMs: 500,
                endMs: 3500,
                sourceText: "Clip A cue",
                translatedText: "Titl klipa A",
                translatedVariants: { natural: "Titl klipa A" },
                cps: 4.3,
                warnings: [],
              },
              {
                id: 2,
                startMs: 11000,
                endMs: 14000,
                sourceText: "Clip B first cue",
                translatedText: "Prvi titl klipa B",
                translatedVariants: { natural: "Prvi titl klipa B" },
                cps: 5.7,
                warnings: [],
              },
              {
                id: 3,
                startMs: 16000,
                endMs: 21000,
                sourceText: "Clip B second cue",
                translatedText: "Drugi titl klipa B",
                translatedVariants: { natural: "Drugi titl klipa B" },
                cps: 3.8,
                warnings: [],
              },
            ],
          }),
        translateProject: async (project) => ({
          ...project,
          phase: "completed",
        }),
      }),
    );

    await store.getState().initApp();
    store
      .getState()
      .enqueueAudioFiles(["/media/clip_a.mp3", "/media/clip_b.mp3"]);
    const [q1, q2] = store.getState().batchQueue;
    store.setState({
      probeResults: {
        [q1.jobId]: {
          jobId: q1.jobId,
          audioPath: q1.audioPath,
          stage: "completed",
          durationMs: 10000,
          speechRatio: 0.8,
          estimatedSpeakers: 1,
          detectedLanguage: "en",
          topic: "Part A",
          suggestedStyle: "natural",
          error: null,
        },
        [q2.jobId]: {
          jobId: q2.jobId,
          audioPath: q2.audioPath,
          stage: "completed",
          durationMs: 15000,
          speechRatio: 0.8,
          estimatedSpeakers: 1,
          detectedLanguage: "en",
          topic: "Part B",
          suggestedStyle: "natural",
          error: null,
        },
      },
    });

    store.getState().addMediaToTimeline([q1.jobId, q2.jobId]);
    assert.ok(store.getState().activeProject?.jobId.startsWith("seq-"));

    await store.getState().runTimelineSequence("full");

    let queue = store.getState().batchQueue;
    assert.equal(queue.length, 2, "Must not add synthetic seq-... row to batchQueue");
    assert.ok(queue.every((item) => !item.jobId.startsWith("seq-")));
    const rowA = queue.find((item) => item.audioPath === "/media/clip_a.mp3")!;
    const rowB = queue.find((item) => item.audioPath === "/media/clip_b.mp3")!;
    assert.equal(rowA.phase, "completed");
    assert.equal(rowB.phase, "completed");
    assert.equal(rowA.project?.cues.length, 1);
    assert.equal(rowB.project?.cues.length, 2);

    // Edit cue, split cue in clip B, and re-translate active sequence
    store.getState().updateCue(1, { translatedText: "Izmenjen titl klipa A" });
    store.getState().splitCueAtMidpoint(2, 12500);
    await store.getState().translateActiveProject();

    queue = store.getState().batchQueue;
    assert.equal(
      queue.length,
      2,
      "Cue edits and re-translation on seq-... must never add a duplicate row",
    );
    assert.ok(queue.every((item) => !item.jobId.startsWith("seq-")));
    assert.equal(
      queue.find((item) => item.audioPath === "/media/clip_a.mp3")?.project?.cues.length,
      1,
    );
    assert.equal(
      queue.find((item) => item.audioPath === "/media/clip_b.mp3")?.project?.cues.length,
      3,
    );
    assert.equal(
      store.getState().activeProject?.cues[0].translatedText,
      "Izmenjen titl klipa A",
    );
  });

  it("saves, applies, updates, and deletes GlossaryProfile presets with config persistence", async () => {
    let persistedConfig = makeBaseConfig();
    delete persistedConfig.glossaryProfiles;
    delete persistedConfig.activeGlossaryProfileId;

    const store = createAppStore(
      makeNoopDeps({
        getConfig: async () => persistedConfig,
        saveConfig: async (cfg) => {
          persistedConfig = cfg;
          return cfg;
        },
      }),
    );

    await store.getState().initApp();
    assert.deepEqual(store.getState().config.glossaryProfiles, []);
    assert.equal(store.getState().config.activeGlossaryProfileId, null);
    assert.deepEqual(store.getState().jobOptions.glossary, {});

    // Save first profile from active jobOptions.glossary
    store.getState().setJobOptions({
      glossary: {
        EasySRT: "EasySRT Studio",
        CUDA: "CUDA",
      },
    });
    await store.getState().saveGlossaryProfile("Broadcast Tech");

    let profiles = store.getState().config.glossaryProfiles ?? [];
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0].name, "Broadcast Tech");
    assert.deepEqual(profiles[0].terms, {
      EasySRT: "EasySRT Studio",
      CUDA: "CUDA",
    });
    const firstId = profiles[0].id;
    assert.equal(store.getState().config.activeGlossaryProfileId, firstId);
    assert.equal(persistedConfig.activeGlossaryProfileId, firstId);

    // Update active profile with new terms using the same name
    store.getState().setJobOptions({
      glossary: {
        EasySRT: "EasySRT Studio",
        Whisper: "whisper.cpp",
      },
    });
    await store.getState().saveGlossaryProfile("Broadcast Tech");
    profiles = store.getState().config.glossaryProfiles ?? [];
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0].id, firstId);
    assert.deepEqual(profiles[0].terms, {
      EasySRT: "EasySRT Studio",
      Whisper: "whisper.cpp",
    });

    // Save second profile
    store.getState().setJobOptions({
      glossary: {
        Tanjug: "Танјуг",
      },
    });
    await store.getState().saveGlossaryProfile("News Agency");
    profiles = store.getState().config.glossaryProfiles ?? [];
    assert.equal(profiles.length, 2);
    const secondId = profiles[1].id;
    assert.equal(store.getState().config.activeGlossaryProfileId, secondId);

    // Switch back to first profile and verify jobOptions.glossary updates
    await store.getState().applyGlossaryProfile(firstId);
    assert.equal(store.getState().config.activeGlossaryProfileId, firstId);
    assert.deepEqual(store.getState().jobOptions.glossary, {
      EasySRT: "EasySRT Studio",
      Whisper: "whisper.cpp",
    });

    // Switch to Custom/None (null)
    await store.getState().applyGlossaryProfile(null);
    assert.equal(store.getState().config.activeGlossaryProfileId, null);
    assert.deepEqual(store.getState().jobOptions.glossary, {});

    // Apply second profile and verify reload via initApp restores active glossary
    await store.getState().applyGlossaryProfile(secondId);
    const reloadedStore = createAppStore(
      makeNoopDeps({
        getConfig: async () => persistedConfig,
      }),
    );
    await reloadedStore.getState().initApp();
    assert.equal(reloadedStore.getState().config.activeGlossaryProfileId, secondId);
    assert.deepEqual(reloadedStore.getState().jobOptions.glossary, {
      Tanjug: "Танјуг",
    });

    // Delete active profile clears activeGlossaryProfileId and jobOptions.glossary
    await store.getState().deleteGlossaryProfile(secondId);
    profiles = store.getState().config.glossaryProfiles ?? [];
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0].id, firstId);
    assert.equal(store.getState().config.activeGlossaryProfileId, null);
    assert.deepEqual(store.getState().jobOptions.glossary, {});

    // Delete remaining non-active profile
    await store.getState().deleteGlossaryProfile(firstId);
    assert.deepEqual(store.getState().config.glossaryProfiles, []);
  });
});

describe("appStore v0.6.0 features", () => {
  it("evaluates isSameLanguagePolish accurately for BUG-2", () => {
    assert.equal(isSameLanguagePolish("sr", "sr"), true);
    assert.equal(isSameLanguagePolish("SR", "sr"), true);
    assert.equal(isSameLanguagePolish("hr", "sr"), true);
    assert.equal(isSameLanguagePolish("bs", "sr"), true);
    assert.equal(isSameLanguagePolish("en", "en"), true);
    assert.equal(isSameLanguagePolish("sr", "en"), false);
    assert.equal(isSameLanguagePolish("en", "sr"), false);
    assert.equal(isSameLanguagePolish("auto", "sr"), false);
    assert.equal(isSameLanguagePolish("sr", "none"), false);
    assert.equal(isSameLanguagePolish(null, "sr"), false);
    assert.equal(isSameLanguagePolish("sr", null), false);
  });

  it("clearCompletedQueueItems removes only completed items without affecting active/queued/failed/cancelled", () => {
    const store = createAppStore(makeNoopDeps());
    const activeProject = makeSampleProject({ jobId: "job-done-1" });
    store.setState({
      activeJobId: "job-done-1",
      activeProject,
      batchQueue: [
        {
          jobId: "job-done-1",
          audioPath: "/a.mp3",
          audioFileName: "a.mp3",
          phase: "completed",
          percent: 100,
          detail: "done",
          project: activeProject,
          errorMessage: null,
        },
        {
          jobId: "job-queued",
          audioPath: "/b.mp3",
          audioFileName: "b.mp3",
          phase: "queued",
          percent: 0,
          detail: "queued",
          project: null,
          errorMessage: null,
        },
        {
          jobId: "job-running",
          audioPath: "/c.mp3",
          audioFileName: "c.mp3",
          phase: "translating",
          percent: 45,
          detail: "running",
          project: null,
          errorMessage: null,
        },
        {
          jobId: "job-failed",
          audioPath: "/d.mp3",
          audioFileName: "d.mp3",
          phase: "failed",
          percent: 20,
          detail: "err",
          project: null,
          errorMessage: "boom",
        },
        {
          jobId: "job-cancelled",
          audioPath: "/e.mp3",
          audioFileName: "e.mp3",
          phase: "cancelled",
          percent: 10,
          detail: "cancelled",
          project: null,
          errorMessage: null,
        },
      ],
    });

    store.getState().clearCompletedQueueItems();
    const remainingIds = store.getState().batchQueue.map((q) => q.jobId);
    assert.deepEqual(remainingIds, [
      "job-queued",
      "job-running",
      "job-failed",
      "job-cancelled",
    ]);
    assert.equal(store.getState().activeProject?.jobId, "job-done-1");
  });

  it("navigates flagged ASR cues, clears flags on markCueReviewed & text edit, preserves flags on timing edit, and supports undo", async () => {
    const saved: SubtitleProject[] = [];
    const store = createAppStore(
      makeNoopDeps({
        autosaveDebounceMs: 25,
        saveProjectCheckpoint: async (proj) => {
          saved.push(proj);
        },
      }),
    );

    const project = makeSampleProject({
      cues: [
        {
          id: 1,
          startMs: 500,
          endMs: 2500,
          sourceText: "Clean cue",
          translatedText: "Čist titl",
          cps: 4,
          warnings: [],
          asrConfidence: 0.96,
          lowConfidenceWords: [],
        },
        {
          id: 2,
          startMs: 3000,
          endMs: 5500,
          sourceText: "Low prob cue two",
          translatedText: "Drugi sumnjiv titl",
          cps: 7.2,
          warnings: ["low_asr_confidence", "translation_fallback"],
          asrConfidence: 0.51,
          lowConfidenceWords: ["prob"],
        },
        {
          id: 3,
          startMs: 6000,
          endMs: 8500,
          sourceText: "Low prob cue three",
          translatedText: "Treći sumnjiv titl",
          cps: 7.2,
          warnings: ["low_asr_confidence"],
          asrConfidence: 0.6,
          lowConfidenceWords: ["three"],
        },
      ],
    });

    store.setState({
      activeJobId: project.jobId,
      activeProject: project,
      flaggedCueIds: [2, 3],
      activeCueId: 1,
    });

    // Forward & backward wrap-around navigation
    assert.equal(store.getState().nextFlaggedCue(), 2);
    assert.equal(store.getState().activeCueId, 2);
    assert.equal(store.getState().nextFlaggedCue(), 3);
    assert.equal(store.getState().nextFlaggedCue(), 2);
    assert.equal(store.getState().prevFlaggedCue(), 3);
    assert.equal(store.getState().prevFlaggedCue(), 2);

    // Timing-only edit MUST preserve low_asr_confidence + translation_fallback + lowConfidenceWords
    store.getState().updateCue(2, { startMs: 3100 });
    const afterTiming = store.getState().activeProject!.cues[1];
    assert.ok(afterTiming.warnings.includes("low_asr_confidence"));
    assert.ok(afterTiming.warnings.includes("translation_fallback"));
    assert.deepEqual(afterTiming.lowConfidenceWords, ["prob"]);
    assert.deepEqual(store.getState().flaggedCueIds, [2, 3]);

    // markCueReviewed clears low_asr_confidence & lowConfidenceWords while keeping translation_fallback
    store.getState().markCueReviewed(2);
    const afterReview = store.getState().activeProject!.cues[1];
    assert.equal(afterReview.warnings.includes("low_asr_confidence"), false);
    assert.ok(afterReview.warnings.includes("translation_fallback"));
    assert.deepEqual(afterReview.lowConfidenceWords, []);
    assert.deepEqual(store.getState().flaggedCueIds, [3]);

    // Undo restores low_asr_confidence + lowConfidenceWords
    store.getState().undoCueEdit();
    const afterUndo = store.getState().activeProject!.cues[1];
    assert.ok(afterUndo.warnings.includes("low_asr_confidence"));
    assert.deepEqual(afterUndo.lowConfidenceWords, ["prob"]);
    assert.deepEqual(store.getState().flaggedCueIds, [2, 3]);

    // Manual text edit clears low_asr_confidence & lowConfidenceWords and schedules checkpoint save
    store.getState().updateCue(3, { translatedText: "Ispravljen treći titl" });
    const afterTextEdit = store.getState().activeProject!.cues[2];
    assert.equal(afterTextEdit.warnings.includes("low_asr_confidence"), false);
    assert.deepEqual(afterTextEdit.lowConfidenceWords, []);
    assert.deepEqual(store.getState().flaggedCueIds, [2]);

    await delay(60);
    assert.ok(saved.length >= 1, "Expected debounced checkpoint save after review/edit");
  });

  it("addGlossaryTermToActiveProject sanitizes input and updates jobOptions, activeProject, and active profile", async () => {
    let persisted = makeBaseConfig({
      glossaryProfiles: [
        { id: "prof-1", name: "Sports", terms: { rebound: "skok" } },
      ],
      activeGlossaryProfileId: "prof-1",
    });
    const store = createAppStore(
      makeNoopDeps({
        getConfig: async () => persisted,
        saveConfig: async (cfg) => {
          persisted = cfg;
          return cfg;
        },
        autosaveDebounceMs: 20,
      }),
    );
    await store.getState().initApp();
    const project = makeSampleProject({
      options: {
        ...makeSampleProject().options,
        glossary: { rebound: "skok" },
      },
    });
    store.setState({
      activeJobId: project.jobId,
      activeProject: project,
    });

    assert.equal(
      sanitizeGlossaryTermInput("  FS =>\n\tinject\u0007  "),
      "FS inject",
    );
    assert.equal(await store.getState().addGlossaryTermToActiveProject("  ", "Efes"), false);

    const added = await store
      .getState()
      .addGlossaryTermToActiveProject("FS\n", "Efes => Pilsen");
    assert.equal(added, true);
    assert.equal(store.getState().jobOptions.glossary.FS, "Efes Pilsen");
    assert.equal(
      store.getState().activeProject?.options.glossary.FS,
      "Efes Pilsen",
    );
    assert.equal(
      persisted.glossaryProfiles?.[0].terms.FS,
      "Efes Pilsen",
    );
  });

  it("manages 12 providers, live model discovery, connection tests, online guard, usage ledger, and global glossaries", async () => {
    const mockLedgerV1: UsageLedgerSummary = {
      today: {
        jobCount: 1,
        audioDurationMs: 60_000,
        inputTokens: 1000,
        cachedInputTokens: 200,
        outputTokens: 500,
        estimatedCostUsd: 0.0042,
        unpricedJobCount: 0,
      },
      month: {
        jobCount: 1,
        audioDurationMs: 60_000,
        inputTokens: 1000,
        cachedInputTokens: 200,
        outputTokens: 500,
        estimatedCostUsd: 0.0042,
        unpricedJobCount: 0,
      },
      allTime: {
        jobCount: 1,
        audioDurationMs: 60_000,
        inputTokens: 1000,
        cachedInputTokens: 200,
        outputTokens: 500,
        estimatedCostUsd: 0.0042,
        unpricedJobCount: 0,
      },
      avgCostPer10MinUsd: 0.042,
      byProviderModel: [],
      entryCount: 1,
      archivedEntryCount: 0,
    };
    const mockEmptyLedger: UsageLedgerSummary = {
      ...mockLedgerV1,
      today: { ...mockLedgerV1.today, jobCount: 0, estimatedCostUsd: 0 },
      month: { ...mockLedgerV1.month, jobCount: 0, estimatedCostUsd: 0 },
      allTime: { ...mockLedgerV1.allTime, jobCount: 0, estimatedCostUsd: 0 },
      avgCostPer10MinUsd: null,
      entryCount: 0,
    };

    let ledgerCalls = 0;
    let currentLedger = mockEmptyLedger;
    const mockDescriptors: ProviderDescriptorDto[] =
      await browserFallback.listProviderDescriptors();
    assert.equal(mockDescriptors.length, 12);

    const mockGlossary: GlobalGlossarySyncStatus = {
      enabled: true,
      cachedPackCount: 8,
      lastSyncedAt: "2026-12-26T20:30:00Z",
      packs: [],
    };

    const store = createAppStore(
      makeNoopDeps({
        listProviderDescriptors: async () => mockDescriptors,
        fetchProviderModels: async (provider) => [
          { id: `${provider}-live-1`, label: "Live Model 1", isCurated: false },
        ],
        testProviderConnection: async (provider, modelOverride) => {
          if (provider === "groq") {
            throw new Error("HTTP 401 unauthorized");
          }
          return {
            ok: true,
            latencyMs: 88,
            modelCount: modelOverride ? 1 : 4,
            error: null,
          };
        },
        getUsageLedgerSummary: async () => {
          ledgerCalls += 1;
          return currentLedger;
        },
        resetUsageLedger: async () => {
          currentLedger = mockEmptyLedger;
        },
        getGlobalGlossaryStatus: async () => mockGlossary,
        syncGlobalGlossaries: async (force) => ({
          ...mockGlossary,
          lastSyncedAt: force ? "2026-12-26T21:00:00Z" : mockGlossary.lastSyncedAt,
        }),
        translateProject: async (project) => {
          currentLedger = mockLedgerV1;
          return { ...project, phase: "completed" };
        },
        polishProject: async (project) => {
          currentLedger = mockLedgerV1;
          return { ...project, phase: "completed" };
        },
        condenseProjectCps: async (project) => {
          currentLedger = mockLedgerV1;
          return { ...project, phase: "completed" };
        },
      }),
    );

    assert.equal(isCloudTranslationProvider("localLlama"), false);
    for (const p of CLOUD_PROVIDER_KINDS) {
      assert.equal(isCloudTranslationProvider(p), true);
    }
    assert.equal(
      hasConfiguredProviderKey(
        {
          hasDeepSeekKey: false,
          hasCustomApiKey: false,
          providerKeys: { anthropic: true },
          storageBackend: "keyring",
        },
        "anthropic",
      ),
      true,
    );
    assert.equal(
      hasAnyConfiguredCloudKey({
        hasDeepSeekKey: false,
        hasCustomApiKey: false,
        providerKeys: { anthropic: true },
        storageBackend: "keyring",
      }),
      true,
    );

    await store.getState().initApp();
    assert.equal(store.getState().providerDescriptors.length, 12);
    assert.equal(store.getState().hasConfiguredCloudKey, false);
    assert.equal(store.getState().globalGlossaryStatus?.cachedPackCount, 8);

    // refreshProviderModels caches live models
    const liveModels = await store.getState().refreshProviderModels("anthropic");
    assert.equal(liveModels[0].id, "anthropic-live-1");
    assert.equal(
      store.getState().providerModelsCache.anthropic?.[0].id,
      "anthropic-live-1",
    );
    assert.equal(store.getState().fetchingModelsProvider, null);

    // runTestProviderConnection handles success and sanitized error
    const okRes = await store
      .getState()
      .runTestProviderConnection("anthropic", "claude-sonnet-4-5");
    assert.equal(okRes?.ok, true);
    assert.equal(store.getState().lastConnectionTest.anthropic?.latencyMs, 88);

    const errRes = await store.getState().runTestProviderConnection("groq");
    assert.equal(errRes?.ok, false);
    assert.match(errRes?.error ?? "", /401/);

    // Switching local -> cloud auto-enables autoCondenseHighCps and triggers onlineConfirm on translate
    await store.getState().setEffectiveProvider("anthropic");
    assert.equal(store.getState().jobOptions.autoCondenseHighCps, true);
    assert.equal(store.getState().jobOptions.correctSourceAsr, true);

    const project = makeSampleProject();
    store.setState({
      activeJobId: project.jobId,
      activeProject: project,
    });
    const beforeCalls = ledgerCalls;
    await store.getState().translateActiveProject();
    assert.equal(store.getState().onlineConfirm.open, true);
    assert.equal(store.getState().onlineConfirm.provider, "anthropic");

    // Confirm online & verify usage ledger refreshes
    store.getState().confirmOnlineAction(true);
    await delay(30);
    assert.ok(ledgerCalls > beforeCalls);
    assert.equal(store.getState().usageLedger?.today.jobCount, 1);

    // Reset usage ledger
    await store.getState().runResetUsageLedger();
    assert.equal(store.getState().usageLedger?.today.jobCount, 0);

    // Force sync global glossaries
    const synced = await store.getState().runSyncGlobalGlossaries(true);
    assert.equal(synced?.lastSyncedAt, "2026-12-26T21:00:00Z");

    // Switching cloud -> local sets autoCondenseHighCps back to false
    await store.getState().setEffectiveProvider("localLlama");
    assert.equal(store.getState().jobOptions.autoCondenseHighCps, false);

    // browserFallback multi-provider key status parity
    const setAnthropic = await browserFallback.setApiKey("anthropic", "sk-ant-test-key");
    assert.equal(setAnthropic.providerKeys?.anthropic, true);
    assert.equal(setAnthropic.hasDeepSeekKey, false);
    const clearedAnthropic = await browserFallback.clearApiKey("anthropic");
    assert.equal(clearedAnthropic.providerKeys?.anthropic, false);
  });
});
