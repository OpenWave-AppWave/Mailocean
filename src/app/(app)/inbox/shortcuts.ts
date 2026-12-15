export type Shortcut = "next" | "prev" | "handled" | "reply" | "help";

const KEYS: Record<string, Shortcut> = { j: "next", k: "prev", e: "handled", r: "reply", "?": "help" };
// Inputs that never take typed text: a focused checkbox (a filter) must not swallow j/k.
const NOT_TEXT: Record<string, true> = { checkbox: true, radio: true, button: true, submit: true, reset: true };

type Target = { tagName?: string; type?: string; isContentEditable?: boolean; closest?: (selector: string) => unknown } | null;

/** Overlays that own the keyboard while focused: menus, dialogs, sheets, list boxes. */
export const OVERLAY = ':is([role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"])';
/** The shortcut help popover carries this attribute: inside it only `?` (close) still works. */
export const HELP = "[data-shortcut-help]";

/** True while the member is writing somewhere: shortcuts must not steal those keys. */
export function isTyping(target: Target): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === "INPUT") return !NOT_TEXT[target.type ?? "text"];
  return target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}

/**
 * The Replies shortcut a key press means, or null: modifiers, auto-repeat, IME composition, typing and already handled
 * keys never count. `overlayOpen`: some other menu or dialog is open (focus may still be on the page). `draft`: the
 * answer has unsent text, so nothing that leaves or closes the conversation may run.
 */
export function shortcutFor(
  e: {
    key: string;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    repeat?: boolean;
    isComposing?: boolean;
    defaultPrevented: boolean;
    target: EventTarget | Target;
  },
  state: { overlayOpen?: boolean; draft?: boolean } = {},
): Shortcut | null {
  const target = e.target as Target;
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.isComposing || isTyping(target)) return null;
  const action = KEYS[e.key] ?? null;
  if (!action || state.overlayOpen) return null;
  if (target?.closest?.(HELP)) return action === "help" ? action : null;
  if (target?.closest?.(OVERLAY)) return null;
  if (state.draft && action !== "reply" && action !== "help") return null;
  return action;
}

/** The conversation j (step 1) or k (step -1) opens; with none open both start at the top. */
export function neighbour(ids: readonly string[], current: string | undefined, step: 1 | -1): string | undefined {
  const at = current === undefined ? -1 : ids.indexOf(current);
  return at === -1 ? ids[0] : ids[at + step];
}
