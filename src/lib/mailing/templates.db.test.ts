import { randomBytes } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { GET } from "@/app/i/[id]/route";
import { accountEvent, mailTemplate, mailTemplateImage, mediaAsset } from "@/db/schema";
import { db } from "@/lib/db";
import { deleteMedia } from "@/lib/media";
import { createMember } from "@/lib/team";
import { DEFAULT_LOOK } from "./brand-look";
import { type BrandInput, deleteBrand, saveBrand } from "./brands";
import { READY_IDS, readyTemplate } from "./ready-templates";
import { deleteTemplate, getTemplate, listTemplates, publicImageUrl, renderBrand, saveTemplate, type TemplateInput } from "./templates";

const tag = () => randomBytes(4).toString("hex");
const yes = async () => true;
const base = (over: Partial<BrandInput> = {}): BrandInput => ({ name: `Brand ${tag()}`, website: null, logoId: null, look: DEFAULT_LOOK, locale: "pl", company: "Morze sp. z o.o.", address: "Gdańsk", privacyUrl: null, linkDomains: [], ...over });
const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const input = (over: Partial<TemplateInput> = {}): TemplateInput => ({ name: `T ${tag()}`, key: null, values: [], subject: "Temat", preheader: "", doc: { type: "doc", content: [para("Treść")] }, ...over });
let actor: string;

async function brand(over: Partial<BrandInput> = {}) {
  const made = await saveBrand(actor, null, base(over));
  if (!made.ok) throw new Error(made.error);
  return made.id;
}
async function image(kind: "image" | "pdf" = "image") {
  const [row] = await db.insert(mediaAsset).values({ kind, name: "f", size: 3, alt: "Alt", contentType: kind === "image" ? "image/png" : "application/pdf", data: Buffer.from("abc"), createdById: actor }).returning({ id: mediaAsset.id });
  return row.id;
}
async function saved(brandId: string, over: Partial<TemplateInput> = {}, kind: "marketing" | "transactional" = "marketing") {
  const made = await saveTemplate(actor, { brandId, kind }, input(over), yes);
  if (!made.ok) throw new Error(`${made.error} ${made.name ?? ""}`);
  return made.id;
}
const open = (id: string) => GET(new Request("http://localhost/i/x"), { params: Promise.resolve({ id }) });

beforeAll(async () => {
  process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
  const created = await createMember(`template-actor.${tag()}@db-test.example`, "Actor", "db-test-password-1234");
  if (!created.ok) throw new Error(created.error);
  actor = created.userId;
});
afterAll(async () => {
  await db.$client.end();
});

it("saves every ready template for a brand, with its HTML and text made", async () => {
  const brandId = await brand();
  for (const id of READY_IDS) {
    const { stream, key = null, values = [], content } = readyTemplate(id, "pl", "https://shop.example.com");
    const row = await getTemplate(await saved(brandId, { ...content, name: id, key, values }, stream));
    expect(row?.html, id).toContain("Morze sp. z o.o.");
    expect(row?.text, id).not.toContain("<");
  }
  expect((await listTemplates(brandId)).map((t) => t.name).sort()).toEqual([...READY_IDS].sort());
});

it("refuses a variable without a value, a repeated name or key, and a transactional template without a key", async () => {
  const brandId = await brand();
  const save = (over: Partial<TemplateInput>, kind: "marketing" | "transactional" = "marketing") => saveTemplate(actor, { brandId, kind }, input(over), yes);
  expect(await save({ subject: "Nr {{orderNumber}}" })).toEqual({ ok: false, error: "variable_unknown", name: "orderNumber" });
  expect(await save({ subject: "Cześć {{firstName" })).toMatchObject({ ok: false, error: "variable_broken" });
  expect(await save({}, "transactional")).toEqual({ ok: false, error: "key_required" });
  const value = { name: "orderNumber", type: "text" as const, required: true, example: "1" };
  expect(await save({ key: "k", values: [value, value] }, "transactional")).toEqual({ ok: false, error: "value_repeated" });
  expect(await save({ key: "k", values: [{ ...value, type: "link", example: "javascript:x" }] }, "transactional")).toMatchObject({ error: "value_example_invalid" });
  const button = { type: "doc", content: [{ type: "button", attrs: { href: "{{orderNumber}}" }, content: [{ type: "text", text: "Ok" }] }] };
  // Whoever fills it would choose where readers go: only a declared link may, and nothing we know of a contact.
  expect(await save({ key: "k", values: [value], doc: button }, "transactional")).toEqual({ ok: false, error: "variable_not_link", name: "orderNumber" });
  expect(await save({ doc: JSON.parse(JSON.stringify(button).replace("orderNumber", "company")) })).toEqual({ ok: false, error: "variable_not_link", name: "company" });
  // Its value would go to a site that is not the brand's.
  const passing = (host: string) => ({ type: "doc", content: [{ type: "button", attrs: { href: `https://${host}/?u={{orderNumber}}` }, content: [{ type: "text", text: "Ok" }] }] });
  expect(await save({ key: "k", values: [value], doc: passing("other.example.com") }, "transactional")).toEqual({ ok: false, error: "link_domain_unknown", name: "other.example.com" });
  const written = (text: string) => ({ type: "doc", content: [para(text)] });
  for (const text of ["https://other.example.com/?u={{orderNumber}}", "Zobacz http://other.example.com/a/{{orderNumber}}."]) expect(await save({ key: "k", values: [value], doc: written(text) }, "transactional")).toMatchObject({ error: "link_domain_unknown", name: "other.example.com" });
  expect(await saveTemplate(actor, { brandId: await brand({ linkDomains: ["shop.example.com"] }), kind: "transactional" }, input({ key: "k", values: [value], doc: passing("shop.example.com") }), yes)).toMatchObject({ ok: true });
  expect(await save({ key: "k", values: [{ ...value, name: "unsubscribeUrl" }] }, "transactional")).toMatchObject({ error: "value_reserved" });
  expect(await save({ doc: { type: "doc", content: [{ type: "paragraph", content: ["{", "{@x}", "}"].map((text) => ({ type: "text", text })) }] } })).toEqual({ ok: false, error: "variable_broken", name: "x" });
  expect(await save({ name: "Order", key: "order", subject: "Nr {{orderNumber}}", values: [value] }, "transactional")).toMatchObject({ ok: true });
  expect(await save({ name: "ORDER" })).toEqual({ ok: false, error: "template_exists" });
  expect(await save({ key: "order" }, "transactional")).toEqual({ ok: false, error: "template_exists" });
  // Another brand has names and keys of its own; a newsletter template never gets a key.
  const other = await saveTemplate(actor, { brandId: await brand(), kind: "marketing" }, input({ name: "Order", key: "order" }), yes);
  expect(other.ok && (await getTemplate(other.id))?.key).toBeNull();
  expect(await saveTemplate(actor, { brandId, kind: "marketing" }, input(), async () => false)).toEqual({ ok: false, error: "unauthorized" });
});

it("opens to readers only the pictures placed in mail, and keeps those in the library", async () => {
  const [used, logo, loose, pdf] = [await image(), await image(), await image(), await image("pdf")];
  const brandId = await brand({ logoId: logo });
  const picture = (id: string) => ({ type: "doc", content: [{ type: "image", attrs: { src: `/api/media/${id}`, alt: "Kurtka" } }] });
  expect((await open(used)).status).toBe(404);
  const id = await saved(brandId, { doc: picture(used) });
  expect((await getTemplate(id))?.html).toContain(publicImageUrl(used));
  for (const shown of [used, logo]) {
    const response = await open(shown);
    expect([response.status, response.headers.get("content-type"), response.headers.get("cache-control")]).toEqual([200, "image/png", "public, max-age=31536000, immutable"]);
  }
  for (const hidden of [loose, pdf, "0b9f6a52-3c1d-4e8f-9a77-1c2d3e4f5a6b", "x' or 1=1"]) expect((await open(hidden)).status, hidden).toBe(404);
  for (const wrong of [pdf, "0b9f6a52-3c1d-4e8f-9a77-1c2d3e4f5a6b"]) expect(await saveTemplate(actor, { id }, input({ doc: picture(wrong) }), yes)).toEqual({ ok: false, error: "image_missing" });
  expect((await open(pdf)).status).toBe(404);
  expect(await deleteMedia(used)).toEqual({ ok: false, error: "media_in_use" });
  expect(await deleteTemplate(id, yes)).toEqual({ ok: true });
  expect(await deleteMedia(used)).toEqual({ ok: true });
  // Used and deleted at the same moment: one of the two is refused, never a template without its picture.
  for (let i = 0; i < 8; i++) {
    const racing = await image();
    const [put, gone] = await Promise.all([saveTemplate(actor, { brandId, kind: "marketing" }, input({ doc: picture(racing) }), yes), deleteMedia(racing)]);
    expect([put.ok, gone.ok].filter(Boolean)).toHaveLength(1);
  }
  // The deletion has already seen no use when the other side commits its own.
  const [late, template] = [await image(), await saved(brandId)];
  let deletion: ReturnType<typeof deleteMedia> | undefined;
  await db.transaction(async (tx) => {
    await tx.insert(mailTemplateImage).values({ templateId: template, mediaId: late });
    deletion = deleteMedia(late);
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  expect(await deletion).toEqual({ ok: false, error: "media_in_use" });
});

it("makes saved templates again when the brand changes its look, and drops them with the brand", async () => {
  const brandId = await brand();
  const id = await saved(brandId);
  const before = await getTemplate(id);
  await saveBrand(actor, brandId, base({ look: { ...DEFAULT_LOOK, surface: "#fff8e1" }, company: "Nowa nazwa" }));
  const after = await getTemplate(id);
  expect(after?.html).toContain("#fff8e1");
  expect(after?.html).toContain("Nowa nazwa");
  expect(after?.doc).toEqual(before?.doc);
  expect((await renderBrand(brandId))?.company).toBe("Nowa nazwa");
  await deleteBrand(actor, brandId);
  expect(await db.$count(mailTemplate, eq(mailTemplate.brandId, brandId))).toBe(0);
});

it("a transactional template leads readers somewhere new only with the member's own password", async () => {
  const brandId = await brand({ website: "https://shop.example.com", linkDomains: ["pay.example.com"] });
  const link = (...hrefs: string[]) => ({ type: "doc", content: hrefs.map((href) => ({ type: "paragraph", content: [{ type: "text", text: "x", marks: [{ type: "link", attrs: { href } }] }] })) });
  const id = await saved(brandId, { key: "order", doc: link("https://old.example.com") }, "transactional");
  const known = ["https://old.example.com/a", "https://shop.example.com", "https://pay.example.com"];
  const save = (name: string, hrefs: string[], proven?: boolean) => saveTemplate(actor, { id }, input({ name, key: "order", doc: link(...hrefs) }), yes, proven);
  expect(await save("Order", known)).toMatchObject({ ok: true });
  expect(await save("Order", [...known, "https://new.example.com"])).toEqual({ ok: false, error: "own_password_required" });
  const name = `Order ${tag()}`;
  expect(await save(name, [...known, "https://new.example.com"], true)).toMatchObject({ ok: true });
  expect(await db.$count(accountEvent, and(eq(accountEvent.type, "brand_domains_changed"), like(accountEvent.detail, `%${name}: new.example.com`)))).toBe(1);
  expect(await save("Order", [...known, "https://new.example.com/2"])).toMatchObject({ ok: true });
  // A newsletter asks for the password when it is sent.
  const news = await saved(brandId);
  expect(await saveTemplate(actor, { id: news }, input({ doc: link("https://new.example.com") }), yes)).toMatchObject({ ok: true });
});
