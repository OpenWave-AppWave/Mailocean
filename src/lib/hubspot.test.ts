import { describe, expect, it } from "vitest";
import { hubspotClient, HubspotError } from "@/lib/hubspot";
import { suggestStageMap } from "@/lib/hubspot-stages";
import { noteBody } from "@/lib/hubspot-sync";

function fakeFetch(responses: { status: number; body?: unknown }[]) {
  const calls: { url: string; method: string; body: unknown; auth: string | null }[] = [];
  const f: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null, auth: new Headers(init?.headers).get("Authorization") });
    const next = responses.shift() ?? { status: 200, body: {} };
    return new Response(JSON.stringify(next.body ?? {}), { status: next.status });
  };
  return { calls, f };
}
const noWait = async () => undefined;

describe("hubspotClient", () => {
  it("upserts contacts by email with the token only in the header", async () => {
    const { calls, f } = fakeFetch([{ status: 200, body: { results: [{ id: "7", properties: { email: "a@b.pl" } }] } }]);
    const client = hubspotClient("pat-secret", f, noWait);
    expect(await client.upsertContacts([{ email: "a@b.pl", properties: { firstname: "A" } }])).toEqual([{ id: "7", properties: { email: "a@b.pl" } }]);
    expect(calls[0]).toMatchObject({
      url: "https://api.hubapi.com/crm/v3/objects/contacts/batch/upsert",
      method: "POST",
      auth: "Bearer pat-secret",
      body: { inputs: [{ id: "a@b.pl", idProperty: "email", properties: { firstname: "A" } }] },
    });
    expect(calls[0].url).not.toContain("pat-secret");
  });

  it("retries throttling and server errors, but never repeats a create after a server error", async () => {
    const throttled = fakeFetch([{ status: 429 }, { status: 423 }, { status: 201, body: { id: "d1" } }]);
    expect(await hubspotClient("t", throttled.f, noWait).createDeal({ dealname: "X" }, "7")).toBe("d1");
    expect(throttled.calls).toHaveLength(3);
    expect(throttled.calls[2].body).toMatchObject({ associations: [{ to: { id: "7" }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 3 }] }] });

    const created = fakeFetch([{ status: 503 }]);
    await expect(hubspotClient("t", created.f, noWait).createDeal({ dealname: "X" }, "7")).rejects.toEqual(new HubspotError(503));
    expect(created.calls).toHaveLength(1);

    const updated = fakeFetch([{ status: 500 }, { status: 503 }, { status: 200, body: {} }]);
    await hubspotClient("t", updated.f, noWait).updateDeal("d1", { amount: "1" });
    expect(updated.calls).toHaveLength(3);

    const refused = fakeFetch([{ status: 401 }]);
    await expect(hubspotClient("t", refused.f, noWait).owners()).rejects.toEqual(new HubspotError(401));
    expect(refused.calls).toHaveLength(1);
  });

  it("searches deals of one pipeline modified since a time, oldest first", async () => {
    const { calls, f } = fakeFetch([{ status: 200, body: { results: [{ id: "d1", properties: { dealstage: "s1" } }], paging: { next: { after: "200" } } } }]);
    const page = await hubspotClient("t", f, noWait).searchDeals({ since: 1700000000000, pipelineId: "p1", properties: ["dealstage"] });
    expect(page).toEqual({ results: [{ id: "d1", properties: { dealstage: "s1" } }], after: "200" });
    expect(calls[0].body).toMatchObject({
      filterGroups: [{ filters: [{ propertyName: "hs_lastmodifieddate", operator: "GTE", value: "1700000000000" }, { propertyName: "pipeline", operator: "EQ", value: "p1" }] }],
      sorts: [{ propertyName: "hs_lastmodifieddate", direction: "ASCENDING" }],
      limit: 200,
    });
  });

  it("reads pipelines with closed stages in display order", async () => {
    const { f } = fakeFetch([
      {
        status: 200,
        body: {
          results: [
            {
              id: "default",
              label: "Sales",
              stages: [
                { id: "won", label: "Won", displayOrder: 5, metadata: { isClosed: "true", probability: "1.0" } },
                { id: "a", label: "A", displayOrder: 0, metadata: { isClosed: "false", probability: "0.2" } },
                { id: "lost", label: "Lost", displayOrder: 6, metadata: { isClosed: "true", probability: "0.0" } },
                { id: "b", label: "B", displayOrder: 1, metadata: { isClosed: "false" } },
              ],
            },
          ],
        },
      },
    ]);
    const [pipeline] = await hubspotClient("t", f, noWait).pipelines();
    expect(pipeline.stages.map((s) => s.id)).toEqual(["a", "b", "won", "lost"]);
    expect(suggestStageMap(pipeline)).toEqual({ new: "a", in_progress: "b", meeting: "b", proposal: "b", won: "won", lost: "lost" });
  });
});

describe("noteBody", () => {
  it("escapes markup and keeps line breaks", () => {
    expect(noteBody("Reply from <x>", "a & b\nc")).toBe("<p><strong>Reply from &lt;x&gt;</strong></p><p>a &amp; b<br>c</p>");
  });
});
