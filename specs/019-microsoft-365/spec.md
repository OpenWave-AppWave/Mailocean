# 019 Microsoft 365 and Outlook.com mailboxes

## Why

Microsoft 365 mailboxes were refused. IMAP basic authentication is gone from Exchange Online. SMTP AUTH basic authentication is disabled by default for existing tenants from the end of December 2026 ([Exchange Team, updated timeline](https://techcommunity.microsoft.com/blog/exchange/updated-exchange-online-smtp-auth-basic-authentication-deprecation-timeline/4489835)). OAuth 2.0 with SASL XOAUTH2 works for IMAP and SMTP on Microsoft 365 and Outlook.com ([Microsoft Learn](https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth)).

## Decisions (owner's answers, 2026-12-13)

1. **One multi-tenant Entra app** for "Accounts in any organizational directory and personal Microsoft accounts", using the `common` endpoint.
   - The owner registers it once.
   - Its client ID and secret are entered in Integrations → API keys (`microsoft_client_id`, `microsoft_client_secret`).
   - The Integrations page lists the steps and the redirect URI to copy.
2. **"Connect with Microsoft"** for each mailbox: OAuth 2.0 authorization code flow with PKCE (S256).
   - Delegated scopes: `offline_access`, `IMAP.AccessAsUser.All`, `SMTP.Send` on `outlook.office.com`, plus `openid email` to learn which account signed in.
   - The mailbox address goes as `login_hint`; the account that signs in must be that address.
   - No passwords. App-only (client credentials) access is out of scope.
3. **Bulk import**: Microsoft 365 rows need no password. They wait in a queue, each with "Sign in with Microsoft", which opens Microsoft in a small window so the import page keeps its rows. The window reports back by `postMessage`, checked for the same origin.
4. **Domains**: for a Microsoft domain, MailOcean does not sign with its own DKIM key (Microsoft 365 signs with the tenant's selector1/selector2).
   - The domain page explains how to turn DKIM on in the Defender portal and checks `selector1._domainkey`.
   - SPF must include `spf.protection.outlook.com`.

## Behaviour

- Servers are fixed: `smtp.office365.com:587` (STARTTLS) and `outlook.office365.com:993`, still through the network guard.
- The refresh token is stored encrypted (AAD `mailbox:<id>:oauth`) and replaced when Microsoft rotates it. Access tokens are cached per process and renewed a minute before they expire.
- An expired or revoked sign-in (`invalid_grant`) marks the mailbox `auth_failed` (`*_oauth_expired`) from sending, reply polling or health checks.
  - A step reserved for sending is undone, never counted as sent.
  - "Reconnect with Microsoft" on the mailbox page renews it, with the same account only.
- For Microsoft mailboxes the mailbox settings hide servers, login and password; only the name, limits and signature are editable.
- Errors are explained to the member:
  - the Microsoft app is not set up;
  - the sign-in was cancelled or blocked by the organisation;
  - another account signed in;
  - the sign-in took too long or was started elsewhere;
  - Microsoft refused the app;
  - the sign-in window was blocked;
  - SMTP AUTH is off for the mailbox.

## Security requirements

- SR-1901: the state is random (192 bits), bound to an encrypted, HttpOnly, SameSite=Lax cookie named after it (path `/api/microsoft`, 10 minutes), used once, and bound to the member who started it.
- SR-1902: PKCE S256 is used. The client secret and tokens never reach the browser or logs.
- SR-1903: the redirect URI comes from `BETTER_AUTH_URL`; the callback only redirects to fixed app paths.
- SR-1904: Microsoft tokens are only ever sent to Microsoft's fixed servers. Changing servers or the login of a Microsoft mailbox is not possible.

## Out of scope

App-only access (admin consent plus Exchange service principals), shared mailboxes, and SMTP AUTH with a password for Microsoft.
