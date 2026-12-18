import { getTranslations } from "next-intl/server";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { AccountMenu } from "@/components/account-menu";
import { CommandPalette } from "@/components/command-palette";
import { MobileNav } from "@/components/mobile-nav";
import { Sidebar } from "@/components/sidebar";
import { SIDEBAR_COLLAPSED, SIDEBAR_COOKIE } from "@/components/sidebar-cookie";
import { ThemeToggle } from "@/components/theme-toggle";
import { ToastProvider } from "@/components/toast";
import { Wordmark } from "@/components/wave-mark";
import { dueTaskCount } from "@/lib/crm";
import { navStats } from "@/lib/nav-stats";
import { unhandledCount } from "@/lib/replies";
import { autoPaused } from "@/lib/send-guard";
import Link from "next/link";

export async function AppShell({ user, children }: { user: { id: string; name: string; email: string }; children: ReactNode }) {
  const [t, meter, unhandled, due, paused, store] = await Promise.all([getTranslations(), navStats(), unhandledCount(), dueTaskCount(user.id), autoPaused(), cookies()]);
  // meter.broken is the mailbox attention count (not paused, status not ok).
  const badges = { mailboxes: meter.broken, inbox: unhandled, crm: due };
  const account = { name: user.name, email: user.email };
  return (
    <ToastProvider>
    <div className="flex min-h-dvh">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t("common.skipToContent")}
      </a>
      <Sidebar collapsed={store.get(SIDEBAR_COOKIE)?.value === SIDEBAR_COLLAPSED} badges={badges} meter={meter} user={account} />
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Tighter below sm so menu, wordmark, search, theme and account fit a 320 px phone. */}
        <header className="glass-float sticky top-0 z-30 flex h-14 items-center gap-1 border-x-0 border-t-0 px-3 sm:gap-2 sm:px-4 md:px-6">
          <MobileNav badges={badges} meter={meter} user={account} />
          <Wordmark className="lg:hidden" />
          <div className="flex-1" />
          <CommandPalette />
          <div className="flex items-center gap-1 sm:gap-2 lg:hidden">
            <ThemeToggle />
            <AccountMenu name={user.name} email={user.email} />
          </div>
        </header>
        {/* @container/main: page layouts switch on the room the page gets (@xl/main: … @5xl/main:), not on the viewport, since the sidebar takes 240 px from lg. */}
        <main id="main" className="@container/main mx-auto w-full max-w-6xl flex-1 p-4 md:p-6">
          {paused.length > 0 && (
            <section aria-labelledby="guard-banner" className="mb-5 grid gap-1.5 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm">
              <h2 id="guard-banner" className="font-semibold">
                {t("guard.banner.title")}
              </h2>
              <ul className="grid gap-1">
                {paused.map((p) => (
                  <li key={p.id}>
                    <Link href={`/${p.kind === "mailbox" ? "mailboxes" : "campaigns"}/${p.id}`} className="font-medium underline underline-offset-2">
                      {p.label}
                    </Link>{" "}
                    {t(`guard.banner.${p.kind}`, { sent: p.pause.sent, bounced: p.pause.bounced, reason: p.pause.reason })}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {children}
        </main>
      </div>
    </div>
    </ToastProvider>
  );
}
