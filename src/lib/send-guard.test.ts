import { describe, expect, it } from "vitest";
import { CAMPAIGN_GUARD, MAILBOX_GUARD, rampFor, verdict } from "./send-guard";

const sends = (hard: number, total: number, hardFirst = false) => {
  const flags = Array.from({ length: total }, (_, i) => (hardFirst ? i < hard : i >= total - hard));
  return flags;
};

describe("verdict", () => {
  it("pauses a mailbox above 5% of its last sends once there are 20", () => {
    expect(verdict(sends(3, 50), MAILBOX_GUARD)).toEqual({ reason: "rate", sent: 50, bounced: 3 });
    expect(verdict(sends(2, 50), MAILBOX_GUARD)).toBeNull();
    expect(verdict(sends(2, 19), MAILBOX_GUARD)).toBeNull();
  });

  it("pauses a mailbox after three hard bounces in a row, newest first", () => {
    expect(verdict([true, true, true], MAILBOX_GUARD)).toEqual({ reason: "streak", sent: 3, bounced: 3 });
    expect(verdict([true, true, false, true], MAILBOX_GUARD)).toBeNull();
  });

  it("pauses a campaign above 5% once there are 50 sends, never for a streak", () => {
    expect(verdict(sends(6, 100), CAMPAIGN_GUARD)).toEqual({ reason: "rate", sent: 100, bounced: 6 });
    expect(verdict(sends(5, 49, true), CAMPAIGN_GUARD)).toBeNull();
  });
});

describe("rampFor", () => {
  const at = new Date("2026-12-16T10:00:00Z");
  const box = { dailyLimit: 40, warmupStartedAt: null };

  it("starts at 10 a day and adds 5 a day up to the mailbox limit", () => {
    expect(rampFor(box, null, at)).toEqual({ limit: 10, day: 1, ramping: true });
    expect(rampFor(box, new Date("2026-12-13T09:00:00Z"), at)).toEqual({ limit: 25, day: 4, ramping: true });
    expect(rampFor(box, new Date("2026-11-01T09:00:00Z"), at)).toEqual({ limit: 40, day: 46, ramping: false });
  });

  it("starts at 20 after two weeks of warm-up before the first send", () => {
    expect(rampFor({ ...box, warmupStartedAt: new Date("2026-11-20T00:00:00Z") }, null, at).limit).toBe(20);
    expect(rampFor({ ...box, warmupStartedAt: new Date("2026-12-10T00:00:00Z") }, null, at).limit).toBe(10);
  });

  it("never goes above a low daily limit", () => {
    expect(rampFor({ dailyLimit: 5, warmupStartedAt: null }, null, at)).toEqual({ limit: 5, day: 1, ramping: false });
  });
});
