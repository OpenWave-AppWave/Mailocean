import type { useTranslations } from "next-intl";

type T = ReturnType<typeof useTranslations>;

/** "imap_wrong_password" → "IMAP: wrong login or password", other codes from mailboxes.errors / errors. */
export function errorText(t: T, code: string): string {
  const [side, ...rest] = code.split("_");
  if (side === "smtp" || side === "imap") return `${side.toUpperCase()}: ${t(`mailboxes.connection.${rest.join("_")}`)}`;
  if (t.has(`mailboxes.errors.${code}`)) return t(`mailboxes.errors.${code}`);
  return t.has(`errors.${code}`) ? t(`errors.${code}`) : t("errors.generic");
}
