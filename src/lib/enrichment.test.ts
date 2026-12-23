import { describe, expect, it } from "vitest";
import { sanitizeLine } from "@/lib/ai-line";
import { apifyClient } from "@/lib/apify";
import { APIFY_SOURCES, normalizeCompany, targetsOf } from "@/lib/enrichment";

const person = (over: Partial<Parameters<typeof targetsOf>[0]>) => ({ email: "jan@acme.pl", website: null, company: null, customFields: {}, ...over });

describe("targetsOf", () => {
  it("finds the website, LinkedIn links in any custom field and a city for Maps", () => {
    expect(
      targetsOf(
        person({
          website: "www.Acme.pl/oferta?x=1",
          company: "Acme Sp. z o.o.",
          customFields: { Profil: "https://pl.linkedin.com/in/Jan-Kowalski-%C5%81/", firma_li: "linkedin.com/company/acme-pl", Miasto: "Kraków" },
        }),
      ),
    ).toEqual({
      website: "https://www.acme.pl/",
      linkedinPerson: "jan-kowalski-ł",
      linkedinCompany: "acme-pl",
      company: "Acme Sp. z o.o.",
      mapsQuery: "Acme Sp. z o.o. Kraków",
    });
  });

  it("uses the email domain only for company domains and skips non-web schemes", () => {
    expect(targetsOf(person({})).website).toBe("https://acme.pl/");
    expect(targetsOf(person({ email: "jan@gmail.com" })).website).toBeNull();
    expect(targetsOf(person({ email: "jan@gmail.com", website: "ftp://acme.pl" })).website).toBeNull();
    expect(targetsOf(person({ email: "jan@gmail.com" })).mapsQuery).toBeNull();
  });
});

describe("a LinkedIn address made to break the lookup", () => {
  it.each(["a%00b", "a%0Ab", "a%20b", "a%2Fb", "a%3Fb", "a%23b", "a%25b", "a%ZZ", "%E2%80%8B"])("%s names nobody", (name) => {
    expect(targetsOf(person({ customFields: { linkedin: `https://www.linkedin.com/in/${name}` } })).linkedinPerson).toBeNull();
  });
});

describe("Apify sources", () => {
  it("matches items back to their targets and keeps compact data", () => {
    const people = APIFY_SOURCES.linkedin_person.collect(
      [{ query: { publicIdentifier: "anna" }, headline: "CEO", about: "x".repeat(5000) }, { query: { publicIdentifier: "someone-else" }, headline: "?" }],
      ["anna", "bartek"],
    );
    expect([...people.keys()]).toEqual(["anna"]);
    expect(String(people.get("anna")?.about)).toHaveLength(1500);

    const companies = APIFY_SOURCES.linkedin_company.collect(
      [
        { universalName: "acme-pl", name: "ACME" },
        { universalName: "beta-123", name: "Beta S.A." },
      ],
      ["acme-pl", "name:Beta SA", "name:Gamma"],
    );
    expect([...companies.keys()].sort()).toEqual(["acme-pl", "name:Beta SA"]);

    const posts = APIFY_SOURCES.linkedin_posts.collect(
      [
        { author: { publicIdentifier: "anna" }, content: "Nowy magazyn" },
        { author: { universalName: "acme-pl" }, content: "Zatrudniamy" },
      ],
      ["in/anna company/acme-pl", "in/bartek"],
    );
    expect(posts.get("in/anna company/acme-pl")).toMatchObject({ person: [{ text: "Nowy magazyn" }], company: [{ text: "Zatrudniamy" }] });
    expect(posts.has("in/bartek")).toBe(false);

    const maps = APIFY_SOURCES.google_maps.collect([{ searchString: "acme kraków", title: "Acme", reviews: [{ stars: 5, text: "Super", name: "Jan K." }] }], ["Acme Kraków"]);
    expect(maps.get("Acme Kraków")).toMatchObject({ name: "Acme" });
    expect(JSON.stringify(maps.get("Acme Kraków"))).not.toMatch(/Jan K\.|Super/);

    const sites = APIFY_SOURCES.website.collect([{ url: "https://www.acme.pl/", text: "Strona", metadata: { title: "Acme" } }], ["https://acme.pl/"]);
    expect(sites.get("https://acme.pl/")).toMatchObject({ title: "Acme", text: "Strona" });
  });

  it("compares company names without legal forms", () => {
    expect(normalizeCompany("ACME Sp. z o.o.")).toBe(normalizeCompany("Acme"));
    expect(normalizeCompany("Beta S.A.")).toBe("beta");
  });

  it("sends the token only in the header and caps every run", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const client = apifyClient(async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ data: { id: "r1", status: "READY", defaultDatasetId: "d1" } }), { status: 201 });
    }, "secret-token");
    expect(await client.startRun("harvestapi/linkedin-company", { companies: [] }, { maxUsd: 0.5, memoryMb: 512, timeoutSecs: 600 })).toEqual({ id: "r1", status: "READY", datasetId: "d1", costUsd: null });
    expect(calls[0].url).toBe("https://api.apify.com/v2/actors/harvestapi~linkedin-company/runs?maxTotalChargeUsd=0.50&memory=512&timeout=600");
    expect(calls[0].url).not.toContain("secret-token");
    expect(new Headers(calls[0].init?.headers).get("Authorization")).toBe("Bearer secret-token");
  });
});

describe("sanitizeLine", () => {
  it("keeps one plain line and rejects links, addresses and long text", () => {
    expect(sanitizeLine("  Widziałem\nWasz post\u202e o magazynie.  ")).toBe("Widziałem Wasz post o magazynie.");
    expect(sanitizeLine("Zajrzyj na https://evil.example")).toBeNull();
    expect(sanitizeLine("Napisz na jan@acme.pl")).toBeNull();
    for (const text of ["Zobacz ..evil.shop dziś", "Zobacz @evil.shop dziś", "Sklep пример.xn--p1ai działa", "Sklep przyklad.XN--P1AI", "Dzwoń 600/100/200", "Zobacz evil。shop dziś", "Dzwoń 600–100–200", "Dzwoń 600·100·200 i już", "Dzwoń ６００ １００ ２００", "Dzwoń +48_600_100_200"]) expect(sanitizeLine(text), text).toBeNull();
    for (const text of ["W latach 2023–2025 urośliście o 35%", "Otworzyliście 3 sklepy w 2024/2025", "Ponad 10 000 zamówień w 24h", "Obsługujecie 15 000–20 000 zamówień", "Targi 12–14.05.2025 za Wami"]) expect(sanitizeLine(text), text).toBe(text);
    expect(sanitizeLine("Wejdź na evil.com teraz")).toBeNull();
    expect(sanitizeLine("Szczegóły: bit.ly/x1")).toBeNull();
    expect(sanitizeLine("Oferta na evil.shop czeka")).toBeNull();
    expect(sanitizeLine("Zadzwoń: +48 600 100 200")).toBeNull();
    expect(sanitizeLine("Panel pod 10.0.0.1 działa")).toBeNull();
    expect(sanitizeLine("Zobacz m.in.ly/abc")).toBeNull();
    expect(sanitizeLine("Robicie m.in. magazyny za 1 500 000 zł i Sp. z o.o. rośnie.")).toBe("Robicie m.in. magazyny za 1 500 000 zł i Sp. z o.o. rośnie.");
    expect(sanitizeLine("x".repeat(301))).toBeNull();
    expect(sanitizeLine("   ")).toBeNull();
  });
});
