import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { PERSONALIZATION_SOURCES } from "@/db/schema";
import { DEFAULT_LINE_INSTRUCTION } from "@/lib/ai-line";
import { apifyConfigured } from "@/lib/apify";
import { audienceOptions, knownVariables, listSequenceTemplates } from "@/lib/campaigns";
import { withoutQueryValues } from "@/lib/db";
import { mediaOptions } from "@/lib/media";
import { listLines } from "@/lib/personalization";
import { requireMember } from "@/lib/session";
import { loadCampaign } from "../data";
import { Personalization } from "../personalization";
import { SequenceEditor } from "../sequence-editor";
import { ValueMessage } from "../value-message";

export default async function CampaignSequencePage({ params }: PageProps<"/campaigns/[id]/sequence">) {
  await requireMember();
  const { id } = await params;
  const data = await loadCampaign(id);
  if (!data) notFound();
  const [known, lines, media, options, templates, apify, t] = await Promise.all([
    knownVariables(id),
    withoutQueryValues(listLines(id, "all", 0)),
    mediaOptions(),
    audienceOptions(),
    listSequenceTemplates(),
    apifyConfigured(),
    getTranslations("campaigns"),
  ]);
  const mailboxes = options.mailboxes.filter((m) => data.mailboxIds.includes(m.id)).map((m) => ({ id: m.id, email: m.email }));

  return (
    <div className="grid gap-5">
      <section aria-labelledby="sequence" className="glass-dense grid gap-3 rounded-lg p-5">
        <h3 id="sequence" className="text-base font-semibold">
          {t("sequence.title")}
        </h3>
        <SequenceEditor
          campaignId={id}
          initialSteps={data.steps}
          known={[...known]}
          hasProduct={data.productId !== null}
          businessDays={data.businessDays}
          images={media.images}
          hasValue={Boolean(data.valueBody)}
          templates={templates.map((tpl) => ({ id: tpl.id, name: tpl.name, steps: tpl.steps }))}
          mailboxes={mailboxes}
        />
      </section>

      <section aria-labelledby="value" className="glass-dense grid gap-3 rounded-lg p-5">
        <h3 id="value" className="text-base font-semibold">
          {t("value.title")}
        </h3>
        <ValueMessage
          campaignId={id}
          initial={{ body: data.valueBody ?? "", imageId: data.valueImageId, attachmentId: data.valueAttachmentId }}
          known={[...known]}
          images={media.images}
          pdfs={media.pdfs}
        />
      </section>

      <section id="personalization" aria-labelledby="personalization-title" className="glass-dense grid scroll-mt-40 gap-3 rounded-lg p-5">
        <h3 id="personalization-title" className="text-base font-semibold">
          {t("personalization.title")}
        </h3>
        <Personalization
          campaignId={id}
          apify={apify}
          defaultInstruction={DEFAULT_LINE_INSTRUCTION}
          initial={{
            prompt: data.personalizationPrompt ?? "",
            sources: data.personalizationSources.filter((s): s is (typeof PERSONALIZATION_SOURCES)[number] => (PERSONALIZATION_SOURCES as readonly string[]).includes(s)),
            page: lines,
          }}
        />
      </section>
    </div>
  );
}
