import { expect, it } from "vitest";
import { about } from "./connect/people";
import { normaliseKey } from "./contact-import";
import { normalizeCompany } from "./enrichment";
import { memberName } from "./team";
import { contactTimeZone } from "./time-zones";

// Text written by strangers (mails, providers' answers, imported files) must not hold the only thread: letters whose marks
// have to be sorted, longer than we ever accept.
const N = 200_000;
const readers: Record<string, (text: string) => unknown> = {
  "a member's name": (t) => memberName.safeParse(t),
  "people in a text": (t) => about(t, [{ id: "1", name: t }], [{ id: "2", name: "Olek Żak" }]),
  "a field's key": normaliseKey,
  "a company's name": normalizeCompany,
  "a country": (t) => contactTimeZone({ country: t, region: t, state: t }),
};

it.each(Object.entries(readers))("%s takes under a second whatever is sent", (_name, read) => {
  for (const unit of ["\u0301\u0316", "\uff9e\u0316", " ", "a"]) {
    const start = performance.now();
    read(`a${unit.repeat(N / unit.length)}`);
    expect(performance.now() - start, JSON.stringify(unit)).toBeLessThan(1000);
  }
});
