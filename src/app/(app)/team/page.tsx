import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireMember } from "@/lib/session";
import { smtpConfigured } from "@/lib/system-mail";
import { getTeam, TEMPORARY_HOURS } from "@/lib/team";
import { revokeInviteAction } from "./actions";
import { InviteForm } from "./invite-form";
import { MemberActions } from "./member-actions";
import { BlobAvatar } from "@/components/blob-avatar";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { SteadyList } from "@/components/steady-list";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("team"))("title") };
}

// Deactivated members shown before "Show all": a long-lived team keeps every former member (history refers to them).
const RECENT_DEACTIVATED = 20;

export default async function TeamPage({ searchParams }: { searchParams: Promise<{ inactive?: string }> }) {
  const [{ user }, team, canEmail, t, format, { inactive }] = await Promise.all([
    requireMember(),
    getTeam(),
    smtpConfigured(),
    getTranslations(),
    getFormatter(),
    searchParams,
  ]);
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });
  const active = team.members.filter((m) => !m.deactivatedAt);
  const deactivated = team.members
    .filter((m) => m.deactivatedAt)
    .sort((a, b) => (b.deactivatedAt?.getTime() ?? 0) - (a.deactivatedAt?.getTime() ?? 0));
  const shownDeactivated = inactive === "all" ? deactivated : deactivated.slice(0, RECENT_DEACTIVATED);
  const memberTable = (members: typeof team.members) => (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("team.members.name")}</TableHead>
          <TableHead className="hidden @md:table-cell">{t("team.members.status")}</TableHead>
          <TableHead className="hidden @lg:table-cell">{t("team.members.lastSignIn")}</TableHead>
          <TableHead className="w-12">
            <span className="sr-only">{t("team.members.actions")}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {members.map((member) => (
          <TableRow key={member.id}>
            <TableCell>
              <div className="flex max-w-[min(14.5rem,100cqw_-_5.5rem)] min-w-0 items-center gap-3">
                <BlobAvatar seed={member.email} label={member.name} />
                <div className="min-w-0">
                  <div className="truncate font-medium">
                    {member.name}
                    {member.id === user.id && <span className="ml-2 text-xs text-muted-foreground">({t("common.you")})</span>}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">{member.email}</div>
                  {member.needsPassword && !member.deactivatedAt && <div className="text-xs text-wrap text-warning">{t("team.members.needsPassword")}</div>}
                </div>
              </div>
            </TableCell>
            <TableCell className="hidden @md:table-cell">
              {member.deactivatedAt ? <Badge variant="neutral">{t("team.members.deactivated")}</Badge> : <Badge variant="success">{t("team.members.active")}</Badge>}
            </TableCell>
            <TableCell className="hidden text-sm text-text-secondary tabular-nums @lg:table-cell">{member.lastSignInAt ? when(member.lastSignInAt) : t("common.never")}</TableCell>
            <TableCell>{member.id !== user.id && <MemberActions id={member.id} name={member.name} deactivated={Boolean(member.deactivatedAt)} hours={TEMPORARY_HOURS} />}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );

  return (
    <div className="grid max-w-work gap-10">
      <PageHeader title={t("team.title")} description={t("pageHeader.team")} />

      <Panel
        aria-labelledby="invite-title"
        title={<span id="invite-title">{t("team.invite.title")}</span>}
        description={canEmail ? t("team.invite.helpMail") : t("team.invite.help")}
      >
        <InviteForm canEmail={canEmail} />
      </Panel>

      <Panel variant="plain" aria-labelledby="members-title" title={<span id="members-title">{t("team.members.title")}</span>}>
        {memberTable(active)}
      </Panel>

      {deactivated.length > 0 && (
        <Panel
          variant="plain"
          aria-labelledby="deactivated-title"
          title={<span id="deactivated-title">{t("team.members.deactivatedTitle", { count: deactivated.length })}</span>}
          description={
            shownDeactivated.length < deactivated.length ? t("team.members.deactivatedRecent", { shown: shownDeactivated.length, count: deactivated.length }) : undefined
          }
          bodyClassName="grid gap-3"
        >
          {memberTable(shownDeactivated)}
          {shownDeactivated.length < deactivated.length && (
            <Link href="/team?inactive=all" className="justify-self-start text-sm font-medium underline-offset-4 hover:underline">
              {t("team.members.showAllDeactivated", { count: deactivated.length })}
            </Link>
          )}
        </Panel>
      )}

      <Panel variant="plain" aria-labelledby="invites-title" title={<span id="invites-title">{t("team.invites.title")}</span>}>
        {team.invites.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("team.invites.empty")}</p>
        ) : (
          <SteadyList>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("team.invites.email")}</TableHead>
                  <TableHead className="hidden @3xl:table-cell">{t("team.invites.createdBy")}</TableHead>
                  <TableHead className="hidden @md:table-cell">{t("team.invites.expires")}</TableHead>
                  <TableHead className="w-12">
                    <span className="sr-only">{t("team.invites.revoke")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {team.invites.map((invite) => (
                  <TableRow key={invite.id}>
                    <TableCell className="font-medium">
                      <div className="max-w-[min(18.5rem,100cqw_-_13.5rem)] truncate">{invite.email}</div>
                    </TableCell>
                    <TableCell className="hidden text-text-secondary @3xl:table-cell">{invite.createdBy}</TableCell>
                    <TableCell className="hidden text-text-secondary tabular-nums @md:table-cell">{when(invite.expiresAt)}</TableCell>
                    <TableCell>
                      <form action={revokeInviteAction}>
                        <input type="hidden" name="inviteId" value={invite.id} />
                        <Button type="submit" variant="ghost" size="sm" aria-label={t("team.invites.revokeFor", { email: invite.email })}>
                          {t("team.invites.revoke")}
                        </Button>
                      </form>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </SteadyList>
        )}
      </Panel>

      <Panel variant="plain" aria-labelledby="events-title" title={<span id="events-title">{t("team.events.title")}</span>}>
        {team.events.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("team.events.empty")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("team.events.event")}</TableHead>
                <TableHead className="hidden @lg:table-cell">{t("team.events.actor")}</TableHead>
                <TableHead className="hidden @md:table-cell">{t("team.events.target")}</TableHead>
                <TableHead>{t("team.events.when")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {team.events.map((event) => (
                <TableRow key={event.id}>
                  <TableCell className="whitespace-normal">
                    <div className="min-w-32">{t(`team.events.types.${event.type}`)}</div>
                  </TableCell>
                  <TableCell className="hidden whitespace-normal text-text-secondary @lg:table-cell">
                    <div className="min-w-32 wrap-anywhere">
                      {event.actor ?? (event.type === "api_key_saved" || event.type === "ai_model_changed" || event.type === "password_reset_requested" ? t("team.events.system") : t("team.events.cli"))}
                      {event.actorEmail && <div className="text-xs text-muted-foreground">{event.actorEmail}</div>}
                    </div>
                  </TableCell>
                  <TableCell className="hidden whitespace-normal text-text-secondary @md:table-cell">
                    <div className="min-w-32 wrap-anywhere">
                      {event.target ?? event.email ?? event.detail}
                      {event.targetEmail && <div className="text-xs text-muted-foreground">{event.targetEmail}</div>}
                      {(event.type === "integrations_to_check" || event.type === "accounts_to_check") && <div>{event.detail}</div>}
                    </div>
                  </TableCell>
                  <TableCell className="text-text-secondary tabular-nums">{when(event.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
    </div>
  );
}
