import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { AccountMenu } from "@/components/account-menu";
import { MobileNav } from "@/components/mobile-nav";
import { NavLinks } from "@/components/nav-links";
import { ThemeToggle } from "@/components/theme-toggle";
import { Wordmark } from "@/components/wave-mark";
import { dueTaskCount } from "@/lib/crm";
import { attentionCount } from "@/lib/mailboxes";
import { unhandledCount } from "@/lib/replies";

export async function AppShell({ user, children }: { user: { id: string; name: string; email: string }; children: ReactNode }) {
  const [t, attention, unhandled, due] = await Promise.all([getTranslations(), attentionCount(), unhandledCount(), dueTaskCount(user.id)]);
  const badges = { mailboxes: attention, inbox: unhandled, crm: due };
  return (
    <div className="flex min-h-dvh">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t("common.skipToContent")}
      </a>
      <aside className="glass-panel sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-8 border-y-0 border-l-0 p-4 md:flex">
        <Wordmark className="px-3 pt-2" />
        <nav aria-label={t("nav.label")}>
          <NavLinks badges={badges} />
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="glass-float sticky top-0 z-30 flex h-14 items-center gap-2 border-x-0 border-t-0 px-4 md:px-6">
          <MobileNav badges={badges} />
          <Wordmark className="md:hidden" />
          <div className="flex-1" />
          <ThemeToggle />
          <AccountMenu name={user.name} email={user.email} />
        </header>
        <main id="main" className="mx-auto w-full max-w-6xl flex-1 p-4 md:p-6">
          {children}
        </main>
      </div>
    </div>
  );
}
