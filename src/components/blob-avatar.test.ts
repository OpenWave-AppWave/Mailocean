import { describe, expect, it } from "vitest";
import { blobPath } from "@/components/blob-avatar";

describe("blobPath", () => {
  it("draws the same closed shape for the same seed and another one for another seed", () => {
    const a = blobPath("anna@acme.pl");
    expect(blobPath("anna@acme.pl")).toBe(a);
    expect(blobPath("bartek@acme.pl")).not.toBe(a);
    expect(a).toMatch(/^M[\d.]+,[\d.]+(C[\d., ]+){7}Z$/);
    // Every point stays inside the 40×40 box.
    for (const n of a.match(/[\d.]+/g) ?? []) expect(Number(n)).toBeLessThanOrEqual(40);
  });
});
