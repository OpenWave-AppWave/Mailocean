import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { accountEvent, brand, type MailStream, mailTemplate, mailTemplateImage, mediaAsset } from "@/db/schema";
import { db, type Executor, type Tx } from "@/lib/db";
import { type Allowed, isUniqueViolation, type Result } from "@/lib/team";
import { cleanDoc, contentVariables, imagesOf, isLinkAllowed, type MailNode, placesLedTo, wholeLink } from "./content";
import type { TemplateValue } from "./ready-templates";
import { isOwnLink, placesIn, type RenderBrand, renderMail, UNSUBSCRIBE } from "./render";

/** What we know of a contact and a newsletter may use. */
export const CONTACT_VARIABLES = ["firstName", "lastName", "company", "title", "email"] as const;
const MAX_TEMPLATES = 200;

export type Content = { subject: string; preheader: string; doc: unknown };
export type TemplateInput = Content & { name: string; key: string | null; values: TemplateValue[] };
type Refusal = { ok: false; error: string; name?: string };

/** Images in sent mail are opened by people without an account; nothing else in the library is. */
export const publicImageUrl = (id: string) => new URL(`/i/${id}`, process.env.BETTER_AUTH_URL).toString();

export async function renderBrand(brandId: string, on: Executor = db): Promise<(RenderBrand & { linkDomains: string[] }) | null> {
  const [row] = await on
    .select({ name: brand.name, look: brand.look, website: brand.website, company: brand.company, address: brand.address, locale: brand.locale, linkDomains: brand.linkDomains, logoId: brand.logoId, logoAlt: mediaAsset.alt })
    .from(brand)
    .leftJoin(mediaAsset, eq(mediaAsset.id, brand.logoId))
    .where(eq(brand.id, brandId));
  if (!row) return null;
  const { logoId, logoAlt, ...rest } = row;
  return { ...rest, logo: logoId ? { id: logoId, alt: logoAlt ?? "" } : null };
}

/** The message checked and made into HTML and text, or why it cannot be saved. `known`: the variables it may use and what they hold. */
export function makeContent(of: RenderBrand & { linkDomains: string[] }, stream: MailStream, input: Content, known: ReadonlyMap<string, TemplateValue["type"]>): { ok: true; doc: MailNode; html: string; text: string } | Refusal {
  const checked = cleanDoc(input.doc);
  if (!checked.ok) return checked;
  const { variables, links, hosts, broken, tooMany } = contentVariables(checked.doc, input.subject, input.preheader);
  if (tooMany) return { ok: false, error: "too_many_variables" };
  if (broken.length) return { ok: false, error: "variable_broken", name: broken[0].slice(0, 60) };
  const unknown = variables.find((v) => !known.has(v.name));
  if (unknown) return { ok: false, error: "variable_unknown", name: unknown.name };
  // Such a value chooses where readers go: it has to be declared as a link, which is checked against the brand's domains.
  const loose = links.find((name) => known.get(name) !== "link");
  if (loose) return { ok: false, error: "variable_not_link", name: loose };
  // A value may be a one-time link or an order: only the brand's own sites get one.
  const foreign = stream === "transactional" && hosts.find((host) => !of.linkDomains.includes(host));
  if (foreign) return { ok: false, error: "link_domain_unknown", name: foreign };
  const made = renderMail({ doc: checked.doc, subject: input.subject, preheader: input.preheader, brand: of, stream, imageUrl: publicImageUrl });
  // Pieces of text that only together look like a place for a value.
  for (const name of [...placesIn(made.html), ...placesIn(made.text)]) if (!known.has(name) && !(stream === "marketing" && name === UNSUBSCRIBE)) return { ok: false, error: "variable_broken", name };
  return { ok: true, doc: checked.doc, ...made };
}

/** Every picture of a message has to be in the library, and becomes reachable without signing in. */
export async function publishImages(tx: Tx, of: RenderBrand, doc: MailNode): Promise<boolean> {
  const ids = [...new Set([...imagesOf(doc), ...(of.logo ? [of.logo.id] : [])])];
  if (!ids.length) return true;
  // Locked: a picture being deleted is gone here, and one used here is refused there (`mail_template_image`).
  const found = await tx.select({ id: mediaAsset.id }).from(mediaAsset).where(and(inArray(mediaAsset.id, ids), eq(mediaAsset.kind, "image"))).orderBy(asc(mediaAsset.id)).for("update");
  if (found.length < ids.length) return false;
  await tx.update(mediaAsset).set({ publicAt: new Date() }).where(and(inArray(mediaAsset.id, ids), isNull(mediaAsset.publicAt)));
  return true;
}

export const listTemplates = (brandId?: string) =>
  db
    .select({ id: mailTemplate.id, brandId: mailTemplate.brandId, brand: brand.name, kind: mailTemplate.kind, name: mailTemplate.name, key: mailTemplate.key, subject: mailTemplate.subject, updatedAt: mailTemplate.updatedAt })
    .from(mailTemplate)
    .innerJoin(brand, eq(brand.id, mailTemplate.brandId))
    .where(brandId ? eq(mailTemplate.brandId, brandId) : undefined)
    .orderBy(asc(sql`lower(${brand.name})`), asc(sql`lower(${mailTemplate.name})`));

export async function getTemplate(id: string) {
  const [row] = await db.select().from(mailTemplate).where(eq(mailTemplate.id, id));
  return row ?? null;
}

/** The variables a message may use: the declared values of a transactional one, else what we know of a contact. */
export const knownVariables = (kind: MailStream, values: TemplateValue[]) => new Map<string, TemplateValue["type"]>(kind === "transactional" ? values.map((v) => [v.name, v.type]) : CONTACT_VARIABLES.map((name) => [name, "text"]));

/**
 * Saves a template or adds one. What the API sends from then on is this version, as a whole. So a transactional one that
 * leads readers to a place that is neither the brand's nor in it already needs `proven`: a member who gave their own
 * password. (One that is added comes from a ready template or a copy, `createTemplateAction`.)
 */
export async function saveTemplate(memberId: string, target: { id: string } | { brandId: string; kind: MailStream }, input: TemplateInput, allowed: Allowed, proven = false): Promise<{ ok: true; id: string } | Refusal> {
  const current = "id" in target ? await getTemplate(target.id) : null;
  if ("id" in target && !current) return { ok: false, error: "not_found" };
  const { brandId, kind } = current ?? (target as { brandId: string; kind: MailStream });
  const values = kind === "transactional" ? input.values : [];
  const key = kind === "transactional" ? input.key : null;
  if (kind === "transactional" && !key) return { ok: false, error: "key_required" };
  if (new Set(values.map((v) => v.name)).size < values.length) return { ok: false, error: "value_repeated" };
  const reserved = values.find((v) => isOwnLink(v.name));
  if (reserved) return { ok: false, error: "value_reserved", name: reserved.name };
  const wrong = values.find((v) => v.type === "link" && v.example && (!isLinkAllowed(v.example) || wholeLink(v.example)));
  if (wrong) return { ok: false, error: "value_example_invalid", name: wrong.name };
  try {
    return await db.transaction(async (tx): Promise<{ ok: true; id: string } | Refusal> => {
      if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
      // Held to the end: a change of the brand's look comes before this template is made or makes it again after.
      await tx.select({ id: brand.id }).from(brand).where(eq(brand.id, brandId)).for("update");
      const of = await renderBrand(brandId, tx);
      if (!of) return { ok: false, error: "not_found" };
      const made = makeContent(of, kind, input, knownVariables(kind, values));
      if (!made.ok) return made;
      const { doc, html, text } = made;
      const [before] = current && kind === "transactional" ? await tx.select({ doc: mailTemplate.doc }).from(mailTemplate).where(eq(mailTemplate.id, current.id)).for("update") : [];
      const known = before && new Set([...placesLedTo(before.doc), ...of.linkDomains, ...(of.website ? [new URL(of.website).hostname] : [])]);
      const added = known ? [...placesLedTo(doc)].filter((place) => !known.has(place)) : [];
      if (added.length && !proven) return { ok: false, error: "own_password_required" };
      if (added.length) await tx.insert(accountEvent).values({ type: "brand_domains_changed", actorId: memberId, detail: `${of.name}, ${input.name}: ${added.join(", ")}`.slice(0, 500) });
      const row = { name: input.name, key, values, subject: input.subject, preheader: input.preheader, doc, html, text, updatedAt: new Date() };
      if (!(await publishImages(tx, of, doc))) return { ok: false, error: "image_missing" };
      if (!current && (await tx.$count(mailTemplate, eq(mailTemplate.brandId, brandId))) >= MAX_TEMPLATES) return { ok: false, error: "too_many_templates" };
      const [saved] = current
        ? await tx.update(mailTemplate).set(row).where(eq(mailTemplate.id, current.id)).returning({ id: mailTemplate.id })
        : await tx.insert(mailTemplate).values({ ...row, brandId, kind, createdById: memberId }).returning({ id: mailTemplate.id });
      if (!saved) return { ok: false, error: "not_found" };
      await tx.delete(mailTemplateImage).where(eq(mailTemplateImage.templateId, saved.id));
      const images = imagesOf(doc);
      if (images.length) await tx.insert(mailTemplateImage).values(images.map((mediaId) => ({ templateId: saved.id, mediaId })));
      return { ok: true, id: saved.id };
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "template_exists" };
    throw error;
  }
}

export async function deleteTemplate(id: string, allowed: Allowed): Promise<Result> {
  return db.transaction(async (tx): Promise<Result> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    const [row] = await tx.delete(mailTemplate).where(eq(mailTemplate.id, id)).returning({ id: mailTemplate.id });
    return row ? { ok: true } : { ok: false, error: "not_found" };
  });
}

/** A brand's look or footer changed: its saved templates are made again in the same transaction. */
export async function remakeTemplates(tx: Tx, brandId: string) {
  const of = await renderBrand(brandId, tx);
  if (!of) return;
  if (of.logo) await tx.update(mediaAsset).set({ publicAt: new Date() }).where(and(eq(mediaAsset.id, of.logo.id), isNull(mediaAsset.publicAt)));
  const rows = await tx.select({ id: mailTemplate.id, kind: mailTemplate.kind, subject: mailTemplate.subject, preheader: mailTemplate.preheader, doc: mailTemplate.doc }).from(mailTemplate).where(eq(mailTemplate.brandId, brandId)).orderBy(asc(mailTemplate.id)).for("update");
  for (const row of rows) await tx.update(mailTemplate).set(renderMail({ ...row, brand: of, stream: row.kind, imageUrl: publicImageUrl })).where(eq(mailTemplate.id, row.id));
}
