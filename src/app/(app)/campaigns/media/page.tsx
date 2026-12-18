import { FileText } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { MediaThumb } from "@/components/media-thumb";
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
    <div className="grid max-w-4xl gap-5">
      <section aria-labelledby="media-upload" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="media-upload" className="text-base font-semibold">
          {t("uploadTitle")}
        </h2>
        <p className="text-sm text-text-secondary">{t("intro")}</p>
        <UploadForm />
      </section>

      <section aria-labelledby="media-list" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="media-list" className="text-base font-semibold">
          {t("listTitle", { count: items.length })}
        </h2>
        {items.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("empty")}</p>
        ) : (
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 @4xl/main:grid-cols-3">
            {items.map((m, i) => (
              <li key={m.id} className="grid animate-enter content-start gap-2 rounded-md border border-border p-3" style={{ animationDelay: `${Math.min(i, 12) * 16}ms` }}>
                <div className="flex h-40 items-center justify-center rounded-md bg-muted/50">
                  {m.kind === "image" ? <MediaThumb id={m.id} alt={m.alt ?? ""} size={150} /> : <FileText aria-hidden="true" className="size-10 text-text-secondary" />}
                </div>
                <p className="truncate text-sm font-medium" title={m.name}>
                  {m.name}
                </p>
                {m.alt && <p className="line-clamp-2 text-xs text-text-secondary">{m.alt}</p>}
                {m.aiDescription && (
                  <p className="text-xs text-text-secondary">
                    <span className="font-medium">{t("aiDescription")}</span> {m.aiDescription}
                  </p>
                )}
                <p className="text-xs text-muted-foreground tabular-nums">
                  {[t(`kinds.${m.kind}`), `${kb(m.size)} KB`, m.width && m.height ? `${m.width}×${m.height}` : null].filter(Boolean).join(" · ")}
                </p>
                <p className="text-xs text-text-secondary">{m.usage > 0 ? t("usedIn", { count: m.usage }) : t("unused")}</p>
                <div className="flex flex-wrap items-start gap-1">
                  {m.kind === "image" && <DescribeMedia id={m.id} name={m.name} described={m.aiDescription !== null} />}
                  <DeleteMedia id={m.id} name={m.name} used={m.usage > 0} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
