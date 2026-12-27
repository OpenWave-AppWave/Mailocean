import { FileText } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { EmptyState } from "@/components/empty-state";
import { MediaThumb } from "@/components/media-thumb";
import { SteadyList } from "@/components/steady-list";
import { listMedia } from "@/lib/media";
import { requireMember } from "@/lib/session";
import { DeleteMedia, DescribeMedia, UploadForm } from "./media-forms";

export async function generateMetadata(): Promise<Metadata> {
  await requireMember();
  return { title: (await getTranslations("campaigns.media"))("title") };
}

const kb = (bytes: number) => Math.max(1, Math.round(bytes / 1024));

export default async function MediaPage() {
  await requireMember();
  const [items, t] = await Promise.all([listMedia(), getTranslations("campaigns.media")]);
  return (
    <div className="grid max-w-work gap-10">
      <section aria-labelledby="media-upload" className="surface-panel grid max-w-2xl gap-3 p-5">
        <h2 id="media-upload" className="text-base font-medium">
          {t("uploadTitle")}
        </h2>
        <p className="text-sm text-text-secondary">{t("intro")}</p>
        <UploadForm />
      </section>

      <section aria-labelledby="media-list" className="grid gap-3">
        <h2 id="media-list" className="text-base font-medium">
          {t("listTitle", { count: items.length })}
        </h2>
        {items.length === 0 ? (
          <EmptyState title={t("empty")} headingLevel={3} compact />
        ) : (
          <SteadyList>
            <ul className="grid grid-cols-1 gap-5 @xl/main:grid-cols-2 @4xl/main:grid-cols-3">
              {items.map((m) => (
                <li key={m.id} className="surface-panel grid content-start gap-2 p-4">
                  <div className="flex h-40 items-center justify-center bg-muted">
                    {m.kind === "image" ? <MediaThumb id={m.id} alt={m.alt ?? ""} size={150} /> : <FileText aria-hidden="true" className="size-6 text-muted-foreground" />}
                  </div>
                  <p className="truncate text-sm font-medium" title={m.name}>
                    {m.name}
                  </p>
                  {m.alt && <p className="line-clamp-2 text-sm text-text-secondary">{m.alt}</p>}
                  {m.aiDescription && (
                    <p className="grid gap-1 text-sm text-text-secondary">
                      <span className="text-xs text-muted-foreground">{t("aiDescription")}</span> {m.aiDescription}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {[t(`kinds.${m.kind}`), `${kb(m.size)} KB`, m.width && m.height ? `${m.width}×${m.height}` : null].filter(Boolean).join(", ")}
                  </p>
                  <p className="text-xs text-muted-foreground">{m.usage > 0 ? t("usedIn", { count: m.usage }) : t("unused")}</p>
                  <div className="flex flex-wrap items-start gap-1">
                    {m.kind === "image" && <DescribeMedia id={m.id} name={m.name} described={m.aiDescription !== null} />}
                    <DeleteMedia id={m.id} name={m.name} used={m.usage > 0} />
                  </div>
                </li>
              ))}
            </ul>
          </SteadyList>
        )}
      </section>
    </div>
  );
}
