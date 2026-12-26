export const UNBOUND_SHORTCUT = "none";

export type ShortcutGroup = "playback" | "navigation" | "editing" | "workflow";

export type ShortcutActionId =
  | "playPause"
  | "stepBack"
  | "stepForward"
  | "jumpBack"
  | "jumpForward"
  | "prevCue"
  | "nextCue"
  | "prevFlaggedCue"
  | "nextFlaggedCue"
  | "focusEditor"
  | "focusSearch"
  | "splitCue"
  | "mergeCue"
  | "deleteCue"
  | "markCueReviewed"
  | "undo"
  | "redo"
  | "toggleFollowPlayhead"
  | "fitCps"
  | "translateProject"
  | "saveProject"
  | "exportSubtitles";

export interface ShortcutActionDefinition {
  id: ShortcutActionId;
  group: ShortcutGroup;
  labelKey: string;
  defaultCombo: string;
  /** Whether the shortcut may fire while focus is inside an editable text field (only if it has a non-Shift modifier). */
  allowInTextInput: boolean;
}

export interface ShortcutEventLike {
  code?: string;
  key?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  repeat?: boolean;
  getModifierState?: (keyArg: string) => boolean;
}

export interface ShortcutValidationResult {
  valid: boolean;
  normalized: string;
  reason?:
    | "empty"
    | "invalid_format"
    | "modifier_only"
    | "duplicate_modifier"
    | "reserved"
    | "bare_key_unsafe";
}

export interface ValidateShortcutOptions {
  /** When true, rejects bare/Shift-only printable character keys that would hijack typing. */
  disallowBareTypingKeys?: boolean;
}

export interface ShortcutReassignmentResult {
  updated: Record<string, string>;
  reassignedActionIds: ShortcutActionId[];
}

export const STUDIO_SHORTCUT_DEFINITIONS: readonly ShortcutActionDefinition[] =
  Object.freeze([
    // Playback (5)
    {
      id: "playPause",
      group: "playback",
      labelKey: "shortcuts.actions.playPause",
      defaultCombo: "Space",
      allowInTextInput: false,
    },
    {
      id: "stepBack",
      group: "playback",
      labelKey: "shortcuts.actions.stepBack",
      defaultCombo: "ArrowLeft",
      allowInTextInput: false,
    },
    {
      id: "stepForward",
      group: "playback",
      labelKey: "shortcuts.actions.stepForward",
      defaultCombo: "ArrowRight",
      allowInTextInput: false,
    },
    {
      id: "jumpBack",
      group: "playback",
      labelKey: "shortcuts.actions.jumpBack",
      defaultCombo: "Shift+ArrowLeft",
      allowInTextInput: false,
    },
    {
      id: "jumpForward",
      group: "playback",
      labelKey: "shortcuts.actions.jumpForward",
      defaultCombo: "Shift+ArrowRight",
      allowInTextInput: false,
    },

    // Navigation (6)
    {
      id: "prevCue",
      group: "navigation",
      labelKey: "shortcuts.actions.prevCue",
      defaultCombo: "ArrowDown",
      allowInTextInput: false,
    },
    {
      id: "nextCue",
      group: "navigation",
      labelKey: "shortcuts.actions.nextCue",
      defaultCombo: "ArrowUp",
      allowInTextInput: false,
    },
    {
      id: "prevFlaggedCue",
      group: "navigation",
      labelKey: "shortcuts.actions.prevFlaggedCue",
      defaultCombo: "Alt+ArrowUp",
      allowInTextInput: true,
    },
    {
      id: "nextFlaggedCue",
      group: "navigation",
      labelKey: "shortcuts.actions.nextFlaggedCue",
      defaultCombo: "Alt+ArrowDown",
      allowInTextInput: true,
    },
    {
      id: "focusEditor",
      group: "navigation",
      labelKey: "shortcuts.actions.focusEditor",
      defaultCombo: "Alt+Digit2",
      allowInTextInput: true,
    },
    {
      id: "focusSearch",
      group: "navigation",
      labelKey: "shortcuts.actions.focusSearch",
      defaultCombo: "Mod+KeyF",
      allowInTextInput: true,
    },

    // Editing (6)
    {
      id: "splitCue",
      group: "editing",
      labelKey: "shortcuts.actions.splitCue",
      defaultCombo: "KeyC",
      allowInTextInput: false,
    },
    {
      id: "mergeCue",
      group: "editing",
      labelKey: "shortcuts.actions.mergeCue",
      defaultCombo: "Alt+KeyM",
      allowInTextInput: true,
    },
    {
      id: "deleteCue",
      group: "editing",
      labelKey: "shortcuts.actions.deleteCue",
      defaultCombo: "Alt+Backspace",
      allowInTextInput: true,
    },
    {
      id: "markCueReviewed",
      group: "editing",
      labelKey: "shortcuts.actions.markCueReviewed",
      defaultCombo: "Alt+Enter",
      allowInTextInput: true,
    },
    {
      id: "undo",
      group: "editing",
      labelKey: "shortcuts.actions.undo",
      defaultCombo: "Mod+KeyZ",
      allowInTextInput: false,
    },
    {
      id: "redo",
      group: "editing",
      labelKey: "shortcuts.actions.redo",
      defaultCombo: "Mod+KeyY",
      allowInTextInput: false,
    },

    // Workflow (5)
    {
      id: "toggleFollowPlayhead",
      group: "workflow",
      labelKey: "shortcuts.actions.toggleFollowPlayhead",
      defaultCombo: "Alt+KeyF",
      allowInTextInput: true,
    },
    {
      id: "fitCps",
      group: "workflow",
      labelKey: "shortcuts.actions.fitCps",
      defaultCombo: "Alt+KeyC",
      allowInTextInput: true,
    },
    {
      id: "translateProject",
      group: "workflow",
      labelKey: "shortcuts.actions.translateProject",
      defaultCombo: "Alt+KeyT",
      allowInTextInput: true,
    },
    {
      id: "saveProject",
      group: "workflow",
      labelKey: "shortcuts.actions.saveProject",
      defaultCombo: "Mod+KeyS",
      allowInTextInput: true,
    },
    {
      id: "exportSubtitles",
      group: "workflow",
      labelKey: "shortcuts.actions.exportSubtitles",
      defaultCombo: "Mod+KeyE",
      allowInTextInput: true,
    },
  ]);

export const SHORTCUT_DEFINITION_MAP: Readonly<
  Record<ShortcutActionId, ShortcutActionDefinition>
> = Object.freeze(
  STUDIO_SHORTCUT_DEFINITIONS.reduce(
    (acc, def) => {
      acc[def.id] = def;
      return acc;
    },
    {} as Record<ShortcutActionId, ShortcutActionDefinition>,
  ),
);

export const DEFAULT_SHORTCUT_MAP: Readonly<Record<ShortcutActionId, string>> =
  Object.freeze(
    STUDIO_SHORTCUT_DEFINITIONS.reduce(
      (acc, def) => {
        acc[def.id] = def.defaultCombo;
        return acc;
      },
      {} as Record<ShortcutActionId, string>,
    ),
  );

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "MetaLeft",
  "MetaRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "OSLeft",
  "OSRight",
  "Control",
  "Ctrl",
  "Meta",
  "Cmd",
  "Command",
  "Alt",
  "Option",
  "Shift",
  "Mod",
]);

const PUNCTUATION_KEY_TO_CODE: Readonly<Record<string, string>> = {
  ",": "Comma",
  ".": "Period",
  "/": "Slash",
  "\\": "Backslash",
  ";": "Semicolon",
  "'": "Quote",
  "[": "BracketLeft",
  "]": "BracketRight",
  "-": "Minus",
  "=": "Equal",
  "`": "Backquote",
  " ": "Space",
};

const SPECIAL_CODE_ALIASES: Readonly<Record<string, string>> = {
  space: "Space",
  spacebar: "Space",
  enter: "Enter",
  return: "Enter",
  numpadenter: "Enter",
  escape: "Escape",
  esc: "Escape",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  arrowup: "ArrowUp",
  up: "ArrowUp",
  arrowdown: "ArrowDown",
  down: "ArrowDown",
  arrowleft: "ArrowLeft",
  left: "ArrowLeft",
  arrowright: "ArrowRight",
  right: "ArrowRight",
  comma: "Comma",
  period: "Period",
  slash: "Slash",
  backslash: "Backslash",
  semicolon: "Semicolon",
  quote: "Quote",
  bracketleft: "BracketLeft",
  bracketright: "BracketRight",
  minus: "Minus",
  equal: "Equal",
  backquote: "Backquote",
};

const NUMPAD_DIGIT_TO_DIGIT: Readonly<Record<string, string>> = {
  Numpad0: "Digit0",
  Numpad1: "Digit1",
  Numpad2: "Digit2",
  Numpad3: "Digit3",
  Numpad4: "Digit4",
  Numpad5: "Digit5",
  Numpad6: "Digit6",
  Numpad7: "Digit7",
  Numpad8: "Digit8",
  Numpad9: "Digit9",
};

const RESERVED_COMBOS = new Set([
  // Browser / window / OS lifecycle
  "Mod+KeyQ",
  "Mod+KeyW",
  "Mod+KeyT",
  "Mod+KeyN",
  "Mod+Shift+KeyN",
  "Mod+Shift+KeyT",
  "Mod+Shift+KeyQ",
  "Mod+KeyR",
  "Mod+Shift+KeyR",
  "Mod+KeyL",
  "Mod+KeyP",
  "Mod+Tab",
  "Mod+Shift+Tab",
  "Alt+F4",
  "Alt+Tab",
  "Alt+Shift+Tab",
  "F5",
  "F11",
  "F12",
  // Standard clipboard / select-all
  "Mod+KeyC",
  "Mod+KeyV",
  "Mod+KeyX",
  "Mod+KeyA",
]);

const CODE_DISPLAY_LABELS: Readonly<Record<string, string>> = {
  Space: "Space",
  Enter: "Enter",
  Escape: "Esc",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Del",
  Insert: "Ins",
  Home: "Home",
  End: "End",
  PageUp: "PgUp",
  PageDown: "PgDn",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
};

const MAC_CODE_DISPLAY_LABELS: Readonly<Record<string, string>> = {
  ...CODE_DISPLAY_LABELS,
  Enter: "↩",
  Backspace: "⌫",
  Delete: "⌦",
  Tab: "⇥",
  Escape: "⎋",
};

const VALID_NON_PATTERN_CODES = new Set([
  ...Object.keys(CODE_DISPLAY_LABELS),
]);

function normalizeKeyCode(rawCode: string): string | null {
  if (rawCode === " ") {
    return "Space";
  }
  const trimmed = rawCode.trim();
  if (!trimmed || trimmed === "Unidentified") {
    return null;
  }

  if (trimmed in NUMPAD_DIGIT_TO_DIGIT) {
    return NUMPAD_DIGIT_TO_DIGIT[trimmed];
  }

  if (/^Key[A-Z]$/i.test(trimmed)) {
    return `Key${trimmed.slice(3).toUpperCase()}`;
  }
  if (/^Digit[0-9]$/.test(trimmed)) {
    return trimmed;
  }
  if (/^F(?:[1-9]|1[0-2])$/i.test(trimmed)) {
    return `F${trimmed.slice(1)}`;
  }

  const lower = trimmed.toLowerCase();
  if (lower in SPECIAL_CODE_ALIASES) {
    return SPECIAL_CODE_ALIASES[lower];
  }

  if (trimmed.length === 1) {
    const ch = trimmed;
    if (/^[a-zA-Z]$/.test(ch)) {
      return `Key${ch.toUpperCase()}`;
    }
    if (/^[0-9]$/.test(ch)) {
      return `Digit${ch}`;
    }
    if (ch in PUNCTUATION_KEY_TO_CODE) {
      return PUNCTUATION_KEY_TO_CODE[ch];
    }
  }

  return VALID_NON_PATTERN_CODES.has(trimmed) ? trimmed : null;
}

function resolveEventPhysicalCode(event: ShortcutEventLike): string | null {
  // Prefer physical KeyboardEvent.code so Serbian Cyrillic (ЉЊЕРТЗ) and QWERTZ match identically.
  if (event.code) {
    const fromCode = normalizeKeyCode(event.code);
    if (fromCode) {
      return fromCode;
    }
  }
  // Fallback only when code is absent/Unidentified (e.g. synthetic or on-screen keyboards).
  if (event.key) {
    return normalizeKeyCode(event.key);
  }
  return null;
}

function formatNormalizedCombo(
  hasMod: boolean,
  hasAlt: boolean,
  hasShift: boolean,
  keyCode: string,
): string {
  const parts: string[] = [];
  if (hasMod) parts.push("Mod");
  if (hasAlt) parts.push("Alt");
  if (hasShift) parts.push("Shift");
  parts.push(keyCode);
  return parts.join("+");
}

/**
 * Parses and canonicalizes a shortcut combo string (`Mod+Alt+Shift+<Code>`),
 * or returns `"none"` for unbound shortcuts. Returns `null` if invalid.
 */
export function normalizeShortcutCombo(combo: string): string | null {
  const trimmed = combo.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.toLowerCase() === UNBOUND_SHORTCUT) {
    return UNBOUND_SHORTCUT;
  }

  const tokens = trimmed
    .split("+")
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) {
    return null;
  }

  let hasMod = false;
  let hasAlt = false;
  let hasShift = false;
  let keyCode: string | null = null;

  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (
      lower === "mod" ||
      lower === "ctrl" ||
      lower === "control" ||
      lower === "cmd" ||
      lower === "command" ||
      lower === "meta"
    ) {
      if (hasMod) return null;
      hasMod = true;
    } else if (lower === "alt" || lower === "option") {
      if (hasAlt) return null;
      hasAlt = true;
    } else if (lower === "shift") {
      if (hasShift) return null;
      hasShift = true;
    } else {
      if (keyCode !== null || MODIFIER_CODES.has(token)) {
        return null;
      }
      const normalizedKey = normalizeKeyCode(token);
      if (!normalizedKey) {
        return null;
      }
      keyCode = normalizedKey;
    }
  }

  if (!keyCode) {
    return null;
  }
  return formatNormalizedCombo(hasMod, hasAlt, hasShift, keyCode);
}

/**
 * Returns true if the combo uses only a bare key (or Shift+key) with no `Mod`/`Alt`,
 * on a printable character key (`Key*`, `Digit*`, punctuation).
 */
export function isBareTypingKeyCombo(combo: string): boolean {
  const normalized = normalizeShortcutCombo(combo);
  if (!normalized || normalized === UNBOUND_SHORTCUT) {
    return false;
  }
  const parts = normalized.split("+");
  const hasMod = parts.includes("Mod");
  const hasAlt = parts.includes("Alt");
  if (hasMod || hasAlt) {
    return false;
  }
  const keyCode = parts[parts.length - 1];
  return (
    /^Key[A-Z]$/.test(keyCode) ||
    /^Digit[0-9]$/.test(keyCode) ||
    keyCode === "Comma" ||
    keyCode === "Period" ||
    keyCode === "Slash" ||
    keyCode === "Backslash" ||
    keyCode === "Semicolon" ||
    keyCode === "Quote" ||
    keyCode === "BracketLeft" ||
    keyCode === "BracketRight" ||
    keyCode === "Minus" ||
    keyCode === "Equal" ||
    keyCode === "Backquote"
  );
}

/**
 * Returns true if the combo has a primary non-Shift modifier (`Mod` or `Alt`) so it
 * will not swallow plain character typing inside inputs/textareas.
 */
export function isShortcutSafeInTextInput(combo: string): boolean {
  const normalized = normalizeShortcutCombo(combo);
  if (!normalized || normalized === UNBOUND_SHORTCUT) {
    return false;
  }
  const parts = normalized.split("+");
  return parts.includes("Mod") || parts.includes("Alt");
}

/**
 * Validates a shortcut combo string against syntax, modifier-only, reserved OS/browser
 * chords, and optional strict bare-typing-key rejection.
 */
export function validateShortcutCombo(
  combo: string,
  options?: ValidateShortcutOptions,
): ShortcutValidationResult {
  const trimmed = combo.trim();
  if (!trimmed) {
    return { valid: false, normalized: "", reason: "empty" };
  }
  if (trimmed.toLowerCase() === UNBOUND_SHORTCUT) {
    return { valid: true, normalized: UNBOUND_SHORTCUT };
  }

  const tokens = trimmed
    .split("+")
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) {
    return { valid: false, normalized: "", reason: "empty" };
  }

  let hasMod = false;
  let hasAlt = false;
  let hasShift = false;
  let keyCode: string | null = null;

  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (
      lower === "mod" ||
      lower === "ctrl" ||
      lower === "control" ||
      lower === "cmd" ||
      lower === "command" ||
      lower === "meta"
    ) {
      if (hasMod) {
        return { valid: false, normalized: "", reason: "duplicate_modifier" };
      }
      hasMod = true;
    } else if (lower === "alt" || lower === "option") {
      if (hasAlt) {
        return { valid: false, normalized: "", reason: "duplicate_modifier" };
      }
      hasAlt = true;
    } else if (lower === "shift") {
      if (hasShift) {
        return { valid: false, normalized: "", reason: "duplicate_modifier" };
      }
      hasShift = true;
    } else {
      if (MODIFIER_CODES.has(token)) {
        return { valid: false, normalized: "", reason: "modifier_only" };
      }
      if (keyCode !== null) {
        return { valid: false, normalized: "", reason: "invalid_format" };
      }
      const normalizedKey = normalizeKeyCode(token);
      if (!normalizedKey) {
        return { valid: false, normalized: "", reason: "invalid_format" };
      }
      keyCode = normalizedKey;
    }
  }

  if (!keyCode) {
    return { valid: false, normalized: "", reason: "modifier_only" };
  }

  const normalized = formatNormalizedCombo(hasMod, hasAlt, hasShift, keyCode);

  if (RESERVED_COMBOS.has(normalized)) {
    return { valid: false, normalized, reason: "reserved" };
  }

  if (options?.disallowBareTypingKeys && isBareTypingKeyCombo(normalized)) {
    return { valid: false, normalized, reason: "bare_key_unsafe" };
  }

  return { valid: true, normalized };
}

/**
 * Extracts a canonical shortcut combo from a live KeyboardEvent (using physical `event.code`
 * first so Serbian Cyrillic `ЉЊЕРТЗ` produces canonical `Key*` codes).
 * Returns `null` when composing via IME or when only modifier keys are pressed.
 */
export function recordShortcutFromEvent(
  event: ShortcutEventLike,
): string | null {
  if (event.isComposing) {
    return null;
  }
  if (event.code && MODIFIER_CODES.has(event.code)) {
    return null;
  }
  if (!event.code && event.key && MODIFIER_CODES.has(event.key)) {
    return null;
  }
  const keyCode = resolveEventPhysicalCode(event);
  if (!keyCode) {
    return null;
  }
  const hasAltGraph = Boolean(event.getModifierState?.("AltGraph"));
  const hasMod = !hasAltGraph && Boolean(event.ctrlKey || event.metaKey);
  const hasAlt = !hasAltGraph && Boolean(event.altKey);
  const hasShift = Boolean(event.shiftKey);
  return formatNormalizedCombo(hasMod, hasAlt, hasShift, keyCode);
}

/**
 * Matches a KeyboardEvent against a configured shortcut combo using physical `event.code`
 * first (resilient to Serbian Cyrillic `ЉЊЕРТЗ` and QWERTZ layouts).
 */
export function matchesShortcutEvent(
  combo: string,
  event: ShortcutEventLike,
): boolean {
  if (event.isComposing) {
    return false;
  }
  const normalized = normalizeShortcutCombo(combo);
  if (!normalized || normalized === UNBOUND_SHORTCUT) {
    return false;
  }

  const parts = normalized.split("+");
  const wantMod = parts.includes("Mod");
  const wantAlt = parts.includes("Alt");
  const wantShift = parts.includes("Shift");
  const wantCode = parts[parts.length - 1];

  const hasAltGraph = Boolean(event.getModifierState?.("AltGraph"));
  const hasMod = !hasAltGraph && Boolean(event.ctrlKey || event.metaKey);
  const hasAlt = !hasAltGraph && Boolean(event.altKey);
  const hasShift = Boolean(event.shiftKey);

  if (hasMod !== wantMod || hasAlt !== wantAlt || hasShift !== wantShift) {
    return false;
  }

  const eventCode = resolveEventPhysicalCode(event);
  return eventCode === wantCode;
}

/**
 * Resolves the effective shortcut map by merging user overrides onto `DEFAULT_SHORTCUT_MAP`.
 * Preserves `"none"` unbound entries and ignores invalid override strings.
 */
export function resolveEffectiveShortcuts(
  overrides?: Readonly<Record<string, string>> | null,
): Record<ShortcutActionId, string> {
  const effective: Record<ShortcutActionId, string> = {
    ...DEFAULT_SHORTCUT_MAP,
  };
  if (!overrides) {
    return effective;
  }
  for (const def of STUDIO_SHORTCUT_DEFINITIONS) {
    const raw = overrides[def.id];
    if (typeof raw === "string") {
      const normalized = normalizeShortcutCombo(raw);
      if (normalized) {
        effective[def.id] = normalized;
      }
    }
  }
  return effective;
}

/**
 * Checks whether a specific studio action matches the keyboard event, enforcing
 * text-input safety when focus is inside an editable control (`input`/`textarea`/`contenteditable`).
 */
export function matchesStudioAction(
  actionId: ShortcutActionId,
  event: ShortcutEventLike,
  overrides?: Readonly<Record<string, string>> | null,
  inEditable = false,
): boolean {
  const effective = resolveEffectiveShortcuts(overrides);
  const combo = effective[actionId];
  if (!combo || combo === UNBOUND_SHORTCUT) {
    return false;
  }
  if (inEditable) {
    const def = SHORTCUT_DEFINITION_MAP[actionId];
    if (!def.allowInTextInput || !isShortcutSafeInTextInput(combo)) {
      return false;
    }
  }
  return matchesShortcutEvent(combo, event);
}

/**
 * Assigns `newCombo` (or `"none"`) to `actionId`, automatically unbinding any conflicting
 * studio actions that previously held the same effective combo.
 * Returns a sparse overrides map (entries equal to default are omitted, unbound defaults
 * are explicitly stored as `"none"`).
 */
export function assignShortcutWithConflictResolution(
  currentOverrides: Readonly<Record<string, string>>,
  actionId: ShortcutActionId,
  newCombo: string,
): ShortcutReassignmentResult {
  const normalized = normalizeShortcutCombo(newCombo);
  if (!normalized) {
    return {
      updated: { ...currentOverrides },
      reassignedActionIds: [],
    };
  }

  const effective = resolveEffectiveShortcuts(currentOverrides);
  const reassignedActionIds: ShortcutActionId[] = [];

  if (normalized !== UNBOUND_SHORTCUT) {
    for (const def of STUDIO_SHORTCUT_DEFINITIONS) {
      if (def.id !== actionId && effective[def.id] === normalized) {
        effective[def.id] = UNBOUND_SHORTCUT;
        reassignedActionIds.push(def.id);
      }
    }
  }

  effective[actionId] = normalized;

  const updated: Record<string, string> = {};
  for (const def of STUDIO_SHORTCUT_DEFINITIONS) {
    const value = effective[def.id];
    if (value !== def.defaultCombo) {
      updated[def.id] = value;
    }
  }

  return { updated, reassignedActionIds };
}

/**
 * Formats a shortcut combo string for human-readable UI display.
 * Uses `⌘`/`⌥`/`⇧` on macOS and `Ctrl`/`Alt`/`Shift` on Windows/Linux.
 */
export function formatShortcutForDisplay(combo: string, isMac = false): string {
  const normalized = normalizeShortcutCombo(combo);
  if (!normalized || normalized === UNBOUND_SHORTCUT) {
    return "";
  }

  const parts = normalized.split("+");
  const hasMod = parts.includes("Mod");
  const hasAlt = parts.includes("Alt");
  const hasShift = parts.includes("Shift");
  const keyCode = parts[parts.length - 1];

  const labels = isMac ? MAC_CODE_DISPLAY_LABELS : CODE_DISPLAY_LABELS;
  let keyDisplay = labels[keyCode];
  if (!keyDisplay) {
    if (keyCode.startsWith("Key")) {
      keyDisplay = keyCode.slice(3);
    } else if (keyCode.startsWith("Digit")) {
      keyDisplay = keyCode.slice(5);
    } else {
      keyDisplay = keyCode;
    }
  }

  const displayParts: string[] = [];
  if (isMac) {
    if (hasMod) displayParts.push("⌘");
    if (hasAlt) displayParts.push("⌥");
    if (hasShift) displayParts.push("⇧");
    displayParts.push(keyDisplay);
    return displayParts.join("");
  }

  if (hasMod) displayParts.push("Ctrl");
  if (hasAlt) displayParts.push("Alt");
  if (hasShift) displayParts.push("Shift");
  displayParts.push(keyDisplay);
  return displayParts.join("+");
}
