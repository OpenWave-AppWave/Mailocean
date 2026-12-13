"use client";

import { BookUser, Globe, House, Inbox, KanbanSquare, Mail, Plug, Send, UserRound, UserSearch, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "cn";

const ITEMS = [
  { href: "/", key: "home", icon: House },
  { href: "/inbox", key: "inbox", icon: Inbox },
  { href: "/crm", key: "crm", icon: KanbanSquare },
  { href: "/campaigns", key: "campaigns", icon: Send },
  { href: "/mailboxes", key: "mailboxes", icon: Mail },
  { href: "/domains", key: "domains", icon: Globe },
  { href: "/contacts", key: "contacts", icon: BookUser },
  { href: "/prospects", key: "prospects", icon: UserSearch },
  { href: "/integrations", key: "integrations", icon: Plug },
  { href: "/team", key: "team", icon: Users },
  { href: "/account", key: "account", icon: UserRound },
] as const;

export type NavBadges = { mailboxes: number; inbox: number; crm: number };
// Spoken text for each badge: how many need attention / are unread / are due.
const BADGE_LABEL = { mailboxes: "attention", inbox: "unhandled", crm: "dueTasks" } as const;

export function NavLinks({ badges, onNavigate }: { badges: NavBadges; onNavigate?: () => void }) {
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
                "group/nav relative flex h-9 items-center gap-2 rounded-md px-3 text-sm font-medium text-text-secondary transition-colors duration-[120ms] hover:bg-accent hover:text-foreground",
                active && "bg-accent text-foreground before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:animate-tide-in before:rounded-full before:bg-brand-ink",
              )}
            >
              <Icon className="size-4 transition-transform duration-[240ms] ease-glide group-hover/nav:translate-x-0.5" aria-hidden="true" />
              {t(key)}
              {(key === "mailboxes" || key === "inbox" || key === "crm") && badges[key] > 0 && (
                <span
                  className={cn(
                    "ml-auto animate-pop rounded-full px-1.5 text-xs font-semibold tabular-nums",
                    key === "inbox" ? "bg-brand-ink text-background" : "bg-destructive text-destructive-foreground",
                  )}
                >
                  <span aria-hidden="true">{badges[key]}</span>
                  <span className="sr-only">{t(BADGE_LABEL[key], { count: badges[key] })}</span>
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
