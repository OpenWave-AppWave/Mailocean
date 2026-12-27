import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { StatusLine } from "@/components/status-line";
import { MAIL_STREAMS } from "@/db/schema";
import type { BRAND_FONTS } from "@/lib/mailing/brand-look";
import { getBrand } from "@/lib/mailing/brands";
import { mediaOptions } from "@/lib/media";
import { requireMember } from "@/lib/session";
import { BrandForm } from "../brand-form";
import { SenderCard } from "../sender-card";
import { DeleteBrand } from "./delete-brand";
import { StopBrand } from "./stop-brand";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: PageProps<"/marketing/brands/[id]">): Promise<Metadata> {
  await requireMember();
  const { id } = await params;
  return { title: UUID.test(id) ? ((await getBrand(id))?.name ?? "") : "" };
}

export default async function BrandPage({ params }: PageProps<"/marketing/brands/[id]">) {
  await requireMember();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const [brand, { images }, t, ts] = await Promise.all([getBrand(id), mediaOptions(), getTranslations("marketing.brands"), getTranslations("marketing.senders")]);
  if (!brand) notFound();
  return (
    <div className="grid max-w-work gap-10">
      <PageHeader title={brand.name} actions={
          <>
            {brand.senders.length > 0 && <StopBrand id={brand.id} name={brand.name} stopped={brand.stoppedAt !== null} />}
            <DeleteBrand id={brand.id} name={brand.name} />
          </>
        }
      />
      {brand.stoppedAt && <StatusLine tone="stale" items={[t("stoppedNote")]} />}
      <section aria-labelledby="senders-title" className="grid gap-4">
        <div className="grid gap-1">
          <h2 id="senders-title" className="text-base font-medium">
            {ts("title")}
          </h2>
          <p className="max-w-prose text-sm text-text-secondary">{ts("help")}</p>
        </div>
        <div className="grid items-start gap-4 @3xl/main:grid-cols-2">
          {MAIL_STREAMS.map((stream) => {
            const s = brand.senders.find((row) => row.stream === stream);
            const saved = s ? { fromName: s.fromName, fromEmail: s.fromEmail, replyTo: s.replyTo, host: s.host, port: s.port, username: s.username, perMinute: s.perMinute, dailyLimit: s.dailyLimit, status: s.status, statusDetail: s.statusDetail, domainId: s.domainId, dnsCheck: s.dnsCheck, autoPause: s.autoPause, returnEmail: s.returnEmail, imapHost: s.imapHost, imapPort: s.imapPort, imapUsername: s.imapUsername, returnsError: s.returnsError, returnsReadAt: s.returnsReadAt } : null;
            return <SenderCard key={stream} brandId={brand.id} stream={stream} saved={saved} chosenBy={s?.chosenBy ?? null} />;
          })}
        </div>
      </section>
      <BrandForm
        key={brand.updatedAt.toISOString()}
        brandId={brand.id}
        logos={images.map((image) => ({ id: image.id, name: image.name, alt: image.alt }))}
        initial={{
          name: brand.name,
          website: brand.website ?? "",
          logoId: brand.logoId ?? "",
          look: { ...brand.look, font: brand.look.font as keyof typeof BRAND_FONTS },
          locale: brand.locale,
          company: brand.company ?? "",
          address: brand.address ?? "",
          privacyUrl: brand.privacyUrl ?? "",
          linkDomains: brand.linkDomains.join("\n"),
        }}
      />
      {brand.senders.length === 0 && <p className="text-sm text-text-secondary">{t("nextStep")}</p>}
    </div>
  );
}
