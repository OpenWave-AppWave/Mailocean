"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { RemoveDialog } from "@/app/(app)/integrations/remove-dialog";
import { AutoRefresh } from "@/components/auto-refresh";
import { FormMessage } from "@/components/form-message";
import { StatusLine } from "@/components/status-line";
import { StopSwitch } from "@/components/stop-switch";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { NEWSLETTER_STATUSES } from "@/db/schema";
import { useErrorText } from "@/lib/error-text";
import type { newsletterResults } from "@/lib/mailing/newsletters";
import type { Result } from "@/lib/team";
import { createNewsletterAction, pauseNewsletterAction, resumeNewsletterAction, stopNewsletterAction } from "../actions";
import { NewsletterStatus, type shownStatus } from "../status";

type Status = (typeof NEWSLETTER_STATUSES)[number];
type Props = { id: string; name: string; status: Status; shown: ReturnType<typeof shownStatus>; startsAt: Date | null; finishedAt: Date | null; test: { subjects: { a: string; b: string }; winner: "a" | "b" | null; hours: number; share: number } | null; results: Awaited<ReturnType<typeof newsletterResults>> };

export function Results({ id, name, status, shown, startsAt, finishedAt, test, results: { totals, links, test: numbers } }: Props) {
  const t = useTranslations("marketing.newsletters");
  const errorText = useErrorText("marketing");
  const format = useFormatter();
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const told = (what: "pause" | "resume" | "stop" | "cancel", result: Result) => {
    if (result.ok) toast({ title: t(`done.${what}`) });
    return result;
  };
  const stop = () =>
    start(async () => {
      setError(undefined);
      const result = told(shown === "scheduled" ? "cancel" : "stop", await stopNewsletterAction(id));
      if (!result.ok) setError(errorText(result.error));
    });
  const share = (part: number) => format.number(totals.sent ? part / totals.sent : 0, { style: "percent", maximumFractionDigits: 1 });
  const time = (at: Date) => format.dateTime(at, { dateStyle: "medium", timeStyle: "short" });
  const open = status === "active" || status === "paused";
  return (
    <>
      {status === "active" && <AutoRefresh everyMs={15_000} />}
      <section aria-labelledby="results-title" className="@container grid gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 id="results-title" className="text-base font-medium">
              {t("results")}
            </h2>
            <NewsletterStatus status={status} startsAt={startsAt} />
            {startsAt && <p className="text-sm text-text-secondary tabular-nums">{finishedAt ? t("fromTo", { from: time(startsAt), to: time(finishedAt) }) : t(shown === "scheduled" ? "startsAt" : "startedAt", { at: time(startsAt) })}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {open && shown !== "scheduled" && (
              <StopSwitch
                end
                stopped={status === "paused"}
                stopLabel={t("pause")}
                onStop={async () => {
                  setError(undefined);
                  const result = told("pause", await pauseNewsletterAction(id));
                  if (!result.ok) setError(errorText(result.error));
                }}
                label={t("resume")}
                title={t("resumeTitle", { name })}
                what={{ kind: "newsletter", id }}
                disabled={pending}
                errorText={errorText}
                onResume={async ([seen]) => told("resume", await resumeNewsletterAction(id, seen.at))}
              />
            )}
            {open && (shown === "scheduled" ? <RemoveDialog trigger={t("cancel")} title={t("cancelTitle")} body={t("cancelBody")} confirm={t("cancel")} disabled={pending} onConfirm={stop} /> : <RemoveDialog trigger={t("stop")} title={t("stopTitle")} body={t("stopBody", { count: totals.waiting })} confirm={t("stop")} disabled={pending} onConfirm={stop} />)}
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const result = await createNewsletterAction({ copyOf: id }, t("copyOf", { name }).slice(0, 80));
                  if (!result.ok) return setError(errorText(result.error));
                  router.push(`/marketing/newsletters/${result.id}`);
                })
              }
            >
              {t("copy")}
            </Button>
            <a href={`/marketing/newsletters/${id}/export`} download className={buttonVariants({ variant: "secondary" })}>
              {t("csv")}
            </a>
          </div>
        </div>
        <FormMessage error={error} />
        {status === "active" && totals.unheard && <StatusLine tone="stale" items={[t("unheard")]} />}
        <dl className="grid grid-cols-2 gap-5 @md:grid-cols-3 @2xl:grid-cols-4">
          {(["people", "sent", "waiting", "clicked", "unsubscribed", "bounced", "complained", "skipped", "failed"] as const)
            .filter((key) => !["waiting", "skipped", "failed"].includes(key) || totals[key] > 0)
            .map((key) => (
              <div key={key} className="grid content-start gap-1">
                <dt className="text-xs text-muted-foreground">{t(`totals.${key}`)}</dt>
                <dd className="text-2xl tabular-nums">
                  {format.number(totals[key])}
                  {["clicked", "unsubscribed", "bounced", "complained"].includes(key) && <span className="ml-2 text-sm text-text-secondary">{share(totals[key])}</span>}
                </dd>
              </div>
            ))}
        </dl>
        <p className="max-w-prose text-xs text-muted-foreground">{t("clicksHelp")}</p>
        {test && (
          <div className="grid gap-2">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("test.subjects")}</TableHead>
                  <TableHead className="text-right">{t("totals.sent")}</TableHead>
                  <TableHead className="text-right">{t("totals.clicked")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(["a", "b"] as const).map((variant) => {
                  const { sent, clicked } = numbers?.[variant] ?? { sent: 0, clicked: 0 };
                  return (
                    <TableRow key={variant}>
                      <TableCell>
                        <div className="flex max-w-[36rem] flex-wrap items-center gap-2 text-sm [overflow-wrap:anywhere]">
                          {test.subjects[variant]}
                          {test.winner === variant && test.share < 100 && <Badge variant="success">{t("test.winner")}</Badge>}
                        </div>
                      </TableCell>
                      <TableCell className="text-right text-sm tabular-nums">{format.number(sent)}</TableCell>
                      <TableCell className="text-right text-sm tabular-nums">
                        {format.number(clicked)} <span className="text-text-secondary">{format.number(sent ? clicked / sent : 0, { style: "percent", maximumFractionDigits: 1 })}</span>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            <p className="max-w-prose text-xs text-muted-foreground">
              {open && !test.winner && test.share < 100 && totals.waiting > 0 && `${t("test.waiting", { hours: test.hours })} `}
              {t(numbers?.sure ? "test.sure" : "test.chance")}
            </p>
          </div>
        )}
        {links.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("link")}</TableHead>
                <TableHead className="text-right">{t("totals.clicked")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {links.map((link) => (
                <TableRow key={link.position}>
                  <TableCell>
                    <div className="max-w-[36rem] text-sm [overflow-wrap:anywhere]">{link.url}</div>
                  </TableCell>
                  <TableCell className="text-right text-sm tabular-nums">
                    {format.number(link.clicked)} <span className="text-text-secondary">{share(link.clicked)}</span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </>
  );
}
