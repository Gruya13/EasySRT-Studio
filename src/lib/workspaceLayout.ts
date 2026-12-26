export const WORKSPACE_LAYOUT_STORAGE_KEY = "easysrt.workspaceLayout.v1";

export const MIN_TOP_ROW_PX = 165;
export const MIN_EDITOR_ROW_PX = 155;
export const MIN_TIMELINE_PX = 152;
export const MIN_MAX_TIMELINE_PX = 180;
export const MAX_TIMELINE_HEIGHT_RATIO = 0.52;
export const MIN_COL_PX = 320;
export const COL_CLAMP_MIN_VIEWPORT_WIDTH = 860;

export interface WorkspaceLayoutState {
  /** Split percentage for the top row (FilesPanel vs SettingsPanel). */
  topSplitPct: number;
  /** Split percentage for the dual editor band (Original vs Prevod). */
  editorSplitPct: number;
  /** Percentage of non-timeline workspace height allocated to the top row. */
  topRowPct: number;
  /** Fixed pixel height of the bottom waveform timeline panel. */
  timelineHeightPx: number;
}

export interface WorkspaceViewport {
  width: number;
  height: number;
}

export type WorkspaceLayoutPresetId =
  | "balanced"
  | "editorFocus"
  | "timelineFocus";

export type WorkspaceLayoutStorageLike = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

export const WORKSPACE_LAYOUT_PRESETS: Readonly<
  Record<WorkspaceLayoutPresetId, WorkspaceLayoutState>
> = Object.freeze({
  balanced: Object.freeze({
    topSplitPct: 50,
    editorSplitPct: 50,
    topRowPct: 52,
    timelineHeightPx: 232,
  }),
  editorFocus: Object.freeze({
    topSplitPct: 45,
    editorSplitPct: 50,
    topRowPct: 38,
    timelineHeightPx: 176,
  }),
  timelineFocus: Object.freeze({
    topSplitPct: 50,
    editorSplitPct: 50,
    topRowPct: 42,
    timelineHeightPx: 300,
  }),
});

export const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayoutState =
  WORKSPACE_LAYOUT_PRESETS.balanced;

const DEFAULT_FALLBACK_VIEWPORT: WorkspaceViewport = {
  width: 1280,
  height: 800,
};

function clamp(value: number, min: number, max: number): number {
  if (min > max) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function roundPct(value: number): number {
  return Math.round(value * 100) / 100;
}

function ceilPct(value: number): number {
  return Math.ceil(value * 100) / 100;
}

function floorPct(value: number): number {
  return Math.floor(value * 100) / 100;
}

function getDefaultStorage(): WorkspaceLayoutStorageLike | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Computes the maximum permitted timeline height in pixels for a given viewport height:
 * `Math.max(180, Math.floor(height * 0.52))`.
 */
export function getMaxTimelinePx(viewportHeight: number): number {
  const safeHeight =
    Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0;
  return Math.max(
    MIN_MAX_TIMELINE_PX,
    Math.floor(safeHeight * MAX_TIMELINE_HEIGHT_RATIO),
  );
}

/**
 * Clamps a timeline panel height against `[MIN_TIMELINE_PX, getMaxTimelinePx(height)]`.
 */
export function clampTimelineHeightPx(
  heightPx: number,
  viewportHeight: number = DEFAULT_FALLBACK_VIEWPORT.height,
): number {
  const raw = finiteOr(heightPx, DEFAULT_WORKSPACE_LAYOUT.timelineHeightPx);
  const maxPx = getMaxTimelinePx(viewportHeight);
  return Math.round(clamp(raw, MIN_TIMELINE_PX, maxPx));
}

/**
 * Clamps a horizontal column split percentage (`topSplitPct` or `editorSplitPct`).
 * When `viewportWidth >= 860`, enforces `MIN_COL_PX` (320px) on both panes.
 */
export function clampColSplitPct(
  splitPct: number,
  viewportWidth: number = DEFAULT_FALLBACK_VIEWPORT.width,
  fallbackPct: number = 50,
): number {
  const raw = finiteOr(splitPct, fallbackPct);
  if (
    Number.isFinite(viewportWidth) &&
    viewportWidth >= COL_CLAMP_MIN_VIEWPORT_WIDTH
  ) {
    const minPct = ceilPct((MIN_COL_PX / viewportWidth) * 100);
    const maxPct = floorPct(100 - minPct);
    if (minPct > maxPct) {
      return 50;
    }
    return roundPct(clamp(raw, minPct, maxPct));
  }
  return roundPct(clamp(raw, 20, 80));
}

/**
 * Clamps the vertical split percentage allocated to the top row out of the
 * remaining non-timeline height, respecting `MIN_TOP_ROW_PX` and `MIN_EDITOR_ROW_PX`.
 */
export function clampTopRowPct(
  topRowPct: number,
  viewportHeight: number = DEFAULT_FALLBACK_VIEWPORT.height,
  timelineHeightPx: number = DEFAULT_WORKSPACE_LAYOUT.timelineHeightPx,
): number {
  const raw = finiteOr(topRowPct, DEFAULT_WORKSPACE_LAYOUT.topRowPct);
  const clampedTimeline = clampTimelineHeightPx(
    timelineHeightPx,
    viewportHeight,
  );
  const safeHeight =
    Number.isFinite(viewportHeight) && viewportHeight > 0
      ? viewportHeight
      : DEFAULT_FALLBACK_VIEWPORT.height;
  const availablePx = Math.max(0, safeHeight - clampedTimeline);
  const minCombinedPx = MIN_TOP_ROW_PX + MIN_EDITOR_ROW_PX;

  if (availablePx < minCombinedPx) {
    return roundPct((MIN_TOP_ROW_PX / minCombinedPx) * 100);
  }

  const minPct = ceilPct((MIN_TOP_ROW_PX / availablePx) * 100);
  const maxPct = floorPct(
    ((availablePx - MIN_EDITOR_ROW_PX) / availablePx) * 100,
  );
  if (minPct > maxPct) {
    return roundPct((MIN_TOP_ROW_PX / minCombinedPx) * 100);
  }
  return roundPct(clamp(raw, minPct, maxPct));
}

/**
 * Clamps a complete or partial workspace layout state against the given viewport dimensions.
 */
export function clampWorkspaceLayout(
  layout: Partial<WorkspaceLayoutState> | null | undefined,
  viewport?: Partial<WorkspaceViewport>,
): WorkspaceLayoutState {
  const width = finiteOr(viewport?.width, DEFAULT_FALLBACK_VIEWPORT.width);
  const height = finiteOr(viewport?.height, DEFAULT_FALLBACK_VIEWPORT.height);

  const timelineHeightPx = clampTimelineHeightPx(
    finiteOr(
      layout?.timelineHeightPx,
      DEFAULT_WORKSPACE_LAYOUT.timelineHeightPx,
    ),
    height,
  );

  return {
    topSplitPct: clampColSplitPct(
      finiteOr(layout?.topSplitPct, DEFAULT_WORKSPACE_LAYOUT.topSplitPct),
      width,
      DEFAULT_WORKSPACE_LAYOUT.topSplitPct,
    ),
    editorSplitPct: clampColSplitPct(
      finiteOr(layout?.editorSplitPct, DEFAULT_WORKSPACE_LAYOUT.editorSplitPct),
      width,
      DEFAULT_WORKSPACE_LAYOUT.editorSplitPct,
    ),
    topRowPct: clampTopRowPct(
      finiteOr(layout?.topRowPct, DEFAULT_WORKSPACE_LAYOUT.topRowPct),
      height,
      timelineHeightPx,
    ),
    timelineHeightPx,
  };
}

/**
 * Returns a clamped copy of the requested built-in layout preset.
 */
export function getWorkspaceLayoutPreset(
  presetId: WorkspaceLayoutPresetId,
  viewport?: Partial<WorkspaceViewport>,
): WorkspaceLayoutState {
  return clampWorkspaceLayout(WORKSPACE_LAYOUT_PRESETS[presetId], viewport);
}

/**
 * Identifies which built-in preset closely matches `layout`, or `"custom"`.
 */
export function detectWorkspaceLayoutPreset(
  layout: WorkspaceLayoutState,
): WorkspaceLayoutPresetId | "custom" {
  const presetEntries = Object.entries(WORKSPACE_LAYOUT_PRESETS) as Array<
    [WorkspaceLayoutPresetId, WorkspaceLayoutState]
  >;
  for (const [id, preset] of presetEntries) {
    if (
      Math.abs(layout.topSplitPct - preset.topSplitPct) <= 0.5 &&
      Math.abs(layout.editorSplitPct - preset.editorSplitPct) <= 0.5 &&
      Math.abs(layout.topRowPct - preset.topRowPct) <= 0.5 &&
      Math.abs(layout.timelineHeightPx - preset.timelineHeightPx) <= 1
    ) {
      return id;
    }
  }
  return "custom";
}

/**
 * Loads and clamps the saved workspace layout from localStorage.
 * Resilient to missing, corrupt, non-object, partial, or inaccessible storage.
 */
export function loadWorkspaceLayout(
  viewport?: Partial<WorkspaceViewport>,
  storage: WorkspaceLayoutStorageLike | null = getDefaultStorage(),
): WorkspaceLayoutState {
  if (!storage) {
    return clampWorkspaceLayout(DEFAULT_WORKSPACE_LAYOUT, viewport);
  }
  try {
    const raw = storage.getItem(WORKSPACE_LAYOUT_STORAGE_KEY);
    if (!raw) {
      return clampWorkspaceLayout(DEFAULT_WORKSPACE_LAYOUT, viewport);
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return clampWorkspaceLayout(DEFAULT_WORKSPACE_LAYOUT, viewport);
    }
    const record = parsed as Record<string, unknown>;
    return clampWorkspaceLayout(
      {
        topSplitPct: record.topSplitPct as number,
        editorSplitPct: record.editorSplitPct as number,
        topRowPct: record.topRowPct as number,
        timelineHeightPx: record.timelineHeightPx as number,
      },
      viewport,
    );
  } catch {
    return clampWorkspaceLayout(DEFAULT_WORKSPACE_LAYOUT, viewport);
  }
}

/**
 * Persists a workspace layout state to localStorage. Returns `true` on success.
 */
export function saveWorkspaceLayout(
  layout: WorkspaceLayoutState,
  storage: WorkspaceLayoutStorageLike | null = getDefaultStorage(),
): boolean {
  if (!storage) {
    return false;
  }
  try {
    storage.setItem(WORKSPACE_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    return true;
  } catch {
    return false;
  }
}

/**
 * Clears the stored workspace layout and returns the clamped default preset.
 */
export function resetWorkspaceLayout(
  viewport?: Partial<WorkspaceViewport>,
  storage: WorkspaceLayoutStorageLike | null = getDefaultStorage(),
): WorkspaceLayoutState {
  if (storage) {
    try {
      storage.removeItem(WORKSPACE_LAYOUT_STORAGE_KEY);
    } catch {
      // Ignore storage access/quota errors.
    }
  }
  return clampWorkspaceLayout(DEFAULT_WORKSPACE_LAYOUT, viewport);
}

/**
 * Applies a named preset, saves it to localStorage, and returns the clamped state.
 */
export function applyWorkspaceLayoutPreset(
  presetId: WorkspaceLayoutPresetId,
  viewport?: Partial<WorkspaceViewport>,
  storage: WorkspaceLayoutStorageLike | null = getDefaultStorage(),
): WorkspaceLayoutState {
  const next = getWorkspaceLayoutPreset(presetId, viewport);
  saveWorkspaceLayout(next, storage);
  return next;
}
