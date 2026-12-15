import { describe, expect, it } from "vitest";
import { contactTimeZone, nextWindowOpen } from "./time-zones";

describe("contactTimeZone", () => {
  it("reads countries in several languages and codes", () => {
    for (const country of ["Poland", "Polska", "PL", "pl", "Polen"]) expect(contactTimeZone({ country })).toEqual({ zone: "Europe/Warsaw", source: "country" });
    expect(contactTimeZone({ country: "United Kingdom" })?.zone).toBe("Europe/London");
    expect(contactTimeZone({ country: "Niemcy" })?.zone).toBe("Europe/Berlin");
  });

  it("uses the state in countries with several zones, and the main zone without it", () => {
    expect(contactTimeZone({ country: "United States", state: "California" })).toEqual({ zone: "America/Los_Angeles", source: "region" });
    expect(contactTimeZone({ country: "USA", state: "NY" })?.zone).toBe("America/New_York");
    expect(contactTimeZone({ country: "Australia", state: "Western Australia" })?.zone).toBe("Australia/Perth");
    expect(contactTimeZone({ country: "US" })).toEqual({ zone: "America/Chicago", source: "country" });
  });

  it("prefers a valid zone set by hand and ignores an invalid one", () => {
    expect(contactTimeZone({ timezone: "Asia/Tokyo", country: "Poland" })).toEqual({ zone: "Asia/Tokyo", source: "manual" });
    expect(contactTimeZone({ timezone: "Mars/Olympus", country: "Poland" })?.zone).toBe("Europe/Warsaw");
    expect(contactTimeZone({ city: "Kraków" })).toBeNull();
    expect(contactTimeZone({ country: "Atlantis" })).toBeNull();
  });
});

describe("nextWindowOpen", () => {
  const window = { sendDays: [1, 2, 3, 4, 5], windowStart: 9 * 60, windowEnd: 17 * 60 };

  it("is now when the window is open in the recipient's zone", () => {
    const at = new Date("2026-12-16T10:00:00Z"); // Wednesday, 11:00 in Warsaw
    expect(nextWindowOpen(window, "Europe/Warsaw", at)).toEqual(at);
  });

  it("waits for the opening in the recipient's zone", () => {
    const at = new Date("2026-12-16T10:00:00Z"); // 05:00 in New York
    expect(nextWindowOpen(window, "America/New_York", at)).toEqual(new Date("2026-12-16T14:00:00Z"));
  });

  it("skips to the next sending day after the window closed", () => {
    const friday = new Date("2026-12-18T17:30:00Z"); // 18:30 in Warsaw
    expect(nextWindowOpen(window, "Europe/Warsaw", friday)).toEqual(new Date("2026-12-21T08:00:00Z"));
  });
});
