export type ShortcutAction = "search" | "create" | "submit" | null;

type ShortcutEvent = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  target: { tagName?: string; isContentEditable?: boolean } | null;
};

const TYPING_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/** Which register shortcut (if any) a key press means. Pure so it can be tested without a browser. */
export function shortcutAction(event: ShortcutEvent, dialogOpen: boolean): ShortcutAction {
  if (event.repeat || event.isComposing || event.defaultPrevented) return null;
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && dialogOpen) return "submit";
  if (dialogOpen || event.ctrlKey || event.metaKey || event.altKey) return null;
  const target = event.target;
  if (target && (TYPING_TAGS.has(target.tagName ?? "") || target.isContentEditable)) return null;
  if (event.key === "/") return "search";
  if (event.key === "n" || event.key === "N") return "create";
  return null;
}
