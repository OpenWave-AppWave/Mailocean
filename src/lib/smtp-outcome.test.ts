import { createServer, type Server, type Socket } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { isValidEmail, normaliseEmail } from "./contact-import";
import { isOneRecipient, type OutgoingMail, smtpSender } from "./sending";

// A real client against a server that answers, refuses or goes away at a chosen moment. Without TLS, which needs a certificate.
const target = vi.hoisted(() => ({ port: 0, auth: undefined as object | undefined }));
vi.mock("nodemailer", async (original) => {
  const real = await original<typeof import("nodemailer")>();
  const createTransport = (options: object) => real.default.createTransport({ ...options, host: "127.0.0.1", port: target.port, secure: false, requireTLS: false, ignoreTLS: true, auth: target.auth, forceAuth: true } as never);
  return { ...real, default: { ...real.default, createTransport } };
});
vi.mock("./net-guard", async (original) => ({ ...(await original<object>()), resolvePublicHost: async () => "127.0.0.1" }));

type At = "greeting" | "AUTH" | "MAIL" | "RCPT" | "DATA" | "." | "";
let plan: { at: At; answer: string | null; slowMs?: number } = { at: "", answer: null };
let delivered = 0;
let server: Server;
beforeAll(async () => {
  server = createServer((socket: Socket) => {
    socket.on("error", () => {});
    // `answer` instead of the usual reply, or nothing and a closed connection.
    const answer = (at: At, usual: string) => (plan.at !== at ? socket.write(`${usual}\r\n`) : plan.answer ? socket.write(`${plan.answer}\r\n`) : socket.destroy());
    const say = (at: At, usual: string) => (plan.slowMs ? void setTimeout(answer, plan.slowMs, at, usual) : answer(at, usual));
    let body = false;
    let rest = "";
    say("greeting", "220 hello");
    socket.on("data", (chunk) => {
      const lines = (rest + chunk.toString("latin1")).split("\r\n");
      rest = lines.pop() ?? "";
      for (const line of lines) {
        if (body && line !== ".") continue;
        if (body) {
          body = false;
          delivered++;
          say(".", "250 queued");
        } else if (/^AUTH/i.test(line)) say("AUTH", "235 ok");
        else if (/^MAIL/i.test(line)) say("MAIL", "250 ok");
        else if (/^RCPT/i.test(line)) say("RCPT", "250 ok");
        else if (line === "DATA") {
          say("DATA", "354 go on");
          body = plan.at !== "DATA";
        } else socket.write(line === "QUIT" ? "221 bye\r\n" : "250 ok\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  target.port = (server.address() as { port: number }).port;
});
afterAll(() => void server.close());

const mail: OutgoingMail = {
  smtp: { host: "smtp.example.com", port: 465 },
  imap: { host: "imap.example.com", port: 993 },
  credentials: { username: "u", password: "p" },
  copyToSent: false,
  from: { name: "Ola", address: "ola@example.com" },
  to: { name: "", address: "jan@example.net" },
  message: { messageId: "<a@example.com>", subject: "s", text: "tak\n".repeat(20_000), headers: {}, inReplyTo: null },
};

it.each<[string, At, string | null, object]>([
  ["the usual way", "", null, { ok: true }],
  ["gone before the greeting", "greeting", null, { kind: "transient" }],
  ["a refused login", "AUTH", "535 no", { kind: "auth", code: "wrong_password" }],
  // The password may be right: only asking again tells.
  ["a server that cannot check logins now", "AUTH", "454 later", { kind: "transient", code: "smtp_454" }],
  ["gone at the sender", "MAIL", null, { kind: "transient" }],
  ["gone at the recipient", "RCPT", null, { kind: "transient" }],
  ["gone before the message", "DATA", null, { kind: "transient" }],
  // Everything was handed over: it may have been delivered.
  ["gone after the message", ".", null, { kind: "uncertain" }],
  ["later, after the message", ".", "451 try later", { kind: "transient", code: "smtp_451" }],
  ["refused after the message", ".", "554 no", { kind: "contact", code: "smtp_554" }],
  ["an unknown recipient", "RCPT", "550 5.1.1 unknown", { ok: false, kind: "bounce", code: "smtp_550", status: "5.1.1" }],
  ["a recipient refused by a rule", "RCPT", "550 5.7.1 relaying denied", { kind: "bounce", status: "5.7.1" }],
])("%s", async (_name, at, answer, outcome) => {
  plan = { at, answer };
  target.auth = at === "AUTH" ? { user: "u", pass: "p" } : undefined;
  expect(await smtpSender(mail)).toMatchObject(outcome);
});

it("a send we gave up on never arrives later", async () => {
  plan = { at: "", answer: null, slowMs: 150 };
  delivered = 0;
  expect(await smtpSender(mail, 400)).toMatchObject({ ok: false, kind: "transient", code: "timeout" });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(delivered).toBe(0);
});

it("sends to exactly the address that was checked, or to nobody", async () => {
  plan = { at: "", answer: null };
  // Read once more by the mail library, these are two addresses, none, or another one than they look like.
  for (const address of ["a@b.pl,c@d.pl", "a@b.pl;c@d.pl", "a@b.pl c@d.pl", "x <c@d.pl>", "a@b.pl>", "a@b@c.pl", 'a@b.pl"".evil.com', "a@b.pl<>.evil.com", "g:a@b.pl;", "@", ""]) {
    const before = delivered;
    expect(isOneRecipient(address), address).toBe(false);
    expect(await smtpSender({ ...mail, to: { name: "", address } }), address).toEqual({ ok: false, kind: "contact", code: "recipient_unclear" });
    expect(delivered).toBe(before);
  }
  // As somebody typed them: a mailbox, a test's address.
  for (const address of ["Jan.Kowalski@Firma.pl", "JAN@SKLEP.PL", "jan@Żółw.pl", "Jan@xn--w-uga1v8h.PL", "jan@sklep.pl."]) {
    const before = delivered;
    expect(isOneRecipient(address), address).toBe(true);
    expect(await smtpSender({ ...mail, to: { name: "", address } }), address).toEqual({ ok: true });
    expect(delivered).toBe(before + 1);
  }
  // Rare, but only ever themselves.
  for (const address of ["jan@example.net", "o'brien&co@x.pl", "x/y=z@x.pl", '"a b"@x.pl', '"victim@example.com"@attacker.net', "jan@xn--w-uga1v8h.pl", "żaneta@xn--w-uga1v8h.pl"]) expect(isOneRecipient(address), address).toBe(true);
});

it("every address we accept for a contact reaches that address", () => {
  const odd = [...'"<>()[],;:\\ @.\t\u00ad\uff20\u3002=&!%', "()", '""', "<>", "(x)", "\r\n "];
  let accepted = 0;
  for (const base of ["jan@sklep.pl", "jan.nowak@mail.sklep.pl"])
    for (const first of odd)
      for (let i = 0; i <= base.length; i++)
        for (const second of ["", ...odd]) {
          const email = normaliseEmail(`${base.slice(0, i)}${first}${base.slice(i)}${second}`);
          if (!isValidEmail(email)) continue;
          accepted++;
          expect(isOneRecipient(email), email).toBe(true);
        }
  expect(accepted).toBeGreaterThan(20);
});
