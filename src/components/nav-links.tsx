"use client";

import { BookUser, Globe, House, Mail, Send, UserRound, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "cn";

const ITEMS = [
  { href: "/", key: "home", icon: House },
  { href: "/campaigns", key: "campaigns", icon: Send },
  { href: "/mailboxes", key: "mailboxes", icon: Mail },
  { href: "/domains", key: "domains", icon: Globe },
  { href: "/contacts", key: "contacts", icon: BookUser },
  { href: "/team", key: "team", icon: Users },
  { href: "/account", key: "account", icon: UserRound },
] as const;

export function NavLinks({ attention = 0, onNavigate }: { attention?: number; onNavigate?: () => void }) {
  const t = useTranslations("nav");
  const pathname = usePathname();
  return (
    <ul className="grid gap-1">
      {ITEMS.map(({ href, key, icon: Icon }) => {
        const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
        return (
          <li key={href}>
            <Link
              href={href}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex h-9 items-center gap-2 rounded-md px-3 text-sm font-medium text-text-secondary transition-colors hover:bg-accent",
                active && "bg-accent text-foreground before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-brand-ink",
              )}
            >
              <Icon className="size-4" aria-hidden="true" />
              {t(key)}
              {key === "mailboxes" && attention > 0 && (
                <span className="ml-auto rounded-full bg-destructive px-1.5 text-xs font-semibold text-destructive-foreground tabular-nums">
                  <span aria-hidden="true">{attention}</span>
                  <span className="sr-only">{t("attention", { count: attention })}</span>
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
