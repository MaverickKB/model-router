# Changes

## Unreleased

- The Usage caller table is grouped by identity, not by address: an account is one row, an operator-named machine is one row even from several addresses, a reported hostname or tailnet login names the rest, and only unnamed sources keep their own row with the address as secondary detail. An account row also shows what was spent through its keys and registered devices.
- Usage is a first-class element for every caller. A new Usage tab shows totals for today, 7 days, 30 days and all time, a per-caller table, a per-model table and account rows. `GET /api/v1/usage/summary` serves the same report to an operator, and `GET /api/v1/usage/me` lets any caller read its own numbers by account session, account key, client key, origin or source address. Counting is unchanged and still never gates a request.
- Every request now records the served model, so a price table can match what actually ran: new `model_usage` and `key_usage` ledgers, `Settings › Billing` prices per million prompt and completion tokens, and an estimated charge per caller, per model and per account. Estimated tokens are priced at the completion rate and reported separately. A model without a price is counted as unpriced, never dropped.
- The client portal gains a Usage tab and `GET /api/v1/portal/usage`: the signed-in account's own history, per-key split, per-model split, current window and estimated charge. The admin account detail gains the same history.
- Accounts can be enabled without changing shared access: unkeyed callers keep their current routes, and enabling only makes account keys and the portal available. Device pre-registration stays a separate switch.
- Callers › Token usage records per caller source for today, 7 days, 30 days and all time, with prompt, completion, estimated and charged-request breakdowns. The ledger is seeded from retained request history on first start and is separate from per-principal budget accounting.
- Request history reads use an index on event time, so the operator state endpoint no longer scans the seven-day event table on every poll.
- Traffic shows the full token charge for each request, prompt plus completion, matching the request dialog and the usage report. Requests recorded before usage counting show their output-only count.
- Completed requests record the serving attempt's timing and output size in request history: upstream time, time to the first streamed chunk, generation time, completion tokens (reported or estimated) and tokens per second for streams. No content is stored and no request is altered to measure it.
- `GET /api/v1/performance?hours=N` summarizes request history per engine and model: served and failed attempts, median and 95th-percentile first-chunk and response times, median stream tokens per second, and whether the model is still in the engine's catalog.
- Expanded engine cards show a Performance section per model with a 1h/24h/7d window, so a replaced model's numbers sit beside its replacement; the request dialog shows the served attempt's first chunk, generation rate and completion tokens.

## 0.3.0-beta.1

Initial public beta. Not a production guarantee.

- Discovery TCP coverage includes HTTP-inspection ports, so catalogs on 11434 or 8888 are found even when the range is 8000-8100. The Model services list only shows catalogs that published models.
- Settings › Updates can check GitHub releases and install a published tag with one operator click. Checking never applies; apply refuses a dirty tree and restarts after a successful checkout.
- Fresh installs leave operator sign-in off. An operator key is created only when the owner enables sign-in or sets `MODEL_ROUTER_ADMIN_TOKEN`.
- Schema v5: account levels and account settings (disabled by default); account storage.
- Account keys (`mru_`) authenticate as level-derived principals: exact level access, refused while accounts are disabled, re-derived before every attempt (a policy change between attempts is reported as a denial); account callers observed by id and grouped on the routing map.
- Account token budgets and concurrency limits enforced before upstream send: fixed windows with in-flight reservation, 429 `rate_limit_exceeded` bodies with `Retry-After`, the `limited` request status, forced `stream_options.include_usage` on streamed requests, and metadata-only usage rows that survive restarts.
- Operator endpoints for accounts (`/api/v1/accounts`): create with a one-time activation link, rename, reassign level, suspend and re-enable, delete with cascade, revoke a user key, and read per-account usage; `/api/v1/state` reports accounts per level.
- Self-service portal API (`/api/v1/portal`): activation links set the password and sign in, username/password sign-in with separate `router_portal` sessions, `me` with level, route readiness, usage, keys and observed connections, user-created API keys shown once, and password change that signs out other browsers; `/portal` serves the console build for the portal page.
- Optional device pre-registration (dev mode, off by default, inert unless accounts are on): a registered direct source address is identified as its account with the key present, receives exactly the level's access and limits, outranks an administrator source policy for that host with a warning naming the policy, and falls through to ordinary policy when disabled, suspended or switched off; portal `/api/v1/portal/devices` and `me.devices.registered`, operator `/api/v1/devices` list, disable and delete.
- Self-service portal page at `/portal` (same build as the console): activation from the link, sign-in, overview with route readiness and usage meter, one-time API key display with a paste-ready snippet, observed devices with registration shown only while pre-registration is on, password change and sign-out; never requests operator state.
- Settings › Accounts in the console: the accounts and dev-mode switches with session hours, level editor with token budget and concurrency limits, account creation with a one-time activation link, per-account detail (rename, level, suspend, links, keys, devices, usage) and the registered-device list; the Routes map groups account connections in an Accounts tray.

## 0.3.0

- Observed caller connections, source addresses and identification evidence, separate from permission policies; console tests keep their own identity.
- Cancellation-safe request history and upstream cleanup; text maps exclude speech-only catalogs.

- One engine identity with editable name, preferred URL, saved aliases and explicit transactional merge of references and selected credentials.
- One caller policy with optional shared, agent, machine or person labels; existing optional access and keys stay intact.
- Live caller/route/engine map with reviewed click-to-link edits, effective permission paths, precise forms and active request metadata.
- Targeted engine catalog refresh after add/edit, without refreshing unrelated providers.

- Optional operator and client authentication in Settings, with access-preserving migration and persistent sessions.
- First-use setup is available on local or private connections before the first completing owner action, then returns to the configured operator authentication boundary.
- Saved access/discovery summaries, retained-setting notices after upgrade, and matching database/encryption-key backup guidance.
- Encrypted provider credentials, salted key verification, bounded management requests and login attempts.
- Program-owned portable discovery, explicit HTTP inspection/admission, identifiable jobs, cancellation and paginated inventories.
- Catalog adapters, typed routing boundaries, response limits and explicit admission ownership.
- Focused UI modules, interaction coverage, versioned management API and operational documentation.
- Route-level caller-key gates for local or cloud routes, with observation before authorization and visible unassigned callers.
