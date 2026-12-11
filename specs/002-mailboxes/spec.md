# Feature Specification: Mailboxes and Sending Domains

**Feature Branch**: `feature/002-mailboxes`

**Created**: 2026-12-11

**Status**: Draft

**Input**: "Connect sending mailboxes: SMTP for sending, IMAP for replies, Google via app passwords, servers discovered from DNS. Passwords encrypted. Per-mailbox limits and signature. Mailbox health: periodic login test, sender domain authentication (SPF, DKIM, DMARC), daily usage, blocklists. Generate DKIM keys and DMARC/SPF records to publish. Microsoft mailboxes are refused. Mailboxes are shared by the team."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Connect a mailbox with discovered settings (Priority: P1)

A member enters a mailbox address. MailOcean looks up the domain's DNS and fills in the SMTP and IMAP servers. The member adds the password (an app password for Google), checks the display name, and saves. Saving first logs in to both SMTP and IMAP; only a successful test stores the mailbox.

**Why this priority**: Nothing can be sent or received without mailboxes; every later feature depends on them.

**Independent Test**: Add a Gmail address with an app password and a mailbox at a hosting provider; both appear in the list with status OK.

**Acceptance Scenarios**:

1. **Given** an address at a Google-hosted domain, **When** the member starts adding it, **Then** SMTP `smtp.gmail.com:465` and IMAP `imap.gmail.com:993` are proposed and the form explains that an app password is required.
2. **Given** an address at a hosting provider whose MX host also serves mail (e.g. home.pl, nazwa.pl, cyber_Folks), **When** the member starts adding it, **Then** the provider's MX host is proposed for SMTP and IMAP with TLS ports, and the member can edit it.
3. **Given** a domain with RFC 6186/8314 SRV records, **Then** the servers from the TLS-capable records are proposed.
4. **Given** no usable DNS hint, **Then** the form opens empty for manual entry.
5. **Given** filled settings, **When** the member saves, **Then** SMTP and IMAP logins are tested; on success the mailbox is stored with status OK; on failure nothing is stored and the reason is shown (wrong password, IMAP access disabled, server not found, connection refused, TLS problem, timeout, address not allowed).
6. **Given** an address at Outlook.com/Hotmail/Live or a domain whose MX points to Microsoft 365, **Then** adding is refused with an explanation that Microsoft requires OAuth, which MailOcean does not support yet.
7. **Given** an address already connected, **Then** adding it again is refused.

---

### User Story 2 - Manage mailboxes (Priority: P1)

Members see all team mailboxes: address, display name, who added it, status, today's usage against the daily limit, last check, and the sending domain's authentication state. They can edit settings (the password field stays empty unless replaced), pause and resume a mailbox, test it now, and remove it.

**Why this priority**: Credentials change (Google revokes app passwords on password change) and broken mailboxes must be visible.

**Independent Test**: Edit a mailbox's limit and signature, pause and resume it, run "Test now", remove it.

**Acceptance Scenarios**:

1. **Given** the mailbox list, **Then** every member sees every mailbox (shared team resource) and who added it.
2. **Given** a mailbox, **When** a member edits settings without entering a password, **Then** the stored password is kept; a changed host or port requires the password to be entered again (the stored password is never sent to a new server), and any connection change is tested before saving.
3. **Given** a mailbox, **When** a member pauses it, **Then** its status shows Paused and later features must not send from it; resuming restores the previous health status.
4. **Given** a mailbox, **When** a member removes it after confirming, **Then** it disappears and its stored password is deleted.
5. **Given** "Test now", **Then** both logins are tested and the status and check time update.

---

### User Story 3 - Sending limits and signature (Priority: P2)

Each mailbox has a daily sending limit (default 30), a minimum gap between messages (default 5 minutes) and an optional plain-text signature. Limits are capped by provider maximums (500/day for Gmail, 2,000/day for Google Workspace, 2,000/day otherwise).

**Independent Test**: Set limit 40 and gap 7 minutes and a signature; values persist; a limit above the cap is refused.

**Acceptance Scenarios**:

1. **Given** a new mailbox, **Then** the limit is 30 per day and the gap 5 minutes unless changed.
2. **Given** a Gmail mailbox, **When** a member sets a limit above 500, **Then** it is refused with the cap shown.
3. **Given** the list, **Then** today's usage is shown as "sent today / limit" (0 until sending exists).

---

### User Story 4 - Mailbox health (Priority: P1)

Every 6 hours, and on demand, MailOcean logs in to each active mailbox. A failing login marks the mailbox "Needs reconnecting" (authentication) or "Connection problem" (network), shows a badge in the navigation and stops later features from sending through it until a successful test.

**Independent Test**: Change a mailbox password at the provider (or store a wrong one in a test), run the check; the mailbox shows Needs reconnecting and the navigation badge appears; updating the password clears it.

**Acceptance Scenarios**:

1. **Given** active mailboxes, **When** the periodic check runs, **Then** each mailbox's status and last check time are updated.
2. **Given** an authentication failure, **Then** status becomes Needs reconnecting; given a network failure, Connection problem.
3. **Given** any mailbox not OK and not paused, **Then** the navigation shows a count badge on Mailboxes.
4. **Given** a broken mailbox, **When** a member enters a new password that tests successfully, **Then** status returns to OK.

---

### User Story 5 - Sending domain authentication (Priority: P1)

Each mailbox belongs to a sending domain (shared by all mailboxes of that domain). For each domain MailOcean generates a DKIM key pair (selector `mailocean`), shows the exact DNS records to publish (DKIM TXT, a suggested SPF record when the provider is known, a starter DMARC record with an optional report address), checks what is published, and shows the result: SPF, DKIM (MailOcean key, and the provider's Google key if present), DMARC and blocklists.

**Why this priority**: Gmail and Yahoo reject or spam-folder mail without SPF/DKIM/DMARC alignment; cold outreach from an unauthenticated domain fails regardless of content.

**Independent Test**: Open a domain, copy the DKIM record, publish it, click "Check DNS", and see DKIM turn OK.

**Acceptance Scenarios**:

1. **Given** the first mailbox of a domain, **Then** the domain is created with a fresh DKIM key pair; the private key is stored encrypted and never shown.
2. **Given** a domain, **Then** the page shows the record name and value for DKIM (`mailocean._domainkey.<domain>`), DMARC (`_dmarc.<domain>`) and, for Google, SPF (`v=spf1 include:_spf.google.com ~all`), each with a copy button.
3. **Given** published records, **When** "Check DNS" runs (on demand, when a mailbox is added, and daily), **Then** each of SPF, DKIM and DMARC shows OK, missing or a specific problem (multiple SPF records, SPF without the provider, DKIM key mismatch, DMARC policy).
4. **Given** a Spamhaus DQS key in the configuration, **Then** the domain is checked against Spamhaus DBL; SURBL is checked always; a listing shows as a problem; an unavailable list shows "not checked" rather than clean.
5. **Given** a member sets a DMARC report address, **Then** the suggested DMARC record includes it.

### Edge Cases

- DNS lookups time out or fail: the affected check shows "could not check", never OK.
- A long DKIM TXT value (over 255 characters): shown as one value; the help explains that some DNS panels split it automatically.
- A host resolving to a private, loopback or link-local address (by user input or by a hostile DNS record): refused as "address not allowed" without connecting.
- A port other than 465/587 (SMTP) or 993/143 (IMAP), or plain-text connections: refused.
- Repeated "Test" clicks: limited per member to prevent the app being used as a port scanner.
- The encryption key is missing or malformed: the app refuses to start the affected operations with a clear server error; stored secrets are never readable without it.
- A mailbox removed while its domain still has other mailboxes: the domain stays; a domain with no mailboxes stays (its DKIM key may be published) until removed explicitly.
- Two members add the same address at once: one succeeds, the other is told it already exists.

## Clarifications

### Session 2026-12-11

- Q: Microsoft 365 / Outlook.com? → A: Detect by domain or MX and refuse with an explanation (no OAuth).
- Q: Server discovery? → A: DNS only: known MX map, provider MX host, SRV records, then manual. No XML fetched from the internet.
- Q: Who sees mailboxes? → A: Shared by the team; the adder is shown.
- Q: Extras in this feature? → A: Domain DNS checks, sending limits, periodic login check with status, signature; also DKIM key generation, DMARC/SPF records and blocklists. One feature, not split.
- Q: DKIM model? → A: MailOcean generates its own RSA 2048 key per domain (selector `mailocean`) and will sign outgoing mail with it; the provider's signature stays.
- Q: Health? → A: Login test every 6 h and on demand, domain DNS state, daily usage, blocklists (Spamhaus DBL with an optional DQS key, SURBL).
- Q: Default limits? → A: 30 per day, at least 5 minutes apart; caps 500 Gmail, 2,000 Workspace/other.
- Q: Broken mailbox? → A: Status "Needs reconnecting" plus a navigation badge; later features do not send from it.
- Q: nodemailer licence (MIT-0)? → A: Allowed; MIT-0 and 0BSD added to the licence allowlist.

## Out of Scope

- OAuth for Google or Microsoft; Microsoft mailboxes.
- Sending campaign mail, warm-up, reading replies (features 005 and 006); this feature only tests logins.
- Automatic DNS changes at the DNS provider.
- Email notifications about broken mailboxes.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Members MUST be able to add a mailbox with address, display name, SMTP and IMAP host/port/security, username (default: the address), password, daily limit, minimum gap and signature.
- **FR-002**: The system MUST propose SMTP/IMAP settings from DNS: known MX providers, the MX host for listed hosting providers, TLS-capable SRV records; otherwise manual entry.
- **FR-003**: The system MUST refuse Microsoft 365 / Outlook.com mailboxes with an explanation.
- **FR-004**: A mailbox MUST only be stored or its connection settings changed after successful SMTP and IMAP logins.
- **FR-005**: The system MUST map connection failures to: wrong password, server not found, connection refused, TLS problem, timeout, address not allowed, port not allowed, IMAP unavailable.
- **FR-006**: Members MUST be able to list, edit, pause/resume, test and remove any team mailbox.
- **FR-007**: Each mailbox MUST have a daily limit (default 30, capped by provider) and a minimum gap (default 5 minutes, 1–120).
- **FR-008**: The worker MUST test every active mailbox every 6 hours and update status and check time; the navigation MUST show the number of mailboxes needing attention.
- **FR-009**: Each sending domain MUST get a DKIM key pair on creation and a page with the records to publish and the latest check results.
- **FR-010**: The system MUST check SPF, DKIM (MailOcean selector; Google selector informational), DMARC and blocklists on mailbox creation, on demand and daily.
- **FR-011**: Members MUST be able to set an optional DMARC report address per domain, reflected in the suggested record.
- **FR-012**: Today's sent count per mailbox MUST be displayed against its limit.

### Security Requirements

| ID | Requirement | Threat |
|----|-------------|--------|
| SR-101 | Mailbox passwords and DKIM private keys MUST be encrypted at rest with an authenticated cipher, bound to their row and field, with a key identifier allowing rotation; the key comes only from the environment. | Database or backup leak |
| SR-102 | Stored passwords and private keys MUST never be sent to the browser, logged, or included in errors; edit forms never prefill the password. | Secret disclosure |
| SR-103 | Before any outbound connection (SMTP, IMAP), the host MUST be resolved and refused if any resolved address is private, loopback, link-local, CGNAT, multicast, reserved or unique-local; the connection MUST use the vetted address while TLS verifies the original hostname. | SSRF into the internal network, DNS rebinding |
| SR-104 | Only ports 465/587 (SMTP) and 993/143 (IMAP) MUST be allowed, always with TLS (implicit or required STARTTLS) and certificate verification. | Port scanning, credential exposure over plaintext |
| SR-105 | Connection tests MUST be rate limited per member (10 per minute) and time out within 20 seconds. | Abuse as a scanner, resource exhaustion |
| SR-106 | Discovered settings MUST be shown to the member and confirmed by a successful login before credentials are stored. | Spoofed DNS steering credentials to a hostile server |
| SR-107 | Every mailbox and domain action MUST require an active member session (same guard as feature 001). | Unauthorized access |
| SR-108 | Blocklist queries MUST NOT expose the DQS key in logs or the UI. | Credential leak |

**Abuse cases**: add a mailbox with host `db`, `localhost`, `169.254.169.254` or a domain whose SRV/MX points there; DNS rebinding between check and connect; port 5432 or 22; hammering "Test"; reading a password through the edit form or an error message; swapping encrypted values between rows.

### Key Entities

- **Sending domain**: domain name (unique), DKIM selector and key pair (private part encrypted), optional DMARC report address, latest DNS and blocklist check results and time, who created it.
- **Mailbox**: address (unique), display name, domain, provider kind (google, google workspace, generic), SMTP/IMAP host, port and security, username, encrypted password, daily limit, minimum gap, signature, paused flag, health status and detail, last check time, who added it.

## Success Criteria *(mandatory)*

- **SC-101**: Adding a Gmail mailbox with an app password takes under 2 minutes, with no server settings typed.
- **SC-102**: 100% of connection attempts to private/internal addresses or disallowed ports are refused before a socket is opened (automated tests).
- **SC-103**: A revoked password is reflected as Needs reconnecting within 6 hours (or immediately on "Test now").
- **SC-104**: The database contains no plaintext mailbox password or DKIM private key (automated test inspects the stored values).
- **SC-105**: DNS checks return within 10 seconds per domain; failures show "could not check".

## Assumptions

- Polish hosting providers in the MX map (home.pl, nazwa.pl, cyber_Folks) serve SMTP/IMAP on the MX host with valid certificates; the login test confirms it.
- One password per mailbox for both SMTP and IMAP (true for Google app passwords and the listed providers).
- Usage counts come from the sending feature; until then they are 0.
- SURBL and Spamhaus answers are read through the server's system resolver; a refused query shows "not checked".
