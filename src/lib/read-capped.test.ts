import { describe, expect, it } from "vitest";
import { readCapped, readJson } from "./read-capped";

// A body sent in chunks with no Content-Length, like a chunked vendor answer.
const streamed = (...parts: string[]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
        controller.close();
      },
    }),
  );

describe("readCapped", () => {
  it("returns a body up to the cap, multi-byte letters intact across chunks", async () => {
    const bytes = new TextEncoder().encode("zażółć");
    expect(await readCapped(new Response(new ReadableStream({ start: (c) => (c.enqueue(bytes.slice(0, 3)), c.enqueue(bytes.slice(3)), c.close()) })), bytes.length)).toBe("zażółć");
    expect(await readJson(streamed('{"a":', "1}"), 7)).toEqual({ a: 1 });
  });

  it("rejects a streamed body once it passes the cap", async () => {
    await expect(readCapped(streamed("12345", "678"), 7)).rejects.toThrow("too large");
  });

  it("rejects early when Content-Length announces more than the cap", async () => {
    const response = new Response("tiny", { headers: { "Content-Length": "1000000" } });
    await expect(readCapped(response, 100)).rejects.toThrow("too large");
  });

  it("rejects a body that is not JSON", async () => {
    await expect(readJson(new Response("<html>"), 100)).rejects.toThrow();
  });
});
