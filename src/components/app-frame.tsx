import { getTranslations } from "next-intl/server";
import { cookies } from "next/headers";
import Link from "next/link";
import type { ReactNode } from "react";
import { AppFrameShell } from "@/components/app-frame-shell";
import { SIDEBAR_COLLAPSED, SIDEBAR_COOKIE } from "@/components/sidebar-cookie";
import { ToastProvider } from "@/components/toast";
import { dueTaskCount } from "@/lib/crm";
import { decisionCount } from "@/lib/decisions";
import { navStats } from "@/lib/nav-stats";
import { unhandledCount } from "@/lib/replies";
import { autoPaused } from "@/lib/send-guard";

/** MailOcean's frame around every signed-in page: the design system's AppShell with this app's nav, data and banner. */
export async function AppFrame({ user, children }: { user: { id: string; name: string; email: string }; children: ReactNode }) {
  const [t, meter, unhandled, due, paused, decisions, store] = await Promise.all([getTranslations(), navStats(), unhandledCount(), dueTaskCount(user.id), autoPaused(), decisionCount(), cookies()]);
  // meter.broken is the mailbox attention count (not paused, status not ok).
  const badges = { mailboxes: meter.broken, inbox: unhandled, crm: due, decisions };
  // A strip across the top of the content, closed by a hairline, on the content's own measure; the destructive status
  // mark says how urgent and the words say the same.
  const banner = paused.length > 0 && (
    <section aria-labelledby="guard-banner" className="shadow-[inset_0_-1px_0_var(--border)]">
      <div className="mx-auto grid w-full max-w-[1600px] gap-1 px-4 py-3 text-sm sm:px-6 lg:px-8">
        <h2 id="guard-banner" className="flex items-start gap-2 font-medium">
          <span aria-hidden="true" className="flex h-lh shrink-0 items-center">
            <span className="size-1.5 bg-destructive" />
          </span>
          {t("guard.banner.title")}
        </h2>
        <ul className="grid gap-0.5 pl-3.5 text-text-secondary">
          {paused.map((p) => (
            <li key={p.id}>
              <Link href={`/${p.kind === "mailbox" ? "mailboxes" : "campaigns"}/${p.id}`} className="font-medium text-foreground underline decoration-1 underline-offset-2">
                {p.label}
              </Link>{" "}
              {t(`guard.banner.${p.kind}`, { sent: p.pause.sent, bounced: p.pause.bounced, reason: p.pause.reason })}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
  return (
    <ToastProvider>
      <AppFrameShell
        collapsed={store.get(SIDEBAR_COOKIE)?.value === SIDEBAR_COLLAPSED}
        user={{ name: user.name, email: user.email }}
        badges={badges}
        meter={meter}
        banner={banner || undefined}
      >
        {children}
      </AppFrameShell>
    </ToastProvider>
  );
}
