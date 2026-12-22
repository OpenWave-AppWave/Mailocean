import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { AutoRefresh } from "@/components/auto-refresh";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MAILBOX_PROVIDERS } from "@/db/schema";
import { toStorable } from "@/lib/contact-import";
import { withoutQueryValues } from "@/lib/db";
import { listMailboxes, MAILBOX_STATES, type MailboxFilters, mailboxDomains, REPLIES_FAILING, WARMUP_STATES } from "@/lib/mailboxes";
import { sentTodayByMailbox } from "@/lib/sending";
import { firstSends, rampFor } from "@/lib/send-guard";
import { requireMember } from "@/lib/session";
import { MailboxTable } from "./mailbox-table";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("mailboxes"))("title") };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function MailboxesPage({ searchParams }: PageProps<"/mailboxes">) {
  await requireMember();
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const filters: MailboxFilters = {
    q: toStorable(one(params.q)).slice(0, 100) || undefined,
    state: MAILBOX_STATES.find((s) => s === one(params.state)),
    warmup: WARMUP_STATES.find((s) => s === one(params.warmup)),
    provider: MAILBOX_PROVIDERS.find((p) => p === one(params.provider)),
    domainId: UUID.test(one(params.domain)) ? one(params.domain) : undefined,
  };
  const filtered = Object.values(filters).some(Boolean);
  const [mailboxes, domains, sentToday, started, t, format] = await Promise.all([
    withoutQueryValues(listMailboxes(filters)),
    mailboxDomains(),
    sentTodayByMailbox(),
    firstSends(),
    getTranslations(),
    getFormatter(),
  ]);
  const empty = mailboxes.length === 0 && !filtered;

  return (
    <div className="group/live grid gap-5">
      <PageHeader
        title={t("mailboxes.title")}
        description={t("pageHeader.mailboxes")}
        actions={
          <>
            <Link href="/mailboxes/import" className={buttonVariants({ variant: "secondary" })}>
              {t("mailboxes.addMany")}
            </Link>
            <Link href="/mailboxes/new" className={buttonVariants()}>
              {t("mailboxes.add")}
            </Link>
          </>
        }
      />
      {empty ? (
        // Nothing to list yet: one teaching state with the ways to add the first mailbox (sparse-page rule).
        <EmptyState
          title={t("mailboxes.empty")}
          description={t("mailboxes.emptyBody")}
          options={[
            { key: "new", title: t("mailboxes.add"), description: t("mailboxes.teach.new"), href: "/mailboxes/new" },
            { key: "import", title: t("mailboxes.addMany"), description: t("mailboxes.teach.import"), href: "/mailboxes/import" },
          ]}
        />
      ) : (
        <>
          <LiveFilterForm className="flex flex-wrap items-end gap-2" aria-label={t("mailboxes.filters.label")}>
            <div className="grid min-w-56 flex-1 gap-1 sm:max-w-72">
              <Label htmlFor="mailbox-q">{t("mailboxes.filters.search")}</Label>
              <Input id="mailbox-q" name="q" type="search" defaultValue={filters.q ?? ""} placeholder={t("mailboxes.filters.searchPlaceholder")} autoComplete="off" />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="mailbox-state">{t("mailboxes.filters.state")}</Label>
              <NativeSelect id="mailbox-state" name="state" defaultValue={filters.state ?? ""}>
                <option value="">{t("mailboxes.filters.any")}</option>
                {MAILBOX_STATES.map((s) => (
                  <option key={s} value={s}>
                    {t(`mailboxes.filters.states.${s}`)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="mailbox-warmup">{t("mailboxes.filters.warmup")}</Label>
              <NativeSelect id="mailbox-warmup" name="warmup" defaultValue={filters.warmup ?? ""}>
                <option value="">{t("mailboxes.filters.any")}</option>
                {WARMUP_STATES.map((s) => (
                  <option key={s} value={s}>
                    {t(`mailboxes.filters.warmups.${s}`)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="mailbox-provider">{t("mailboxes.filters.provider")}</Label>
              <NativeSelect id="mailbox-provider" name="provider" defaultValue={filters.provider ?? ""}>
                <option value="">{t("mailboxes.filters.any")}</option>
                {MAILBOX_PROVIDERS.map((p) => (
                  <option key={p} value={p}>
                    {t(`mailboxes.providers.${p}`)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="mailbox-domain">{t("mailboxes.filters.domain")}</Label>
              <NativeSelect id="mailbox-domain" name="domain" defaultValue={filters.domainId ?? ""}>
                <option value="">{t("mailboxes.filters.allDomains")}</option>
                {domains.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            {filtered && (
              <Link href="/mailboxes" className="pb-2 text-sm text-text-secondary underline decoration-1 underline-offset-2 hover:text-foreground">
                {t("mailboxes.filters.clear")}
              </Link>
            )}
          </LiveFilterForm>
          {mailboxes.some((m) => m.warmupRequestedAt) && <AutoRefresh />}
          <MailboxTable
            rows={mailboxes.map((m) => ({
              id: m.id,
              email: m.email,
              displayName: m.displayName,
              createdBy: m.createdBy,
              status: m.status,
              unread: m.repliesFailures >= REPLIES_FAILING,
              paused: m.paused,
              // Today's limit, which is lower while a new mailbox ramps up (feature 025).
              usage: `${sentToday.get(m.id) ?? 0} / ${rampFor(m, started.get(m.id) ?? null, new Date()).limit}`,
              domain: m.domain,
              domainId: m.domainId,
              dnsCheck: m.dnsCheck,
              checked: m.checkedAt ? format.dateTime(m.checkedAt, { dateStyle: "short", timeStyle: "short" }) : t("mailboxes.status.never"),
              warmup: m.warmupEnabled ? "on" : m.warmupRequestedAt ? "starting" : m.warmupError ? "failed" : "off",
            }))}
          />
        </>
      )}
    </div>
  );
}
