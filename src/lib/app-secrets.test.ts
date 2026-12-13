import { describe, expect, it } from "vitest";
import { verifyKey } from "@/lib/app-secrets";
import { textModels } from "@/lib/openai";

const answering = (status: number, body: unknown = {}) => {
  const seen: { url: string; headers: Headers }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    seen.push({ url: String(url), headers: new Headers(init?.headers) });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { f, seen };
};

describe("verifyKey", () => {
  it("accepts a key the provider accepts and sends it only in a header", async () => {
    const apify = answering(200);
    expect(await verifyKey("apify", "apify_api_secret", apify.f)).toBe("ok");
    expect(apify.seen[0].url).toBe("https://api.apify.com/v2/users/me");
    expect(apify.seen[0].headers.get("Authorization")).toBe("Bearer apify_api_secret");
    const hubspot = answering(200);
    expect(await verifyKey("hubspot", "pat-eu1-x", hubspot.f)).toBe("ok");
    expect(hubspot.seen[0].url).not.toContain("pat-eu1-x");
  });

  it("tells a refused key from a provider that cannot be reached", async () => {
    expect(await verifyKey("openai", "sk-wrong", answering(401).f)).toBe("invalid");
    expect(await verifyKey("hubspot", "pat-no-scope", answering(403).f)).toBe("invalid");
    expect(await verifyKey("openai", "sk-x", answering(503).f)).toBe("unreachable");
    const offline = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(await verifyKey("apify", "apify_api_x", offline)).toBe("unreachable");
  });

  it("reads Apollo's sign-in flag, which it reports with status 200 either way", async () => {
    expect(await verifyKey("apollo", "key", answering(200, { healthy: true, is_logged_in: true }).f)).toBe("ok");
    expect(await verifyKey("apollo", "key", answering(200, { healthy: true, is_logged_in: false }).f)).toBe("invalid");
    const apollo = answering(200, { is_logged_in: true });
    await verifyKey("apollo", "apollo-secret", apollo.f);
    expect(apollo.seen[0].headers.get("x-api-key")).toBe("apollo-secret");
  });

  it("checks only the shape of a Spamhaus DQS key", async () => {
    expect(await verifyKey("spamhaus", "abcdefghijklmnopqrstuvwxyz")).toBe("ok");
    expect(await verifyKey("spamhaus", "not a key")).toBe("invalid");
  });
});

describe("textModels", () => {
  it("keeps chat models, drops audio, image, embedding and other families, newest name first", () => {
    expect(
      textModels(["gpt-6-luna", "gpt-6", "o4-mini", "gpt-4o-audio-preview", "gpt-realtime", "text-embedding-3-small", "gpt-image-1", "whisper-1", "tts-1", "dall-e-3", "gpt-5.2", "omni-moderation-latest", "o3-pro", "gpt-6-pro-2026", 42]),
    ).toEqual(["o4-mini", "gpt-6-luna", "gpt-6", "gpt-5.2"]);
  });
});
