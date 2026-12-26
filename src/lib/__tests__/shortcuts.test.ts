// @ts-ignore Node built-in test runner without @types/node
import { describe, it } from "node:test";
// @ts-ignore Node built-in strict assert without @types/node
import assert from "node:assert/strict";

import {
  DEFAULT_SHORTCUT_MAP,
  STUDIO_SHORTCUT_DEFINITIONS,
  UNBOUND_SHORTCUT,
  assignShortcutWithConflictResolution,
  formatShortcutForDisplay,
  isBareTypingKeyCombo,
  isShortcutSafeInTextInput,
  matchesShortcutEvent,
  matchesStudioAction,
  normalizeShortcutCombo,
  recordShortcutFromEvent,
  resolveEffectiveShortcuts,
  validateShortcutCombo,
} from "../shortcuts.ts";

describe("Studio Shortcut Definitions", () => {
  it("defines exactly 22 unique studio actions with valid non-conflicting defaults", () => {
    assert.equal(STUDIO_SHORTCUT_DEFINITIONS.length, 22);

    const seenIds = new Set<string>();
    const seenDefaults = new Set<string>();

    for (const def of STUDIO_SHORTCUT_DEFINITIONS) {
      assert.equal(seenIds.has(def.id), false, `Duplicate action id: ${def.id}`);
      seenIds.add(def.id);

      assert.ok(def.labelKey.startsWith("shortcuts.actions."));
      assert.ok(["playback", "navigation", "editing", "workflow"].includes(def.group));

      const validation = validateShortcutCombo(def.defaultCombo);
      assert.equal(
        validation.valid,
        true,
        `Default combo invalid for ${def.id}: ${def.defaultCombo} (${validation.reason})`,
      );
      assert.equal(
        seenDefaults.has(validation.normalized),
        false,
        `Duplicate default combo ${validation.normalized} for ${def.id}`,
      );
      seenDefaults.add(validation.normalized);
    }
  });
});

describe("Physical KeyboardEvent.code Matching & Serbian Cyrillic Resilience", () => {
  it("matches physical codes even when layout emits Serbian Cyrillic characters (ЉЊЕРТЗ)", () => {
    // Physical C on Serbian Cyrillic emits key "ц" with code "KeyC"
    assert.equal(
      matchesShortcutEvent("KeyC", { code: "KeyC", key: "ц" }),
      true,
    );
    // Physical S with Ctrl emits key "с" with code "KeyS"
    assert.equal(
      matchesShortcutEvent("Mod+KeyS", {
        code: "KeyS",
        key: "с",
        ctrlKey: true,
      }),
      true,
    );
    // Physical Z with Ctrl emits key "џ" on Serbian Cyrillic or "y" on QWERTZ
    assert.equal(
      matchesShortcutEvent("Mod+KeyZ", {
        code: "KeyZ",
        key: "џ",
        ctrlKey: true,
      }),
      true,
    );
    // Physical M with Alt emits key "м"
    assert.equal(
      matchesShortcutEvent("Alt+KeyM", {
        code: "KeyM",
        key: "м",
        altKey: true,
      }),
      true,
    );
    // Physical F with Meta (macOS Cmd) emits Cyrillic "ф"
    assert.equal(
      matchesShortcutEvent("Mod+KeyF", {
        code: "KeyF",
        key: "ф",
        metaKey: true,
      }),
      true,
    );
    // Physical E with Ctrl emits Cyrillic "е"
    assert.equal(
      matchesShortcutEvent("Mod+KeyE", {
        code: "KeyE",
        key: "е",
        ctrlKey: true,
      }),
      true,
    );
  });

  it("falls back to event.key only when event.code is empty or Unidentified", () => {
    assert.equal(
      matchesShortcutEvent("Space", { code: "", key: " " }),
      true,
    );
    assert.equal(
      matchesShortcutEvent("Space", { code: "Unidentified", key: " " }),
      true,
    );
    assert.equal(
      matchesShortcutEvent("KeyC", { code: "Unidentified", key: "c" }),
      true,
    );
  });

  it("ignores IME composition events and AltGraph combos", () => {
    assert.equal(
      matchesShortcutEvent("Mod+KeyS", {
        code: "KeyS",
        key: "с",
        ctrlKey: true,
        isComposing: true,
      }),
      false,
    );
    assert.equal(
      recordShortcutFromEvent({
        code: "KeyQ",
        key: "\\",
        ctrlKey: true,
        altKey: true,
        getModifierState: (m) => m === "AltGraph",
      }),
      "KeyQ",
    );
    assert.equal(
      matchesShortcutEvent("Mod+Alt+KeyQ", {
        code: "KeyQ",
        key: "\\",
        ctrlKey: true,
        altKey: true,
        getModifierState: (m) => m === "AltGraph",
      }),
      false,
    );
  });

  it("records canonical combos using physical code for Serbian Cyrillic keys", () => {
    assert.equal(
      recordShortcutFromEvent({ code: "KeyZ", key: "ж", ctrlKey: true }),
      "Mod+KeyZ",
    );
    assert.equal(
      recordShortcutFromEvent({
        code: "Enter",
        key: "Enter",
        altKey: true,
      }),
      "Alt+Enter",
    );
    assert.equal(
      recordShortcutFromEvent({ code: "ControlLeft", key: "Control", ctrlKey: true }),
      null,
    );
    assert.equal(
      recordShortcutFromEvent({ code: "KeyA", key: "а", isComposing: true }),
      null,
    );
  });

  it("normalizes aliases and treats unbound 'none' consistently", () => {
    assert.equal(normalizeShortcutCombo("Ctrl+Shift+z"), "Mod+Shift+KeyZ");
    assert.equal(normalizeShortcutCombo("Cmd+s"), "Mod+KeyS");
    assert.equal(normalizeShortcutCombo("Option+1"), "Alt+Digit1");
    assert.equal(normalizeShortcutCombo("NONE"), UNBOUND_SHORTCUT);
    assert.equal(matchesShortcutEvent("none", { code: "Space", key: " " }), false);
  });
});

describe("Validation, Reserved Keys & Text-Input Safety", () => {
  it("rejects modifier-only, empty, duplicate modifiers, and invalid combos", () => {
    assert.equal(validateShortcutCombo("").reason, "empty");
    assert.equal(validateShortcutCombo("Mod+Shift").reason, "modifier_only");
    assert.equal(validateShortcutCombo("ControlLeft").reason, "modifier_only");
    assert.equal(
      validateShortcutCombo("Ctrl+Cmd+KeyS").reason,
      "duplicate_modifier",
    );
    assert.equal(
      validateShortcutCombo("Mod+NotARealKey").reason,
      "invalid_format",
    );
    assert.deepEqual(validateShortcutCombo("none"), {
      valid: true,
      normalized: "none",
    });
  });

  it("rejects reserved OS/browser/clipboard combos", () => {
    for (const reserved of [
      "Mod+KeyQ",
      "Mod+KeyW",
      "Mod+KeyT",
      "Mod+KeyN",
      "Mod+KeyR",
      "Mod+KeyC",
      "Mod+KeyV",
      "Mod+KeyX",
      "Mod+KeyA",
      "Alt+F4",
      "F5",
      "F12",
    ]) {
      const res = validateShortcutCombo(reserved);
      assert.equal(res.valid, false, `Expected reserved rejection for ${reserved}`);
      assert.equal(res.reason, "reserved");
    }
  });

  it("detects bare typing keys and prevents hijacking typing inside text inputs", () => {
    assert.equal(isBareTypingKeyCombo("KeyA"), true);
    assert.equal(isBareTypingKeyCombo("Shift+KeyA"), true);
    assert.equal(isBareTypingKeyCombo("Digit1"), true);
    assert.equal(isBareTypingKeyCombo("Comma"), true);
    assert.equal(isBareTypingKeyCombo("Space"), false);
    assert.equal(isBareTypingKeyCombo("Mod+KeyS"), false);
    assert.equal(isBareTypingKeyCombo("Alt+KeyM"), false);

    assert.equal(
      validateShortcutCombo("KeyA", { disallowBareTypingKeys: true }).reason,
      "bare_key_unsafe",
    );
    assert.equal(
      validateShortcutCombo("Alt+KeyA", { disallowBareTypingKeys: true }).valid,
      true,
    );

    assert.equal(isShortcutSafeInTextInput("KeyC"), false);
    assert.equal(isShortcutSafeInTextInput("Space"), false);
    assert.equal(isShortcutSafeInTextInput("Mod+KeyS"), true);
    assert.equal(isShortcutSafeInTextInput("Alt+Enter"), true);

    // Inside editable field: bare splitCue and Mod+Z undo must not fire; Mod+S and Alt+Enter may fire.
    assert.equal(
      matchesStudioAction("splitCue", { code: "KeyC", key: "ц" }, {}, true),
      false,
    );
    assert.equal(
      matchesStudioAction(
        "undo",
        { code: "KeyZ", key: "z", ctrlKey: true },
        {},
        true,
      ),
      false,
    );
    assert.equal(
      matchesStudioAction(
        "saveProject",
        { code: "KeyS", key: "с", ctrlKey: true },
        {},
        true,
      ),
      true,
    );
    assert.equal(
      matchesStudioAction(
        "markCueReviewed",
        { code: "Enter", key: "Enter", altKey: true },
        {},
        true,
      ),
      true,
    );
    // Even if user rebinds saveProject to bare KeyS, it MUST NOT fire inside an input!
    assert.equal(
      matchesStudioAction(
        "saveProject",
        { code: "KeyS", key: "s" },
        { saveProject: "KeyS" },
        true,
      ),
      false,
    );
  });
});

describe("Conflict Reassignment & Display Formatting", () => {
  it("reassigns conflicting default actions to 'none' and returns sparse overrides", () => {
    const res = assignShortcutWithConflictResolution({}, "splitCue", "Mod+KeyS");
    assert.deepEqual(res.reassignedActionIds, ["saveProject"]);
    assert.equal(res.updated.splitCue, "Mod+KeyS");
    assert.equal(res.updated.saveProject, "none");

    const effective = resolveEffectiveShortcuts(res.updated);
    assert.equal(effective.splitCue, "Mod+KeyS");
    assert.equal(effective.saveProject, "none");
    assert.equal(effective.playPause, DEFAULT_SHORTCUT_MAP.playPause);
  });

  it("omits overrides when rebinding an action back to its own default", () => {
    const first = assignShortcutWithConflictResolution({}, "splitCue", "Alt+KeyX");
    assert.equal(first.updated.splitCue, "Alt+KeyX");

    const restored = assignShortcutWithConflictResolution(
      first.updated,
      "splitCue",
      "KeyC",
    );
    assert.deepEqual(restored.reassignedActionIds, []);
    assert.equal("splitCue" in restored.updated, false);
  });

  it("supports unbinding an action directly to 'none'", () => {
    const res = assignShortcutWithConflictResolution({}, "fitCps", "none");
    assert.deepEqual(res.reassignedActionIds, []);
    assert.equal(res.updated.fitCps, "none");
    assert.equal(resolveEffectiveShortcuts(res.updated).fitCps, "none");
  });

  it("formats combos cleanly for Windows/Linux and macOS", () => {
    assert.equal(formatShortcutForDisplay("none"), "");
    assert.equal(formatShortcutForDisplay("Mod+Shift+KeyZ", false), "Ctrl+Shift+Z");
    assert.equal(formatShortcutForDisplay("Mod+Shift+KeyZ", true), "⌘⇧Z");
    assert.equal(formatShortcutForDisplay("Alt+Digit2", false), "Alt+2");
    assert.equal(formatShortcutForDisplay("Alt+Digit2", true), "⌥2");
    assert.equal(formatShortcutForDisplay("Alt+ArrowDown", false), "Alt+↓");
    assert.equal(formatShortcutForDisplay("Alt+Enter", true), "⌥↩");
    assert.equal(formatShortcutForDisplay("Alt+Backspace", true), "⌥⌫");
    assert.equal(formatShortcutForDisplay("Space", false), "Space");
  });
});
