import { normaliseKey } from "@/lib/contact-import";

// Pure helpers for adding many mailboxes from a CSV (parsed in the browser); the server re-validates each row.
export const MAX_MAILBOX_ROWS = 200;

type Column =
  | "email"
  | "password"
  | "username"
  | "displayName"
  | "firstName"
  | "lastName"
  | "smtpHost"
  | "smtpPort"
  | "imapHost"
  | "imapPort"
  | "dailyLimit"
  | "smtpUsername"
  | "smtpPassword"
  | "imapUsername"
  | "imapPassword";

// Header names after normaliseKey (lower case, no diacritics, "_" between words). Includes Instantly's export.
const ALIASES: Record<Column, string[]> = {
  email: ["email", "e_mail", "email_address", "adres_email", "adres_e_mail", "mailbox", "skrzynka", "address", "adres"],
  password: ["password", "haslo", "app_password", "haslo_aplikacji"],
  username: ["username", "login", "user", "nazwa_uzytkownika", "uzytkownik"],
  displayName: ["name", "display_name", "sender_name", "from_name", "nazwa_nadawcy", "nadawca", "nazwa"],
  firstName: ["first_name", "firstname", "imie"],
  lastName: ["last_name", "lastname", "nazwisko"],
  smtpHost: ["smtp_host", "smtp_server", "serwer_smtp", "smtp"],
  smtpPort: ["smtp_port", "port_smtp"],
  imapHost: ["imap_host", "imap_server", "serwer_imap", "imap"],
  imapPort: ["imap_port", "port_imap"],
  dailyLimit: ["daily_limit", "limit", "limit_dzienny", "dzienny_limit", "daily_sending_limit"],
  smtpUsername: ["smtp_username", "smtp_user", "smtp_login", "login_smtp"],
  smtpPassword: ["smtp_password", "haslo_smtp"],
  imapUsername: ["imap_username", "imap_user", "imap_login", "login_imap"],
  imapPassword: ["imap_password", "haslo_imap"],
};

export type MailboxRowIssue = "missing_email" | "invalid_email" | "missing_password" | "duplicate" | "different_logins" | "one_server" | "invalid_port" | "invalid_limit";

export type MailboxRow = {
  line: number;
  email: string;
  password: string;
  username?: string;
  displayName?: string;
  smtpHost?: string;
  smtpPort?: number;
  imapHost?: string;
  imapPort?: number;
  dailyLimit?: number;
  issue?: MailboxRowIssue;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function number(value: string | undefined, min: number, max: number) {
  if (!value) return undefined;
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

/** Rows ready for the server, each with the first problem found; the header row names the columns. */
export function readMailboxRows(data: string[][]): { rows: MailboxRow[]; missingColumns: ("email" | "password")[]; tooMany: boolean } {
  const [header = [], ...body] = data;
  const keys = header.map(normaliseKey);
  const column: Partial<Record<Column, number>> = {};
  for (const [name, aliases] of Object.entries(ALIASES) as [Column, string[]][]) {
    const index = keys.findIndex((k) => aliases.includes(k));
    if (index >= 0) column[name] = index;
  }
  const missingColumns = (["email", "password"] as const).filter((c) => column[c] === undefined && !(c === "password" && (column.smtpPassword ?? column.imapPassword) !== undefined));
  const seen = new Set<string>();
  const rows = body
    .filter((cells) => cells.some((c) => c.trim()))
    .slice(0, MAX_MAILBOX_ROWS)
    .map((cells, i): MailboxRow => {
      const get = (name: Column) => {
        const index = column[name];
        return index === undefined ? undefined : cells[index]?.trim() || undefined;
      };
      const email = (get("email") ?? "").toLowerCase();
      const smtpPassword = get("smtpPassword");
      const imapPassword = get("imapPassword");
      const smtpUsername = get("smtpUsername");
      const imapUsername = get("imapUsername");
      const smtpPort = number(get("smtpPort"), 1, 65535);
      const imapPort = number(get("imapPort"), 1, 65535);
      const dailyLimit = number(get("dailyLimit"), 1, 2000);
      const row: MailboxRow = {
        line: i + 2,
        email,
        password: get("password") ?? smtpPassword ?? imapPassword ?? "",
        username: get("username") ?? smtpUsername ?? imapUsername,
        displayName: get("displayName") ?? ([get("firstName"), get("lastName")].filter(Boolean).join(" ") || undefined),
        smtpHost: get("smtpHost")?.toLowerCase(),
        smtpPort: smtpPort ?? undefined,
        imapHost: get("imapHost")?.toLowerCase(),
        imapPort: imapPort ?? undefined,
        dailyLimit: dailyLimit ?? undefined,
      };
      // MailOcean logs in to SMTP and IMAP with one login, as every supported provider does.
      const differentLogins = (smtpPassword && imapPassword && smtpPassword !== imapPassword) || (smtpUsername && imapUsername && smtpUsername !== imapUsername);
      row.issue = !email
        ? "missing_email"
        : !EMAIL.test(email)
          ? "invalid_email"
          : seen.has(email)
            ? "duplicate"
            : !row.password
              ? "missing_password"
              : differentLogins
                ? "different_logins"
                : Boolean(row.smtpHost) !== Boolean(row.imapHost)
                  ? "one_server"
                  : smtpPort === null || imapPort === null
                  ? "invalid_port"
                  : dailyLimit === null
                    ? "invalid_limit"
                    : undefined;
      if (email) seen.add(email);
      return row;
    });
  return { rows, missingColumns, tooMany: body.filter((cells) => cells.some((c) => c.trim())).length > MAX_MAILBOX_ROWS };
}

/** "ola.nowak@acme.pl" → "Ola Nowak", the sender name when the file has none. */
export function nameFromEmail(email: string) {
  return email
    .split("@")[0]
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ")
    .slice(0, 100);
}
