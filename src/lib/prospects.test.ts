import { describe, expect, it } from "vitest";
import { apolloClient, ApolloError, searchQuery } from "@/lib/apollo";
import type { PeopleFilters } from "@/lib/apollo-filters";
import { mapsMaxUsd } from "@/lib/maps-cost";
import { bestEmail, compactPlaces } from "@/lib/prospects";

const none: PeopleFilters = {
  titles: [],
  similarTitles: true,
  seniorities: [],
  personLocations: [],
  companyLocations: [],
  employeeRanges: [],
  revenueMin: null,
  revenueMax: null,
  industries: [],
  keywords: "",
  technologies: [],
  domains: [],
  excludeDomains: [],
  emailStatuses: [],
};

describe("Apollo", () => {
  it("sends filters as query arrays and the key only in the header", async () => {
    const q = searchQuery({ ...none, titles: ["CEO", "Owner"], seniorities: ["owner"], employeeRanges: ["11,50"], industries: ["Logistics & Supply Chain"], revenueMin: 1000, excludeDomains: ["acme.pl"] }, 3);
    expect(q.getAll("person_titles[]")).toEqual(["CEO", "Owner"]);
    expect(q.get("include_similar_titles")).toBe("true");
    expect(q.getAll("organization_num_employees_ranges[]")).toEqual(["11,50"]);
    expect(q.getAll("organization_industries[]")).toEqual(["logistics & supply chain"]);
    expect(q.get("revenue_range[min]")).toBe("1000");
    expect(q.has("revenue_range[max]")).toBe(false);
    expect(q.getAll("not_organization_websites_list[]")).toEqual(["acme.pl"]);
    expect(q.get("page")).toBe("3");

    const calls: { url: string; headers: Headers; body: string | null }[] = [];
    const client = apolloClient("secret-key", async (url, init) => {
      calls.push({ url: String(url), headers: new Headers(init?.headers), body: init?.body ? String(init.body) : null });
      return new Response(JSON.stringify({ matches: [null, { id: "a1", email: "anna@acme.pl", email_status: "verified", organization: { name: "Acme", website_url: "http://acme.pl" } }], credits_consumed: "1" }));
    });
    const revealed = await client.revealPeople(["x1", "a1"]);
    expect(revealed.credits).toBe(1);
    expect(revealed.matches).toMatchObject([{ id: "a1", email: "anna@acme.pl", company: "Acme", website: "http://acme.pl" }]);
    expect(calls[0].url).toBe("https://api.apollo.io/api/v1/people/bulk_match");
    expect(calls[0].headers.get("x-api-key")).toBe("secret-key");
    expect(JSON.parse(calls[0].body ?? "")).toEqual({ details: [{ id: "x1" }, { id: "a1" }] });
  });

  it("does not repeat a reveal after a server error", async () => {
    let calls = 0;
    const client = apolloClient("k", async () => {
      calls++;
      return new Response("{}", { status: 503 });
    });
    await expect(client.revealPeople(["a"])).rejects.toEqual(new ApolloError(503));
    expect(calls).toBe(1);
  });
});

describe("Google Maps results", () => {
  it("keeps clean, unique places with valid emails and prefers the business's own address", () => {
    const places = compactPlaces([
      { placeId: "p1", title: "Biuro\u0000 Acme", categoryName: "Accountant", totalScore: 4.6, reviewsCount: 12, website: "https://www.acme.pl/", emails: ["info@gmail.com", "Biuro@acme.pl", "zły@", "x"], url: "javascript:alert(1)" },
      { placeId: "p1", title: "Duplicate" },
      { placeId: "p2", title: "Bez maila", website: "ftp://x.pl" },
      { title: "No id" },
      "junk",
    ]);
    expect(places).toHaveLength(2);
    expect(places[0]).toMatchObject({ name: "Biuro Acme", rating: 4.6, reviews: 12, website: "https://www.acme.pl/", emails: ["info@gmail.com", "biuro@acme.pl"] });
    expect(places[0].url).toBeUndefined();
    expect(places[1].website).toBeUndefined();
    expect(bestEmail(places[0])).toBe("biuro@acme.pl");
    expect(bestEmail(places[1])).toBeNull();
  });

  it("caps the cost by places, options and filters", () => {
    expect(mapsMaxUsd({ terms: ["a"], perTerm: 10, minStars: "", withWebsite: false, skipClosed: false, emails: false })).toBe(0.5);
    // 2 × 200 places × (0.004 + 0.002 + 2 filters × 0.001) × 1.5
    expect(mapsMaxUsd({ terms: ["a", "b"], perTerm: 200, minStars: "four", withWebsite: true, skipClosed: false, emails: true })).toBe(4.8);
  });
});
