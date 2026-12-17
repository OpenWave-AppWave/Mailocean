import { afterEach, describe, expect, it, vi } from "vitest";
import { runLong } from "./run-long";

afterEach(() => vi.unstubAllGlobals());

describe("runLong", () => {
  it("leaves out trailing undefined arguments and turns failures into a reportable code", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      calls.push(String(init.body));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    await runLong("sendReply", "a", "b", "text", undefined);
    expect(calls).toEqual(['["a","b","text"]']);
    vi.stubGlobal("fetch", async () => new Response("", { status: 500 }));
    expect(await runLong("testMailbox", "x")).toEqual({ ok: false, error: "http_500" });
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("offline");
    });
    expect(await runLong("testMailbox", "x")).toEqual({ ok: false, error: "network" });
  });
});
