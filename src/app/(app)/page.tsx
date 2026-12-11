import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { WaveMark } from "@/components/wave-mark";
import { requireMember } from "@/lib/session";

export default async function HomePage() {
  const [{ user }, t] = await Promise.all([requireMember(), getTranslations("home")]);
  return (
    <div className="grid gap-6">
      <h1 className="text-xl font-semibold tracking-tight">{t("title", { name: user.name })}</h1>
      <section className="glass-panel mx-auto mt-8 grid max-w-md justify-items-center gap-3 rounded-xl p-8 text-center">
        <WaveMark className="h-5 w-12" />
        <h2 className="text-base font-semibold">{t("emptyTitle")}</h2>
        <p className="text-sm text-text-secondary">{t("emptyBody")}</p>
        <Link href="/team" className={buttonVariants()}>
          {t("emptyAction")}
        </Link>
      </section>
    </div>
  );
}
