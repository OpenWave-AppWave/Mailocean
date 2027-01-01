// A request to be left alone must not wait for the AI: without a key, with the budget used up or the provider down it would
// be lost. Only what cannot mean anything else is recognised here; the rest is for the AI and for people.

/** Longer ones say more than that. */
const MAX_TEXT = 300;

const fold = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ł", "l").replaceAll("’", "'");

const one = (...words: string[]) => `(?:${words.join("|")})`;
/** Any number of them, in any order. No word may be read in two ways here, or a long text would take forever. */
const some = (...words: string[]) => `(?: ${one(...words)})*`;
const at_once = one("natychmiast", "jak najszybciej", "niezwlocznie", "pilnie", "immediately", "asap", "now");

// ---- Polish
const PLEASE = `${one("bardzo prosze", "uprzejmie prosze", "prosze bardzo", "prosze", "poprosze", "prosimy", "prosilbym", "prosilabym", "chce", "chcialbym", "chcialabym", "prosba")}(?: ${at_once})?`;
const OUR_LIST = `z (?:${one("tej", "tego", "waszej", "waszego", "panstwa", "twojej", "swojej", "wszystkich", "jakiejkolwiek")} )?${one("listy", "list", "bazy", "baz", "newslettera", "mailingu", "mailingow", "subskrypcji", "wysylki", "korespondencji")}(?: ${one("mailingowej", "mailingowych", "adresowej", "odbiorcow", "kontaktow", "danych", "wysylkowej", "subskrybentow")})?`;
const ME = one(
  "mnie", "nas", "sie", `${one("moj", "nasz")} ${one("adres(?: e ?mail)?", "e ?mail", "mail")}`, `${one("mojego", "naszego")} ${one("adresu(?: e ?mail)?", "e ?maila", "maila")}`, "ten adres(?: e ?mail)?", "tego adresu(?: e ?mail)?",
  "moje dane(?: osobowe)?", "moich danych(?: osobowych)?", "naszej firmy",
);
/** "This mail" may be one sent by mistake; on a list it is an address. */
const THIS_MAIL = one("ten e ?mail", "ten mail", "tego e ?maila", "tego maila");
const TAKE_OUT = one("wypisz", "wypiszcie", "wypisac", "wypisanie", "wypisania", "usun", "usuncie", "usunac", "usuniecie", "usuniecia", "wykresl", "wykreslcie", "wykreslic", "wykreslenie", "wykreslenia", "skresl", "skreslcie", "skreslic", "skreslenie", "skreslenia");
const TALK = one("pisz", "piszcie", "pisac", "pisanie", "kontaktuj sie", "kontaktujcie sie", "kontaktowac sie", "kontaktowanie sie");
/** "Do not send me that" may be about one file; about all of them it says letters, or more, or nothing. */
const SEND = one("wysylaj", "wysylajcie", "wysylac", "wysylanie", "przysylaj", "przysylajcie", "przysylac", "przysylanie", "przesylaj", "przesylajcie", "przesylac", "przesylanie");
const WRITE = one(TALK, SEND);
const LETTERS = one("maili", "maile", "e ?maili", "e ?maile", "wiadomosci", "ofert(?: handlowych)?", "newslettera", "newsletterow", "korespondencji", "spamu", "reklam", "informacji handlowych", "materialow marketingowych");
const KIND = ["wiecej", "juz", "takich", "takiej", "tych", "tego", "zadnych", "kolejnych", "dalszych", "dalszej", "waszych", "panstwa", "nic", "od was", "od panstwa", "od ciebie", "z panstwa strony"];
const TO_ME = ["do mnie", "do nas", "mi", "nam", "ze mna", "z nami", "mnie"];
const ANY = some(...KIND, ...TO_ME, LETTERS);
const EVERYTHING = one("wiecej", "nic", LETTERS);
const WANT_NOT = one("nie chce", "nie chcemy", "nie zycze sobie", "nie zyczymy sobie", "nie wyrazam zgody na", "nie wyrazamy zgody na", "nie zgadzam sie na");
const MY_DATA = "(?:(?:moich|naszych) )?danych(?: osobowych)?";

// ---- English
const PLS = `(?:${one("please", "pls", "kindly")} )?`;
const YOUR_LIST = "(?:from |off )(?:(?:of )?(?:your|this|the|all|any) )?(?:(?:mailing|email|contact|distribution) )?(?:list|lists|database|mailings|emails)";
const MY = one("me", "us", "my email", "my address", "my email address", "my details", "my data");
const MAILS = one("e ?mails?", "mails?", "messages?", "newsletters?", "offers", "spam");
const WHICH = ["these", "your", "any", "more", "further", "such"];
const LATER = `(?: ${one("again", "anymore", "any more", "any longer", "any further")})?`;

/** Each fits a whole sentence. */
const REQUESTS = one(
  `(?:${PLEASE} )?(?:o )?(?:${ME} )?${TAKE_OUT}(?: ${at_once})? ${ME}(?: ${OUR_LIST})?`,
  `(?:${PLEASE} )?(?:o )?(?:${ME} )?${TAKE_OUT}(?: ${one(ME, THIS_MAIL)})? ${OUR_LIST}`,
  `(?:${PLEASE} )?${ME} (?:${at_once} )?${TAKE_OUT}(?: ${OUR_LIST})?`,
  `${PLEASE} (?:o )?${one("wypisac", "wypisanie")}`,
  `${one("zadam", "zadamy", "domagam sie", "wnioskuje o")} ${one("usuniecia", "usuniecie", "wypisania", "wypisanie")}(?: ${ME})?(?: ${OUR_LIST})?`,
  `wypisuje sie(?: ${OUR_LIST})?`,
  `${PLEASE}(?: o)?${some(...KIND, ...TO_ME)} nie ?${one(`${TALK}(?:${some(...KIND)} ${one(...TO_ME, EVERYTHING)}${ANY})?`, `${SEND}${ANY} ${EVERYTHING}${ANY}`)}`,
  `${PLEASE}(?: o)?${some(...KIND, ...TO_ME)} wiecej${some(...KIND, ...TO_ME)} nie ?${SEND}${ANY}`,
  `(?:${one("juz", "do mnie", "do nas")} )?nie ${one(`${TALK}${some(...KIND)} ${one(...TO_ME, EVERYTHING)}${ANY}`, `${SEND}${ANY} ${EVERYTHING}${ANY}`)}`,
  `${one("wiecej", "juz")}${some(...KIND, ...TO_ME)} nie ${WRITE}${some(...KIND, ...TO_ME, LETTERS)}`,
  `(?:${PLEASE} )?(?:o )?${one("przestan", "przestancie", "przestac", "zaprzestanie", "zaprzestac")}${some(...TO_ME)} ${one(WRITE, "wysylania", "przesylania", "pisania", "przysylania", "kontaktu", "korespondencji")}${some(...KIND, ...TO_ME, LETTERS)}`,
  `rezygnuj${one("e", "emy")} z${some(...KIND, "otrzymywania")} ${one("subskrypcji", "kontaktu", "mailingu", LETTERS)}`,
  `${WANT_NOT}${some(...KIND, ...TO_ME, "otrzymywac", "dostawac", "otrzymywania", "otrzymywanie", "przesylanie", "wysylanie")} ${one("kontaktu", LETTERS)}${some(...KIND)}`,
  `nie wyrazam zgody na przetwarzanie ${MY_DATA}`,
  `${one("cofam", "wycofuje")} zgode(?: na ${one(`przetwarzanie ${MY_DATA}`, `otrzymywanie ${LETTERS}`)})?`,
  `${one("sprzeciwiam sie", "wnosze sprzeciw wobec", "zglaszam sprzeciw wobec")} przetwarzani${one("u", "a")} ${MY_DATA}`,
  `${PLS}${one("unsubscribe", "remove", "opt")} ${MY}(?: out)?(?: ${YOUR_LIST})?`,
  `${PLS}${one("unsubscribe", "remove")} ${YOUR_LIST}`,
  `${PLS}delete ${one("me", "us", "my data", "my details")}(?: ${YOUR_LIST})?`,
  `${PLS}take ${MY} (?:off|out)(?: (?:of )?(?:(?:your|this|the) )?(?:(?:mailing|email|contact) )?${one("list", "lists", "database")})?`,
  `${PLS}${one("do not", "don't", "dont", "never")} ${one("contact", "e ?mail", "mail", "message", "write to", "write")} ${one("me", "us")}${LATER}`,
  `${PLS}${one("do not", "don't", "dont", "never")} send(?: ${one("me", "us")})?${some(...WHICH)} ${MAILS}(?: to me)?${LATER}`,
  `${PLS}stop ${one("contacting", "e ?mailing", "mailing", "messaging", "writing to", "writing", "spamming")} ${one("me", "us")}`,
  `${PLS}stop sending(?: ${one("me", "us")})?${some(...WHICH)} ${MAILS}(?: to me)?`,
  `${PLS}cease all contact`,
  `${one("i", "we")} ${one("do not", "don't", "dont", "no longer")} ${one("want", "wish")}(?: to ${one("receive", "get")})?${some(...WHICH)} ${MAILS}(?: from you)?${LATER}`,
  `${one("i want", "i wish", "i'd like", "i would like", "we want", "we would like")} to ${one("unsubscribe", "opt out", "be removed")}(?: ${YOUR_LIST})?`,
  "please unsubscribe",
);
/** Enough only as all that was written. */
const ALONE = one("stop", "please stop", "stop it", "stop spam", "stop spamming", "unsubscribe", "opt out", "wypisz", "wypisac", "wypis", "rezygnuje", "rezygnujemy", "nie pisz", "nie piszcie", "przestan pisac", "przestancie pisac", "dajcie mi spokoj", "daj mi spokoj", "leave me alone");

// The parts between commas and full stops are read one by one, so "Nie, rezygnuję" is not "Nie rezygnuję".
const GREETING = one("dzien dobry", "dobry wieczor", "witam(?: serdecznie)?", "czesc", "hej", "szanowni panstwo", "szanowny panie", "szanowna pani", "hello", "hi", "hi there", "hey", "good morning", "good afternoon");
const NOT_INTERESTED = one("nie jestem zainteresowan[ya]", "nie jestesmy zainteresowan[ie]", "nie interesuje mnie to", "nie interesuje nas to", "not interested", "i'm not interested", "i am not interested", "we are not interested");
const THANKS = one("dziekuje", "dziekujemy", "dzieki", "z gory dziekuje", "thanks", "thank you", "thx");
const COURTESY = new RegExp(`^${one(GREETING, NOT_INTERESTED, "nie", "nie dziekuje", "dziekuje za (?:wiadomosc|maila|kontakt|oferte)", "no", "no thanks", "no thank you", "please", "prosze", at_once)}$`);
const REQUEST = new RegExp(`^(?:${GREETING} )?${REQUESTS}(?: ${one("i", "oraz", "and")} ${REQUESTS})?(?: ${one("please", "prosze", at_once)})?(?: ${THANKS})?$`);
// What companies write in their automatic answers against mail like ours.
const ADS = `(?:${one("zadnych", "niezamowionych", "niechcianych")} )?${one("ofert(?: (?:handlowych|reklamowych|marketingowych|wspolpracy))?", "(?:informacji|wiadomosci|tresci) (?:handlowych|reklamowych|marketingowych)", "materialow (?:reklamowych|marketingowych)", "reklam", "mailingow", "newsletterow", "spamu")}`;
const BY_MAIL = `${some("droga mailowa", "droga elektroniczna", "ta droga", "mailem", "e ?mailem", "poczta elektroniczna", "na ten adres(?: e ?mail)?", "za pomoca srodkow komunikacji elektronicznej", "od firm zewnetrznych")}(?: ${one("w rozumieniu", "w mysl", "zgodnie z")} .*)?`;
const COLD = `(?:any )?${one("(?:(?:unsolicited|cold|commercial|marketing|sales|promotional) )+(?:e ?mails?|mails?|messages?|offers?|pitches|proposals?|solicitations?)", "offers", "solicitations?")}`;
/** More words for the same than a block by rule may rest on. */
const A_NO = one(
  `${REQUESTS}(?: ${one("i", "oraz", "and")} ${REQUESTS})?`,
  `${PLS}remove this address(?: ${YOUR_LIST})?`,
  `(?:${one("ale", "but", "niestety", "unfortunately")} )?${one(NOT_INTERESTED, "we're not interested", "i'm not interested")}(?: ${one("(?:panstwa |ta |wasza |tym )?(?:oferta|wspolpraca|tematem|propozycja)", "at this time", "at the moment", "in your offer", "in this offer")})?`,
  "nie dziekuje", "nie dziekujemy", "no thanks", "no thank you",
  `nie ${one("przyjmujemy", "przyjmuje", "akceptujemy", "akceptuje", "rozpatrujemy", "czytamy")} ${ADS}${BY_MAIL}`,
  `(?:${PLEASE} )?(?:o )?nie ?${one(SEND, "kierowac", "kierowanie")}${some("nam", "mi", "do nas", "do mnie")} ${ADS}${BY_MAIL}`,
  `nie ${one("wyrazam", "wyrazamy")} zgody na ${one("otrzymywanie", "przesylanie", "wysylanie", "przysylanie", "dostarczanie", "kierowanie")}${some("nam", "mi", "do nas", "do mnie")} ${ADS}${BY_MAIL}`,
  `${one("we", "i")} ${one("do not", "don't", "dont")} ${one("accept", "respond to", "reply to", "consider", "read", "welcome", "want", "consent to receiving", "consent to receive", "wish to receive")} ${COLD}`,
  `no ${COLD}`,
  `${PLS}${one("do not", "don't", "dont")} send(?: us)? ${COLD}`,
  `${COLD} ${one("is", "are", "will")} ${one("not accepted", "not welcome", "not be read", "not be answered", "deleted", "be deleted")}`,
);
const REFUSAL = new RegExp(`^(?:${GREETING} )?${A_NO}(?: ${one("please", "prosze", at_once)})?(?: ${THANKS})?$`);
/** It tells the reader how to leave, or holds only for a time or on a condition. */
const NOT_NOW = /^(?:if (?!possible)|(?:jesli|jezeli) (?!to mozliwe|mozna|mozliwe)|aby |zeby |to (?:stop|unsubscribe|opt) |w (?:razie|przypadku|dniach|czasie|okresie|trakcie|tym (?:czasie|tygodniu|miesiacu)) |in case (?!you missed)|while |when |before |during |from \d|od \d|this (?:week|month) |out of (?:the )?office |podczas |gdy |gdyby |kiedy |do (?:konca|czasu|momentu|poniedzialku|wtorku|srody|czwartku|piatku) )|(?:^| )(?:until|till|do \d|wracam|wroce|back on|wystarczy|just reply|is enough|wypisz(?:cie)? sie|unsubscribe from (?:this|the) list)(?: |$|\d)/;
const LONE = new RegExp(`^(?:${GREETING} )?${ALONE}(?: please)?(?: ${THANKS})?$`);

const CAPITALISED = "\\p{Lu}[\\p{L}.'-]*";
const NAMES = new RegExp(`^${CAPITALISED}(?: ${CAPITALISED}){0,2}$`, "u");
/** "Hi John", "Dzień dobry Panie Janie": a greeting with a name. */
const GREETS = new RegExp(`^(?:${GREETING}(?: ${one("panie", "pani")})?|dear|${one("panie", "pani")}) `);
const SIGN_OFF = new RegExp(`^${one(THANKS, "pozdrawiam", "pozdrawiamy", "pozdrowienia", "z powazaniem", "regards", "best regards", "kind regards", "best")}(?= |$)`);
/** Whether `part` is what the pattern takes, and after it at most a name. */
function thenName(part: string, pattern: RegExp) {
  const start = pattern.exec(fold(part))?.[0].length;
  const rest = start === undefined ? "?" : part.slice(start).trim();
  return !rest || NAMES.test(rest);
}
/** Two or more capitalised words on a line of their own: who wrote it. */
const NAME = new RegExp(`^${CAPITALISED}(?: ${CAPITALISED}){1,3}$`, "u");
const SENT_FROM = /^(?:wyslan[eoy] |sent from |get outlook|pobierz |--)/;
/** Below the signature: something is still asked for, or it is only until they are back. */
const STILL_ASKS = new RegExp(
  `(?<![a-z])${one("ps", "p\\.s\\.", "prosze", "czekam", "wole", "jednak", `${one("pisz", "pisac", "napisz", "dzwon", "zadzwon", "oddzwon", "umow", "spotka", "zobacz", "zainteresowan", "telefoniczn", "przejel", "zapraszam")}\\w*`, "call", "write", "meet", "meeting", "talk", "interested", "actually", "but", "phone is", "right person", "urlop\\w*", "nieobecn\\w*", "wracam", "wroce", "vacation", "holiday", "on leave", "out of (?:the )?office", "until", "back", "away", "leave", "ooo", "return\\w*", "bede", "powrot\\w*", "zwolnieni\\w*", "przebywam", "poza biurem")}(?![a-z])`,
);

const wordsOf = (part: string) => fold(part).replace(/[^a-z0-9' ]+/g, " ").replace(/ +/g, " ").trim();

/**
 * Whether somebody asks, and nothing else, not to be written to. `text`: only what they wrote, without quotes and with
 * addresses and numbers taken out (`textForAi`). Everything up to the signature must be that request or a courtesy: "do
 * not write, call me" is no farewell, and what is asked with a question mark or names another address is not clear.
 */
export function asksToStop(text: string): boolean {
  // Composed, so that a letter and its folded form have one length.
  const lines = text.normalize("NFC").split("\n").map((line) => line.trim()).filter(Boolean);
  let requests = 0;
  let lone = 0;
  let length = 0;
  let signature = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const said = requests + lone > 0;
    if (said && (NAME.test(line) || SENT_FROM.test(fold(line)))) {
      signature = i;
      break;
    }
    length += line.length;
    if (length > MAX_TEXT || /[?"„”]|\[(?:email|phone|link)\]/.test(line)) return false;
    let signed = false;
    for (const part of line.split(/[.,!;:]+/).map((p) => p.trim()).filter(Boolean)) {
      const words = wordsOf(part);
      if (REQUEST.test(words)) requests++;
      else if (LONE.test(words)) lone++;
      else if (thenName(part, SIGN_OFF)) signed = requests + lone > 0;
      // The name after "Pozdrawiam," on the same line.
      else if (signed && NAME.test(`${part} ${part}`)) continue;
      else if (words && !COURTESY.test(words) && !thenName(part, GREETS)) return false;
    }
    if (signed) {
      signature = i + 1;
      break;
    }
  }
  if (!(requests > 0 || lone === 1)) return false;
  return !STILL_ASKS.test(fold(lines.slice(signature).join("\n")).slice(0, 4000));
}

/**
 * Whether one sentence of an automatic answer is a request not to be written to or a plain no. Help desks mark what a
 * person wrote there as automatic and put their own text around it, and nobody reads those, neither the AI nor a member.
 * So this only makes it an answer like any other. Somebody on holiday who asks the same is stopped too; "until the 7th",
 * "if" and a footer that says how to unsubscribe are no such request. `text` as for `asksToStop`.
 */
export const refusesInside = (text: string): boolean =>
  text
    .normalize("NFC")
    // A line broken by the mail program.
    .replace(/(?<=[^\n]{50})\n(?=\p{Ll})/gu, " ")
    // The dots of a date end no sentence.
    .replace(/\b\d{1,2}\.\d{1,2}\b(?:\.(?:\d{2,4})?)?/g, "1")
    .split(/[\n.!;]+|(?<=\?)/)
    .filter((sentence) => !sentence.includes("[link]") && !NOT_NOW.test(wordsOf(sentence)))
    .flatMap((sentence) => sentence.split(":"))
    // The same without the commas, for "Nie, dziękuję".
    .flatMap((sentence) => (sentence.length > MAX_TEXT || /[?"„”]|\[(?:email|phone|link)\]/.test(sentence) ? [] : [sentence, ...sentence.split(",")]))
    .some((part) => REFUSAL.test(wordsOf(part)));
