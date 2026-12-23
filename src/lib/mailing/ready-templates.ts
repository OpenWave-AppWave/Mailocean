import type { MailStream } from "@/db/schema";
import type { MailNode, Mark } from "./content";

// Ready templates: a starting point in the brand's look, with words to replace. The links lead to the brand's website
// (`site`), so a template can be tested at once.

type Locale = "pl" | "en";
/** A value a transactional template expects from the API, with an example for previews. */
export type TemplateValue = { name: string; type: "text" | "link"; required: boolean; example: string };
export type ReadyTemplate = { id: ReadyId; stream: MailStream; key?: string; values?: TemplateValue[]; content: { subject: string; preheader: string; doc: MailNode } };

export const READY_IDS = ["newsletter", "announcement", "offer", "event", "caseStudy", "welcome", "order", "notification", "invoice"] as const;
export type ReadyId = (typeof READY_IDS)[number];
const TRANSACTIONAL: ReadonlySet<ReadyId> = new Set(["order", "notification", "invoice"]);
export const streamOf = (id: ReadyId): MailStream => (TRANSACTIONAL.has(id) ? "transactional" : "marketing");

const text = (value: string, ...marks: Mark[]): MailNode => ({ type: "text", text: value, ...(marks.length > 0 && { marks }) });
/** "Some **bold** words" */
const rich = (value: string) => value.split(/\*\*/).flatMap((part, i) => (part ? [i % 2 ? text(part, { type: "bold" }) : text(part)] : []));
const p = (value: string): MailNode => ({ type: "paragraph", content: rich(value) });
const h = (level: 1 | 2 | 3, value: string): MailNode => ({ type: "heading", attrs: { level }, content: [text(value)] });
const button = (label: string, href: string): MailNode => ({ type: "button", attrs: { href }, content: [text(label)] });
const list = (...items: string[]): MailNode => ({ type: "bulletList", content: items.map((item) => ({ type: "listItem", content: [p(item)] })) });
const panel = (...content: MailNode[]): MailNode => ({ type: "panel", content });
const columns = (...content: MailNode[][]): MailNode => ({ type: "columns", content: content.map((c) => ({ type: "column", content: c })) });
const rule: MailNode = { type: "horizontalRule" };
const doc = (...content: MailNode[]): MailNode => ({ type: "doc", content });
const value = (name: string, type: "text" | "link", example: string, required = true): TemplateValue => ({ name, type, required, example });

/** The ready template in one language; `site` is where its links lead. */
export function readyTemplate(id: ReadyId, locale: Locale, site: string): ReadyTemplate {
  const pl = locale === "pl";
  /** Polish or English. */
  const t = (polish: string, english: string) => (pl ? polish : english);
  const hello = p(t("Cześć {{firstName|tam}},", "Hi {{firstName|there}},"));
  const made: Record<ReadyId, Omit<ReadyTemplate, "id" | "stream">> = {
    newsletter: {
      content: {
        subject: t("Co nowego w tym miesiącu", "What is new this month"),
        preheader: t("Trzy rzeczy, które warto wiedzieć, i jedna do zrobienia.", "Three things worth knowing, and one to do."),
        doc: doc(
          h(1, t("Co nowego w tym miesiącu", "What is new this month")),
          hello,
          p(t("oto najważniejsze sprawy z ostatnich tygodni. Czytania na trzy minuty.", "here is what mattered in the last few weeks. A three-minute read.")),
          h(2, t("Najważniejsza wiadomość", "The main story")),
          p(t("W dwóch, trzech zdaniach: co się zmieniło i co to daje czytelnikowi.", "In two or three sentences: what changed and what the reader gets from it.")),
          button(t("Czytaj dalej", "Read more"), site),
          rule,
          columns([h(3, t("Drugi temat", "Second story")), p(t("Jedno zdanie, które zachęca do kliknięcia.", "One sentence that makes people want to read on."))], [h(3, t("Trzeci temat", "Third story")), p(t("Jedno zdanie, które zachęca do kliknięcia.", "One sentence that makes people want to read on."))]),
        ),
      },
    },
    announcement: {
      content: {
        subject: t("Mamy coś nowego", "We have something new"),
        preheader: t("Od dziś dostępne dla wszystkich.", "Available to everyone from today."),
        doc: doc(
          h(1, t("Nazwa nowości, w jednym zdaniu", "The new thing, in one sentence")),
          p(t("Napisz, jaki kłopot to rozwiązuje. Czytelnik ma pomyśleć: „to o mnie”.", "Say which problem it solves. Readers should think: that is me.")),
          panel(h(3, t("Co się zmienia", "What changes")), list(t("**Szybciej:** pierwsza korzyść", "**Faster:** the first benefit"), t("**Prościej:** druga korzyść", "**Simpler:** the second benefit"), t("**Taniej:** trzecia korzyść", "**Cheaper:** the third benefit"))),
          button(t("Zobacz, jak to działa", "See how it works"), site),
        ),
      },
    },
    offer: {
      content: {
        subject: t("Oferta dla Ciebie, do niedzieli", "An offer for you, until Sunday"),
        preheader: t("Krótko: co, za ile i do kiedy.", "In short: what, how much and until when."),
        doc: doc(
          h(1, t("20% mniej na wszystko, do niedzieli", "20% off everything, until Sunday")),
          p(t("{{firstName|Dzień dobry}}, to podziękowanie za to, że jesteś z nami.", "{{firstName|Hello}}, this is a thank-you for being with us.")),
          panel(h(3, t("Twój kod: DZIEKUJEMY20", "Your code: THANKYOU20")), p(t("Wpisz go w koszyku. Działa do niedzieli, do 23:59.", "Enter it in the basket. It works until Sunday, 23:59."))),
          button(t("Wybierz coś dla siebie", "Choose something for yourself"), site),
          columns([h(3, t("Produkt pierwszy", "First product")), p(t("Dla kogo jest i co daje. **99 zł**", "Who it is for and what it gives. **€25**"))], [h(3, t("Produkt drugi", "Second product")), p(t("Dla kogo jest i co daje. **149 zł**", "Who it is for and what it gives. **€39**"))]),
        ),
      },
    },
    event: {
      content: {
        subject: t("Zaproszenie: nazwa wydarzenia", "Invitation: name of the event"),
        preheader: t("Data, miejsce i czego się dowiesz.", "The date, the place and what you will learn."),
        doc: doc(
          h(1, t("Zapraszamy na nazwę wydarzenia", "Join us at name of the event")),
          p(t("Jedno zdanie o tym, z czym uczestnik wyjdzie.", "One sentence on what people will take away.")),
          panel(p(t("**Kiedy:** czwartek, 14 stycznia, 17:00", "**When:** Thursday, 14 January, 5 pm")), p(t("**Gdzie:** adres albo „online”", "**Where:** the address, or online")), p(t("**Ile trwa:** godzinę", "**How long:** one hour"))),
          h(2, t("Czego się dowiesz", "What you will learn")),
          list(t("Pierwszy temat", "The first topic"), t("Drugi temat", "The second topic"), t("Trzeci temat", "The third topic")),
          button(t("Zapisz się", "Save my seat"), site),
        ),
      },
    },
    caseStudy: {
      content: {
        subject: t("Jak firma X zrobiła Y", "How company X did Y"),
        preheader: t("Problem, rozwiązanie i wynik w liczbach.", "The problem, the solution and the result in numbers."),
        doc: doc(
          h(1, t("Jak firma X zrobiła Y w trzy miesiące", "How company X did Y in three months")),
          p(t("Zacznij od kłopotu, który czytelnik zna z własnej pracy.", "Start with a problem readers know from their own work.")),
          columns([h(1, "+40%"), p(t("więcej zapytań", "more enquiries"))], [h(1, "3×"), p(t("szybsza odpowiedź", "faster answers"))]),
          { type: "blockquote", content: [p(t("„Jedno zdanie klienta, najlepiej z konkretem”.", "“One sentence from the customer, with a fact in it.”")), p(t("Imię i nazwisko, stanowisko", "Name, position"))] },
          button(t("Przeczytaj całą historię", "Read the whole story"), site),
        ),
      },
    },
    welcome: {
      content: {
        subject: t("Dobrze, że jesteś", "Good to have you here"),
        preheader: t("Co teraz i czego się spodziewać.", "What comes next and what to expect."),
        doc: doc(
          h(1, t("Dobrze, że jesteś", "Good to have you here")),
          hello,
          p(t("dziękujemy za zapis. Piszemy raz w miesiącu i tylko wtedy, gdy mamy coś przydatnego.", "thank you for signing up. We write once a month, and only when we have something useful.")),
          h(2, t("Na dobry początek", "To start with")),
          list(t("Pierwsza rzecz, od której warto zacząć", "The first thing worth a look"), t("Druga rzecz", "The second thing"), t("Trzecia rzecz", "The third thing")),
          button(t("Rozejrzyj się", "Have a look around"), site),
          p(t("Masz pytanie? Odpowiedz na tę wiadomość, czytamy wszystkie.", "A question? Answer this message, we read them all.")),
        ),
      },
    },
    order: {
      key: "order-confirmation",
      values: [value("orderNumber", "text", "A-1027"), value("orderUrl", "link", site), value("items", "text", t("Kurtka zimowa, 1 szt.", "Winter jacket, 1 pc.")), value("total", "text", t("249,00 zł", "€59.00")), value("firstName", "text", t("Anna", "Anna"), false)],
      content: {
        subject: t("Zamówienie {{orderNumber}} przyjęte", "Order {{orderNumber}} received"),
        preheader: t("Dziękujemy. Damy znać, gdy paczka wyjdzie.", "Thank you. We will tell you when it ships."),
        doc: doc(
          h(1, t("Dziękujemy za zamówienie", "Thank you for your order")),
          p(t("Cześć {{firstName|tam}}, mamy Twoje zamówienie i już je przygotowujemy. Napiszemy, gdy paczka wyjdzie.", "Hi {{firstName|there}}, we have your order and are getting it ready. We will write when it ships.")),
          panel(p(t("**Numer:** {{orderNumber}}", "**Number:** {{orderNumber}}")), p(t("**Zamówienie:** {{items}}", "**Items:** {{items}}")), p(t("**Razem:** {{total}}", "**Total:** {{total}}"))),
          button(t("Zobacz zamówienie", "See the order"), "{{orderUrl}}"),
        ),
      },
    },
    notification: {
      key: "notification",
      values: [value("title", "text", t("Twoje konto jest gotowe", "Your account is ready")), value("message", "text", t("Możesz się już zalogować i zacząć pracę.", "You can sign in and start working.")), value("actionLabel", "text", t("Zaloguj się", "Sign in")), value("actionUrl", "link", site)],
      content: { subject: "{{title}}", preheader: "{{message}}", doc: doc(h(1, "{{title}}"), p("{{message}}"), button("{{actionLabel}}", "{{actionUrl}}")) },
    },
    invoice: {
      key: "invoice-ready",
      values: [value("invoiceNumber", "text", "FV/12/2026"), value("invoiceUrl", "link", site), value("total", "text", t("249,00 zł", "€59.00")), value("dueDate", "text", t("6 stycznia 2027", "6 January 2027"), false)],
      content: {
        subject: t("Faktura {{invoiceNumber}}", "Invoice {{invoiceNumber}}"),
        preheader: t("Kwota: {{total}}", "Amount: {{total}}"),
        doc: doc(
          h(1, t("Faktura {{invoiceNumber}}", "Invoice {{invoiceNumber}}")),
          p(t("Faktura jest gotowa do pobrania.", "Your invoice is ready to download.")),
          panel(p(t("**Kwota:** {{total}}", "**Amount:** {{total}}")), p(t("**Termin płatności:** {{dueDate|podany na fakturze}}", "**Due date:** {{dueDate|as on the invoice}}"))),
          button(t("Pobierz fakturę", "Download the invoice"), "{{invoiceUrl}}"),
        ),
      },
    },
  };
  return { id, stream: streamOf(id), ...made[id] };
}
