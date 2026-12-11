# Research: Mailboxes and Sending Domains

Sources and full briefs: research threads ProviderRules, AutodiscoverySSRF, MailLibsCrypto (2026-12-11). Key facts are cited inline.

## D1. Libraries
- **nodemailer 10.6.6** (MIT-0) for SMTP `verify()` now and sending later; fixes GHSA-qmf5 (≤10.6.4). **imapflow 2.12.2** (MIT) with `verifyOnly: true`, `logger: false`, `maxLineLength`/`maxResponseTokens` lowered (GHSA-g78f mitigation). No XML parser, no SSRF package: stdlib only (`node:dns`, `node:net` BlockList, `node:crypto`).
- Constitution licence allowlist gains MIT-0 and 0BSD (owner decision).

## D2. Discovery (DNS only)
Order, first hit wins:
1. Microsoft: domain in outlook.com/hotmail.com/live.com/msn.com (+ country variants handled by MX), or MX ending `mail.protection.outlook.com` / `olc.protection.outlook.com` → refuse (IMAP basic auth disabled in all Exchange Online tenants; SMTP AUTH basic off by default end of Dec 2026; Outlook.com since Sept 2024).
2. Known MX map: `google.com`/`googlemail.com` → Gmail (`smtp.gmail.com:465`, `imap.gmail.com:993`); `gmail.com`/`googlemail.com` domains are "gmail" (cap 500), other Google-hosted domains "workspace" (cap 2,000). Zoho (`zoho.com`/`zoho.eu` MX) → `smtp.zoho.<tld>:465`, `imap.zoho.<tld>:993`. OVH (`ovh.net` MX) → `ssl0.ovh.net:465/993`.
3. Hosting providers whose MX host serves mail with its own certificate (home.pl, nazwa.pl, cyberfolks.pl): MX host, 465 TLS / 993 TLS.
4. SRV (RFC 6186 + RFC 8314): `_submissions._tcp` (465 TLS) preferred over `_submission._tcp` (587 STARTTLS); `_imaps._tcp` (993) over `_imap._tcp` (143 STARTTLS). Records with target `.` are ignored.
5. Manual.
Rejected: ISPDB online (domain leaves to Mozilla), provider autoconfig XML (fetch from user-controlled domains, XML parser advisories).

## D3. SSRF guard (`src/lib/net-guard.ts`)
`resolvePublicHost(host)`: `dns.lookup(host, { all: true, verbatim: true })`, reject if *any* address is in a blocked range (IPv4: 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.0.0/24, 192.0.2/24, 192.88.99/24, 192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24, 224/4, 240/4; IPv6: ::/128, ::1/128, ::/96, ::ffff:0:0/96 via mapped IPv4 check, 64:ff9b::/96, 100::/64, 2001::/32, 2001:db8::/32, fc00::/7, fe80::/10, ff00::/8). Connect to the vetted IP with TLS `servername` = hostname (certificate verified against the name). Port allowlist 465/587/993/143; STARTTLS required on 587/143. Re-checked on every connection (web and worker).

## D4. Encryption (`src/lib/secrets.ts`)
AES-256-GCM, 12-byte random IV, 16-byte tag, AAD `<kind>:<rowId>:<field>`. Stored as `v1.<keyId>.<iv>.<ciphertext>.<tag>` (base64url). Keys: `ENCRYPTION_KEYS="k1:<base64 32 bytes>[,k0:…]"`, first entry encrypts, all decrypt. Row ids generated in app code before insert so AAD can include them.

## D5. Connection test (`src/lib/mail-connection.ts`)
SMTP: `createTransport({ host: ip, port, secure: port===465, requireTLS: port===587, tls: { servername: host }, auth, connectionTimeout 15 s, greetingTimeout 10 s, socketTimeout 20 s, logger false }).verify()`. IMAP: `new ImapFlow({ host: ip, port, secure: port===993, doSTARTTLS: port===143 || undefined, servername: host, auth, verifyOnly: true, logger: false, timeouts, maxLineLength 64 KiB, maxResponseTokens 10k }).connect()`. Error mapping: EAUTH / authenticationFailed → wrong_password; ENOTFOUND/EDNS → host_not_found; ECONNREFUSED → connection_refused; ETLS/cert codes → tls_error; timeouts → timeout; guard → address_not_allowed / port_not_allowed. Raw errors are never logged (they can include server text and credentials echoes).

## D6. Health check
pg-boss schedules in the worker: `mailbox-health` cron `0 */6 * * *` tests every non-paused mailbox sequentially; `domain-dns` cron `30 4 * * *` re-checks every domain. Status values: `ok`, `auth_failed` (Needs reconnecting), `connection_failed`, plus `paused` flag separate.

## D7. Domain authentication
- DKIM: `generateKeyPairSync('rsa', { modulusLength: 2048 })`; public key SPKI DER base64 → `v=DKIM1; k=rsa; p=<key>` at `mailocean._domainkey.<domain>`; private PEM encrypted (SR-101). Signing happens in the sending feature.
- SPF: TXT at the domain starting `v=spf1`: missing / multiple (invalid per RFC 7208) / present; for Google also checks `include:_spf.google.com`. Suggested record only when the provider is known.
- DMARC: TXT at `_dmarc.<domain>` starting `v=DMARC1`; shows policy. Suggested `v=DMARC1; p=none; rua=mailto:<address>` (rua optional).
- Blocklists: SURBL `multi.surbl.org` (NXDOMAIN clean, 127.0.0.1 = query refused → not checked, other 127.0.0.x listed); Spamhaus DBL via DQS `<domain>.<key>.dbl.dq.spamhaus.net` only when `SPAMHAUS_DQS_KEY` is set (127.0.1.x listed, 127.255.255.x error → not checked).
- All DNS with a 5 s timeout via `dns.promises.Resolver({ timeout: 5000, tries: 1 })`.

## D8. Rate limit for tests
In-memory fixed window per member: 10 connection tests per minute (single web container). Shortcut noted in code.
