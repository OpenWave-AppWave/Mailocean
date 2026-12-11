import { describe, expect, it } from "vitest";
import { localClock, startOfDay, windowOpen } from "./time";

describe("time helpers", () => {
  // Friday 11 Dec 2026, 07:30 UTC = 08:30 in Warsaw (CET, UTC+1).
  const at = new Date("2026-12-11T07:30:00Z");

  it("reads the local clock", () => {
    expect(localClock("Europe/Warsaw", at)).toEqual({ weekday: 5, minutes: 510 });
    expect(localClock("America/New_York", at)).toEqual({ weekday: 5, minutes: 150 });
  });

  it("finds local midnight", () => {
    expect(startOfDay("Europe/Warsaw", at).toISOString()).toBe("2026-12-10T23:00:00.000Z");
    expect(startOfDay("UTC", at).toISOString()).toBe("2026-12-11T00:00:00.000Z");
  });

  it("checks sending windows", () => {
    const weekdays = { timeZone: "Europe/Warsaw", sendDays: [1, 2, 3, 4, 5], windowStart: 540, windowEnd: 1020 };
    expect(windowOpen(weekdays, at)).toBe(false);
    expect(windowOpen(weekdays, new Date("2026-12-11T08:00:00Z"))).toBe(true);
    expect(windowOpen(weekdays, new Date("2026-12-12T10:00:00Z"))).toBe(false);
    expect(windowOpen({ ...weekdays, windowEnd: 1020 }, new Date("2026-12-11T16:00:00Z"))).toBe(false);
  });
});
