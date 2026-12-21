// Register keyboard shortcuts: "/" focuses search, "n" opens Create New, Ctrl+Enter submits a dialog.
import assert from "node:assert/strict";
import { shortcutAction } from "../../src/lib/shortcuts.ts";

const body = { tagName: "BODY" };
const key = (k: string, extra: object = {}, target: { tagName?: string; isContentEditable?: boolean } | null = body) =>
  ({ key: k, ctrlKey: false, metaKey: false, altKey: false, target, ...extra });

assert.equal(shortcutAction(key("/"), false), "search");
assert.equal(shortcutAction(key("n"), false), "create");
assert.equal(shortcutAction(key("N"), false), "create");

// never while typing
for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
  assert.equal(shortcutAction(key("/", {}, { tagName }), false), null, tagName);
  assert.equal(shortcutAction(key("n", {}, { tagName }), false), null, tagName);
}
assert.equal(shortcutAction(key("n", {}, { tagName: "DIV", isContentEditable: true }), false), null, "contenteditable");

// never with a modifier (Ctrl+N belongs to the browser)
assert.equal(shortcutAction(key("n", { ctrlKey: true }), false), null);
assert.equal(shortcutAction(key("/", { metaKey: true }), false), null);

// a dialog being open blocks the page shortcuts; Ctrl+Enter submits even from a field
assert.equal(shortcutAction(key("n"), true), null);
assert.equal(shortcutAction(key("/"), true), null);
assert.equal(shortcutAction(key("Enter", { ctrlKey: true }, { tagName: "INPUT" }), true), "submit");
assert.equal(shortcutAction(key("Enter", { ctrlKey: true }), false), null, "no submit without a dialog");
assert.equal(shortcutAction(key("Enter"), true), null, "plain Enter is not a shortcut");

// held keys, IME composition and already-handled events are ignored
assert.equal(shortcutAction(key("n", { repeat: true }), false), null, "key repeat");
assert.equal(shortcutAction(key("n", { isComposing: true }), false), null, "IME composition");
assert.equal(shortcutAction(key("/", { defaultPrevented: true }), false), null, "already handled");
assert.equal(shortcutAction(key("Enter", { ctrlKey: true, repeat: true }, { tagName: "INPUT" }), true), null, "held Ctrl+Enter");

console.log("shortcut tests passed");
