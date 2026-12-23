import type { ReactNode } from "react";
import { BRAND_FONTS } from "@/lib/mailing/brand-look";
import type { RenderBrand } from "@/lib/mailing/render";

/** A public page that belongs to a brand, not to MailOcean: its colours, font, logo and language, in both themes the same. */
export function BrandPage({ look: { look, logo, name, company, locale }, children }: { look: RenderBrand; children: ReactNode }) {
  return (
    <div lang={locale} className="min-h-dvh [color-scheme:light]" style={{ background: look.background, color: look.text, fontFamily: BRAND_FONTS[look.font as keyof typeof BRAND_FONTS] }}>
      <main id="main" className="mx-auto grid min-h-dvh max-w-lg content-center gap-6 p-4 sm:p-6">
        <div className="grid gap-5 p-6 sm:p-8" style={{ background: look.surface, borderRadius: look.radius }}>
          {logo ? (
            // eslint-disable-next-line @next/next/no-img-element -- the brand's own logo at its own size
            <img src={`/i/${logo.id}`} alt={logo.alt || name} className="max-h-12 max-w-48 justify-self-start" />
          ) : (
            <p className="text-lg font-bold [overflow-wrap:anywhere]">{name}</p>
          )}
          {children}
        </div>
        {company && <p className="px-6 text-xs">{company}</p>}
      </main>
    </div>
  );
}
export const buttonStyle = ({ look }: RenderBrand) => ({ background: look.accent, color: look.buttonText, borderRadius: look.radius });
export const BUTTON = "min-h-11 cursor-pointer justify-self-start px-6 py-2.5 text-base font-bold outline-offset-2 focus-visible:outline-2 disabled:cursor-progress disabled:opacity-70";
export const BRAND_LINK = "underline underline-offset-2 outline-offset-2 focus-visible:outline-2";
