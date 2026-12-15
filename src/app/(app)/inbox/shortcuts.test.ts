import { describe, expect, it } from "vitest";
import { isTyping, neighbour, shortcutFor } from "./shortcuts";

const press = (key: string, extra: Partial<Parameters<typeof shortcutFor>[0]> = {}) =>
  shortcutFor({ key, ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false, target: { tagName: "BODY" }, ...extra });

describe("shortcutFor", () => {
  it("maps the Replies keys", () => {
    expect([press("j"), press("k"), press("e"), press("r"), press("?")]).toEqual(["next", "prev", "handled", "reply", "help"]);
    expect(press("x")).toBeNull();
    expect(press("J")).toBeNull();
  });

  it("stays out of the way of typing, browser shortcuts and composition", () => {
    expect(press("r", { target: { tagName: "TEXTAREA" } })).toBeNull();
    expect(press("j", { target: { tagName: "INPUT", type: "search" } })).toBeNull();
    expect(press("j", { target: { tagName: "SELECT" } })).toBeNull();
    expect(press("e", { target: { tagName: "DIV", isContentEditable: true } })).toBeNull();
    expect(press("r", { metaKey: true })).toBeNull();
    expect(press("e", { ctrlKey: true })).toBeNull();
    expect(press("j", { isComposing: true })).toBeNull();
    expect(press("j", { defaultPrevented: true })).toBeNull();
  });

  it("works from a focused filter checkbox or button", () => {
    expect(press("j", { target: { tagName: "INPUT", type: "checkbox" } })).toBe("next");
    expect(press("e", { target: { tagName: "BUTTON" } })).toBe("handled");
  });
});

describe("isTyping", () => {
  it("treats an input without a type as text", () => {
    expect(isTyping({ tagName: "INPUT" })).toBe(true);
    expect(isTyping(null)).toBe(false);
  });
});

describe("neighbour", () => {
  const ids = ["a", "b", "c"];
  it("steps through the list and stops at its ends", () => {
    expect(neighbour(ids, "a", 1)).toBe("b");
    expect(neighbour(ids, "b", -1)).toBe("a");
    expect(neighbour(ids, "c", 1)).toBeUndefined();
    expect(neighbour(ids, "a", -1)).toBeUndefined();
  });
  it("starts at the top when nothing (or a conversation outside the list) is open", () => {
    expect(neighbour(ids, undefined, 1)).toBe("a");
    expect(neighbour(ids, "zzz", -1)).toBe("a");
    expect(neighbour([], undefined, 1)).toBeUndefined();
  });
});
