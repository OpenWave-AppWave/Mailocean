# Feature Specification: Team Login

**Feature Branch**: `feature/001-team-auth`

**Created**: 2026-12-11

**Status**: Draft

**Input**: User description: "Team login for MailOcean: a few internal team members sign in with email and password into one shared workspace, no roles. Accounts are created through one-time invite links; the first account through a server command. A forgotten password is handled by a teammate setting a temporary password that must be changed at next sign-in. Any member can deactivate another member. No two-factor authentication. Passwords at least 12 characters and checked against known breaches. Sessions last 7 days and renew with activity. The interface is available in Polish and English with a switcher. This is the first screen of the product, so it also lays down the application shell and the design system from DESIGN.md."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Sign in and sign out (Priority: P1)

A team member opens MailOcean, signs in with their email and password, lands in the application, and can sign out. Anyone without a valid session who opens any page of the application is sent to the sign-in page and, after signing in, returns to the page they asked for.

**Why this priority**: Every later feature (mailboxes, campaigns, replies) holds company credentials and contact data, so nothing else can ship before access is restricted to the team.

**Independent Test**: With one account created by the server command, sign in, see the application shell with the member's name, open a second page, sign out, and confirm every page redirects to sign-in again.

**Acceptance Scenarios**:

1. **Given** an active member account, **When** the member submits the correct email and password, **Then** they are signed in and taken to the page they originally requested (or the home page).
2. **Given** a sign-in attempt, **When** the email is unknown or the password is wrong, **Then** the same generic message is shown in both cases and no detail reveals which part was wrong.
3. **Given** a signed-in member, **When** they choose "Sign out", **Then** the session ends on the server and any page they open next sends them to sign-in.
4. **Given** no session, **When** someone opens any application page or calls any application API, **Then** pages redirect to sign-in and APIs answer "unauthorized", except the sign-in page, the invite acceptance page, the authentication endpoints and the health check.
5. **Given** a session older than 7 days without activity, **When** the member opens a page, **Then** they are asked to sign in again; activity within the 7 days keeps the session alive.

---

### User Story 2 - Bootstrap the first account (Priority: P1)

The person who deploys MailOcean creates the first member account by running a server command inside the application container, because public sign-up does not exist.

**Why this priority**: Without it no one can ever sign in.

**Independent Test**: On an empty database run the command with an email and name, enter a password when prompted, then sign in with those credentials.

**Acceptance Scenarios**:

1. **Given** an empty database, **When** the operator runs the create-member command with an email and a name and enters a valid password twice at the prompt, **Then** an active member account exists and can sign in.
2. **Given** the command, **When** the password is shorter than 12 characters, does not match its confirmation, or appears in a known breach list, **Then** no account is created and the reason is shown.
3. **Given** an email that already belongs to a member, **When** the command runs, **Then** no second account is created and the operator is told the email is taken.
4. **Given** the command, **Then** the password is never accepted as a command-line argument (it would land in shell history and process lists).

---

### User Story 3 - Invite a teammate (Priority: P1)

A signed-in member opens the Team page, enters a colleague's email, and gets a one-time invite link valid for 48 hours. They send it to the colleague themselves. The colleague opens the link, enters their name and a password, and is signed in.

**Why this priority**: The team has several people; without invites only the operator could add them.

**Independent Test**: Member A creates an invite for B, B opens the link in another browser, sets name and password, and lands signed in; the same link no longer works.

**Acceptance Scenarios**:

1. **Given** a signed-in member, **When** they create an invite for an email that has no account and no open invite, **Then** a link is shown once with a copy button and its expiry time.
2. **Given** a valid invite link, **When** the invitee submits a name and a valid password, **Then** an account with the invited email is created, the invite is marked used, and the invitee is signed in.
3. **Given** an invite link that was used, revoked or is older than 48 hours, **When** anyone opens it, **Then** they see that the invite is no longer valid and nothing else about it.
4. **Given** the Team page, **When** a member looks at open invites, **Then** they see the email, who created it and when it expires, and can revoke it; the link itself is never shown again.
5. **Given** an email that already belongs to a member, **When** someone tries to invite it, **Then** the invite is refused with a clear message.
6. **Given** an invite for an email, **When** the invitee accepts, **Then** the account email is the invited email and cannot be changed on the acceptance form.

---

### User Story 4 - Temporary password for a locked-out teammate (Priority: P2)

A member who forgot their password asks a colleague. The colleague opens the Team page and sets a temporary password for them. All of the locked-out member's sessions end. When they sign in with the temporary password, they must set a new password before using the application. The Team page shows who set a temporary password for whom and when.

**Why this priority**: Without it a forgotten password means server access is needed, but the team can work for a while without it.

**Independent Test**: Member A sets a temporary password for B; B's open session stops working; B signs in with the temporary password, is forced to the change-password screen, sets a new one and reaches the application; the Team page records the event.

**Acceptance Scenarios**:

1. **Given** a signed-in member and another active member, **When** the first sets a temporary password for the second, **Then** every session of the second member ends and the event (actor, target, time) is recorded and visible on the Team page.
2. **Given** a member who signs in with a temporary password, **When** they try to open any page other than "set new password" or sign out, **Then** they are sent to "set new password".
3. **Given** the "set new password" screen, **When** the member enters a valid new password different from the temporary one, **Then** the flag is cleared and they continue to the application.
4. **Given** a member, **Then** they cannot set a temporary password for themselves through this flow; they change their own password on their account page.

---

### User Story 5 - Deactivate and reactivate a member (Priority: P2)

When someone leaves, any member deactivates them on the Team page. The deactivated person is signed out everywhere immediately and cannot sign in. Their data stays. A member can later reactivate them.

**Why this priority**: Needed as soon as someone leaves; rare before that.

**Independent Test**: Member A deactivates B while B is signed in; B's next request fails and sign-in is refused; A reactivates B and B can sign in again.

**Acceptance Scenarios**:

1. **Given** two active members, **When** one deactivates the other, **Then** all of the target's sessions end and their sign-in attempts fail with the same generic message as a wrong password.
2. **Given** a member, **Then** they cannot deactivate themselves.
3. **Given** a deactivated member, **When** another member reactivates them, **Then** they can sign in again with their existing password.
4. **Given** the last active member, **Then** they cannot be deactivated by anyone (the workspace always keeps at least one active member).

---

### User Story 6 - Own account: change password and language (Priority: P2)

A member opens their account page, changes their name or password, and chooses the interface language (Polish or English). The language also has a quick switcher available on the sign-in page.

**Why this priority**: Expected basics; the team can start without them for a day.

**Independent Test**: Change the password (old password required), sign out, sign in with the new one; switch language and see the whole interface change and stay changed after reload.

**Acceptance Scenarios**:

1. **Given** a signed-in member, **When** they change their password with the correct current password and a valid new one, **Then** the password changes and all their other sessions end.
2. **Given** the language switcher, **When** a member picks English or Polish, **Then** every text of the shell, sign-in, invite, Team and account pages appears in that language and the choice persists across sessions and devices for signed-in members.
3. **Given** a visitor who is not signed in, **When** they open the sign-in page, **Then** the language follows their browser preference (Polish or English, English otherwise) and can be switched there.

---

### User Story 7 - Application shell and design system (Priority: P1)

After signing in, members see the application shell from DESIGN.md: sidebar with the MailOcean wordmark and navigation, top bar with page title, theme toggle (system, light, dark) and account menu. Sections that later features add (mailboxes, contacts, campaigns, replies, statistics) are not shown until they exist.

**Why this priority**: Every later feature renders inside this shell; building it now with the design tokens avoids rework.

**Independent Test**: Sign in and check the shell in light and dark theme, at 390px and 1440px width, by keyboard only, and with an automated accessibility audit.

**Acceptance Scenarios**:

1. **Given** a signed-in member, **When** they switch the theme, **Then** the choice applies immediately and persists; "system" follows the operating system.
2. **Given** the shell at 390px width, **Then** navigation is reachable through a menu button and nothing overflows horizontally.
3. **Given** any page of this feature, **When** audited for WCAG 2.1 AA, **Then** no violations are reported in light or dark theme.
4. **Given** a user who prefers reduced transparency or reduced motion, **Then** glass surfaces become solid and animations are removed.

### Edge Cases

- Two members create an invite for the same email at the same time: only one open invite exists; the second request is told an invite is already open.
- An invite is accepted while a member revokes it: exactly one outcome wins; a revoked invite never creates an account.
- An invitee opens a valid link while signed in as someone else: they are asked to sign out first; the invite is not consumed.
- A member is deactivated while they have a form open: the next submit is rejected and they are sent to sign-in.
- Emails differing only in letter case are the same member (`Ola@Firma.pl` = `ola@firma.pl`); surrounding spaces are ignored.
- The breach-check service is unreachable: the password is accepted if it meets the length rule, and the event is logged (sign-in and account work never depend on a third party being up).
- Very long input (names, emails, passwords over 128 characters) is refused with a message, not a server error.
- Sign-in attempts above the limit get a "too many attempts, try again in N seconds" message.
- A member is deactivated while they have open invites they created: those invites are revoked in the same step.

## Clarifications

### Session 2026-12-11

- Q: How are accounts created when there is no public sign-up? → A: First account through a server command in the container; afterwards one-time invite links (48 h) created by any member and passed on by hand.
- Q: How does a member who forgot their password get back in without an email provider? → A: A teammate sets a temporary password; the member's sessions end and they must set a new password at next sign-in; the event is visible on the Team page.
- Q: Who can deactivate a member? → A: Any member, except themselves; sessions end immediately; data stays; reactivation possible.
- Q: Two-factor authentication? → A: Not in scope (owner's decision).
- Q: Password policy? → A: 12 to 128 characters plus a known-breach check that sends only a hash prefix.
- Q: Session length? → A: 7 days, renewed with activity.
- Q: Interface language? → A: Polish and English with a switcher in this feature.
- Q: Who sees the account events on the Team page? → A: All members (no roles).

## Out of Scope

- Two-factor authentication, single sign-on, social login.
- Roles and permissions beyond "active member".
- Email delivery of invites or password resets (no system email yet).
- Self-service password reset, account deletion, a list of one's own active sessions.
- Changing one's own email address.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST let members sign in with email and password and sign out.
- **FR-002**: The system MUST NOT offer public sign-up; accounts are created only by the server command (FR-003) or by accepting an invite (FR-005).
- **FR-003**: The system MUST provide a server command that creates a member account, reading the password from an interactive prompt only.
- **FR-004**: Signed-in members MUST be able to create one-time invite links bound to one email, valid for 48 hours, and see and revoke open invites.
- **FR-005**: An invite link MUST let the invitee set their name and password, create their account with the invited email, and sign them in; it MUST work only once.
- **FR-006**: Signed-in members MUST be able to set a temporary password for another active member; this MUST end all of that member's sessions and force a password change at their next sign-in.
- **FR-007**: Signed-in members MUST be able to deactivate and reactivate other members; deactivation MUST end all of the target's sessions immediately and block sign-in; a member MUST NOT be able to deactivate themselves or the last active member.
- **FR-008**: Members MUST be able to change their own name and password (current password required); a password change MUST end their other sessions.
- **FR-009**: The Team page MUST list members (name, email, status, last sign-in), open invites, and the recent account events: invite created, invite accepted, invite revoked, temporary password set, member deactivated, member reactivated, each with actor, target and time.
- **FR-010**: Sessions MUST expire after 7 days without activity and renew with activity.
- **FR-011**: Every application page, server action and API MUST require a valid session of an active member, except: sign-in, invite acceptance, authentication endpoints, health check, static assets.
- **FR-012**: The interface MUST be available in Polish and English with a switcher; a member's choice persists with their account; visitors get their browser's preference (English fallback).
- **FR-013**: The application shell MUST follow DESIGN.md: tokens, glass levels with solid fallback, Inter, light/dark/system theme, the layout for app shell, forms, buttons and tables used by this feature.

### Security Requirements

Derived from the threats to an internal tool whose accounts will control company mailboxes (account takeover means spam from company domains).

| ID | Requirement | Threat it answers |
|----|-------------|-------------------|
| SR-001 | Passwords MUST be 12 to 128 characters and MUST be checked against a known-breach list using a privacy-preserving range query (only a hash prefix leaves the server). | Credential stuffing, weak passwords |
| SR-002 | Passwords MUST be stored only as salted, memory-hard hashes; temporary passwords and invite tokens are never stored in plain text. | Database leak |
| SR-003 | Sign-in MUST be limited to 3 attempts per 10 seconds per client address, and the client address MUST come from a source the reverse proxy controls (clients cannot spoof it). | Brute force, limit bypass via forged headers |
| SR-004 | Sign-in failures MUST use one generic message for unknown email, wrong password and deactivated account. | Account enumeration |
| SR-005 | Invite tokens MUST be at least 128 bits of randomness, stored hashed, single-use, bound to one email, expiring after 48 hours, and compared in constant time. | Token guessing, replay, invite reuse for another email |
| SR-006 | Session cookies MUST be httpOnly, Secure in production, SameSite=Lax, and state-changing requests MUST be rejected when their origin is not the application. | Session theft, CSRF |
| SR-007 | Deactivation, temporary password and password change MUST revoke sessions server-side immediately; no cached session may outlive revocation. | Lingering access after offboarding or compromise |
| SR-008 | Every authorization decision MUST be made on the server against the database (the redirect layer is only a convenience). | Bypass of client-side or edge-only checks |
| SR-009 | Account events (FR-009) MUST be recorded append-only with actor, target and time, and MUST never contain passwords or tokens. | Repudiation, insider misuse of temporary passwords |
| SR-010 | Passwords, tokens and session identifiers MUST never appear in logs, error messages, URLs other than the one-time invite link, or responses. | Secret leakage |
| SR-011 | The sign-in redirect target MUST be a same-site relative path; any other value falls back to the home page. | Open redirect / phishing |
| SR-012 | The authentication secret MUST be provided through the environment and the application MUST refuse to start in production without it. | Forged sessions |

**Abuse cases to test**: brute-forcing one account from one address; spoofing `X-Forwarded-For` to dodge the limit; reusing a used or revoked invite; accepting an invite with a different email in the request; calling a Team action without a session or with a deactivated member's session; open redirect via the `next` parameter; a deactivated member keeping access through an existing session.

### Key Entities

- **Member**: a person who can sign in. Name, email (unique, case-insensitive), status (active or deactivated), must-change-password flag, preferred language, last sign-in time.
- **Session**: a signed-in browser of a member; expires after 7 days without activity; can be revoked.
- **Invite**: a one-time permission to create one member account for one email; created by a member; open, used, revoked or expired; expires 48 hours after creation.
- **Account event**: an append-only record of an invite or account change: type, actor, target, time.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A new team member goes from receiving an invite link to being signed in within 2 minutes.
- **SC-002**: 100% of application pages and APIs outside the public list (FR-011) refuse access without a valid session, verified by an automated test that enumerates the routes.
- **SC-003**: After deactivation or a temporary password, the affected member's next request is refused within 1 second (no grace period).
- **SC-004**: A burst of 10 wrong passwords within 10 seconds from one address is stopped after the 3rd attempt, in production behind the reverse proxy as well.
- **SC-005**: All pages of this feature report zero WCAG 2.1 AA violations in an automated audit, in light and dark theme, in both languages.
- **SC-006**: Sign-in completes in under 1 second at the 95th percentile for a team of up to 20 members.

## Assumptions

- The team is small (up to about 20 members); all members are equal, there are no roles.
- There is no email provider for system messages; invite links and temporary passwords are passed between colleagues directly. System email can come later.
- Two-factor authentication is out of scope by the owner's decision.
- One web container serves the application, so in-memory sign-in rate limiting is sufficient.
- The operator can open a shell in the application container (Coolify terminal) to run the create-member command.
- Account events are kept indefinitely (low volume).
- The default theme follows the operating system; dark is the reference design.
