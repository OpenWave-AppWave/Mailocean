import { cache } from "react";
import { getCampaign, getReadiness } from "@/lib/campaigns";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One read per request, shared by the layout and the page. */
export const loadCampaign = cache((id: string) => (UUID.test(id) ? getCampaign(id) : Promise.resolve(null)));

/** Readiness with a link from every item to the step (or tab) and field that fixes it. */
export const loadReadiness = cache(async (id: string) => {
  const [data, readiness] = await Promise.all([loadCampaign(id), getReadiness(id)]);
  if (!data || !readiness) return null;
  // Field ids in the editor are the variant ids: the link lands on the first field to fill.
  const noSubject = data.steps[0]?.variants.find((v) => !v.subject.trim());
  const noBody = data.steps.flatMap((s) => s.variants).find((v) => !v.body.trim());
  const targets: Record<string, string> = {
    steps: "sequence#sequence-steps",
    firstSubject: noSubject ? `sequence#subject-${noSubject.id}` : "sequence#sequence-steps",
    bodies: noBody ? `sequence#body-${noBody.id}` : "sequence#sequence-steps",
    templates: "sequence#sequence-steps",
    missingValues: "sequence#sequence-steps",
    personalization: "sequence#personalization",
    personalizationFailed: "sequence#personalization",
    audience: "audience#lists",
    newsletterOnly: "audience#lists",
    mailboxes: "audience#mailboxes",
    brokenMailboxes: "audience#mailboxes",
    product: "settings#settings-product",
  };
  const items = readiness.items.map((item) => ({ ...item, href: `/campaigns/${id}/${targets[item.key] ?? ""}` }));
  const ok = (...keys: string[]) => items.every((i) => !keys.includes(i.key) || i.ok);
  const required = items.filter((i) => i.required);
  return {
    ...readiness,
    items,
    done: required.filter((i) => i.ok).length,
    total: required.length,
    // Steps of the draft flow whose required items are all done (schedule always has valid defaults).
    stepsDone: {
      audience: ok("audience", "mailboxes"),
      sequence: ok("steps", "firstSubject", "bodies", "templates", "personalization"),
    },
  };
});
export type Readiness = NonNullable<Awaited<ReturnType<typeof loadReadiness>>>;
