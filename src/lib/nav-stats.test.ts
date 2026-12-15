import { describe, expect, it } from "vitest";
import { sendingMeter } from "./nav-stats";

const at = new Date("2026-12-15T10:00:00Z");
const box = { paused: false, status: "ok", autoPaused: false, dailyLimit: 40, warmupStartedAt: null, firstSend: new Date("2026-11-01T09:00:00Z") };

describe("sendingMeter", () => {
  it("adds today's sends and ramped limits of working mailboxes only, and counts the ones that stopped", () => {
    const boxes = [
      { ...box, id: "a" },
      // Fourth day of the ramp: 10 + 3 × 5.
      { ...box, id: "b", firstSend: new Date("2026-12-12T09:00:00Z") },
      { ...box, id: "guarded", paused: true, autoPaused: true },
      { ...box, id: "by-hand", paused: true },
      { ...box, id: "broken", status: "auth_failed" },
    ];
    const sent = new Map<string | null, number>([["a", 12], ["b", 3], ["guarded", 9], ["broken", 4], [null, 7]]);
    expect(sendingMeter(boxes, sent, at)).toEqual({ sent: 15, limit: 65, working: 2, autoPaused: 1, broken: 1 });
  });

  it("starts a mailbox that has never sent at the first ramp day", () => {
    expect(sendingMeter([{ ...box, id: "new", firstSend: null }], new Map(), at)).toEqual({ sent: 0, limit: 10, working: 1, autoPaused: 0, broken: 0 });
  });
});
