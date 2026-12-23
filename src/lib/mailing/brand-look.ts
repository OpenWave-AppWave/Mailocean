import type { BrandLook } from "@/db/schema";

/** Fonts every mail program has: a web font would show in some of them only. */
/** Host names as people paste them: one per line, or whole addresses. */
export const domainsIn = (text: string) => [...new Set(text.toLowerCase().split(/[\s,;]+/).map((d) => d.replace(/^https?:\/\//, "").replace(/\/.*$/, "")).filter(Boolean))];

export const BRAND_FONTS = {
  sans: "Arial, Helvetica, sans-serif",
  modern: "'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
  verdana: "Verdana, Geneva, sans-serif",
  georgia: "Georgia, 'Times New Roman', serif",
} as const;

export const DEFAULT_LOOK: BrandLook = { background: "#f3f4f6", surface: "#ffffff", text: "#1f2937", accent: "#0f766e", buttonText: "#ffffff", font: "modern", radius: 6 };

const channel = (hex: string, at: number) => {
  const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string) => 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);

/** WCAG contrast of two `#rrggbb` colours, 1 to 21. */
export function contrast(a: string, b: string) {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}

/** What readers would struggle with: below 4.5 the text of a mail or its buttons is hard to read. */
export const hardToRead = (look: BrandLook) => ({ text: contrast(look.text, look.surface) < 4.5, button: contrast(look.buttonText, look.accent) < 4.5 });
