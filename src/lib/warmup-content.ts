// Phrase library for warm-up mail (feature 009): short, plain, business-like, no links. Combining a few
// parts per message gives thousands of variants, so providers do not see the same text over and over.

type Random = () => number;
const pick = <T>(items: readonly T[], random: Random) => items[Math.floor(random() * items.length)] as T;

const PL = {
  subjects: [
    "Krótkie pytanie",
    "Spotkanie w przyszłym tygodniu",
    "Notatki ze środy",
    "Plan na kolejny kwartał",
    "Aktualizacja projektu",
    "Dokumenty do przejrzenia",
    "Termin rozmowy",
    "Podsumowanie ustaleń",
    "Pytanie o harmonogram",
    "Kilka uwag do oferty",
    "Raport tygodniowy",
    "Kolejne kroki",
  ],
  greetings: ["Cześć,", "Dzień dobry,", "Hej,", "Witaj,"],
  openers: [
    "dzięki za szybką odpowiedź ostatnim razem.",
    "wracam do tematu, o którym rozmawialiśmy.",
    "mam krótkie pytanie w sprawie projektu.",
    "przesyłam kilka myśli po naszym spotkaniu.",
    "chciałem dopytać o kolejne kroki.",
    "mam nadzieję, że tydzień mija spokojnie.",
  ],
  middles: [
    "Czy pasowałby Ci czwartek przed południem na krótką rozmowę?",
    "Przejrzałem notatki i wszystko wygląda dobrze, zostały dwa drobne punkty.",
    "Zespół potwierdził, że możemy ruszyć od poniedziałku.",
    "Czy możesz rzucić okiem na harmonogram i dać znać, czy jest realny?",
    "Zebrałem uwagi od wszystkich i przygotuję krótkie podsumowanie.",
    "Wydaje mi się, że warto przesunąć start o kilka dni.",
    "Budżet się zgadza, potrzebujemy tylko akceptacji zakresu.",
    "Daj znać, jeśli coś trzeba jeszcze doprecyzować.",
  ],
  closings: ["Pozdrawiam,", "Dzięki i do usłyszenia,", "Miłego dnia,", "Na razie,"],
  replies: [
    "Dzięki, brzmi dobrze. Czwartek mi pasuje.",
    "Super, dziękuję za informację. Wrócę do tego jutro.",
    "Jasne, przejrzę to dziś po południu.",
    "Dzięki! Zgadzam się, ruszajmy.",
    "Ok, potwierdzam. Dam znać, gdyby coś się zmieniło.",
    "Dziękuję, wszystko jasne.",
  ],
};
const EN = {
  subjects: ["Quick question", "Next week", "Notes from Wednesday", "Project update", "Timeline check", "Follow-up", "Next steps", "Weekly summary"],
  greetings: ["Hi,", "Hello,", "Hey,"],
  openers: ["thanks for the quick reply last time.", "following up on our chat.", "a short question about the project.", "a few thoughts after our call."],
  middles: [
    "Would Thursday morning work for a quick call?",
    "I went through the notes and everything looks good, just two small points left.",
    "The team confirmed we can start on Monday.",
    "Could you have a look at the timeline and let me know if it works?",
    "Let me know if anything needs clarifying.",
  ],
  closings: ["Best,", "Thanks,", "Cheers,", "Talk soon,"],
  replies: ["Thanks, sounds good. Thursday works.", "Great, thanks for the update.", "Sure, I will take a look this afternoon.", "Thanks, all clear."],
};

const phrases = (random: Random) => (random() < 0.8 ? PL : EN);

/** A new warm-up message signed with the sender's name. */
export function warmupMessage(senderName: string, random: Random = Math.random) {
  const p = phrases(random);
  const middle = [pick(p.middles, random)];
  if (random() < 0.5) middle.push(pick(p.middles.filter((m) => m !== middle[0]), random));
  const opener = pick(p.openers, random);
  return {
    subject: pick(p.subjects, random),
    text: `${pick(p.greetings, random)}\n\n${opener[0].toUpperCase()}${opener.slice(1)} ${middle.join(" ")}\n\n${pick(p.closings, random)}\n${senderName}\n`,
  };
}

/** A short answer to a warm-up message, signed with the sender's name. */
export function warmupReply(senderName: string, random: Random = Math.random) {
  const p = phrases(random);
  return `${pick(p.replies, random)}\n\n${pick(p.closings, random)}\n${senderName}\n`;
}
