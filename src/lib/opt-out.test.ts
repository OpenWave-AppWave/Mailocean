import { expect, it } from "vitest";
import { asksToStop } from "./opt-out";

// The first list blocks somebody without a person or the AI looking; the second must go to them.
const STOPS = [
  "Proszę mnie wypisać.",
  "Prosze o wypisanie",
  "Dzień dobry, proszę o usunięcie mnie z listy mailingowej. Pozdrawiam, Jan Kowalski",
  "Proszę mnie usunąć z bazy, dziękuję",
  "proszę usunąć mój adres z Państwa bazy danych",
  "Wypisz mnie",
  "wypiszcie mnie z tej listy!!!",
  "Usuń mnie",
  "Usuńcie nas z newslettera.",
  "Wypisuję się",
  "STOP",
  "Stop\n\nJan Kowalski",
  "Rezygnuję",
  "Rezygnuję z dalszej korespondencji.",
  "Nie pisz do mnie więcej",
  "Proszę więcej do mnie nie pisać.",
  "Proszę już nie wysyłać mi wiadomości",
  "Nie kontaktujcie się ze mną",
  "Nie życzę sobie takich maili.",
  "Nie jestem zainteresowany. Proszę o wypisanie z listy.\nPozdrawiam\nAnna Nowak",
  "Nie, dziękuję. Proszę mnie wykreślić.",
  "Proszę mnie usunąć.\n\nWysłane z iPhone'a",
  "unsubscribe",
  "Unsubscribe me please",
  "Please remove me from your list.",
  "Remove me from this mailing list, thanks",
  "Hi, please take me off your list. Best regards, John Smith",
  "Please do not contact me again",
  "Don't email me anymore.",
  "Stop emailing me!",
  "stop sending me these emails",
  "Not interested. Please unsubscribe.",
  "I would like to be removed from your database",
];
const OTHERS = [
  "Proszę wypisać mi ofertę",
  "Proszę o wypisanie faktury na firmę",
  "Proszę o usunięcie błędu z umowy",
  "Nie usuwajcie mnie z listy",
  "Proszę mnie nie wypisywać, czekam na ofertę",
  "Jeśli nie macie tego w ofercie, proszę mnie usunąć z listy",
  "Proszę mnie usunąć z listy, ale dodać kolegę: jan@firma.pl",
  "Stop! Podoba mi się ta oferta, dzwońcie",
  "Rezygnuję z dotychczasowego dostawcy, zadzwońcie",
  "Nie pisz, tylko zadzwoń",
  "Kto was prosił, żeby mnie wypisać?",
  "Jak mogę się wypisać?",
  "Nie jestem zainteresowany.",
  "Nie teraz, proszę napisać w marcu",
  "Proszę nie pisać do mnie przed świętami",
  "Tak, chętnie porozmawiam",
  "Usuń cenę z oferty i wyślij jeszcze raz",
  "Can you remove the setup fee?",
  "How do I unsubscribe from my current provider?",
  "Please don't contact me before Monday",
  "Stop by our office next week",
  "Remove me from cc and add Anna",
  "Our unsubscribe rate is 2%",
  "",
  `Proszę mnie wypisać. ${"Mamy też pytanie o cenę i termin wdrożenia. ".repeat(8)}`,
];

it.each(STOPS)("asks to stop: %j", (text) => expect(asksToStop(text)).toBe(true));
it.each(OTHERS)("is left to the AI and to people: %j", (text) => expect(asksToStop(text)).toBe(false));

it("takes no time whatever is written", () => {
  const start = performance.now();
  for (const unit of ["prosze ", "nie ", "juz ", "wiecej do mnie ", "dzien dobry ", "a", "\u0301", " ", "please ", "Jan "]) for (const end of ["", "x"]) asksToStop(unit.repeat(400).slice(0, 299) + end);
  expect(performance.now() - start).toBeLessThan(200);
});
