"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { PEER_APPS } from "@/db/schema";
import { aiModel, clearSecret, KEY_SHAPE, MODEL_ID, SECRET_NAMES, setAiModel, setSecret } from "@/lib/app-secrets";
import { checkModel, listModels } from "@/lib/openai";
import { connect, createCode, disconnect, isPeerApp, saveSettings, testConnection } from "@/lib/connect/connections";
import { createKey, type KeyInput, revokeKey } from "@/lib/connect/keys";
import { decodeTokens } from "@/lib/connect/tokens";
import { withoutQueryValues } from "@/lib/db";
import { HOSTNAME } from "@/lib/net-guard";
import { revokeGrant } from "@/lib/oauth-grants";
import { withOwnPassword } from "@/lib/own-password";
import { allow } from "@/lib/rate-limit";
import { clearSmtp, confirmSmtp, saveSmtp, sendSystemMail } from "@/lib/system-mail";
import { requireMember } from "@/lib/session";
import { stillSignedIn } from "@/lib/team";
import { getTranslations } from "next-intl/server";

/** Makes an API key; the answer is the only place the key itself appears. */
export async function createApiKeyAction(input: KeyInput, ownPassword: string) {
  const { user } = await requireMember();
  if (!allow(`api-key:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withOwnPassword(ownPassword, (by, allowed) => createKey(by.id, by.sessionId, input, allowed));
  revalidatePath("/integrations");
  return result;
}

/** A code the other app needs, with our address, within 15 minutes; this answer is the only place it appears. */
export async function createConnectionCodeAction(app: string, address: string, ownPassword: string) {
  const { user } = await requireMember();
  if (!isPeerApp(app) || typeof address !== "string" || address.length > 300) return { ok: false, error: "invalid" } as const;
  if (!allow(`ocean:${user.id}`, 20, 60_000)) return { ok: false, error: "rate_limited" } as const;
  return withOwnPassword(ownPassword, (by, allowed) => createCode(by.id, by.sessionId, app, address, allowed));
}

const pasted = z.object({ app: z.enum(PEER_APPS), address: z.string().max(300), code: z.string().trim().min(1).max(200) });
export async function connectAppAction(input: z.input<typeof pasted>, ownPassword: string) {
  const { user } = await requireMember();
  if (!allow(`ocean:${user.id}`, 20, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = pasted.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  return withOwnPassword(ownPassword, (by, allowed) => connect(by.id, by.sessionId, parsed.data.app, parsed.data.address, parsed.data.code, allowed));
}

export async function testConnectionAction(id: string) {
  const { user } = await requireMember();
  if (!allow(`ocean:${user.id}`, 20, 60_000)) return { ok: false, error: "rate_limited" } as const;
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "invalid" } as const;
  return withoutQueryValues(testConnection(id));
}

/** Whether ADTsunami may add people to campaigns here. */
export async function acceptPeopleAction(id: string, accept: boolean) {
  const { user, session } = await requireMember();
  if (!z.uuid().safeParse(id).success || typeof accept !== "boolean") return { ok: false, error: "invalid" } as const;
  const result = await withoutQueryValues(saveSettings(user.id, id, { acceptPeople: accept }, (tx) => stillSignedIn(tx, user.id, session.id)));
  revalidatePath("/integrations");
  return result;
}

export async function disconnectAppAction(id: string) {
  const { user } = await requireMember();
  if (!z.uuid().safeParse(id).success) return { ok: false, error: "invalid" } as const;
  return withoutQueryValues(disconnect(user.id, id));
}

/** Shows a member what the tokens in a text from an AI assistant stand for. */
export async function decodeTokensAction(text: string) {
  const { user } = await requireMember();
  if (!allow(`decode:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = z.string().max(20_000).safeParse(text);
  if (!parsed.success) return { ok: false, error: "text_too_long" } as const;
  return { ok: true, ...(await withoutQueryValues(decodeTokens(parsed.data))) } as const;
}

export async function revokeApiKeyAction(id: string, endSignups: boolean) {
  const { user } = await requireMember();
  const result = await withoutQueryValues(revokeKey(user.id, id, endSignups === true));
  revalidatePath("/integrations");
  return result;
}

/** Ends an AI assistant's sign-in; it stops working at once. */
export async function disconnectAssistantAction(id: string) {
  const { user } = await requireMember();
  const result = await withoutQueryValues(revokeGrant(user.id, id));
  revalidatePath("/integrations");
  return result;
}

const secretInput = z.object({
  name: z.enum(SECRET_NAMES),
  // Keys are opaque tokens: no spaces, bounded.
  value: z.string().trim().regex(KEY_SHAPE),
});

/** Verifies a key with its provider, then saves it encrypted in place of the server setting. */
export async function saveSecretAction(input: { name: string; value: string }, ownPassword: string) {
  const { user } = await requireMember();
  // Each save calls the provider: shares the outbound-check budget.
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = secretInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_key" } as const;
  const result = await withOwnPassword(ownPassword, (by, allowed) => setSecret(parsed.data.name, parsed.data.value, by, undefined, allowed));
  revalidatePath("/", "layout");
  return result;
}

export async function clearSecretAction(name: string) {
  const { user } = await requireMember();
  const parsed = z.enum(SECRET_NAMES).safeParse(name);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(clearSecret(parsed.data, user.id));
  revalidatePath("/", "layout");
  return result;
}

/** Switches the OpenAI model for every AI feature after a test request with the app's own options. */
export async function saveModelAction(model: string) {
  const { user, session } = await requireMember();
  // Listing models and the test request both call OpenAI.
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = z.string().regex(MODEL_ID).safeParse(model);
  if (!parsed.success) return { ok: false, error: "model_unknown" } as const;
  // Nothing to switch: no test request, no history entry.
  if (parsed.data === (await withoutQueryValues(aiModel()))) return { ok: true } as const;
  const models = await listModels();
  if (!models) return { ok: false, error: "models_unavailable" } as const;
  if (!models.includes(parsed.data)) return { ok: false, error: "model_unknown" } as const;
  if (!(await checkModel(parsed.data))) return { ok: false, error: "model_unusable" } as const;
  if (!(await withoutQueryValues(setAiModel(parsed.data, user.id, (tx) => stillSignedIn(tx, user.id, session.id))))) return { ok: false, error: "unauthorized" } as const;
  revalidatePath("/", "layout");
  return { ok: true } as const;
}

// Header-safe one-line text: no control characters (CR/LF would split mail headers).
const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]+$/u);
const smtpInput = z.object({
  host: z.string().trim().toLowerCase().max(253).regex(HOSTNAME),
  // 465 or 587: the connection guard refuses other ports (and private addresses) when it logs in.
  port: z.coerce.number().int().min(1).max(65535),
  username: line(254),
  password: z.string().max(500).regex(/^[^\p{Cc}]*$/u),
  fromEmail: z.email().max(254),
  fromName: line(100),
});
export type SmtpInput = z.input<typeof smtpInput>;

/** Logs in to the SMTP server for system mail (password reset links, invites) before saving it. */
export async function saveSmtpAction(input: SmtpInput, ownPassword: string) {
  const { user, session } = await requireMember();
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const own = z.string().max(1024).safeParse(ownPassword);
  if (!own.success) return { ok: false, error: "wrong_password" } as const;
  const parsed = smtpInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "smtp_invalid", field: String(parsed.error.issues[0]?.path[0] ?? "") } as const;
  const result = await withoutQueryValues(saveSmtp(parsed.data, { id: user.id, sessionId: session.id }, own.data));
  revalidatePath("/", "layout");
  return result;
}

/** Answers for a server whose member lost access or changed their password: mail goes out through it again. */
export async function confirmSmtpAction(ownPassword: string, seen: string) {
  const { user, session } = await requireMember();
  const parsed = z.object({ ownPassword: z.string().max(1024), seen: z.string().max(40) }).safeParse({ ownPassword, seen });
  if (!parsed.success) return { ok: false, error: "wrong_password" } as const;
  const result = await withoutQueryValues(confirmSmtp({ id: user.id, sessionId: session.id }, parsed.data.ownPassword, parsed.data.seen));
  revalidatePath("/", "layout");
  return result;
}

/** Waits on the network: the team is told through the server that goes. */
export async function clearSmtpAction() {
  const { user, session } = await requireMember();
  const result = await withoutQueryValues(clearSmtp(user.id, (tx) => stillSignedIn(tx, user.id, session.id)));
  revalidatePath("/", "layout");
  return result;
}

/** Sends a short test message to the signed-in member through the saved server. */
export async function sendSmtpTestAction() {
  const { user } = await requireMember();
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const t = await getTranslations("integrations.smtp.test");
  const failure = await withoutQueryValues(sendSystemMail({ to: user.email, subject: t("subject"), text: t("body"), html: { preheader: t("body"), heading: t("heading"), paragraphs: [t("body")], footer: t("footer") } }));
  return failure ? ({ ok: false, error: failure } as const) : ({ ok: true, to: user.email } as const);
}
