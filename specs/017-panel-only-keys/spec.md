# 017 Keys only from the panel, AI model switchable

## Why

The owner wants every service key set in the panel and never taken from the server environment, and wants to change the OpenAI model at will.

## Decisions (owner asked for this; details decided by the agent)

1. **Panel only**: `secret(name)` reads only `app_secret`, with no environment fallback. A removed key stops the features that need it until a new one is saved.
2. **No break on deploy**: the first worker start after this release moves the keys the server environment still carries (production: `OPENAI_API_KEY`, `APIFY_TOKEN`) and `OPENAI_MODEL` into the panel.
   - Keys the panel already has are not replaced.
   - This runs once ever, behind the `env_imported` marker in `app_setting`. After that the environment is never read for keys, so it cannot bring a removed key back.
   - Each moved key gets a history entry ("OpenAI ••••abcd ← env", by "System").
   - After the move, the variables are deleted from Coolify.
3. **AI model**: Integrations → AI model.
   - The list comes from the OpenAI account (`/v1/models`), keeping text models only.
   - "Test and switch" sends one tiny request with the app's own options (Responses API, low reasoning effort, strict JSON schema). A model that cannot serve them is refused.
   - One model serves every AI feature. The default stays `gpt-6-luna`.
   - The change applies within 30 seconds in web and worker, is shown with who and when, and is recorded in the team history (`ai_model_changed`, "new ← old").
4. `OPENAI_MODEL` and the key variables stay in `compose.yaml` and `.env.example` only as that one-time starting point (useful for a fresh local database).

## Security requirements

- SR-1701: no code path reads service keys from `process.env` except the one-time `importFromEnv`.
- SR-1702: the model value is validated (a token-like id, present in the account's list, test request passed) before it is saved; it is never put into a URL.
- SR-1703: model and key changes need a signed-in member and share the outbound-check rate limit.

## Acceptance

- With the Coolify variables deleted, every AI and Apify feature keeps working from the panel keys.
- Removing a key in the panel disables its features. Setting the same variable on the server again does not bring the key back.
- Choosing another model in the panel changes the model used by drafts, classification and lines without a redeploy.
