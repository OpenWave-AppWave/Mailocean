import { expect, it } from "vitest";
import { contrast, DEFAULT_LOOK, hardToRead } from "./brand-look";

it("measures contrast as WCAG does, whichever colour comes first", () => {
  expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
  expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 5);
  // The well-known limit cases: #767676 on white passes AA, #777777 does not.
  expect(contrast("#767676", "#ffffff")).toBeGreaterThanOrEqual(4.5);
  expect(contrast("#777777", "#ffffff")).toBeLessThan(4.5);
});

it("warns about text and buttons one by one, and not about the look a new brand starts with", () => {
  expect(hardToRead(DEFAULT_LOOK)).toEqual({ text: false, button: false });
  expect(hardToRead({ ...DEFAULT_LOOK, accent: "#ffe066" })).toEqual({ text: false, button: true });
  expect(hardToRead({ ...DEFAULT_LOOK, text: "#cccccc" })).toEqual({ text: true, button: false });
});
