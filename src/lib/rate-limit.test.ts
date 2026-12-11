import { describe, expect, it } from "vitest";
import { allow } from "./rate-limit";

describe("allow", () => {
  it("permits the limit per window and resets afterwards", () => {
    const results = Array.from({ length: 4 }, () => allow("k", 3, 60_000, 1_000));
    expect(results).toEqual([true, true, true, false]);
    expect(allow("k", 3, 60_000, 61_000)).toBe(true);
    expect(allow("other", 3, 60_000, 1_000)).toBe(true);
  });
});
