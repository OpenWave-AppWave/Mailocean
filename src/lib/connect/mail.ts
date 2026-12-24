import { z } from "zod";
import { BOUNCES, OUTGOING_ERRORS, OUTGOING_STATUSES } from "@/db/schema";
import { isValidEmail, normaliseEmail, toStorable } from "@/lib/contact-import";
import { withoutQueryValues } from "@/lib/db";
import { checkDomains } from "@/lib/email-check";
import { acceptMail, holdBrandOf, mailStatus, PER_KEY_DAY, PER_RECIPIENT_HOUR, type Refused } from "@/lib/mailing/queue";
import { EVENT_NAME, reportEvent } from "@/lib/mailing/series";
import { plainName, subscribeFromSite } from "@/lib/mailing/subscribers";
import { createApi, defineRoute, type Route } from "@/lib/ocean/rest";
import { allow, secondsLeft } from "@/lib/rate-limit";
import { once } from "./inbox";
import { authenticateKey, keyStillWorks, MAIL_SCOPE } from "./keys";
import { answers, lookups } from "./turns";

// `/api/v1/mail`: a site of ours sends one of its brand's templates to one person. Only templates and values come in:
// no HTML, subject or sender. The one part of the API that sends anything, with a kind of key that opens nothing else.

const SENDS_PER_MINUTE = 120;
const READS_PER_MINUTE = 60;

const REFUSED: Record<Refused["error"], { status: 404 | 409 | 422; message: (name: string) => string }> = {
  template_not_found: { status: 404, message: () => "This brand has no transactional template with this key" },
  unknown_value: { status: 422, message: (name) => `The template has no value called ${name}` },
  missing_value: { status: 422, message: (name) => `The value ${name} is missing` },
  link_not_allowed: { status: 422, message: (name) => `${name}: links start with https:// and lead to the brand's own domains, set on the brand's page. A value of type text cannot hold a link` },
  message_too_large: { status: 422, message: () => "The values make the message too large" },
  address_refused: { status: 422, message: () => "This address refused mail for good, or its domain takes no mail. When the person says it works again, a member allows it in the sending log" },
  sender_not_ready: { status: 409, message: () => "The brand has no working sender for transactional mail, or it was stopped because of bounces or complaints" },
  daily_limit: { status: 422, message: () => `Today's limit of the brand's sender, or of ${PER_KEY_DAY} messages a day for one key, is reached` },
  too_many_for_recipient: { status: 422, message: () => `This person got ${PER_RECIPIENT_HOUR} messages of this brand within an hour` },
};

const KEY_REVOKED = { ok: false, status: 409, code: "key_revoked", message: "This API key was revoked" } as const;

const sendMail = defineRoute({
  method: "POST",
  path: "/mail",
  scope: MAIL_SCOPE,
  summary: "Send a transactional template of the key's brand to one person. It goes out within seconds; the same Idempotency-Key never sends it twice",
  body: z.strictObject({
    /** The key shown in the template's settings. */
    template: z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/),
    to: z.strictObject({
      email: z.string().max(254).transform((s) => normaliseEmail(toStorable(s))).refine(isValidEmail),
      name: z.string().max(200).transform((s) => toStorable(s).replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim()).default(""),
    }),
    values: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/), z.string().max(2000).transform(toStorable)).default({}),
  }),
  response: z.object({ id: z.string(), status: z.literal("queued") }),
  run: ({ principal, body, idempotencyKey }) =>
    once(principal.id, idempotencyKey as string, "mail.send", body, async (tx) => {
      await holdBrandOf(tx, principal.id);
      // The turn of a request may come when its key is revoked already.
      if (!(await keyStillWorks(tx, principal.id))) return KEY_REVOKED;
      const accepted = await acceptMail(tx, principal.id, { template: body.template, to: body.to, values: new Map(Object.entries(body.values)) });
      if (accepted.ok) return { ok: true, status: 201, value: { id: accepted.id, status: "queued" as const } };
      const { status, message } = REFUSED[accepted.error];
      return { ok: false, status, code: accepted.error, message: message(accepted.name ?? "") };
    }),
});

const line = (max: number) => z.string().max(max).transform((s) => toStorable(s).replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim());
const address = z.string().max(254).transform((s) => normaliseEmail(toStorable(s))).refine(isValidEmail);

const addSubscriber = defineRoute({
  method: "POST",
  path: "/subscribers",
  scope: MAIL_SCOPE,
  summary: "Sign somebody up to one of the brand's lists. With consent (what they agreed to on your site, and when) at once; without it, or for somebody who once unsubscribed, they get a mail with a button first",
  body: z.strictObject({
    /** The id shown in the list's settings. */
    list: z.uuid().toLowerCase(),
    email: address,
    firstName: line(100).default(""),
    consent: z
      .strictObject({
        at: z.iso.datetime().refine((value) => value >= "2000" && Date.parse(value) <= Date.now() + 5 * 60_000),
        /** The words they agreed to. */
        text: line(800).pipe(z.string().min(1)),
        /** Where: "checkout", "account settings". */
        source: line(100).pipe(z.string().min(1)),
      })
      .optional(),
  }),
  response: z.object({ status: z.enum(["active", "pending"]) }),
  run: async ({ principal, body, idempotencyKey }) => {
    const domain = body.email.slice(body.email.lastIndexOf("@") + 1);
    if (lookups.full(principal.id)) return { ok: false, status: 409, code: "busy", message: "Too many addresses are being checked: try again in a few seconds" };
    // Before the transaction: it must not wait for DNS.
    if ((await lookups.run(principal.id, () => checkDomains([domain]))).get(domain) === false) return { ok: false, status: 422, code: "address_refused", message: REFUSED.address_refused.message("") };
    return once(principal.id, idempotencyKey as string, "subscriber.add", body, async (tx) => {
      const [held] = await holdBrandOf(tx, principal.id);
      if (!held || !(await keyStillWorks(tx, principal.id))) return KEY_REVOKED;
      const consent = body.consent ? { at: new Date(body.consent.at), text: `${body.consent.text} (${body.consent.source})` } : null;
      const added = await subscribeFromSite(tx, { id: principal.id, name: principal.name }, held.id, body.list, { email: body.email, firstName: plainName(body.firstName) }, consent);
      if (added.ok) return { ok: true, status: 201, value: { status: added.status } };
      if (added.error === "list_not_found") return { ok: false, status: 404, code: added.error, message: "This brand has no such list, or the list has no consent text for the confirmation" };
      const { status, message } = REFUSED[added.error];
      return { ok: false, status, code: added.error, message: message("") };
    });
  },
});

const reportOne = defineRoute({
  method: "POST",
  path: "/events",
  scope: MAIL_SCOPE,
  summary: "Something happened to one of the brand's active subscribers. A series that waits for this event starts for them, once. The answer is the same whether or not one does",
  body: z.strictObject({
    /** As it stands in the series: "order-placed". */
    name: z.string().regex(EVENT_NAME),
    email: address,
  }),
  response: z.object({ accepted: z.literal(true) }),
  run: async ({ principal, body, idempotencyKey }) => {
    // shortcut: in memory, so it starts again with the app; every report is kept for 90 days, this keeps their number down.
    if (!allow(`mail-event-day:${principal.id}`, PER_KEY_DAY, 86_400_000)) return { ok: false, status: REFUSED.daily_limit.status, code: "daily_limit", message: REFUSED.daily_limit.message("") };
    return once(principal.id, idempotencyKey as string, "event.report", body, async (tx) => {
      const [held] = await holdBrandOf(tx, principal.id);
      if (!held || !(await keyStillWorks(tx, principal.id))) return KEY_REVOKED;
      await reportEvent(tx, held.id, body.name, body.email);
      return { ok: true, status: 201, value: { accepted: true as const } };
    });
  },
});

const readStatus = defineRoute({
  method: "GET",
  path: "/mail/{id}",
  scope: MAIL_SCOPE,
  summary: "How a message this key sent is doing. sender_failed on a queued one means that it will be tried again; unconfirmed: handed over, but the server did not confirm it; key_revoked: the key was revoked while it waited",
  params: z.object({ id: z.uuid().toLowerCase() }),
  response: z.object({ id: z.string(), status: z.enum(OUTGOING_STATUSES), sentAt: z.iso.datetime().nullable(), error: z.enum(OUTGOING_ERRORS).nullable(), /** "hard": there is no such address; "refused": refused for good, maybe not because of the address; "soft": not delivered this time. */ bounce: z.enum(BOUNCES).nullable(), complained: z.boolean() }),
  run: async ({ principal, params }) => {
    const row = await answers.run(principal.id, () => mailStatus(principal.id, params.id));
    return row ? { ok: true, value: { ...row, sentAt: row.sentAt?.toISOString() ?? null } } : { ok: false, status: 404, code: "not_found", message: "No such record" };
  },
});

/** For the description of the whole API. */
export const mailRoutes = [sendMail, readStatus, addSubscriber, reportOne];

/**
 * The shared handler takes only keys that may `read`, which one for sending may not. Here nothing can be read, so the
 * permission is lent to it for these routes alone; at every other address such a key is refused.
 */
const own = (kind: string, route: Route, perMinute: number) =>
  createApi({
    title: "MailOcean",
    version: "1",
    baseUrl: "",
    routes: [{ ...route, run: (context) => withoutQueryValues(route.run(context)) }],
    authenticate: async (request) => {
      const key = await withoutQueryValues(authenticateKey(request));
      return key?.scopes.includes(MAIL_SCOPE) ? { ...key, scopes: ["read", MAIL_SCOPE] } : key;
    },
    limit: ({ id }) => {
      if (!allow(`${kind}:${id}`, perMinute, 60_000)) return { ok: false, retryAfterS: secondsLeft(`${kind}:${id}`) };
      return answers.full(id) ? { ok: false, retryAfterS: 5 } : { ok: true };
    },
    onError: (name, error) => console.error(`api: ${name} failed (${error instanceof Error ? error.name : "unknown"})`),
  });
export const sendApi = own("mail-send", sendMail, SENDS_PER_MINUTE);
export const statusApi = own("mail-status", readStatus, READS_PER_MINUTE);
export const subscriberApi = own("mail-subscribe", addSubscriber, SENDS_PER_MINUTE);
export const eventApi = own("mail-event", reportOne, SENDS_PER_MINUTE);
