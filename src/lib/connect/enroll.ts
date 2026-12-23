import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { type appConnection, campaign, campaignContact, contact, externalRef, personalization } from "@/db/schema";
import { getSequence } from "@/lib/campaigns";
import { isValidEmail, normaliseEmail } from "@/lib/contact-import";
import { addOrFillContact, blockedAddresses } from "@/lib/contacts";
import { db, type Tx } from "@/lib/db";
import { inTalksSql } from "@/lib/deals";
import { checkDomains } from "@/lib/email-check";
import { cut, type Envelope, type EventData, type EventResult } from "@/lib/ocean/contract";
import type { Origin } from "@/lib/origin";
import { aiLineUsage } from "@/lib/template";
import type { Failure, Outcome } from "./inbox";
import { CLOSED, openSettings, UUID } from "./links";
import { lookups } from "./turns";

// `campaign.enroll`: a member of ADTsunami puts one person from an ad lead into one campaign here.

type Connection = typeof appConnection.$inferSelect;
type Enroll = Omit<Envelope, "data"> & { data: EventData<"campaign.enroll"> };

/** For the window in ADTsunami: every campaign with its state, and whether people are accepted at all. */
export async function campaignOptions(connection: Connection): Promise<EventResult<"options.get">> {
  const campaigns = await db.select({ id: campaign.id, name: campaign.name, state: campaign.status }).from(campaign).orderBy(asc(sql`lower(${campaign.name})`));
  return { kind: "campaigns", accepts: connection.settings.acceptPeople === true, campaigns };
}

/** Who in the other app said this person may be written to, for each campaign it put them in. */
export const enrolmentBasis = (contactId: string) =>
  db
    .select({ campaign: campaign.name, app: campaignContact.originName, by: campaignContact.basisConfirmedBy, at: campaignContact.basisConfirmedAt })
    .from(campaignContact)
    .innerJoin(campaign, eq(campaign.id, campaignContact.campaignId))
    .where(and(eq(campaignContact.contactId, contactId), isNotNull(campaignContact.basisConfirmedAt)))
    .orderBy(asc(campaignContact.enrolledAt));

const refused = (status: Failure["status"], code: string, message: string): Failure => ({ ok: false, status, code, message });
const clean = (value: string | null, max = 200) => cut(value?.replace(/[\p{Cf}\p{Co}]/gu, "").replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim() ?? "", max) || undefined;

/** Looks up what must not be waited for in a transaction, and gives back the change itself. */
export async function enroll(connection: Connection, event: Enroll): Promise<(tx: Tx) => Promise<Outcome<EventResult<"campaign.enroll">>>> {
  const { data, actor } = event;
  const email = normaliseEmail(data.person.email);
  const valid = isValidEmail(email);
  const domain = email.slice(email.lastIndexOf("@") + 1);
  const mailable = valid && connection.settings.acceptPeople === true && (await lookups.run(connection.id, () => checkDomains([domain]))).get(domain) !== false;
  const confirmedAt = new Date(data.basis.confirmedAt);
  const [name, address] = [clean(actor?.name ?? null), clean(actor?.email ?? null, 320)];

  return async (tx) => {
    // Somebody has to answer for the basis.
    if (!name || !address) return refused(422, "invalid", "The event names nobody who confirmed the basis");
    // Only a lead: a "deal" here would count as one in Hydrophone and lock the contact.
    if (data.ref.type !== "lead" || confirmedAt.getUTCFullYear() < 2000 || confirmedAt.getTime() > Date.now() + 86_400_000) return refused(422, "invalid", "The event does not fit the contract");
    // Held until the end, so that neither the switch nor the campaign changes under the enrolment.
    const settings = await openSettings(tx, connection.id);
    if (!settings) return CLOSED;
    if (settings.acceptPeople !== true || connection.settings.acceptPeople !== true) return refused(409, "enroll_disabled", "MailOcean does not accept people from this connection");
    const [target] = UUID.test(data.campaignId) ? await tx.select({ id: campaign.id, state: campaign.status }).from(campaign).where(eq(campaign.id, data.campaignId)).for("share") : [];
    if (!target) return refused(404, "campaign_missing", "No such campaign");
    // The member saw another state: a campaign started since then would write to people nobody meant to write to now.
    if (target.state !== data.expectedState) return refused(409, "campaign_state_changed", "The campaign's state changed");
    const line = aiLineUsage((await getSequence(target.id, tx)).flatMap((step) => step.variants.flatMap((v) => [v.subject, v.body])));
    if (line === "required") return refused(422, "needs_ai_line", "This campaign needs an AI line for each person");
    if (!valid || !mailable) return refused(422, "invalid_email", "This address takes no mail");
    if ((await blockedAddresses([email], tx)).size) return refused(409, "suppressed", "This address is on the blocklist");

    const by: Origin = { kind: "connection", id: connection.id, name: "ADTsunami" };
    const [firstName, ...rest] = (clean(data.person.name) ?? "").split(" ");
    const fields = { email, firstName: firstName || undefined, lastName: rest.join(" ") || undefined, company: clean(data.person.company), phone: clean(data.person.phone) };
    let saved = await addOrFillContact(by, fields, mailable, tx);
    // In another running sequence its fields stay as they are; joining this campaign changes none of them.
    if (!saved.ok && saved.error === "in_campaign") saved = await addOrFillContact(by, { email }, mailable, tx);
    if (!saved.ok) return refused(409, "suppressed", "This person cannot be added");
    // A member of the other app chose them for this campaign, with a basis of their own.
    await tx.update(contact).set({ newsletterOnly: false }).where(eq(contact.id, saved.id));
    const [person] = await tx.select({ emailStatus: contact.emailStatus, inTalks: inTalksSql }).from(contact).where(eq(contact.id, saved.id));
    if (person.emailStatus !== "valid") return refused(422, "invalid_email", "This address takes no mail");
    if (person.inTalks) return refused(409, "suppressed", "Sales is already talking to this person");

    const basis = { originKind: by.kind, originId: by.id, originName: by.name, basisConfirmedBy: `${name} <${address}>`, basisConfirmedAt: confirmedAt };
    const [joined] = await tx.insert(campaignContact).values({ campaignId: target.id, contactId: saved.id, ...basis }).onConflictDoNothing().returning({ id: campaignContact.id });
    // A list had put the person there already: the basis is kept all the same.
    if (!joined) await tx.update(campaignContact).set(basis).where(and(eq(campaignContact.campaignId, target.id), eq(campaignContact.contactId, saved.id), isNull(campaignContact.basisConfirmedAt)));
    // Settled without a line, so that nobody pays for one: the template's own text is used (R11).
    if (joined && line === "fallback") await tx.insert(personalization).values({ campaignId: target.id, contactId: saved.id, status: "failed", error: "not_generated" }).onConflictDoNothing();
    // Erased here while this waited: `once` then takes everything above back.
    const [linked] = await tx
      .insert(externalRef)
      .values({ connectionId: connection.id, remoteType: "lead", remoteId: data.ref.id, localType: "contact", localId: saved.id })
      .onConflictDoUpdate({ target: [externalRef.connectionId, externalRef.remoteType, externalRef.remoteId], set: { localId: saved.id, formerIds: sql`case when ${externalRef.localId} in (${saved.id}, '') then ${externalRef.formerIds} else array_remove(${externalRef.formerIds}, ${saved.id}) || ${externalRef.localId} end` }, setWhere: isNull(externalRef.erasedAt) })
      .returning({ localId: externalRef.localId });
    if (!linked) return refused(409, "erased_here", "This person was erased here");
    const url = new URL(`/contacts/${saved.id}`, process.env.BETTER_AUTH_URL ?? "http://localhost:3000").href;
    return { ok: true, value: { contact: { id: saved.id, url }, outcome: joined ? "enrolled" : "already_enrolled", campaignState: target.state } };
  };
}
