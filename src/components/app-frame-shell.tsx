"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect } from "react";
import { AccountMenu } from "@/components/account-menu";
import { AppShell, type NavGroup } from "@/components/app-shell";
import { CommandPalette } from "@/components/command-palette";
import { NAV_GROUPS } from "@/components/nav-links";
import { SendingMeterView } from "@/components/sending-meter";
import { SIDEBAR_COLLAPSED, SIDEBAR_COOKIE } from "@/components/sidebar-cookie";
import { ThemeToggle } from "@/components/theme-toggle";
import { GLYPHS, LogoMark, Wordmark } from "@/components/wave-mark";
import { authClient } from "@/lib/auth-client";
import type { SendingMeter } from "@/lib/nav-stats";

type NavBadges = { mailboxes: number; inbox: number; crm: number; decisions: number };
// Spoken text for each count, and whether it is overdue work (attention) or just new work.
const BADGE = {
  mailboxes: { label: "attention", tone: "attention" },
  inbox: { label: "unhandled", tone: undefined },
  crm: { label: "dueTasks", tone: "attention" },
  decisions: { label: "toDecide", tone: undefined },
} as const;

// Server Components cannot rewrite cookies; one request per page load lets better-auth renew the session cookie.
let renewed = false;

export function AppFrameShell({
  collapsed,
  user,
  badges,
  meter,
  banner,
  children,
}: {
  collapsed: boolean;
  user: { name: string; email: string };
  badges: NavBadges;
  meter: SendingMeter;
  banner?: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations("nav");
  const router = useRouter();
  useEffect(() => {
    if (renewed) return;
    renewed = true;
    void authClient.getSession();
  }, []);

  const group = (g: (typeof NAV_GROUPS)[number]): NavGroup => ({
    label: g.key ? t(`groups.${g.key}`) : undefined,
    items: g.items.map(({ href, key, icon }) => {
      const badge = key in BADGE ? BADGE[key as keyof NavBadges] : undefined;
      const count = badge ? badges[key as keyof NavBadges] : 0;
      return {
        href,
        label: t(key),
        icon,
        exact: href === "/",
        ...(badge && count > 0 ? { count: Math.min(count, 999), countLabel: t(badge.label, { count }), countTone: badge.tone } : {}),
      };
    }),
  });
  const main = NAV_GROUPS.filter((g) => g.key !== "settings").map(group);
  const settings = NAV_GROUPS.filter((g) => g.key === "settings").map(group);

  async function signOut() {
    await authClient.signOut();
    router.replace("/sign-in");
    router.refresh();
  }
  const account = (variant: "bar" | "block", rail = false) => (
    <AccountMenu name={user.name} email={user.email} onSignOut={signOut} variant={variant} collapsed={rail} />
  );

  return (
    <AppShell
      brand={<Wordmark name="mailocean" glyph={GLYPHS.mailocean} />}
      brandCompact={<LogoMark glyph={GLYPHS.mailocean} />}
      nav={main}
      navFooter={settings}
      sidebarTop={<CommandPalette />}
      // Only one of the two is mounted (full or rail), so each answers Ctrl+K while it is shown.
      sidebarTopCompact={<CommandPalette compact />}
      sidebarFooter={
        <div className="grid gap-3">
          <SendingMeterView meter={meter} />
          <div className="flex items-center gap-1">
            {account("block")}
            <ThemeToggle side="top" align="start" />
          </div>
        </div>
      }
      sidebarFooterCompact={
        <div className="grid justify-items-center gap-1">
          <SendingMeterView meter={meter} collapsed />
          {account("block", true)}
          <ThemeToggle side="right" align="end" />
        </div>
      }
      topBarEnd={
        <div className="flex items-center gap-1">
          <CommandPalette compact listen={false} />
          <ThemeToggle />
          {account("bar")}
        </div>
      }
      banner={banner}
      collapsible
      defaultCollapsed={collapsed}
      onCollapsedChange={(next) => {
        document.cookie = `${SIDEBAR_COOKIE}=${next ? SIDEBAR_COLLAPSED : "expanded"}; path=/; max-age=31536000; samesite=lax`;
      }}
    >
      {children}
    </AppShell>
  );
}
