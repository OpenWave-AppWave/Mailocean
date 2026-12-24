import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { getBrand } from "@/lib/mailing/brands";
import { brandReadiness, listsOfBrand, newsletterResults } from "@/lib/mailing/newsletters";
import { getSeries, newestChange } from "@/lib/mailing/series";
import { listTemplates } from "@/lib/mailing/templates";
import { requireMember } from "@/lib/session";
import { SERIES_TONES } from "../tones";
import { SeriesEditor } from "./series-editor";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: PageProps<"/marketing/series/[id]">): Promise<Metadata> {
  await requireMember();
  const { id } = await params;
  return { title: UUID.test(id) ? ((await getSeries(id))?.name ?? "") : "" };
}

export default async function SeriesPage({ params }: PageProps<"/marketing/series/[id]">) {
  await requireMember();
  const { id } = await params;
  const row = UUID.test(id) ? await getSeries(id) : null;
  if (!row) notFound();
  const [brand, lists, templates, ready, results, t, format] = await Promise.all([getBrand(row.brandId), listsOfBrand(row.brandId), listTemplates(row.brandId), brandReadiness(row.brandId), Promise.all(row.messages.map((message) => newsletterResults(message.id))), getTranslations("marketing.series"), getFormatter()]);
  if (!brand || !ready) notFound();
  return (
    <div className="grid max-w-work gap-8">
      <PageHeader title={row.name} description={t("of", { brand: brand.name })} />
      <section aria-labelledby="people-title" className="grid gap-4">
        <div className="flex items-center gap-3">
          <h2 id="people-title" className="text-base font-medium">
            {t("people")}
          </h2>
          <Badge variant={SERIES_TONES[row.status]}>{t(`statuses.${row.status}`)}</Badge>
        </div>
        <dl className="grid grid-cols-3 gap-5">
          {(["active", "finished", "stopped"] as const).map((key) => (
            <div key={key} className="grid content-start gap-1">
              <dt className="text-xs text-muted-foreground">{t(`counts.${key}`)}</dt>
              <dd className="text-2xl tabular-nums">{format.number(row.people[key])}</dd>
            </div>
          ))}
        </dl>
      </section>
      <SeriesEditor
        id={id}
        brandId={row.brandId}
        status={row.status}
        wasOn={row.activatedAt !== null}
        savedAt={newestChange(row, row.messages)}
        missing={[...(row.messages.length ? [] : ["messages"]), ...ready.missing]}
        sender={ready.sender}
        due={row.due}
        lists={lists.map((list) => ({ value: list.id, label: list.name }))}
        templates={templates.filter((template) => template.kind === "marketing").map((template) => ({ value: template.id, label: template.name }))}
        initial={{ name: row.name, on: row.trigger === "event" ? { trigger: "event", event: row.event ?? "" } : { trigger: "subscribed", listId: row.listId ?? "" } }}
        messages={row.messages.map((message, i) => ({ id: message.id, name: message.name, subject: message.subject, delayMinutes: message.delayMinutes ?? 0, results: results[i].totals }))}
      />
    </div>
  );
}
