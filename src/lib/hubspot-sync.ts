import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, contact, contactNote, type HubspotConfig, hubspotLink, integration, LEAD_STATUSES, leadEvent, memberMessage, reply, user } from "@/db/schema";
import { toStorable } from "@/lib/contact-import";
import { blockedAddresses, createContact } from "@/lib/contacts";
import { MAX_LEAD_VALUE, setLeadDetails, setLeadStage } from "@/lib/crm";
import { db } from "@/lib/db";
import { type HubSpot, hubspotClient, hubspotConfigured, HubspotError, type HubspotRecord, type Pipeline } from "@/lib/hubspot";

type LeadStage = (typeof LEAD_STATUSES)[number];
type ContactRow = typeof contact.$inferSelect;
type Link = typeof hubspotLink.$inferSelect;
type NewLink = Omit<Link, "syncedAt">;
type Result = { ok: true } | { ok: false; error: string };

const ID = "hubspot";
// HubSpot search indexes changes with a delay: every pull re-reads the last minutes.
const OVERLAP_MS = 5 * 60_000;
const LOCK_MS = 30 * 60_000;
const MAX_DEAL_PAGES = 10;
const MAX_LEADS = 2000;
const NOTES_PER_RUN = 100;
const CONTACT_PROPS = ["email", "firstname", "lastname", "company", "jobtitle", "website", "phone", "lastmodifieddate"];
const DEAL_PROPS = ["dealname", "dealstage", "amount", "hubspot_owner_id", "pipeline", "hs_lastmodifieddate"];
// Member input allows 500 characters per contact field; both sides are cut the same way before comparing.
const FIELD_MAX = 500;

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
// Cut first, then clean: a cut never leaves half a character behind.
const text = (value: string | null | undefined, max = FIELD_MAX) => toStorable((value ?? "").trim().slice(0, max));

// ---- Settings

export async function hubspotSettings() {
  const [row] = await db.select().from(integration).where(eq(integration.id, ID));
  const [links] = await db
    .select({
      contacts: sql<number>`count(*) filter (where ${hubspotLink.kind} = 'contact' and ${hubspotLink.contactId} is not null and ${hubspotLink.hubspotId} not like 'conflict:%')::int`,
      deals: sql<number>`count(*) filter (where ${hubspotLink.kind} = 'deal' and ${hubspotLink.contactId} is not null and ${hubspotLink.hubspotId} not like 'skipped:%')::int`,
      notes: sql<number>`count(*) filter (where ${hubspotLink.kind} = 'note')::int`,
    })
    .from(hubspotLink);
  return { configured: await hubspotConfigured(), row: row ?? null, links };
}

const stageMapInput = z.object(Object.fromEntries(LEAD_STATUSES.map((s) => [s, z.string().min(1).max(100)])) as Record<LeadStage, z.ZodString>);

/** Saves the pipeline and the stage mapping after checking both against the account's pipelines. */
export async function saveHubspotSettings(memberId: string, input: { enabled: boolean; pipelineId: string; stageMap: Record<string, string> }, client: HubSpot = hubspotClient()): Promise<Result> {
  if (!(await hubspotConfigured())) return { ok: false, error: "hubspot_not_configured" };
  const map = stageMapInput.safeParse(input.stageMap);
  if (!map.success) return { ok: false, error: "invalid_mapping" };
  let pipelines: Pipeline[];
  try {
    pipelines = await client.pipelines();
  } catch (error) {
    return { ok: false, error: error instanceof HubspotError && (error.status === 401 || error.status === 403) ? "hubspot_unauthorized" : "hubspot_failed" };
  }
  const pipeline = pipelines.find((p) => p.id === input.pipelineId);
  if (!pipeline || !Object.values(map.data).every((id) => pipeline.stages.some((s) => s.id === id))) return { ok: false, error: "invalid_mapping" };
  const [current] = await db.select().from(integration).where(eq(integration.id, ID));
  // First setup or another pipeline: start from now. Old deals are history, not leads to import. Switching an
  // existing setup back on keeps the cursor, so HubSpot changes made meanwhile still come back.
  const restart = !current?.cursors.deals || current.config.pipelineId !== pipeline.id;
  const values = {
    enabled: input.enabled,
    config: { pipelineId: pipeline.id, stageMap: map.data },
    configuredById: memberId,
    updatedAt: new Date(),
    ...(input.enabled && restart && { cursors: { deals: Date.now() } }),
  };
  await db.transaction(async (tx) => {
    await tx.insert(integration).values({ id: ID, ...values }).onConflictDoUpdate({ target: integration.id, set: values });
    await tx.insert(accountEvent).values({ type: "hubspot_settings_saved", actorId: memberId, detail: pipeline.label });
  });
  return { ok: true };
}

// ---- Representations: both sides are compared in HubSpot's terms

const localContact = (c: ContactRow) => ({
  firstname: text(c.firstName),
  lastname: text(c.lastName),
  company: text(c.company),
  jobtitle: text(c.title),
  website: text(c.website),
  phone: text(c.phone),
});
const remoteContact = (r: HubspotRecord) => ({
  firstname: text(r.properties.firstname),
  lastname: text(r.properties.lastname),
  company: text(r.properties.company),
  jobtitle: text(r.properties.jobtitle),
  website: text(r.properties.website),
  phone: text(r.properties.phone),
});
/** Values worth sending when a HubSpot contact is first linked: empty ones would clear what HubSpot knows. */
const filled = (fields: Record<string, string>) => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== ""));

const amountOf = (raw: string | null | undefined) => {
  const value = Number(raw);
  return raw && Number.isFinite(value) && value >= 0 && value <= MAX_LEAD_VALUE ? Math.round(value) : null;
};
const deal = (stage: string | null, amount: number | null, owner: string | null) => ({ dealstage: stage ?? "", amount: amount === null ? "" : String(amount), hubspot_owner_id: owner ?? "" });
const remoteDeal = (r: HubspotRecord) => deal(r.properties.dealstage ?? null, amountOf(r.properties.amount), r.properties.hubspot_owner_id ?? null);
const remoteTime = (r: HubspotRecord, prop: string) => Number(new Date(r.properties[prop] ?? r.updatedAt ?? 0));
// An owner MailOcean cannot map is left alone in HubSpot rather than cleared.
const dealPayload = (values: ReturnType<typeof deal>) => (values.hubspot_owner_id ? values : { dealstage: values.dealstage, amount: values.amount });

/** A record HubSpot refuses or no longer has: skipped (and remembered), never a reason to stop the whole sync. */
const isRecordError = (error: unknown) => error instanceof HubspotError && (error.status === 400 || error.status === 404 || error.status === 409);

// ---- Sync

export type SyncSummary = { pulled: number; pushed: number; created: number; notes: number; skipped: number; error?: string };

/** One run: pull deals and linked contacts from HubSpot, then push leads, deals and notes. Null: not set up, or busy. */
export async function runHubspotSync(given?: HubSpot | null): Promise<SyncSummary | null> {
  const client = given === undefined ? ((await hubspotConfigured()) ? hubspotClient() : null) : given;
  if (!client) return null;
  const lease = new Date(Date.now() + LOCK_MS);
  const ours = and(eq(integration.id, ID), eq(integration.syncLockedUntil, lease));
  const [row] = await db
    .update(integration)
    .set({ syncLockedUntil: lease })
    .where(and(eq(integration.id, ID), eq(integration.enabled, true), or(isNull(integration.syncLockedUntil), lt(integration.syncLockedUntil, new Date()))))
    .returning();
  const config = row?.config as HubspotConfig | undefined;
  if (!row || !config?.pipelineId || !config.stageMap) {
    if (row) await db.update(integration).set({ syncLockedUntil: null }).where(ours);
    return null;
  }
  const run = new Run(client, config.pipelineId, config.stageMap as Record<LeadStage, string>, row.configuredById);
  const summary: SyncSummary = { pulled: 0, pushed: 0, created: 0, notes: 0, skipped: 0 };
  let cursor = row.cursors.deals ?? Date.now();
  try {
    await run.load();
    cursor = await run.pullDeals(cursor, summary);
    await run.pullContacts(summary);
    await run.pushLeads(summary);
    await run.pushNotes(summary);
  } catch (error) {
    summary.error = error instanceof HubspotError ? error.message : "hubspot_failed";
    console.error(`hubspot-sync: stopped (${error instanceof HubspotError ? error.message : error instanceof Error ? error.name : "unknown"})`);
  }
  // The pipeline may have changed while this run worked on the old one: its cursor then stays as saved.
  await db
    .update(integration)
    .set({ cursors: sql`case when ${integration.config} ->> 'pipelineId' = ${config.pipelineId} then ${JSON.stringify({ deals: cursor })}::jsonb else ${integration.cursors} end`, lastSyncAt: new Date(), lastError: summary.error ?? null, syncLockedUntil: null })
    // Only our own lease: a run that outlived it must not free the next run's lock.
    .where(ours);
  return summary;
}

class Run {
  private ownerByEmail = new Map<string, string>();
  private emailByOwner = new Map<string, string>();
  private memberByEmail = new Map<string, string>();
  private emailByMember = new Map<string, string>();
  private stageByRemote = new Map<string, LeadStage>();

  constructor(
    private client: HubSpot,
    private pipelineId: string,
    private stageMap: Record<LeadStage, string>,
    private creatorId: string | null,
  ) {
    // The first MailOcean stage mapped to a HubSpot stage wins when several map to it.
    for (const stage of [...LEAD_STATUSES].reverse()) this.stageByRemote.set(stageMap[stage], stage);
  }

  async load() {
    for (const o of await this.client.owners()) {
      this.ownerByEmail.set(o.email, o.id);
      this.emailByOwner.set(o.id, o.email);
    }
    for (const m of await db.select({ id: user.id, email: user.email }).from(user).where(isNull(user.deactivatedAt))) {
      this.memberByEmail.set(m.email.toLowerCase(), m.id);
      this.emailByMember.set(m.id, m.email.toLowerCase());
    }
  }

  private localDeal(c: ContactRow) {
    const owner = c.leadOwnerId ? this.ownerByEmail.get(this.emailByMember.get(c.leadOwnerId) ?? "") : undefined;
    return deal(c.leadStatus ? this.stageMap[c.leadStatus] : null, c.leadValue, owner ?? null);
  }

  private async contactById(id: string) {
    const [row] = await db.select().from(contact).where(eq(contact.id, id));
    return row ?? null;
  }

  private async linkByRemote(kind: Link["kind"], hubspotId: string) {
    const [row] = await db.select().from(hubspotLink).where(and(eq(hubspotLink.kind, kind), eq(hubspotLink.hubspotId, hubspotId)));
    return row ?? null;
  }

  private async saveLink(link: NewLink) {
    await db
      .insert(hubspotLink)
      .values({ ...link, syncedAt: new Date() })
      .onConflictDoUpdate({ target: [hubspotLink.kind, hubspotLink.localId], set: { hubspotId: link.hubspotId, localHash: link.localHash, remoteHash: link.remoteHash, syncedAt: new Date() } });
  }

  /** Applies a deal's stage, amount and owner to the lead; unknown stages and owners leave the lead's value. */
  private async applyDeal(c: ContactRow, r: HubspotRecord) {
    const stage = this.stageByRemote.get(r.properties.dealstage ?? "");
    // Several MailOcean stages can share one HubSpot stage: a lead already on one of them stays where it is.
    if (stage && !(c.leadStatus && this.stageMap[c.leadStatus] === r.properties.dealstage)) await setLeadStage(c.id, stage, null);
    const ownerEmail = this.emailByOwner.get(r.properties.hubspot_owner_id ?? "");
    const ownerId = ownerEmail ? this.memberByEmail.get(ownerEmail) : undefined;
    await setLeadDetails(c.id, { value: amountOf(r.properties.amount), ...(ownerId && { ownerId }) });
  }

  async pullDeals(cursor: number, summary: SyncSummary) {
    let newest = cursor;
    let after: string | undefined;
    for (let page = 0; page < MAX_DEAL_PAGES; page++) {
      const result = await this.client.searchDeals({ since: Math.max(0, cursor - OVERLAP_MS), pipelineId: this.pipelineId, properties: DEAL_PROPS, after });
      for (const r of result.results) {
        newest = Math.max(newest, remoteTime(r, "hs_lastmodifieddate"));
        try {
          const link = await this.linkByRemote("deal", r.id);
          if (link) await this.pullLinkedDeal(link, r, summary);
          else await this.importDeal(r, summary);
        } catch (error) {
          if (!isRecordError(error)) throw error;
          summary.skipped++;
        }
      }
      after = result.after;
      if (!after) break;
    }
    return newest;
  }

  private async pullLinkedDeal(link: Link, r: HubspotRecord, summary: SyncSummary) {
    // An erased contact (tombstone) or a lead taken out of the pipeline: the deal no longer comes back.
    const c = link.contactId ? await this.contactById(link.contactId) : null;
    if (!c?.leadStatus) return;
    const remote = hash(remoteDeal(r));
    if (remote === link.remoteHash) return;
    const localChanged = hash(this.localDeal(c)) !== link.localHash;
    if (localChanged && c.updatedAt.getTime() > remoteTime(r, "hs_lastmodifieddate")) return;
    await this.applyDeal(c, r);
    const updated = await this.contactById(c.id);
    if (!updated) return;
    await this.saveLink({ ...link, localHash: hash(this.localDeal(updated)), remoteHash: remote });
    summary.pulled++;
  }

  /** A deal made in HubSpot: its first contact becomes (or already is) a MailOcean lead. */
  private async importDeal(r: HubspotRecord, summary: SyncSummary) {
    if (!this.creatorId) return;
    const [remoteContactId] = await this.client.dealContacts(r.id);
    if (!remoteContactId) return;
    const contactLink = await this.linkByRemote("contact", remoteContactId);
    // Erased in MailOcean: never brought back.
    if (contactLink && !contactLink.contactId) return;
    const [person] = await this.client.readContacts([remoteContactId], CONTACT_PROPS);
    const email = z.email().max(254).safeParse(person?.properties.email?.trim().toLowerCase());
    if (!person || !email.success || (await blockedAddresses([email.data])).size > 0) return;
    let contactId = contactLink?.contactId ?? (await db.select({ id: contact.id }).from(contact).where(sql`lower(${contact.email}) = ${email.data}`))[0]?.id;
    if (!contactId) {
      const fields = remoteContact(person);
      const created = await createContact(this.creatorId, {
        email: email.data,
        firstName: fields.firstname || undefined,
        lastName: fields.lastname || undefined,
        company: fields.company || undefined,
        title: fields.jobtitle || undefined,
        website: fields.website || undefined,
        phone: fields.phone || undefined,
      });
      if (!created.ok) return;
      contactId = created.id;
    }
    // One deal per lead: a contact that already has a linked deal keeps it.
    const [dealLink] = await db.select().from(hubspotLink).where(and(eq(hubspotLink.kind, "deal"), eq(hubspotLink.localId, contactId)));
    if (dealLink) return;
    const c = await this.contactById(contactId);
    if (!c) return;
    // A member's latest decision took the contact out of the pipeline: a HubSpot deal does not overrule it.
    const [last] = await db.select({ to: leadEvent.toStage }).from(leadEvent).where(and(eq(leadEvent.contactId, c.id), isNotNull(leadEvent.actorId))).orderBy(desc(leadEvent.createdAt)).limit(1);
    if (!c.leadStatus && last && last.to === null) return;
    await this.applyDeal(c, r);
    if (!(await this.contactById(contactId))?.leadStatus) await setLeadStage(contactId, "new", null);
    const lead = await this.contactById(contactId);
    if (!lead) return;
    if (!contactLink) {
      await this.saveLink({ kind: "contact", localId: contactId, contactId, hubspotId: person.id, localHash: hash(localContact(lead)), remoteHash: hash(remoteContact(person)) });
    }
    await this.saveLink({ kind: "deal", localId: contactId, contactId, hubspotId: r.id, localHash: hash(this.localDeal(lead)), remoteHash: hash(remoteDeal(r)) });
    summary.created++;
  }

  async pullContacts(summary: SyncSummary) {
    const links = await db
      .select({ link: hubspotLink, c: contact })
      .from(hubspotLink)
      .innerJoin(contact, eq(contact.id, hubspotLink.contactId))
      .where(and(eq(hubspotLink.kind, "contact"), isNotNull(contact.leadStatus), sql`${hubspotLink.hubspotId} not like 'conflict:%'`))
      .orderBy(desc(contact.updatedAt))
      .limit(MAX_LEADS);
    for (let i = 0; i < links.length; i += 100) {
      const chunk = links.slice(i, i + 100);
      const remote = new Map((await this.client.readContacts(chunk.map((l) => l.link.hubspotId), CONTACT_PROPS)).map((r) => [r.id, r]));
      for (const { link, c } of chunk) {
        const r = remote.get(link.hubspotId);
        if (!r) continue;
        const fields = remoteContact(r);
        const remoteHash = hash(fields);
        if (remoteHash === link.remoteHash) continue;
        if (hash(localContact(c)) !== link.localHash && c.updatedAt.getTime() > remoteTime(r, "lastmodifieddate")) continue;
        const values = {
          firstName: fields.firstname || null,
          lastName: fields.lastname || null,
          company: fields.company || null,
          title: fields.jobtitle || null,
          website: fields.website || null,
          phone: fields.phone || null,
        };
        await db.update(contact).set({ ...values, updatedAt: new Date() }).where(eq(contact.id, c.id));
        await this.saveLink({ ...link, localHash: hash(localContact({ ...c, ...values })), remoteHash });
        summary.pulled++;
      }
    }
  }

  /** Runs one record's write; a record HubSpot refuses or no longer has is marked as synced and skipped. */
  private async guarded(summary: SyncSummary, write: () => Promise<void>, absorb: () => Promise<void>) {
    try {
      await write();
    } catch (error) {
      if (!isRecordError(error)) throw error;
      summary.skipped++;
      await absorb();
    }
  }

  async pushLeads(summary: SyncSummary) {
    const leads = await db.select().from(contact).where(isNotNull(contact.leadStatus)).orderBy(desc(contact.updatedAt)).limit(MAX_LEADS);
    if (leads.length === 0) return;
    const links = await db.select().from(hubspotLink).where(and(inArray(hubspotLink.kind, ["contact", "deal"]), inArray(hubspotLink.contactId, leads.map((l) => l.id))));
    const linkOf = (kind: "contact" | "deal", id: string) => links.find((l) => l.kind === kind && l.localId === id);

    const fresh = leads.filter((c) => !linkOf("contact", c.id));
    for (let i = 0; i < fresh.length; i += 100) {
      const chunk = fresh.slice(i, i + 100);
      const inputs = chunk.map((c) => ({ email: c.email.toLowerCase(), properties: { email: c.email.toLowerCase(), ...filled(localContact(c)) } }));
      let results: HubspotRecord[] = [];
      try {
        results = await this.client.upsertContacts(inputs);
      } catch (error) {
        if (!isRecordError(error)) throw error;
        // One address HubSpot refuses fails the batch: retry one by one, skipping the refused ones.
        for (const input of inputs) {
          try {
            results.push(...(await this.client.upsertContacts([input])));
          } catch (single) {
            if (!isRecordError(single)) throw single;
            summary.skipped++;
          }
        }
      }
      for (const r of results) {
        const c = chunk.find((x) => x.email.toLowerCase() === r.properties.email?.toLowerCase());
        // Never paired by position: a result that does not name its contact is skipped.
        if (!c) continue;
        let taken: Link | null = await this.linkByRemote("contact", r.id);
        // An erased person a member deliberately made a lead again: the tombstone gives way.
        if (taken && !taken.contactId) {
          await db.delete(hubspotLink).where(and(eq(hubspotLink.kind, "contact"), eq(hubspotLink.hubspotId, r.id)));
          taken = null;
        }
        // Merged or secondary emails can point at a HubSpot contact another lead already has: keep them apart.
        const link: NewLink = taken
          ? { kind: "contact", localId: c.id, contactId: c.id, hubspotId: `conflict:${c.id}`, localHash: null, remoteHash: null }
          : // Remote hash = what we sent: the next pull then brings in what HubSpot knows and MailOcean does not.
            { kind: "contact", localId: c.id, contactId: c.id, hubspotId: r.id, localHash: hash(localContact(c)), remoteHash: hash(localContact(c)) };
        await this.saveLink(link);
        links.push({ ...link, syncedAt: new Date() });
        if (!taken) summary.pushed++;
      }
    }

    for (const c of leads) {
      const link = linkOf("contact", c.id);
      if (!link || fresh.includes(c) || link.hubspotId.startsWith("conflict:")) continue;
      const local = localContact(c);
      if (hash(local) === link.localHash) continue;
      await this.guarded(
        summary,
        async () => {
          await this.client.updateContacts([{ id: link.hubspotId, properties: local }]);
          await this.saveLink({ ...link, localHash: hash(local), remoteHash: hash(local) });
          summary.pushed++;
        },
        () => this.saveLink({ ...link, localHash: hash(local) }),
      );
    }

    for (const c of leads) {
      const contactLink = linkOf("contact", c.id);
      if (!contactLink || contactLink.hubspotId.startsWith("conflict:")) continue;
      const local = this.localDeal(c);
      const dealLink = linkOf("deal", c.id);
      if (!dealLink) {
        const name = [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email;
        await this.guarded(
          summary,
          async () => {
            const id = await this.client.createDeal({ dealname: text(c.company ? `${c.company} (${name})` : name, 200), pipeline: this.pipelineId, ...dealPayload(local) }, contactLink.hubspotId);
            await this.saveLink({ kind: "deal", localId: c.id, contactId: c.id, hubspotId: id, localHash: hash(local), remoteHash: hash(local) });
            summary.pushed++;
          },
          // The HubSpot contact is gone or refuses the deal: remembered, so it is not tried every run.
          () => this.saveLink({ kind: "deal", localId: c.id, contactId: c.id, hubspotId: `skipped:${c.id}`, localHash: hash(local), remoteHash: null }),
        );
      } else if (!dealLink.hubspotId.startsWith("skipped:") && hash(local) !== dealLink.localHash) {
        // Deleted or moved away in HubSpot: the lead stays as it is and the deal is not recreated.
        await this.guarded(
          summary,
          async () => {
            await this.client.updateDeal(dealLink.hubspotId, dealPayload(local));
            await this.saveLink({ ...dealLink, localHash: hash(local), remoteHash: hash(local) });
            summary.pushed++;
          },
          () => this.saveLink({ ...dealLink, localHash: hash(local) }),
        );
      }
    }
  }

  /** Notes, replies and answers of linked leads, each added once to the HubSpot contact. */
  async pushNotes(summary: SyncSummary) {
    const linked = sql`exists (select 1 from ${hubspotLink} l join ${contact} c on c.id = l.contact_id where l.kind = 'contact' and l.contact_id = t.contact_id and l.hubspot_id not like 'conflict:%' and c.lead_status is not null)`;
    const unsent = (prefix: string) => sql`not exists (select 1 from ${hubspotLink} n where n.kind = 'note' and n.local_id = ${prefix} || t.id::text)`;
    const rows = await db.execute<{ kind: string; id: string; contact_id: string; title: string; body: string; at: Date }>(sql`
      select * from (
        select 'note' as kind, t.id, t.contact_id, 'Note in MailOcean' as title, t.body, t.created_at as at from ${contactNote} t where ${linked} and ${unsent("note:")}
        union all
        select 'reply', t.id, t.contact_id, 'Reply from ' || t.from_email || ': ' || t.subject, t.body, t.received_at from ${reply} t where t.kind = 'reply' and ${linked} and ${unsent("reply:")}
        union all
        select 'answer', t.id, t.contact_id, 'Answer sent from MailOcean: ' || t.subject, t.body, t.sent_at from ${memberMessage} t where t.status = 'sent' and ${linked} and ${unsent("answer:")}
      ) x order by at limit ${NOTES_PER_RUN}`);
    for (const row of rows.rows) {
      const [link] = await db.select().from(hubspotLink).where(and(eq(hubspotLink.kind, "contact"), eq(hubspotLink.localId, row.contact_id)));
      if (!link) continue;
      const localId = `${row.kind}:${row.id}`;
      await this.guarded(
        summary,
        async () => {
          const id = await this.client.createNote(noteBody(row.title, row.body), new Date(row.at), link.hubspotId);
          await this.saveLink({ kind: "note", localId, contactId: row.contact_id, hubspotId: id, localHash: null, remoteHash: null });
          summary.notes++;
        },
        // The HubSpot contact is gone: remember the note as handled so it is not tried every run.
        () => this.saveLink({ kind: "note", localId, contactId: row.contact_id, hubspotId: `skipped:${localId}`, localHash: null, remoteHash: null }),
      );
    }
  }
}

/** Plain text in HubSpot's rich-text note: escaped, line breaks kept. */
export function noteBody(title: string, body: string) {
  const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<p><strong>${escape(title.slice(0, 300))}</strong></p><p>${escape(body.slice(0, 10_000)).replace(/\r?\n/g, "<br>")}</p>`;
}
