import { expect, it } from "vitest";
import { withoutForeignLinks } from "./ai-draft";
import { trimEnd } from "./trim-end";

it("trims only the end, in no time also when a long run stands in the middle", () => {
  expect([trimEnd("/api/auth//", "/"), trimEnd("//", "/"), trimEnd("", "/"), trimEnd("a?.b?!", ".?!")]).toEqual(["/api/auth", "", "", "a?.b"]);
  const run = "/".repeat(200_000);
  const before = process.cpuUsage();
  trimEnd(`${run}x`, "/");
  withoutForeignLinks(`http://a${run}x http://b${".".repeat(200_000)}x`, `https://firma.pl${run}x`);
  expect(process.cpuUsage(before).user / 1000).toBeLessThan(200);
});

it("keeps the product's own link, with a full stop after it", () => {
  expect(withoutForeignLinks("Zobacz https://firma.pl/. Albo http://zla.example!", "https://firma.pl/")).toBe("Zobacz https://firma.pl/. Albo ");
});
