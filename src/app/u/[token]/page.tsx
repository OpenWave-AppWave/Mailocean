import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { GLYPHS, Wordmark } from "@/components/wave-mark";
import { withoutQueryValues } from "@/lib/db";
import { describeUnsubscribe } from "@/lib/sending";
import { UnsubscribeButton } from "./unsubscribe-button";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("unsubscribe"))("title"), robots: { index: false } };
}

/** Public confirmation page: opening the link changes nothing, so link scanners cannot unsubscribe anyone. */
export default async function UnsubscribePage({ params, searchParams }: PageProps<"/u/[token]">) {
  const [{ token }, { m }] = await Promise.all([params, searchParams]);
  const [target, t] = await Promise.all([withoutQueryValues(describeUnsubscribe(token)), getTranslations("unsubscribe")]);
  return (
    <main id="main" className="mx-auto grid min-h-dvh max-w-md content-center gap-6 p-6">
      <Wordmark large name="mailocean" glyph={GLYPHS.mailocean} className="justify-self-center" />
      <section className="surface-panel grid gap-4 p-6 text-center">
        <h1 className="text-2xl font-medium text-balance">{t("title")}</h1>
        {target ? (
          <>
            <p className="text-sm text-text-secondary">{target.email ? t("confirm", { email: target.email }) : t("confirmErased")}</p>
            <p className="text-sm text-text-secondary">{t("covers")}</p>
            <UnsubscribeButton token={token} mail={typeof m === "string" ? m : null} />
          </>
        ) : (
          <p className="text-sm text-text-secondary">{t("invalid")}</p>
        )}
      </section>
    </main>
  );
}
