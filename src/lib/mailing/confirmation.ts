import { cleanDoc, type MailNode } from "./content";
import { CONFIRM, fill, type RenderBrand, renderMail } from "./render";
import { publicImageUrl } from "./templates";

const TEXTS = {
  pl: { subject: "Potwierdź zapis", heading: "Jeszcze jedno kliknięcie", text: (list: string) => `Ten adres wpisano w formularzu zapisu: ${list}. Jeśli to Ty, potwierdź przyciskiem. Link działa przez 48 godzin.`, button: "Potwierdzam zapis", other: "Jeśli to nie Ty, nic nie rób. Bez potwierdzenia nic więcej nie wyślemy i usuniemy ten adres." },
  en: { subject: "Confirm your sign-up", heading: "One more click", text: (list: string) => `This address was entered in a sign-up form: ${list}. If that was you, confirm it with the button. The link works for 48 hours.`, button: "Confirm my sign-up", other: "If it was not you, do nothing. Without a confirmation we send nothing more and delete this address." },
} as const;

/** The mail that asks whether a sign-up was theirs, in the brand's look and language. */
export function confirmationMail(brand: RenderBrand, list: string, url: string) {
  const t = TEXTS[brand.locale];
  // A name with braces is a name, not a place for a value.
  const plain = (text: string) => text.replace(/[{}]/g, "");
  const paragraph = (text: string): MailNode => ({ type: "paragraph", content: [{ type: "text", text: plain(text) }] });
  const checked = cleanDoc({ type: "doc", content: [{ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: t.heading }] }, paragraph(t.text(list)), { type: "button", attrs: { href: `{{${CONFIRM}}}` }, content: [{ type: "text", text: t.button }] }, paragraph(t.other)] });
  if (!checked.ok) throw new Error(`the confirmation mail is not valid: ${checked.error}`);
  const subject = plain(`${t.subject}: ${list}`);
  const { html, text } = renderMail({ doc: checked.doc, subject, preheader: "", brand, stream: "transactional", imageUrl: publicImageUrl });
  const values = new Map([[CONFIRM, url]]);
  return { subject, html: fill(html, values, "html").out, text: fill(text, values, "text").out };
}
