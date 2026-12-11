"use client";

import { cn } from "cn";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/contacts/lists", key: "lists" },
  { href: "/contacts/import", key: "import" },
  { href: "/contacts/blocklist", key: "blocklist" },
] as const;

export function ContactsNav() {
  const t = useTranslations("contacts.tabs");
  const pathname = usePathname();
  const tabs = [{ href: "/contacts", key: "contacts" as const, active: !TABS.some((tab) => pathname.startsWith(tab.href)) }, ...TABS.map((tab) => ({ ...tab, active: pathname.startsWith(tab.href) }))];
  return (
    <nav aria-label={t("label")}>
      <ul className="flex flex-wrap gap-1 border-b border-border">
        {tabs.map((tab) => (
          <li key={tab.href}>
            <Link
              href={tab.href}
              aria-current={tab.active ? "page" : undefined}
              className={cn(
                "-mb-px inline-flex h-9 items-center border-b-2 border-transparent px-3 text-sm font-medium text-text-secondary hover:text-foreground",
                tab.active && "border-brand-ink text-foreground",
              )}
            >
              {t(tab.key)}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
