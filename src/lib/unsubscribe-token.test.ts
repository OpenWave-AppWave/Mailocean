import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { unsubscribeToken, verifyUnsubscribeToken } from "./unsubscribe-token";

const id = "3f2c1a9e-8b7d-4c6e-a5f4-0123456789ab";
const key = () => randomBytes(32).toString("base64");
const oldKey = `k1:${key()}`;

beforeEach(() => {
  process.env.ENCRYPTION_KEYS = oldKey;
});

describe("unsubscribe tokens", () => {
  it("round-trips and stays short", () => {
    const token = unsubscribeToken(id);
    expect(token.length).toBeLessThan(50);
    expect(verifyUnsubscribeToken(token)).toBe(id);
  });

  it("rejects altered, truncated or foreign tokens", () => {
    const token = unsubscribeToken(id);
    const [idPart, macPart] = token.split(".");
    const other = unsubscribeToken("00000000-0000-4000-8000-000000000000").split(".")[0];
    for (const bad of [`${other}.${macPart}`, `${idPart}.${macPart.slice(0, -2)}`, `${idPart}.${macPart}.x`, idPart, "", "..", `${idPart}.${"A".repeat(22)}`]) {
      expect(verifyUnsubscribeToken(bad)).toBeNull();
    }
  });

  it("keeps old links working after a key rotation, and stops when the old key is removed", () => {
    const token = unsubscribeToken(id);
    const newKey = `k2:${key()}`;
    process.env.ENCRYPTION_KEYS = `${newKey},${oldKey}`;
    expect(verifyUnsubscribeToken(token)).toBe(id);
    expect(unsubscribeToken(id)).not.toBe(token);
    process.env.ENCRYPTION_KEYS = newKey;
    expect(verifyUnsubscribeToken(token)).toBeNull();
  });
});
