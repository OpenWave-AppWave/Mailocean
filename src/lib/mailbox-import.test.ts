import { describe, expect, it } from "vitest";
import { MAX_MAILBOX_ROWS, nameFromEmail, readMailboxRows } from "@/lib/mailbox-import";

describe("readMailboxRows", () => {
  it("reads Polish and English column names and fills nothing it was not given", () => {
    const { rows, missingColumns } = readMailboxRows([
      ["Adres e-mail", "Hasło", "Nazwa nadawcy", "Serwer SMTP", "Port SMTP", "Serwer IMAP", "Port IMAP", "Limit dzienny"],
      [" OLA@Acme.PL ", "app pass word", "Ola z Acme", "SMTP.acme.pl", "587", "imap.acme.pl", "993", "40"],
      ["jan@acme.pl", "x", "", "", "", "", "", ""],
    ]);
    expect(missingColumns).toEqual([]);
    expect(rows[0]).toEqual({ line: 2, email: "ola@acme.pl", password: "app pass word", username: undefined, displayName: "Ola z Acme", smtpHost: "smtp.acme.pl", smtpPort: 587, imapHost: "imap.acme.pl", imapPort: 993, dailyLimit: 40, issue: undefined });
    expect(rows[1]).toMatchObject({ email: "jan@acme.pl", smtpHost: undefined, smtpPort: undefined, dailyLimit: undefined, issue: undefined });
  });

  it("reads Instantly's export: separate SMTP and IMAP logins, first and last name", () => {
    const header = ["Email", "First Name", "Last Name", "IMAP Username", "IMAP Password", "IMAP Host", "IMAP Port", "SMTP Username", "SMTP Password", "SMTP Host", "SMTP Port", "Daily Limit"];
    const { rows, missingColumns } = readMailboxRows([
      header,
      ["ola@acme.pl", "Ola", "Nowak", "ola@acme.pl", "pw", "imap.acme.pl", "993", "ola@acme.pl", "pw", "smtp.acme.pl", "465", "30"],
      ["jan@acme.pl", "Jan", "", "jan@acme.pl", "imap-pw", "imap.acme.pl", "993", "jan@acme.pl", "smtp-pw", "smtp.acme.pl", "465", "30"],
    ]);
    expect(missingColumns).toEqual([]);
    expect(rows[0]).toMatchObject({ username: "ola@acme.pl", password: "pw", displayName: "Ola Nowak", smtpHost: "smtp.acme.pl", imapPort: 993, issue: undefined });
    expect(rows[1].issue).toBe("different_logins");
  });

  it("marks each row's first problem and repeated addresses", () => {
    const { rows } = readMailboxRows([
      ["email", "password", "smtp_port", "daily_limit"],
      ["", "x", "", ""],
      ["not-an-address", "x", "", ""],
      ["a@acme.pl", "", "", ""],
      ["b@acme.pl", "x", "99999", ""],
      ["c@acme.pl", "x", "", "5000"],
      ["d@acme.pl", "x", "", ""],
      ["D@acme.pl", "y", "", ""],
      ["", "", "", ""],
    ]);
    // No password is not a problem here: Microsoft 365 rows sign in at Microsoft, the server asks for the others.
    expect(rows.map((r) => r.issue)).toEqual(["missing_email", "invalid_email", undefined, "invalid_port", "invalid_limit", undefined, "duplicate"]);
    expect(rows.map((r) => r.line)).toEqual([2, 3, 4, 5, 6, 7, 8]);
  });

  it("asks for both servers or neither, so a password never goes to a server the row did not show", () => {
    const { rows } = readMailboxRows([
      ["email", "password", "smtp_host", "imap_host"],
      ["a@acme.pl", "x", "smtp.acme.pl", ""],
      ["b@acme.pl", "x", "smtp.acme.pl", "imap.acme.pl"],
    ]);
    expect(rows.map((r) => r.issue)).toEqual(["one_server", undefined]);
  });

  it("names missing required columns and caps the number of rows", () => {
    expect(readMailboxRows([["name", "login"], ["Ola", "ola"]]).missingColumns).toEqual(["email"]);
    const many = readMailboxRows([["email", "password"], ...Array.from({ length: MAX_MAILBOX_ROWS + 5 }, (_, i) => [`m${i}@acme.pl`, "x"])]);
    expect(many.rows).toHaveLength(MAX_MAILBOX_ROWS);
    expect(many.tooMany).toBe(true);
  });
});

describe("nameFromEmail", () => {
  it("turns the local part into a sender name", () => {
    expect(nameFromEmail("ola.nowak@acme.pl")).toBe("Ola Nowak");
    expect(nameFromEmail("sales_team-2@acme.pl")).toBe("Sales Team 2");
  });
});
