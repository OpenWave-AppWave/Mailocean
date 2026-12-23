// A request to be left alone must not wait for the AI: without a key, with the budget used up or the provider down it would
// be lost. Only what cannot mean anything else is recognised here; the rest is for the AI and for people.

/** Longer ones say more than that. */
const MAX_TEXT = 300;

const fold = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ł", "l").replaceAll("’", "'");

const one = (...words: string[]) => `(?:${words.join("|")})`;
const PLEASE = one("bardzo prosze", "uprzejmie prosze", "prosze bardzo", "prosze", "poprosze", "prosimy", "prosilbym", "prosilabym", "chce", "chcialbym", "chcialabym");
const OUR_LIST = `z (?:(?:tej|waszej|panstwa|twojej|swojej|wszystkich|jakiejkolwiek) )?${one("listy", "list", "bazy", "baz", "newslettera", "mailingu", "mailingow", "subskrypcji", "wysylki", "korespondencji")}(?: ${one("mailingowej", "mailingowych", "adresowej", "odbiorcow", "kontaktow", "danych", "wysylkowej", "subskrybentow")})?`;
const ME = one("mnie", "nas", "sie", "moj adres", "mojego adresu", "ten adres", "tego adresu", "moj adres email", "moj email", "mojego emaila", "moj mail", "mojego maila", "moje dane", "moich danych");
const TAKE_OUT = one("wypisz", "wypiszcie", "wypisac", "wypisanie", "usun", "usuncie", "usunac", "usuniecie", "wykresl", "wykreslcie", "wykreslic", "wykreslenie", "skresl", "skreslcie", "skreslic", "skreslenie");
const WRITE = one("pisz", "piszcie", "pisac", "wysylaj", "wysylajcie", "wysylac", "kontaktuj sie", "kontaktujcie sie", "kontaktowac sie", "przysylaj", "przysylajcie", "przysylac");
const MORE = one("wiecej", "juz", "do mnie", "do nas", "mi", "nam", "ze mna", "z nami");
const YOUR_LIST = "(?:from |off )?(?:(?:of )?(?:your|this|the|all|any) )?(?:(?:mailing|email|contact|distribution) )?(?:list|lists|database|mailings|emails)";
const MY = one("me", "us", "my email", "my address", "my email address", "this email", "this address", "this email address");

/** Each fits a whole sentence. */
const REQUESTS = [
  `(?:${PLEASE} )?(?:o )?(?:${ME} )?${TAKE_OUT} ${ME}(?: ${OUR_LIST})?`,
  `(?:${PLEASE} )?(?:o )?(?:${ME} )?${TAKE_OUT} ${OUR_LIST}`,
  `(?:${PLEASE} )?${ME} ${TAKE_OUT}(?: ${OUR_LIST})?`,
  `${PLEASE} (?:o )?${TAKE_OUT}`,
  `wypisuje sie(?: ${OUR_LIST})?`,
  `(?:${PLEASE} )?(?:o )?(?:${MORE} )*nie ${WRITE}(?: ${MORE})+(?: ${one("maili", "wiadomosci", "ofert")})?`,
  `(?:${PLEASE} )?(?:${MORE} )+nie ${WRITE}(?: ${MORE})*`,
  `(?:${PLEASE} )?o niepisanie(?: ${MORE})*`,
  `rezygnuje z (?:(?:dalszych|dalszej|otrzymywania|waszych|panstwa|tego|tych) )*${one("subskrypcji", "newslettera", "maili", "wiadomosci", "korespondencji", "kontaktu", "mailingu")}`,
  `nie zycze sobie (?:(?:dalszych|dalszej|dalszego|takich|takiej|wiecej|kolejnych|otrzymywania) )*${one("maili", "wiadomosci", "kontaktu", "korespondencji", "ofert")}`,
  `(?:${one("please", "pls", "kindly")} )?${one("unsubscribe", "remove", "delete", "opt out", "opt")} ${MY}(?: out)?(?: ${YOUR_LIST})?`,
  `(?:${one("please", "pls", "kindly")} )?take ${MY} (?:off|out)(?: ${YOUR_LIST})?`,
  `(?:${one("please", "pls", "kindly")} )?${one("do not", "don't", "dont", "never")} ${one("contact", "email", "e mail", "mail", "message", "write to", "write")} ${one("me", "us")}(?: ${one("again", "anymore", "any more", "any longer")})?`,
  `(?:${one("please", "pls", "kindly")} )?stop ${one("contacting", "emailing", "mailing", "messaging", "writing to", "writing", "spamming")} ${one("me", "us")}`,
  `(?:${one("please", "pls", "kindly")} )?stop sending(?: ${one("me", "us")})?(?: ${one("these", "your", "any", "more")})* ${one("emails", "e mails", "mails", "messages")}`,
  `${one("i want", "i wish", "i'd like", "i would like", "we want", "we would like")} to ${one("unsubscribe", "opt out", "be removed")}(?: ${YOUR_LIST})?`,
  `please unsubscribe`,
];
/** Enough only as all that was written. */
const ALONE = one("stop", "unsubscribe", "opt out", "remove", "wypisz", "wypisac", "wypis", "usun", "usunac", "rezygnuje", "nie pisz", "nie piszcie", "do not contact");

const HELLO = one("dzien dobry", "dobry wieczor", "witam", "witam serdecznie", "czesc", "hej", "szanowni panstwo", "szanowny panie", "szanowna pani", "hello", "hi", "hey", "hi there", "good morning", "nie", "nie dziekuje", "dziekuje", "no", "no thanks", "no thank you", "nie jestem zainteresowany", "nie jestem zainteresowana", "nie jestesmy zainteresowani", "not interested", "i'm not interested", "i am not interested");
const URGENT = one("natychmiast", "jak najszybciej", "niezwlocznie", "please", "immediately", "asap", "now");
const BYE = `${one("dziekuje", "dziekujemy", "dzieki", "z gory dziekuje", "pozdrawiam", "pozdrawiamy", "pozdrowienia", "z powazaniem", "thanks", "thank you", "thx", "regards", "best regards", "kind regards", "best")}(?: [\\w.'-]+){0,5}`;
const whole = (body: string) => new RegExp(`^(?:${HELLO} )*(?:${body})(?: ${URGENT})?(?: ${BYE})?$`);
const REQUEST = whole(REQUESTS.join("|"));
const LONE = whole(ALONE);
const COURTESY = new RegExp(`^(?:${HELLO}|${BYE})$`);
/** A condition or a "but" changes what the sentence next to it asks for. */
const DOUBT = /(?<![a-z])(?:jesli|jezeli|jak nie|gdyby|chyba ze|dopoki|dopiero|ale|jednak|if|unless|until|but|however)(?![a-z])/;
const SENT_FROM = /^(?:wyslan[eoy]|sent from|get outlook|pobierz)/;
const NAME = /^\p{Lu}[\p{L}.'-]*(?: \p{Lu}[\p{L}.'-]*){0,3}$/u;

/** Whether somebody asks, and nothing else, not to be written to. `text`: only what they wrote, without quotes (`textForAi`). */
export function asksToStop(text: string): boolean {
  if (!text || text.length > MAX_TEXT) return false;
  if (DOUBT.test(fold(text))) return false;
  const lines = text.split("\n").map((line) => line.trim());
  const sentences = lines.flatMap((line, i) =>
    // A name under the message is its signature.
    (i > 0 && NAME.test(line)) || SENT_FROM.test(fold(line)) ? [] : line.split(/[.!?;:]+/).map((s) => fold(s).replace(/[^a-z0-9' ]+/g, " ").replace(/ +/g, " ").trim()).filter(Boolean),
  );
  if (sentences.some((s) => REQUEST.test(s))) return true;
  const said = sentences.filter((s) => !COURTESY.test(s));
  return said.length === 1 && LONE.test(said[0]);
}
