import { describe, expect, it } from "vitest";
import { contactFilterQuery, isFiltered, parseContactFilter } from "@/lib/contact-filter";

describe("contact filter in the URL", () => {
  it("keeps known values, drops unknown or malformed ones and survives a round trip", () => {
    const filter = parseContactFilter(
      new URLSearchParams("q=+ola+&list=not-a-uuid&status=blocked&added=7d&source=apollo&engagement=nope&stage=meeting&owner=me&has=linkedin,bogus,linkedin,phone&city=Kraków&sort=company&dir=desc&page=3"),
    );
    expect(filter).toMatchObject({ q: "ola", listId: undefined, status: "blocked", added: "7d", source: "apollo", engagement: undefined, stage: "meeting", owner: "me", has: ["linkedin", "phone"], city: "Kraków", sort: "company", dir: "desc", page: 3 });
    expect(parseContactFilter(contactFilterQuery(filter))).toEqual(filter);
    expect(isFiltered(filter)).toBe(true);
  });

  it("leaves defaults out of the query and treats sort and page as no filter", () => {
    const filter = parseContactFilter(new URLSearchParams("sort=added&dir=desc&page=1&owner=a b"));
    expect(contactFilterQuery(filter).toString()).toBe("");
    expect(contactFilterQuery({ sort: "name", dir: "asc" }).toString()).toBe("sort=name");
    expect(contactFilterQuery({ sort: "name", dir: "desc" }).toString()).toBe("sort=name&dir=desc");
    expect(isFiltered(parseContactFilter(new URLSearchParams("sort=email&page=9")))).toBe(false);
    // Postgres refuses NUL in a parameter: it must never reach a query.
    expect(parseContactFilter(new URLSearchParams("city=%00&q=a%00b"))).toMatchObject({ city: undefined, q: "ab" });
  });
});
