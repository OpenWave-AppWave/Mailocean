# 016 API keys from the panel

## Why

The owner wants to add and change all service keys (OpenAI, Apify, Apollo, HubSpot, Spamhaus DQS) in MailOcean instead of in Coolify environment variables. Today a key change needs server access and a redeploy.

## Decisions (owner asked for this; details decided by the agent)

1. **Integrations → API keys**: one card per key. Each card shows:
   - its purpose;
   - where the key comes from now: saved in the panel (`••••` plus the last four characters), from the server settings, or not set;
   - who changed it and when;
   - a password field to replace it, and "Remove from the panel".
2. **The panel wins**: a key saved in the panel replaces the environment variable. Removing it makes the environment variable apply again. Existing deployments keep working unchanged.
3. **Checked before saving**: one read-only call to the provider (OpenAI `/v1/models`, Apify `/v2/users/me`, Apollo `/api/v1/auth/health`, HubSpot `/crm/v3/owners`).
   - A refused key is not saved. An unreachable provider asks the member to try again.
   - Spamhaus DQS keys only travel in DNS names, so only their shape is checked.
4. **Storage**: table `app_secret` (name, value, last4, who, when). The value goes through `encryptSecret` with AAD `app_secret:<name>:value`. The full key never leaves the server again.
5. **Propagation**: web and worker read keys through `secret(name)` with a 30-second cache. A change reaches the worker within 30 seconds, and the web process sees it at once.
6. **Who**: every member, like all settings (the team has no roles). Saves share the outbound-check limit (`mail-test:<member>`, 10 a minute). The log names the member and the key, never the value.
7. `OPENAI_MODEL` stays an environment variable (not a secret).

## Security requirements

- SR-1601: keys are encrypted at rest with the existing key ring and bound to their name; read queries outside `app-secrets.ts` never select the value.
- SR-1602: the UI and logs show at most the last four characters.
- SR-1603: verification calls go only to fixed provider hosts (no user-supplied URL), with redirects refused and a 10-second timeout.
- SR-1604: input is validated (one opaque token, 8 to 500 characters), rate-limited, and the action requires a signed-in member.

## Acceptance

- A valid key saved in the panel is used by every feature without a redeploy, and its status shows "Saved in the panel: ••••xxxx".
- A refused key is not saved, and the card says so.
- Removing the panel key brings back the server setting.
