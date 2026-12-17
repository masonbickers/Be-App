# Train-r athlete profile candidate

Server base a7cdeccd, engine 1.0.9-rc.1. The main iOS source is in the existing version1.0-app mobile checkout. Build that checkout with the existing be-chatgpt-testflight profile after review. The backend worktree contains a different mobile snapshot. Never release its mobile tree as the new app.

## Reproduce the checks

From the server directory set TRAINR_MOBILE_ROOT to the absolute path to the mobile checkout with the new onboarding files and installed dependencies. Install server dependencies with npm ci --ignore-scripts --omit=dev. Use a dedicated local emulator with an empty demo database and the main mobile rules. No real OAuth or Garmin credentials are needed.

```sh
export TRAINR_MOBILE_ROOT=/absolute/path/to/version1.0-app
export FIRESTORE_EMULATOR_HOST=127.0.0.1:18736
# Run in a separate terminal with the same mobile root and Java 21
java -jar "$HOME/.cache/firebase/emulators/cloud-firestore-emulator-v1.22.0.jar" --host 127.0.0.1 --port 18736 --project_id demo-trainer-shared --rules "$TRAINR_MOBILE_ROOT/firestore.rules"
# From server with the exports above
node --test test/*.test.mjs
```

Expect five passes and zero skips. The journey uses synthetic users and a seeded authorisation code, a PKCE exchange, real MCP HTTP requests and a rules-enforced mobile SDK listener. The programme request is scripted. Human Apple consent, ChatGPT discovery and a signed iPhone run remain release gates. For engine changes run python3 athlete-engine/pack.py and npm install ./vendor/trainer-mcp-engine-1.0.9-rc.1.tgz --ignore-scripts --omit=dev, compare the installed module and rerun the tests. The prior archive stays intact.

## Controlled release

1. Compare the deployed revision to the server base. Retain intervening changes. Use the existing production deployment procedure and Garmin retention safeguards. Preserve the current endpoint, client, Apple callback, database, environment and all grants. No data migration, Firestore rule deployment, external AI key or new cloud service is required.
2. Ship the server with TRAINER_MCP_ATHLETE_PROFILE unset. Confirm the owner's authenticated list still contains the original 21 tools. Confirm an existing grant still works. Do not revoke connections.
3. Enable TRAINER_MCP_ATHLETE_PROFILE=1 only on the existing production service. The existing production project, origin, owner UID, enrolled programme canary and be-production-chatgpt client checks must all match. Confirm 24 tools for the owner, no profile tools anonymously or on other accounts. Monitor permission failures, latency and failed tool counts without recording inputs, results, tokens or account identifiers.
4. In the existing Train-r plugin at https://admin.train-r.com/mcp refresh tool discovery if needed. Approve the additional access via Apple for the existing account. Profile reads need profile:read, edits also need profile:write. The schedule and creation need workouts:read and programmes:write. Nutrition and recovery need meals:read and recovery:read. Weight and notes are separately gated by weights:read and sensitive:read plus the app switches. Check each grant individually. Never combine permissions across grants.
5. On the next main TestFlight build open Settings → Athlete profile. Save availability and a hybrid goal, leave both switches off, choose Save and plan with my AI assistant, copy the request and paste into a new Train-r chat. Confirm the saved preferences and absence of private data. Ask to change one preference, reopen the editor and verify. Choose a free week, review dates before agreeing to save once, compare two same-day workouts in Train and the returned schedule. Check restart, existing plans and historical logs. Check sharing on and off again with non-sensitive sample values.
6. Stop if another account sees private data, history shifts, duplicate sessions appear or any existing tool fails. Disable TRAINER_MCP_ATHLETE_PROFILE and confirm 21 tools, then roll back server code to the captured previous revision if needed. Keep the existing protected Garmin receiver, managed plan protections and all profile, consent, programme and receipt records. No destructive cleanup. Turning off sharing blocks future profile reads of optional fields but cannot retract data previously shared.
