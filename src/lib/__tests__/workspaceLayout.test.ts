// @ts-ignore Node built-in test runner without @types/node
import { describe, it } from "node:test";
// @ts-ignore Node built-in strict assert without @types/node
import assert from "node:assert/strict";

import {
  DEFAULT_WORKSPACE_LAYOUT,
  MIN_COL_PX,
  MIN_EDITOR_ROW_PX,
  MIN_TIMELINE_PX,
  MIN_TOP_ROW_PX,
  WORKSPACE_LAYOUT_PRESETS,
  WORKSPACE_LAYOUT_STORAGE_KEY,
  applyWorkspaceLayoutPreset,
  clampColSplitPct,
  clampTimelineHeightPx,
  clampTopRowPct,
  clampWorkspaceLayout,
  detectWorkspaceLayoutPreset,
  getMaxTimelinePx,
  getWorkspaceLayoutPreset,
  loadWorkspaceLayout,
  resetWorkspaceLayout,
  saveWorkspaceLayout,
} from "../workspaceLayout.ts";
import type { WorkspaceLayoutStorageLike } from "../workspaceLayout.ts";

function createMemoryStorage(
  initial: Record<string, string> = {},
): WorkspaceLayoutStorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    getItem(key: string): string | null {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      store.set(key, value);
    },
    removeItem(key: string): void {
      store.delete(key);
    },
  };
}

describe("Workspace Layout Constants & Presets", () => {
  it("exposes exact storage key, guard constants, and built-in presets", () => {
    assert.equal(WORKSPACE_LAYOUT_STORAGE_KEY, "easysrt.workspaceLayout.v1");
    assert.equal(MIN_TOP_ROW_PX, 165);
    assert.equal(MIN_EDITOR_ROW_PX, 155);
    assert.equal(MIN_TIMELINE_PX, 152);
    assert.equal(MIN_COL_PX, 320);

    assert.deepEqual(WORKSPACE_LAYOUT_PRESETS.balanced, {
      topSplitPct: 50,
      editorSplitPct: 50,
      topRowPct: 52,
      timelineHeightPx: 232,
    });
    assert.deepEqual(WORKSPACE_LAYOUT_PRESETS.editorFocus, {
      topSplitPct: 45,
      editorSplitPct: 50,
      topRowPct: 38,
      timelineHeightPx: 176,
    });
    assert.deepEqual(WORKSPACE_LAYOUT_PRESETS.timelineFocus, {
      topSplitPct: 50,
      editorSplitPct: 50,
      topRowPct: 42,
      timelineHeightPx: 300,
    });
    assert.deepEqual(DEFAULT_WORKSPACE_LAYOUT, WORKSPACE_LAYOUT_PRESETS.balanced);
  });

  it("detects built-in presets and custom layouts", () => {
    assert.equal(
      detectWorkspaceLayoutPreset(WORKSPACE_LAYOUT_PRESETS.balanced),
      "balanced",
    );
    assert.equal(
      detectWorkspaceLayoutPreset(WORKSPACE_LAYOUT_PRESETS.editorFocus),
      "editorFocus",
    );
    assert.equal(
      detectWorkspaceLayoutPreset(WORKSPACE_LAYOUT_PRESETS.timelineFocus),
      "timelineFocus",
    );
    assert.equal(
      detectWorkspaceLayoutPreset({
        topSplitPct: 60,
        editorSplitPct: 42,
        topRowPct: 48,
        timelineHeightPx: 260,
      }),
      "custom",
    );
  });
});

describe("Workspace Layout Clamping Guards", () => {
  it("computes MAX_TIMELINE_PX as max(180, floor(height * 0.52))", () => {
    assert.equal(getMaxTimelinePx(1000), 520);
    assert.equal(getMaxTimelinePx(800), 416);
    assert.equal(getMaxTimelinePx(300), 180);
    assert.equal(getMaxTimelinePx(0), 180);
    assert.equal(getMaxTimelinePx(Number.NaN), 180);
  });

  it("clamps timeline height strictly between MIN_TIMELINE_PX and MAX_TIMELINE_PX", () => {
    assert.equal(clampTimelineHeightPx(50, 900), MIN_TIMELINE_PX);
    assert.equal(clampTimelineHeightPx(800, 900), 468);
    assert.equal(clampTimelineHeightPx(250, 900), 250);
    assert.equal(clampTimelineHeightPx(Number.POSITIVE_INFINITY, 900), 232);
  });

  it("enforces 320px minimum column width when viewport width >= 860px", () => {
    const low = clampColSplitPct(5, 1000);
    assert.ok((low / 100) * 1000 >= MIN_COL_PX);
    assert.equal(low, 32);

    const high = clampColSplitPct(95, 1000);
    assert.ok(((100 - high) / 100) * 1000 >= MIN_COL_PX);
    assert.equal(high, 68);

    // At 860px: ceil(320/860*10000)/100 = 37.21
    const narrowLow = clampColSplitPct(10, 860);
    assert.ok((narrowLow / 100) * 860 >= MIN_COL_PX);
    const narrowHigh = clampColSplitPct(90, 860);
    assert.ok(((100 - narrowHigh) / 100) * 860 >= MIN_COL_PX);

    // Below 860px falls back to [20, 80] range
    assert.equal(clampColSplitPct(5, 700), 20);
    assert.equal(clampColSplitPct(95, 700), 80);
  });

  it("enforces MIN_TOP_ROW_PX and MIN_EDITOR_ROW_PX on topRowPct", () => {
    // viewport 900, timeline 200 -> 700px available
    const minTop = clampTopRowPct(1, 900, 200);
    assert.ok((minTop / 100) * 700 >= MIN_TOP_ROW_PX);

    const maxTop = clampTopRowPct(99, 900, 200);
    assert.ok(((100 - maxTop) / 100) * 700 >= MIN_EDITOR_ROW_PX);

    // Very short viewport height where MIN_TOP + MIN_EDITOR > available height
    const tiny = clampTopRowPct(90, 320, 152);
    assert.ok(tiny > 50 && tiny < 53);
  });

  it("clamps all fields together and preserves independent splits", () => {
    const clamped = clampWorkspaceLayout(
      {
        topSplitPct: 2,
        editorSplitPct: 98,
        topRowPct: 99,
        timelineHeightPx: 999,
      },
      { width: 1280, height: 800 },
    );
    assert.equal(clamped.timelineHeightPx, 416);
    assert.ok((clamped.topSplitPct / 100) * 1280 >= MIN_COL_PX);
    assert.ok(((100 - clamped.editorSplitPct) / 100) * 1280 >= MIN_COL_PX);
    const available = 800 - clamped.timelineHeightPx;
    assert.ok(((100 - clamped.topRowPct) / 100) * available >= MIN_EDITOR_ROW_PX);
  });
});

describe("Workspace Layout Persistence Helpers", () => {
  it("loads defaults when storage is missing or null", () => {
    assert.deepEqual(
      loadWorkspaceLayout({ width: 1280, height: 800 }, null),
      WORKSPACE_LAYOUT_PRESETS.balanced,
    );
    const empty = createMemoryStorage();
    assert.deepEqual(
      loadWorkspaceLayout({ width: 1280, height: 800 }, empty),
      WORKSPACE_LAYOUT_PRESETS.balanced,
    );
  });

  it("handles corrupt, non-object, partial, and invalid JSON gracefully", () => {
    const viewport = { width: 1280, height: 800 };

    const corrupt = createMemoryStorage({
      [WORKSPACE_LAYOUT_STORAGE_KEY]: "{not valid json",
    });
    assert.deepEqual(
      loadWorkspaceLayout(viewport, corrupt),
      WORKSPACE_LAYOUT_PRESETS.balanced,
    );

    const arr = createMemoryStorage({
      [WORKSPACE_LAYOUT_STORAGE_KEY]: "[1, 2, 3]",
    });
    assert.deepEqual(
      loadWorkspaceLayout(viewport, arr),
      WORKSPACE_LAYOUT_PRESETS.balanced,
    );

    const partial = createMemoryStorage({
      [WORKSPACE_LAYOUT_STORAGE_KEY]: JSON.stringify({
        topSplitPct: 40,
        editorSplitPct: "bad",
        timelineHeightPx: 10,
      }),
    });
    const loaded = loadWorkspaceLayout(viewport, partial);
    assert.equal(loaded.topSplitPct, 40);
    assert.equal(loaded.editorSplitPct, 50);
    assert.equal(loaded.topRowPct, 52);
    assert.equal(loaded.timelineHeightPx, MIN_TIMELINE_PX);
  });

  it("saves, applies presets, and resets cleanly", () => {
    const viewport = { width: 1280, height: 800 };
    const storage = createMemoryStorage();

    const custom = {
      topSplitPct: 42,
      editorSplitPct: 58,
      topRowPct: 46,
      timelineHeightPx: 260,
    };
    assert.equal(saveWorkspaceLayout(custom, storage), true);
    assert.deepEqual(loadWorkspaceLayout(viewport, storage), custom);

    const preset = applyWorkspaceLayoutPreset("timelineFocus", viewport, storage);
    assert.deepEqual(preset, getWorkspaceLayoutPreset("timelineFocus", viewport));
    assert.deepEqual(loadWorkspaceLayout(viewport, storage), preset);

    const reset = resetWorkspaceLayout(viewport, storage);
    assert.deepEqual(reset, WORKSPACE_LAYOUT_PRESETS.balanced);
    assert.equal(storage.getItem(WORKSPACE_LAYOUT_STORAGE_KEY), null);
  });

  it("never throws when storage methods throw SecurityError / QuotaExceededError", () => {
    const broken: WorkspaceLayoutStorageLike = {
      getItem() {
        throw new Error("SecurityError");
      },
      setItem() {
        throw new Error("QuotaExceededError");
      },
      removeItem() {
        throw new Error("SecurityError");
      },
    };
    assert.deepEqual(
      loadWorkspaceLayout({ width: 1280, height: 800 }, broken),
      WORKSPACE_LAYOUT_PRESETS.balanced,
    );
    assert.equal(saveWorkspaceLayout(DEFAULT_WORKSPACE_LAYOUT, broken), false);
    assert.deepEqual(
      resetWorkspaceLayout({ width: 1280, height: 800 }, broken),
      WORKSPACE_LAYOUT_PRESETS.balanced,
    );
  });
});
