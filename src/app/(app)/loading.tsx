import { getTranslations } from "next-intl/server";

/** Shown while a signed-in page loads: skeleton blocks at real sizes, announced once. */
export default async function Loading() {
  const t = await getTranslations("common");
  return (
    <div className="grid gap-6" role="status" aria-live="polite">
      <span className="sr-only">{t("loading")}</span>
      <div aria-hidden="true" className="h-7 w-56 animate-pulse rounded-md bg-muted" />
      <div aria-hidden="true" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-24 animate-pulse rounded-lg bg-muted" />
        ))}
      </div>
      <div aria-hidden="true" className="h-72 animate-pulse rounded-lg bg-muted" />
    </div>
  );
}
