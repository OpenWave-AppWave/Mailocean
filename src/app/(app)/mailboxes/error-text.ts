import type { useTranslations } from "next-intl";
import { errorText as sharedErrorText } from "@/lib/error-text";

type T = ReturnType<typeof useTranslations>;

/** "imap_wrong_password" → "IMAP: wrong login or password", other codes from mailboxes.errors / errors. */
export function errorText(t: T, code: string): string {
  const [side, ...rest] = code.split("_");
  const reason = `mailboxes.connection.${rest.join("_")}`;
  if ((side === "smtp" || side === "imap") && t.has(reason)) return `${side.toUpperCase()}: ${t(reason)}`;
  return sharedErrorText(t, code, "mailboxes");
}
