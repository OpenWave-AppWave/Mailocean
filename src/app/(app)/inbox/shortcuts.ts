export type Shortcut = "next" | "prev" | "handled" | "reply" | "help";

const KEYS: Record<string, Shortcut> = { j: "next", k: "prev", e: "handled", r: "reply", "?": "help" };
// Inputs that never take typed text: a focused checkbox (a filter) must not swallow j/k.
const NOT_TEXT: Record<string, true> = { checkbox: true, radio: true, button: true, submit: true, reset: true };

type Target = { tagName?: string; type?: string; isContentEditable?: boolean } | null;

/** True while the member is writing somewhere: shortcuts must not steal those keys. */
export function isTyping(target: Target): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === "INPUT") return !NOT_TEXT[target.type ?? "text"];
  return target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}

/** The Replies shortcut a key press means, or null (modifiers, IME composition, typing, already handled). */
export function shortcutFor(e: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
  defaultPrevented: boolean;
  target: EventTarget | Target;
}): Shortcut | null {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || isTyping(e.target as Target)) return null;
  return KEYS[e.key] ?? null;
}

/** The conversation j (step 1) or k (step -1) opens; with none open both start at the top. */
export function neighbour(ids: readonly string[], current: string | undefined, step: 1 | -1): string | undefined {
  const at = current === undefined ? -1 : ids.indexOf(current);
  return at === -1 ? ids[0] : ids[at + step];
}
