# MailOcean

[English](README.md) | **Polski**

[![CI](https://github.com/OpenWave-AppWave/Mailocean/actions/workflows/ci.yml/badge.svg)](https://github.com/OpenWave-AppWave/Mailocean/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/github/license/OpenWave-AppWave/Mailocean)](LICENSE)

Otwartoźródłowe narzędzie do cold mailingu dla małych zespołów sprzedaży, uruchamiane na własnym serwerze. Podłączasz własne skrzynki, szukasz leadów, wysyłasz osobiste sekwencje wielu wiadomości, a wszystkie odpowiedzi obsługujesz we wspólnej skrzynce posortowanej przez AI.

Należy do pakietu aplikacji Ocean i korzysta ze wspólnego design systemu Ocean (Sea Glass).

Jeden obraz Dockera uruchamia aplikację webową i worker w tle, na bazie PostgreSQL. Interfejs jest po polsku i po angielsku, w jasnym i ciemnym motywie.

## Czym jest MailOcean

MailOcean to narzędzie w stylu Instantly albo Lemlist dla zespołu, który prowadzi sprzedaż B2B z własnych domen. Z każdej skrzynki wysyła dziennie kilka wiadomości w zwykłym tekście, które wyglądają jak napisane przez człowieka. Rozkłada wysyłkę na wiele skrzynek i zatrzymuje sekwencję, gdy kontakt odpowie. Wynikiem są odpowiedzi: trafiają do wspólnej skrzynki, AI je sortuje, a leady przechodzą do prostego CRM.

Wysyła też newslettery i maile transakcyjne Twoich marek, przez serwery SMTP oddzielone od skrzynek do cold maili. Odbiorcy też się nie mieszają: zgoda na newsletter nie jest zgodą na cold maile.

## Funkcje

- **Skrzynki i domeny**
  - Skrzynki SMTP/IMAP z automatycznym wykrywaniem serwerów i importem wielu naraz, a także Microsoft 365 przez OAuth.
  - Rozgrzewka między własnymi skrzynkami.
  - Dzienne limity zwiększane stopniowo.
  - Kontrola stanu skrzynek.
  - Sprawdzanie DNS (SPF, DKIM, DMARC), odczyt raportów DMARC i sprawdzanie list blokad (Spamhaus DQS).
- **Wyszukiwarka leadów**
  - Wyszukiwanie osób w Apollo: samo wyszukiwanie jest darmowe, odsłonięcie kontaktu kosztuje kredyty.
  - Wyszukiwanie firm w Mapach Google przez Apify, z obszarami zaznaczonymi na mapie.
- **Kontakty**
  - Import i eksport CSV, listy, pola własne i filtry zapisywane w adresie strony.
  - Weryfikacja adresów: sprawdzanie DNS oraz MillionVerifier.
  - Wspólna lista blokad.
- **Kampanie**
  - Kreator krok po kroku: Odbiorcy → Sekwencja → Harmonogram → Przegląd i start.
  - Sekwencje wielu kroków z wariantami A/B, zmiennymi, warunkami i spintaxem.
  - Podgląd na żywo dla prawdziwego kontaktu i szablony sekwencji do ponownego użycia.
  - Okna wysyłki liczone w strefie czasowej odbiorcy.
  - Duplikowanie kampanii.
- **Pisanie z AI** (OpenAI)
  - Szkice sekwencji pisane na podstawie opisu produktu i przycisk „Popraw ten krok”.
  - Osobista pierwsza linijka dla każdego kontaktu, napisana z publicznych źródeł: strony WWW, LinkedIna, Map Google.
  - Obrazki i memy w follow-upach, dobierane po opisie.
  - Wiadomość z wartością i plikiem, proponowana po odpowiedzi „nie”.
- **Odpowiedzi**
  - Wspólna skrzynka pobierana przez IMAP.
  - Odpowiedzi, które trafiły do spamu, też zatrzymują sekwencję i czekają oznaczone, aż ktoś je potwierdzi.
  - AI sortuje odpowiedzi na kategorie: zainteresowany, spotkanie, pytanie, nie teraz, niezainteresowany, wypis, zła osoba, inne.
  - Data powrotu z autorespondera przesuwa kolejny krok.
  - Skróty klawiszowe i odpisywanie z aplikacji.
- **Ochrona dostarczalności**
  - Wysyłka zatrzymuje się sama, gdy rośnie odsetek bounce'ów.
  - Adres odbiorcy jest weryfikowany przed wysłaniem pierwszego kroku.
  - Każda wiadomość ma link do wypisu, a wypis działa we wszystkich kampaniach. Zwykłe „proszę mnie wypisać” w odpowiedzi też się liczy, bez AI.
- **Email marketing**
  - Marki z logo, kolorami, stopką i nadawcami SMTP, oddzielone od skrzynek do cold maili.
  - Dziewięć gotowych szablonów w wyglądzie marki, edytor jak dokument, podgląd na komputer i telefon oraz test na własny adres.
  - AI wypełnia szablon treścią o Twoim temacie i produkcie. Układ, obrazy i linki zostają, a nic się nie zapisuje, zanim tego nie obejrzysz.
  - Subskrybenci z dowodem zgody: formularz zapisu potwierdzany mailem, plik albo Twoja strona przez API.
  - Newslettery do jednej lub kilku list, od razu albo o wybranej godzinie, z pauzą, zatrzymaniem i wynikami: kliknięcia w każdy link, wypisy, odbicia i zgłoszenia spamu. Otwarć nie liczymy.
  - Segmenty (lista, data zapisu, kliknięcia, pole kontaktu) i test dwóch tematów: lepszy trafia do reszty osób.
  - Serie: do dziesięciu wiadomości w odstępach, po zapisie albo po zdarzeniu z Twojej strony.
  - Maile transakcyjne Twoich stron przez API: szablony z wartościami, wysyłka w kilka sekund, dziennik.
- **CRM**: tablica etapów leadów, zadania i notatki.
- **Statystyki**: pulpit z wysyłkami, odpowiedziami, pozytywnymi odpowiedziami, bounce'ami i lejkiem. Wyniki są też widoczne dla każdej kampanii, kroku i wariantu, z eksportem CSV.
- **API**: inne narzędzia czytają kontakty, leady, kampanie, wyniki i odpowiedzi za pomocą klucza, mogą też dodawać kontakty i pracować na leadach. Klucze mają uprawnienia i datę ważności; bez osobnej zgody klucz nie dostaje danych osobowych.
- **Asystenci AI (MCP)**: Claude i inni czytają to samo, a dane osobowe zastępują tokeny. Zmiany może tylko proponować: każdą zatwierdza członek zespołu w **Do potwierdzenia**.
- **Zespół**
  - Brak publicznej rejestracji: członkowie dołączają przez zaproszenia.
  - Reset hasła mailem.
  - Historia zmian kont, której nie da się edytować.

## Jak to działa

```mermaid
flowchart LR
  B[Przeglądarka] --> W[web: Next.js]
  W --> DB[(PostgreSQL)]
  K[worker: harmonogramy pg-boss] --> DB
  K --> M[Twoje skrzynki: SMTP / IMAP / Microsoft 365]
  W --> API[OpenAI, Apify, Apollo, MillionVerifier]
  K --> API
```

Kontener **web** obsługuje aplikację i przed startem stosuje migracje bazy. **Worker** uruchamia harmonogramy:
- co minutę wysyła zaplanowane kroki i przygotowuje osobiste linijki;
- co kilka minut pobiera odpowiedzi, prowadzi rozgrzewkę i zbiera wyniki z Map;
- kilka razy dziennie sprawdza stan skrzynek;
- codziennie sprawdza DNS i usuwa zebrane dane źródłowe starsze niż 30 dni.

Maile kampanii wysyła wyłącznie worker.

## Wymagania

- **Szybki start:** Docker z Compose v2.
- **Praca na hoście:** Node.js 26 i pnpm 12. Node 26 nie zawiera już corepacka, więc najpierw: `npm install -g corepack && corepack enable`.
- **Wysyłka prawdziwych maili:**
  - własne skrzynki z dostępem SMTP i IMAP albo Microsoft 365;
  - na domenach ze skonfigurowanymi SPF, DKIM i DMARC;
  - najlepiej osobne domeny do outreachu, żeby nie ryzykować reputacji głównej domeny.

## Szybki start z Dockerem

```sh
git clone https://github.com/OpenWave-AppWave/Mailocean.git
cd Mailocean
cp .env.example .env
```

Wygeneruj wymagane wartości i wklej je do `.env`:

```sh
echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
echo "BETTER_AUTH_SECRET=$(openssl rand -base64 32)"
echo "ENCRYPTION_KEYS=k1:$(openssl rand -base64 32)"
```

W `DATABASE_URL` zamień `<POSTGRES_PASSWORD>` na to samo hasło. Zostaw `BETTER_AUTH_URL=http://localhost:3000` i odkomentuj `COMPOSE_FILE=compose.yaml:compose.dev.yaml`: na Twoim komputerze ten plik dodaje bazę i lokalne usługi testowe. Potem uruchom stack i utwórz pierwsze konto. Hasło podajesz dwa razy w terminalu, nigdy jako argument polecenia.

```sh
docker compose up --build -d --wait
docker compose exec web node cli.mjs create-member --email ty@example.org --name "Imię Nazwisko"
```

Otwórz http://localhost:3000. Stan aplikacji jest pod `/api/health`. Lokalnie `compose.dev.yaml` dodaje:
- PostgreSQL na `127.0.0.1:5433`;
- GreenMail, testowy serwer pocztowy dla testów end-to-end;
- mapowanie portów tylko na loopbacku.

## Pierwsze kroki w aplikacji

1. **Integracje**, pogrupowane według zastosowania:
   - **AI:** klucz OpenAI, którego potrzebują funkcje AI;
   - opcjonalnie **Szukanie leadów** (Apollo, Apify) i **Dostarczalność** (MillionVerifier, Spamhaus DQS);
   - **Poczta systemowa:** serwer SMTP do zaproszeń i resetu hasła. Idą przez niego wszystkie linki do zmiany hasła,
     dlatego przy zapisie podajesz swoje hasło do MailOcean, a zespół dostaje wiadomość o każdej zmianie przez poprzedni
     serwer. Gdy osoba, która go zapisała lub potwierdziła, straci dostęp albo zmieni hasło, poczta systemowa stoi, dopóki
     ktoś aktywny nie potwierdzi serwera w Integracjach. Jeśli nikt nie może się zalogować, utwórz osobę poleceniem
     `create-member`, zaloguj się na nią i potwierdź lub zmień serwer.

   Każdy klucz jest sprawdzany u dostawcy przed zapisem i przechowywany w postaci zaszyfrowanej.
2. **Skrzynki Microsoft 365 (opcjonalnie):**
   - zarejestruj aplikację w Microsoft Entra ID z adresem przekierowania `<BETTER_AUTH_URL>/api/microsoft/callback`;
   - zapisz jej ID i sekret w Integracje → Microsoft 365;
   - dodawaj skrzynki przyciskiem „Połącz z Microsoft”.
3. **Skrzynki:** dodaj je pojedynczo albo zaimportuj wiele naraz, a potem włącz rozgrzewkę.
4. **Domeny:** sprawdź rekordy DNS, które podpowiada MailOcean.
5. **Kontakty:** zaimportuj plik CSV albo skorzystaj z wyszukiwarki leadów.
6. **Kampanie:** wybierz odbiorców i skrzynki wysyłające, napisz albo wygeneruj sekwencję, ustaw harmonogram i wystartuj.

## Praca na hoście

```sh
pnpm install
docker compose up -d db     # tylko Postgres
pnpm db:migrate             # migracje
pnpm dev                    # aplikacja na http://localhost:3000
pnpm dev:worker             # worker, w drugim terminalu
pnpm cli create-member --email ty@example.org --name "Imię Nazwisko"
```

Zasady pracy nad projektem dla ludzi i agentów AI są w [AGENTS.md](AGENTS.md), a design system opisuje [DESIGN.md](DESIGN.md).

## Testy

```sh
pnpm lint && pnpm typecheck
pnpm test                   # testy jednostkowe (Vitest)
pnpm test:db                # testy warstwy danych, potrzebują bazy z compose
pnpm exec playwright install chromium
pnpm test:smoke             # smoke na działającej aplikacji (BASE_URL, domyślnie http://localhost:3000)
pnpm test:e2e               # pełne testy end-to-end, potrzebują lokalnego stacku Dockera
```

Przed testami end-to-end zatrzymaj worker (`docker compose stop worker`). Jeśli są ustawione prawdziwe klucze API, worker mógłby uruchomić płatne wyszukiwania na danych testowych.

## Wdrożenie

Sam `compose.yaml` to stack produkcyjny: web i worker z jednego obrazu, a PostgreSQL poza nim, np. jako baza zarządzana. Na serwerze nigdy nie ustawiaj `COMPOSE_FILE`. Obie usługi mają healthcheck:
- web wywołuje `/api/health`;
- heartbeat workera musi być młodszy niż 90 sekund (odświeża go każde zadanie i ping bazy co 30 sekund).

Przed usługą web postaw reverse proxy z TLS. Wdrożenie referencyjne działa na Coolify z build packiem Docker Compose i bazą PostgreSQL zarządzaną przez Coolify.

1. Ustaw `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` (publiczny adres HTTPS) i `ENCRYPTION_KEYS`. Traktuj je jako sekrety czasu uruchomienia, nie argumenty buildu.
2. Wdróż. Migracje uruchamiają się same przy starcie kontenera web.
3. Utwórz pierwsze konto z terminala kontenera web: `node cli.mjs create-member …`.
4. Rób kopie zapasowe bazy i przechowuj bezpiecznie `ENCRYPTION_KEYS`. Bez nich zapisanych haseł skrzynek, kluczy DKIM ani kluczy API nie da się odszyfrować.

## Zmienne środowiskowe

| Nazwa | Znaczenie |
|---|---|
| `DATABASE_URL` | Adres połączenia z PostgreSQL dla web i workera |
| `POSTGRES_PASSWORD` | Tylko lokalny compose: hasło dołączonej bazy (hex, wpisane też w `DATABASE_URL`) |
| `BETTER_AUTH_SECRET` | Sekret podpisujący sesje, co najmniej 32 losowe znaki |
| `BETTER_AUTH_URL` | Publiczny adres aplikacji; wynikają z niego linki zaproszeń i wypisu, przekierowanie Microsoft i bezpieczne ciasteczka |
| `ENCRYPTION_KEYS` | Klucze do zapisanych sekretów i podpisów linków wypisu: `id:base64(32 bajty)`, rozdzielone przecinkami. Pierwszy klucz szyfruje. Przy rotacji dopisz nowy klucz na początku i zostaw stare |
| `OPENAI_API_KEY`, `OPENAI_MODEL`, `APIFY_TOKEN`, `APOLLO_API_KEY`, `SPAMHAUS_DQS_KEY` | Opcjonalne, czytane raz: pierwszy start workera przenosi je do panelu. Potem klucze i model AI zmienia się tylko w Integracjach, a te zmienne są ignorowane |
| `INSECURE_MAIL_TEST_HOSTS` | Tylko testy lokalne: pozwala wskazanemu hostowi (GreenMail) pominąć kontrolę adresu, portu i certyfikatu. Nigdy nie ustawiaj na produkcji |

Dane aplikacji Microsoft i klucz MillionVerifier wpisuje się tylko w panelu.

## Klucze API

Klucz tworzysz w **Integracje → API i MCP**; widać go tylko raz. Każde zapytanie go zawiera:

```sh
curl -H "Authorization: Bearer ocn_mailocean_…" "https://mail.example.com/api/v1/leads?stage=meeting"
```

- `GET /api/v1/openapi.json` opisuje wszystkie ścieżki (bez klucza).
- Kwoty to liczby całkowite w najmniejszej jednostce waluty (`valueMinor`), daty są w ISO i w UTC, a listy kontynuuje `nextCursor`.
- Żeby śledzić zmiany, pytaj `GET /contacts` albo `GET /leads` z `updatedSince` ustawionym na minutę przed początkiem poprzedniej rundy i pomijaj `id` z `updatedAt`, które już masz.
- `POST` wymaga nagłówka `Idempotency-Key`: to samo zapytanie wysłane drugi raz zadziała raz. `PATCH /leads/{id}` wymaga odczytanej wcześniej `version`; `409` oznacza, że lead zmienił się w międzyczasie.
- `POST /contacts` dodaje kontakt albo uzupełnia puste pola tego z podanym adresem. Kontakt nie trafia na żadną listę ani do kampanii: o wysyłce decyduje członek zespołu.
- Klucz może wysłać 120 zapytań na minutę. Dezaktywacja członka, reset jego hasła e-mailem i nadanie hasła tymczasowego odwołują jego klucze.
- API nie wysyła cold maili, nie zapisuje na listy, nie uruchamia ani nie zmienia kampanii, nie zdejmuje blokad, nie usuwa danych i nie uruchamia płatnych wyszukiwań.

### Maile transakcyjne z Twojej strony

Potwierdzenia zamówień, powiadomienia i podobne maile wychodzą jako szablony marki:

1. W **Marketing → Marki** dodaj markę z nadawcą maili transakcyjnych i wpisz domeny, do których mogą prowadzić jej linki.
2. W **Marketing → Szablony** otwórz szablon transakcyjny. Na górze jest jego klucz i wartości, które przyjmuje. Link prowadzący poza domeny marki wymaga Twojego hasła.
3. W **Integracje → API i MCP** utwórz klucz **do wysyłki maili transakcyjnych**. Należy do jednej marki i nie otwiera niczego innego.

```sh
curl https://mail.example.com/api/v1/mail \
  -H "Authorization: Bearer $MAIL_KEY" -H "Idempotency-Key: order-A-17" -H "Content-Type: application/json" \
  -d '{ "template": "order-confirmation", "to": { "email": "anna@example.com", "name": "Anna" },
        "values": { "orderNumber": "A-17", "orderUrl": "https://sklep.example.com/o/17", "items": "Kurtka zimowa", "total": "249 zł" } }'
```

- Wysyłaj z serwera, nigdy z przeglądarki: tam każdy odczyta klucz.
- Jedna osoba na zapytanie i same wartości: bez HTML, tematu i nadawcy. Linki podawaj w wartościach typu link; muszą prowadzić do domen marki.
- W odpowiedzi jest `id`. `GET /api/v1/mail/{id}` z tym samym kluczem mówi `queued`, `sending`, `sent` albo `failed` i dlaczego.
- Dzięki `Idempotency-Key`, np. z numerem zamówienia, zapytanie można bezpiecznie powtórzyć: mail wyjdzie raz.
- Limity: 120 wiadomości na minutę i 5000 dziennie na klucz, 20 na godzinę do jednej osoby oraz dzienny limit nadawcy marki. Pytanie o stan: 60 razy na minutę.
- Gdy serwer marki nie odpowiada, MailOcean próbuje przez dobę. Treść jest zapisana zaszyfrowana i znika po wysłaniu.
- `POST /api/v1/subscribers` zapisuje osobę na listę marki: `{ "list": "<id ze strony listy>", "email": "anna@example.com", "firstName": "Anna", "consent": { "at": "2026-12-23T10:00:00.000Z", "text": "Chcę dostawać newsletter", "source": "zamówienie" } }`. Z `consent` od razu (`active`); bez niej albo dla kogoś, kto się kiedyś wypisał, dopiero po kliknięciu przycisku w mailu (`pending`).
- `POST /api/v1/events` zgłasza, co ktoś zrobił na Twojej stronie: `{ "name": "order-placed", "email": "anna@example.com" }`. Seria, która czeka na to zdarzenie, zaczyna się raz na osobę, jeśli dostaje ona newslettery marki. Odpowiedź to zawsze `accepted`, więc klucz nie zdradza, kto jest subskrybentem.
- `bounce: "hard"` w stanie wiadomości znaczy, że takiego adresu nie ma: kolejne zapytanie marki na niego dostanie `address_refused`, przez 30 dni albo dopóki ktoś z zespołu nie pozwoli na to w **Marketing → Dziennik wysyłki**. Późniejsze odbicia i zgłoszenia spamu widać tylko wtedy, gdy nadawca ma skrzynkę na zwroty (na stronie marki).
- Nadawca sam się wstrzymuje, gdy za dużo wiadomości się odbija albo trafia do spamu (newslettery: ponad 5% z dowolnych 100–500 kolejnych; transakcyjne: ponad 10% z dowolnych 100–200; o zgłoszeniach spamu dowiaduje się tylko osoba, która ustawiła nadawcę). Zapytania dostają wtedy `sender_not_ready`, dopóki ktoś go nie wznowi.
- Taki mail dostają też osoby wypisane z newsletterów i cold maili, więc wysyłaj tak tylko to, co ktoś sam wywołał albo musi wiedzieć.
- Adres strony albo samo `nazwa.pl` w wartości typu tekst nie stanie się linkiem: pierwsze jest odrzucane, w drugim po kropkach pojawia się spacja.
- Odwołany klucz przestaje działać od razu, razem z wiadomościami, które ma jeszcze w kolejce. Jeśli wyciekł, wybierz też zakończenie newsletterów osób, które zapisał. Przepada też z kontem osoby, która go utworzyła: zanim dezaktywujesz konto, wymień jej klucze. `Idempotency-Key` liczy się w ramach klucza, więc zapytanie powtórzone innym kluczem wyśle mail drugi raz.

## Wysyłka newslettera

1. W **Newsletterach** utwórz szkic z szablonu marki, wybierz listy i napisz treść.
2. Część **Wysyłka** pokazuje, czego jeszcze brakuje. Domena nadawcy musi mieć poprawne SPF, DKIM i DMARC, a marka nazwę i adres firmy w stopce.
3. Sprawdź liczbę osób i potwierdź własnym hasłem. Jeśli liczba zmieni się przed potwierdzeniem, aplikacja zapyta jeszcze raz.

- Każdy dostaje newsletter najwyżej raz, także gdy jest na kilku listach i po restarcie. Wiadomość przekazana serwerowi bez odpowiedzi liczy się jako wysłana.
- Kto wypisze się, zostanie zablokowany albo usunięty po starcie, nic już nie dostanie: sprawdzamy to tuż przed każdą wiadomością.
- Adresy z pliku, od członka zespołu lub ze strony, do których marka jeszcze nie pisała, dostają go porcjami po 300 co pół godziny, każdą dopiero po odczytaniu zwrotów z poprzedniej. Dlatego nadawca musi mieć skrzynkę zwrotów. Dzięki temu lista pełna martwych adresów szybko zatrzyma nadawcę. Osoby, które potwierdziły zapis, nie czekają.
- Linki prowadzą przez `/c/…` pod adresem MailOcean. Kliknięcie liczy się bez ciasteczek i bez zapisywania adresu IP. Pomijamy te, które wyglądają na skaner poczty.
- Osobę znaną tylko z zapisu na newsletter pomijają kampanie sprzedażowe. Członek zespołu może dopuścić ją pojedynczo na karcie kontaktu; robi to też własny import zespołu, wyszukiwarka leadów i połączone ADTsunami.
- **Zatrzymaj całą wysyłkę** na stronie marki wstrzymuje wszystko, co ona wysyła, razem z mailami transakcyjnymi.

## Serie

Seria sama wysyła swoje wiadomości, każdą po ustalonym czasie od poprzedniej. Zaczyna ją własny zapis osoby na listę (potwierdzony formularz albo API) lub zdarzenie z Twojej strony. Osoby dodane ręcznie albo z pliku jej nie dostają.

- Włączenie wymaga własnego hasła. Kto zapisał się wcześniej, nie dostanie nic.
- Każdy przechodzi serię raz, także gdy się wypisze i zapisze ponownie. Wypisanie albo blokada kończy ją od razu.
- Między dwiema wiadomościami mija co najmniej godzina.
- Żeby zmienić treść lub czas albo dodać wiadomość na końcu, wstrzymaj serię. Nikt nowy wtedy nie zaczyna, a osoby w trakcie pójdą dalej po ponownym włączeniu.
- Sprawdzenie przed każdą wiadomością, limity i skrzynka zwrotów działają tak samo jak w newsletterach.

## Co zatrzymuje wypisanie

Jedno kliknięcie w link wypisania, w dowolnej wiadomości, kończy newslettery i serie wszystkich marek oraz wszystkie cold maile do tej osoby. Wiadomości o jej własnych zamówieniach i kontach (maile transakcyjne) dalej przychodzą. Nikt jej nie przywróci: ani członek zespołu, ani import, ani API. Wróci tylko przez własny zapis w formularzu, gdy potwierdzi go z maila, i tylko do newsletterów.

Formularz trzyma niepotwierdzony adres przez 48 godzin. Zgoda (treść, data i źródło) zostaje przy subskrybencie i można ją pobrać w CSV. Pokaż treść zgody prawnikowi, zanim włączysz formularz.

## Asystenci AI (MCP)

`POST /api/mcp` pozwala asystentowi, na przykład Claude, czytać kontakty, leady, kampanie, wyniki i odpowiedzi. Podaj asystentowi adres `https://<twój adres>/api/mcp`. Claude, Claude Code i ChatGPT otworzą MailOcean, gdzie się logujesz i wyrażasz zgodę. W Claude Code:

```sh
claude mcp add --transport http mailocean https://mail.example.com/api/mcp
```

Potem wpisz w Claude Code `/mcp` i wybierz logowanie. Twój adres musi być publiczny i używać https.

- Pytanie pojawia się przy każdym łączeniu. Proponowanie zmian jest wyłączone, dopóki go nie zaznaczysz.
- **Integracje → Połączeni asystenci** pokazuje wszystkich. Każdy członek zespołu może odłączyć dowolnego, od razu. Reset hasła albo dezaktywacja członka odłącza jego asystentów.
- Inni asystenci używają klucza: utwórz klucz **dla asystenta AI** w **Integracje → API i MCP**. Taki klucz otwiera tylko ten serwer, a klucz API go nie otwiera.
- Imiona i nazwiska, e-maile, telefony, adresy, strony, pola własne oraz nazwy członków zespołu i skrzynek trafiają do asystenta jako tokeny, na przykład `[OSOBA_7F3K2Q]`. Członek zespołu odczytuje je w **Odkoduj tokeny**. Usunięcie kontaktu usuwa jego tokeny.
- Nazwisko osoby, której aplikacja nie zna, wpisane w notatkę, temat albo odpowiedź, może się przedostać.
- Ze zgodą **Proponowanie zmian** asystent może poprosić o notatkę, zadanie albo zmianę leada. Nic się nie dzieje, dopóki członek zespołu tego nie zatwierdzi w **Do potwierdzenia**; propozycja bez decyzji wygasa po 14 dniach.
- Nigdy nie dawaj asystentowi klucza API: z nim może zobaczyć prawdziwe dane.

## Łączenie aplikacji Ocean

MailOcean działa sam, a w **Integracje → Aplikacje Ocean** możesz go połączyć z ADTsunami i Hydrophone. W jednej aplikacji tworzysz kod dla adresu drugiej i wklejasz go tam razem z adresem tej pierwszej; kod działa raz, przez 15 minut i tylko dla tego adresu. Obie aplikacje muszą mieć publiczny adres HTTPS i wywołują się nawzajem pod `/api/v1/connections/*`; każde żądanie jest podpisane sekretem tego połączenia. Rozłączyć może każda strona, w dowolnej chwili.

Gdy Hydrophone jest połączony, lead ma przycisk **Wyślij do Hydrophone**, a z tablicy CRM wyślesz do 25 leadów jednym potwierdzeniem. Okno pokazuje dokładnie, co wyjdzie (osoba, szansa i odpowiedź) i gdzie trafi. Nic nie wychodzi samo. Nieudaną wysyłkę aplikacja ponawia przez około 3 dni, potem czeka na **Spróbuj ponownie**. Od tej chwili o etapie i wartości tego leada decyduje Hydrophone: wygrana i przegrana wracają same razem z kwotą, a otwarte etapy według tabeli na karcie połączenia. Cold maile do tej osoby stają i nie ruszą, dopóki szansa jest otwarta albo wygrana.

Gdy połączony jest ADTsunami, przełącznik na jego karcie pozwala tamtemu zespołowi dodać osobę z leada do kampanii tutaj, po potwierdzeniu, że wolno do niej pisać. Dopóki go nie włączysz, jest wyłączony; zablokowani, nieprawidłowe adresy i osoby, z którymi rozmawia już sprzedaż, odpadają.

Gdy usuniesz tu kontakt, połączone aplikacje, które go znają, dowiadują się o tym po samych identyfikatorach. Osoba usunięta w Hydrophone albo ADTsunami zostaje tutaj, dopóki ktoś z zespołu nie zdecyduje w **Do potwierdzenia**: usunąć też tutaj czy zostawić.

## Bezpieczeństwo

- **Zapisane sekrety** (hasła skrzynek, tokeny OAuth, klucze DKIM, klucze API) są szyfrowane AES-256-GCM kluczami z `ENCRYPTION_KEYS`, a zapytania odczytu nigdy ich nie zwracają.
- **Połączenia z serwerami pocztowymi** podanymi przez użytkownika idą tylko na sprawdzone adresy publiczne.
- **Logowanie:**
  - formularze logowania i haseł mają limity prób;
  - nie ma publicznej rejestracji;
  - nowe hasła są sprawdzane w bazie znanych wycieków.
- **Strony** mają restrykcyjną politykę Content Security Policy.

## Odpowiedzialne użycie

Cold mailing podlega przepisom. W UE przetwarzanie danych kontaktowych reguluje RODO. W wielu krajach na informację handlową wysyłaną e-mailem potrzebna jest uprzednia zgoda, czasem także w relacjach z firmami. W Polsce wymaga jej art. 398 Prawa komunikacji elektronicznej. Za zgodność z prawem w swoim kraju i w krajach odbiorców odpowiada użytkownik.

MailOcean w tym pomaga:
- każda wiadomość ma link do wypisu;
- wypisy trafiają na wspólną listę blokad;
- sekwencja zatrzymuje się, gdy kontakt odpowie.

## Stan projektu

MailOcean jest aktywnie rozwijany przez zespół OpenWave-AppWave. Wersje są numerowane według Semantic Versioning; przed
wersją 1.0.0 wersja minor może zmieniać działanie. Wydania są opisane na stronie [Releases](https://github.com/OpenWave-AppWave/Mailocean/releases), a od
pierwszego wydania także w `CHANGELOG.md`.

Wydania przygotowuje [release-please](https://github.com/googleapis/release-please) na podstawie tytułów
scalonych pull requestów, pisanych według Conventional Commits. Zmiany od ostatniej wersji trafiają do jednego pull
requesta z wydaniem. Po jego scaleniu powstaje tag nowej wersji i wpis w `CHANGELOG.md`.

## Współtworzenie

MailOcean to projekt open source, ale nie open contribution: możesz go używać, zmieniać i forkować na licencji MIT, ale
rozwija go wyłącznie zespół OpenWave-AppWave, a pull requesty spoza zespołu zamykamy bez przeglądu. Błędy zgłaszaj
i funkcje proponuj przez [formularze zgłoszeń](https://github.com/OpenWave-AppWave/Mailocean/issues/new/choose), a pytania zadawaj w
[Discussions](https://github.com/OpenWave-AppWave/Mailocean/discussions). Szczegóły (po angielsku): [CONTRIBUTING.md](CONTRIBUTING.md).

## Zgłaszanie podatności

Podatności zgłaszaj prywatnie przez [prywatne zgłaszanie podatności](https://github.com/OpenWave-AppWave/Mailocean/security/advisories/new), nigdy
w publicznym zgłoszeniu ani dyskusji. Potwierdzamy otrzymanie zgłoszenia w ciągu 5 dni roboczych. Szczegóły (po
angielsku): [SECURITY.md](.github/SECURITY.md).

## Licencja

[MIT](LICENSE)
