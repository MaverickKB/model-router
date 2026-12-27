# Model Router

**Public beta `0.3.0-beta.1`.** This is the first public source drop. It is useful, not a production promise. Expect sharp edges. Please file issues.

An operator console and OpenAI-compatible chat gateway. Clients keep one endpoint and a stable route such as `auto` while serving models change. Operators configure engine selection, purpose routes, cloud backups, and each caller's permissions in the browser.

The interface takes visual and workflow cues from NVIDIA PAIR. Attribution and the applicable third-party license are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The project is licensed under [Apache License 2.0](LICENSE).

[Set up internal access, paid and VIP routes, media, web chat and desktop clients](docs/ACCOUNT_ROUTING.md)

## In-app help

Choose **Help** beside the connection indicator or on the sign-in screen. The guide opens in a separate tab, so a draft, invitation or newly issued key stays in its original tab. Bookmark a topic by selecting its heading in the guide navigation. Search works locally.

| Audience | Path on your router | Tasks |
| --- | --- | --- |
| Administrators | `/assets/help/admin.html` | Connect engines, invite users, reset access, set limits and diagnose requests |
| Account holders | `/assets/help/portal.html` | Activate an account, chat, check usage and connect apps |
| Mac users | `/assets/help/mac.html` | Set up on Apple silicon, connect and recover access |
| Windows users | `/assets/help/windows.html` | Extract a personalized download, install and recover access |

The built site serves these guides from [public/assets/help](public/assets/help). Include the directory and its styles and script when deploying assets. Each guide is public and contains no account data. See [device setup and site-specific guides](docs/ACCOUNT_ROUTING.md#publish-a-windows-walkthrough).

## Install

Requirements: Python 3.11+, uv, Node.js 22.12+ and npm.

```sh
git clone https://github.com/MaverickKB/model-router.git
cd model-router
uv sync --frozen
npm ci
npm run build
uv run uvicorn gateway.app:create_app --factory --host 0.0.0.0 --port 8680 --no-proxy-headers --no-access-log
```

Open `http://<this-host>:8680` from the machine you actually use. Bind `127.0.0.1` instead of `0.0.0.0` only if you want loopback-only access.

A fresh installation does not require an operator key. Trusted local/private sources can manage the console until the owner turns **Operator sign-in** on in Settings. That switch is off by default; enabling it is how you protect access. If sign-in is on and no key exists yet, the first save or **Generate replacement operator key** creates one (`state/operator-bootstrap.key` only when that path is used). Browser sessions persist across service restarts. Start with an independent state directory by setting `MODEL_ROUTER_STATE`.

### Connect your first app

1. In **Overview**, select **Connect engine**. Give the server a name and enter its OpenAI-compatible base URL, usually ending in `/v1`. Check for a model list. If the server cannot respond, correct the address and save again. Under **Engine capabilities and limits**, declare tools and streaming if your server supports them and the catalog omits them. Choose permitted models explicitly for cloud providers.
2. Check **Overview** for a ready text route. The default `auto` route follows local models. Open **Routes → Details** to change the destinations or add a route.
3. Choose **Connect a caller**, enter the app name, select one route and create the policy and key. Cloud access requires a separate choice. Copy the base URL, model (route name) and API key into the app. Save the key now. The console displays it once.
4. Send a message **from that app** with the dialog open. Check for the matching successful request. **Routes → Test a policy** sends a real request directly under the selected permissions. It can consume tokens and skips the app’s credentials.
5. For a denial, open **Traffic → Denied**, select the request and check which key or network matched. Confirm the app’s URL, route and key before changing permissions. An optional key still requires a policy that grants access. **Callers** lists permission policies separately from observed devices. **Settings → Access** controls the default policy for requests without a key. A change there can affect every unkeyed app.
6. Use **Overview → Manage → Pause new requests** for planned maintenance. Existing work continues. New requests need another eligible engine or may wait or fail according to the route. Choose **Resume new requests** to restore admission.

**Traffic** lists recent attempts, including denials. **Usage** counts token-bearing work over the selected UTC period. New console tests have a separate usage entry. Older totals may include console tests under the source device.

## Hot reload on POSIX

Run a single serving process per state directory. Start with `.venv/bin/python -m gateway.serve --host 127.0.0.1 --port 8680` for loopback access. Choose the interface explicitly for LAN use. In **Settings → Updates**, click **Reload router** to load the installed code, or send SIGHUP to that process. A systemd service can use `ExecReload=/bin/kill -HUP $MAINPID`. Submit a reload only after validating the new installation. Keep the previous build available for rollback.

While a reload is pending, the current process continues accepting requests until HTTP, WebSocket and native work have finished. During the drain, new HTTP responses ask clients to close the connection after receiving the reply. Continuous traffic or an open connection that has yet to finish its headers can delay the reload indefinitely. The same listening socket queues new connections during the brief process replacement. Clients with tight timeouts may need to reconnect. The operator endpoint `GET /api/v1/reload` reports availability, pending state and the running generation. The generation changes after replacement. Direct Uvicorn launches omit this control.

The Routes map counts requests by router stage. Waiting can include time before upstream headers arrive. Running indicates an upstream response in progress. An engine may sample decoding separately. The console keeps the latest 20 orphaned requests within the history retention window visible for review. Ownership follows the entire response lifecycle, including recovery waits.

## Identify actual callers

Open **Overview → Active** to identify live sessions and automation jobs under each source. [Caller identity and Hermes setup](docs/CALLER_IDENTITY.md) covers the request headers, local process evidence and search.

The Callers page groups observed connections by direct source address, separately from permission policies. Expand a source to inspect its application and transport observations. A source can represent several processes or devices behind a proxy; it does not establish a person's identity. Observations retain their identity across source-port, authentication and recognized software-version changes. Their latest request supplies the displayed permission evidence. Existing duplicate observations are consolidated on upgrade, while historical request events retain their original evidence.

A policy's existence does not claim an agent is connected. Optional-key connections show the direct peer, client library and version, runtime hints, request count and recent source ports. An optional `X-Router-Caller` or `X-Client-Name` label is self-reported evidence. Keys select permissions and may be shared by several callers. Forwarding headers and application labels never grant access. Console route tests identify the console explicitly.

When every eligible destination lacks a required capability, the router returns HTTP 400 with `unsupported_capability` and names the missing request features. Check the engine's capability settings or select a compatible route. Temporary engine or capacity failures remain HTTP 503. Request details in the console retain each destination's rejection reason.

An unrecognized route or model name returns HTTP 404 with `model_not_found`. Use `GET /v1/models` to find the names available to the caller. Existing route and model permissions still apply. In request history, authentication and permission refusals are **denied**; an unknown name or unsupported capability is **failed**. Both remain visible under Errors.

## One engine, many addresses

Name each API once. Engine settings holds the editable name, preferred request URL and aliases. The engine row shows a configured hostname when available. To combine duplicate LAN, overlay, loopback or DNS rows, expand a row and choose **Merge duplicate engine**. Select the surviving engine, preferred URL and credential. Explicit route and caller references follow the surviving engine. Rediscovery of any saved alias returns that same engine.

A merge preserves the surviving engine's model policy and limits. It requires both engines to have finished active requests. Requests use the preferred URL; aliases do not count as extra capacity or independent backups.

## Compare engines after a change

Each completed request records how the engine that served it performed: time to the first streamed chunk, stream generation rate in tokens per second, non-stream response time, and completion tokens (reported by the engine or estimated from chunks). `GET /api/v1/performance?hours=24` groups the last 1 to 168 hours of request history by engine and model, with served and failed attempt counts, median and 95th-percentile timings, and whether the model is still in the engine's catalog. A replaced model keeps its own row beside its replacement, so a model or hardware swap can be judged from its numbers. Only timing and counts are stored, never prompts or responses.

## Access is optional

**Settings > Updates** reads public GitHub releases for this repository. No GitHub account or token is required. Checking never installs. **Install update** is one explicit click: it refuses a dirty tree, checks out the published tag, rebuilds, and restarts. Turn the check off if this install should not contact GitHub.

**Settings > Access** controls operator sign-in and the optional default policy for unkeyed callers. Fresh installs start with sign-in off. The owner turns it on when they want to protect management access. Caller-key requirements belong to each route, so local and cloud routes can be mixed in one installation without a global access switch.

When operator sign-in is off, configured trusted source networks can manage the console through its canonical URL or loopback tunnel. Same-origin checks still protect browser writes. `MODEL_ROUTER_PUBLIC_URL` declares the canonical external URL. Keep sign-in enabled when exposing an administrative listener beyond trusted operators.

For each route, the operator can require a caller key or leave it open to unkeyed traffic. A matching source-specific policy takes priority, then the selected default policy. Without either policy, the connection is still observed and can use only routes whose gate is open. A supplied valid key selects its own policy and can be reused across callers. An unusable key header is observed as an unassigned connection but follows the same source, default, or transient routing identity as a request without that header. It can use open routes and is rejected by routes that require a key. Route and model permissions still apply. One exception: when user accounts and device pre-registration are both on, a registered direct source address is identified as its account before the source and default policies are consulted and is treated as key-present, whether or not the request carries an unusable key header; see the dev-mode paragraph under "User accounts (optional)".

Enabling sign-in keeps the current browser signed in. Generating a replacement operator key preserves this browser, revokes other operator sessions, and leaves all agent keys unchanged. Upgrades materialize the former global caller-key setting onto each existing route, so an installed access policy is not silently changed.

Settings identifies installations upgraded from the earlier schema and shows the saved access and discovery mode separately from unsaved edits. Inherited broad inspection and automatic registration stay enabled until you choose otherwise. With sign-in off, everyone using the trusted management boundary shares administrative authority. Scoped endpoint registration also remains open, independently of scheduled sweeps; automatic registration determines whether new endpoints become engines.

### User accounts (optional)

User accounts are off by default. When an administrator enables them, a person's API key (prefixed `mru_`) authenticates as that person's account and receives exactly the access of the account's level: allowed routes, engines, models and cloud access. Such a key never widens access, is refused while accounts are disabled, and stops working between attempts as soon as the account is suspended or its level changes. The Callers page shows account connections named after the account and key, with permissions attributed to the account rather than to a caller policy.

Operators manage accounts through `/api/v1/accounts`. The walkthrough is: save a level in the configuration (`account_levels`), create an account with `POST /api/v1/accounts {"username", "name", "level_id"}`, hand the person the activation link from the 201 response, then enable user accounts. The link is shown once, expires after 72 hours, and carries its token in the URL fragment; `POST /api/v1/accounts/{id}/activation` issues a replacement (a password-reset link for an active account) and invalidates the previous one. Every step works while accounts are still disabled, so an installation can be prepared before the switch is turned on; the link only activates once accounts are enabled. `PUT /api/v1/accounts/{id}` renames an account, moves it to another level, or suspends and re-enables it (suspension signs the person out of the portal and refuses their keys between attempts); `DELETE` removes the account with its keys, sessions, devices and usage. `GET /api/v1/accounts` lists each account with its key and device counts, activation state and current-window usage; `GET /api/v1/accounts/{id}` adds the key list and seven days of usage windows. Re-enabling an account that was suspended before it ever activated returns it to pending and voids the link issued before the suspension, so a fresh activation link must be issued. A request still in flight when its account is deleted records no usage afterwards. Responses carry ids and counts only, never password verifiers, key material or activation tokens after issue. Operators can also manage accounts in **Settings → Accounts**.

**Device pre-registration (dev mode)** is a second switch, off by default and inert unless user accounts are also on. Less secure: a registered source address can use key-gated routes without an API key, limited to that account's level. Direct connection address only — forwarding headers are ignored. Leave off unless you need it. When both switches are on, an account holder registers a device in the portal by its single IPv4 or IPv6 address (no CIDRs; loopback means every process on the router host; at most 10 per account, each address registered once across the whole router). A request from that address is then identified as that account with the key present, receives exactly the level's routes, engines, models and cloud access, and counts against the level's token budget and concurrency limit, so the path can never exceed what the same person's key already gets. A registered address takes precedence over an administrator source policy covering the same host; `GET /api/v1/state` warns with the policy and network each device overrides, `GET /api/v1/devices` lists every device with its account and the policies it shadows, `PUT /api/v1/devices/{id} {"enabled": false}` disables one without deleting it, and `DELETE /api/v1/devices/{id}` removes it. An unusable key header from the registered address (the placeholder key many OpenAI-compatible clients always send) does not change this: the request is still identified as the device, while a valid `mru_` account key is resolved, or refused, before the device is consulted. A disabled device, a suspended account or a missing level falls through to the ordinary source and default policies rather than refusing the host, and turning either switch off makes every registration inert without deleting it. Keep the documented `--no-proxy-headers` server command: only the direct TCP peer address can match a device.

Back up the database and its matching external encryption key. Restore that key before starting a restored database. [Credential backup and restore](docs/THREAT_MODEL.md#back-up-and-restore-credentials) explains the key location, consistent SQLite backups and the effect of losing the key. Back up before upgrading: the schema moves forward on first start, and an older release does not read a newer database.

**Console walkthrough.** Settings › Accounts is the operator's page for all of this. The saved-state summary at the top says whether user accounts are on, how many levels and accounts exist (and how many are still pending activation), and the portal address people should open. Below it, the "User accounts" switch enables the feature; the "Allow device pre-registration (dev mode)" switch only appears once the draft has accounts on, and both are saved together with the portal session length. Levels are added and edited in a dialog that mirrors the caller-policy editor (allowed routes, engines, models, cloud and direct-model access) plus a token budget (a number of tokens per 1-hour, 24-hour, 7-day, 30-day or custom window) and a maximum number of concurrent requests, each of which can be left unlimited. Removing a level that accounts still use opens a dialog that moves those accounts to another level first and then saves the configuration without it, because the router refuses to drop a referenced level. "Invite user" asks for a username, an optional display name and a level, and shows the activation link exactly once with a Copy button; while accounts are still off the dialog says so and the link starts working once they are enabled. Opening an account row shows its usage for the current window and the last seven days, lets the operator rename it, move it to another level, suspend or re-enable it (a pending account must activate through its link first), issue an activation or password-reset link, revoke its keys, disable or remove its registered devices, and remove the account with everything it owns. A "Registered devices" list appears whenever device pre-registration is saved on or rows exist, naming the source policy each device takes precedence over and offering Disable and Remove; while the switch is off the list says the rows are inert. On the Routes map, account connections are grouped in an "Accounts" tray under their account name rather than resolved against permission policies.

### User accounts and limits

Each level can carry a token budget (`max_tokens` per `window_seconds`) and a maximum number of concurrent requests; either or both may be left unlimited. Limits apply to account principals only. Configured caller policies and unkeyed connections are never metered or limited. Limits are checked after routing has chosen candidates and before anything is sent to an engine. A refused request receives HTTP 429 with an OpenAI-style `rate_limit_exceeded` error whose `code` is `token_budget_exceeded` or `concurrency_limit_exceeded`, a `request_id` that matches the request in the Activity rail (status `limited`), and `Retry-After` when a budget caused the refusal.

Budgets use fixed windows aligned to the clock: an hourly window starts on the hour. A request is refused when the tokens already used in the current window plus the tokens reserved by requests still in flight have reached the budget. The request that crosses the line is allowed once, so a small request near the limit is not refused for a large reservation it does not need. Each admitted request reserves its estimated prompt size plus the caller's `max_tokens` (else `max_completion_tokens`, else the route's default, else 1024) until it finishes. That reservation bounds how far concurrent requests can overshoot: per in-flight request, at most the difference between its actual completion and its reservation. Callers that send `max_tokens`, routes with a `max_tokens` default, and a concurrency limit on the level make budgets precise. A window boundary permits one burst of up to twice the budget across the two windows.

Counts come from the engine's `usage` report. For streamed requests from account principals the router sets `stream_options: {"include_usage": true}` on the upstream request, and a caller cannot turn that off. The engine then ends the stream with one extra chunk that carries `usage` and an empty `choices` list, the standard OpenAI shape, which the router forwards unchanged. Clients built on OpenAI SDKs handle it; raw SSE consumers should expect it. If an engine rejects `stream_options`, add `stream_options` to that engine's unsupported parameters and the router falls back to an estimate from prompt bytes and stream chunks, shown with a `≈` prefix. Cancelled and interrupted streams are charged from the usage report when it already arrived, otherwise from the estimate. Usage rows hold token and request counts only, never prompts or responses.

Limits are enforced per router process, exactly like engine capacity. A multi-process deployment enforces each process's share independently.

### Customer-facing model names

In **Routes**, edit a route, turn on **Show only the route name** and save. Give the route a customer-facing name and description. Clients can keep that name as engines, models and fallback choices change. The switch starts off on every route.

A protected route uses its name for chat and completion metadata, streaming responses, the model receipt header and the user's usage breakdown. The router drops the engine header, fingerprints and upstream error details. Operators still see the actual destination in Traffic and Usage. Prices use the actual model. Protected history keeps its route label after a switch is turned off. Matching historical usage without a recorded route appears as **Other usage** while protection applies.

For callers with this route, matching primary and fallback model IDs are excluded from direct discovery and direct requests. A broad selector can cover the entire catalog. Check each customer's route permissions, disable unnecessary direct access, and review other routes that reach the same engines. This option controls router metadata. Generated text, tool arguments, custom results and operator-written descriptions can still name models.

### Account billing

Open **Settings → Billing**. Every account starts with billing off. Level limits still apply, and all keys and registered devices on an account share its balance.

1. For monetary plans, save input and output prices per million tokens at the bottom of the page. Use an exact model ID or a pattern. Include fallback models. A missing price or mismatched currency blocks that model for monetary plans.
2. Choose a user under **Account billing**. Metered API accrues charges after use. Prepaid sells a fixed allowance. Subscription grants a fresh allowance per paid month. Select money or whole tokens for the last two options and set the purchase price separately. Disable checkout on a plan for manual billing.
3. Save the plan. Prepaid and subscription access start empty. Use **Record manual credit** with a unique receipt reference for offline payments. A manual subscription covers 30 days. Changing a plan closes its prior balance and paid period, so settle outstanding amounts first.
4. In the portal, users see the balance, active reservations and recent transactions. They can purchase credit, pay whole cents of metered charges, subscribe and cancel renewal. Any paid period remains usable through its end. Subscription credit expires without rollover. Suspended users can have their renewal canceled by an operator.

The router reserves estimated input plus the requested maximum output per active request. With no output limit supplied on prepaid or subscription requests, the router uses up to 1,024 output tokens subject to remaining funds. It settles against reported counts or labels estimates when the engine omits counts. Amounts use the rates saved when the destination was selected. Posted debits are capped at available prepaid funds. The operator bears any excess when estimates fall short. Use one process per state directory and keep the database and encryption key backed up separately.

#### Optional hosted payments

Online checkout starts off. Check provider minimum charges and use a supported two-decimal checkout currency (USD, EUR, GBP, CAD, AUD, NZD, CHF, SGD or HKD). Use an isolated installation for test or sandbox payments because they grant usable credit there.

1. Require operator sign-in, secure the portal with HTTPS, and keep management routes private. In **Online payments**, choose Stripe (default) or PayPal and enter the public HTTPS origin without a path.
2. Register the displayed webhook URL and event list with that provider. Permit external POST requests to that callback, preserving the raw request body and signature headers. Stripe needs a secret key and webhook signing secret. PayPal needs a client ID, client secret and webhook ID. For PayPal subscriptions, supply the ID of an active matching monthly plan with unlimited regular cycles, no trial, no setup fee and no extra tax.
3. Save the credentials, enable online checkout and verify a purchase and renewal in the provider's test environment. Before using live payments, configure live credentials and callbacks on the production router. Saved secrets are encrypted. Changing the selected provider affects new purchases. Keep both sets of callbacks and credentials working until existing subscriptions have ended.
4. A verified payment updates the account. Returning to the portal alone grants nothing. Refresh the balance after confirmation. If a request timed out, resume the same checkout. Before closing a pending checkout manually, verify in the provider dashboard that it expired or was voided without payment. Review refunds, disputes and taxes separately with the provider. The router does not automate those adjustments.

See [Stripe subscription events](https://docs.stripe.com/billing/subscriptions/webhooks), [Stripe signature verification](https://docs.stripe.com/webhooks/signature), [PayPal subscriptions](https://developer.paypal.com/docs/api/subscriptions/v1/) and [PayPal webhooks](https://developer.paypal.com/docs/api/webhooks/v1/).

### Self-service portal

The portal is the account holder's side of user accounts, served from the same build as the console at `/portal` and backed by `/api/v1/portal/…`. A person opens the activation link the administrator handed over, chooses a password (12 to 256 characters, anything except their own username) and is signed in; that one use consumes the link, and a refused password leaves it usable. Afterwards they sign in with username and password. Signed in, `GET /api/v1/portal/me` shows their account and level: the routes the level allows and whether each is ready right now (the same answer `/v1/models` gives their keys), model and cloud permissions, the token budget and concurrency limit with current-window usage, their keys, and the connections recently seen using their keys. They can create named API keys (`POST /api/v1/portal/keys`, up to 20 per account; the key is shown once and works on `/v1` exactly as the level allows), revoke a key, change their password (`PUT /api/v1/portal/password`, which signs out every other browser and leaves API keys untouched) and sign out.

Portal sessions are separate from operator sessions: a different cookie (`router_portal`), a separate table and no shared authority in either direction, so a portal session cannot reach the management API and an operator session cannot reach the portal. Every portal write requires a same-origin request. Sign-in, and the current-password check of a password change, is bounded per source address and per username; an unknown username, a wrong password and a not-yet-activated account all receive the same answer, and a suspended account is reported only after its correct password. Suspending an account or issuing it a password-reset link signs it out everywhere. While user accounts are disabled every portal endpoint answers 403 except `GET /api/v1/portal/status`, which reports only the switches; existing sessions resume when accounts are enabled again. `me.devices.observed` always lists the connections recently seen using the person's keys or registered devices, scoped to their own account; `me.devices.registered` is a list only while device pre-registration is on (null otherwise), and `POST /api/v1/portal/devices {"address", "name"}` / `DELETE /api/v1/portal/devices/{id}` register and remove the person's own devices, answering 404 while the switch is off. Each registered row says whether it shadows an administrator source policy.

**Invite a user.** Accounts are invitation only. Under **Settings → Accounts**, enable user accounts, create a level, choose its routes and set a token budget and request limit if needed. Choose **Invite user**, enter a username, select the level and choose **Create invitation**. Share the link privately. Without a mail server, use **Copy link** to paste it into a private message or **Show QR code** for the recipient to scan. **Share** opens the device share sheet where supported. The link works once, expires in 72 hours and lets the recipient choose their own password. A replacement invalidates the previous link. Returning users can choose **Sign in to your account** or visit `/portal`.

**Optional email delivery.** Open **Settings → Accounts → Email delivery (SMTP)**. By default the router sends no mail.

1. Enter the router address your users can reach, such as `https://router.example.org`, without `/portal`. This address also applies to copied links and QR codes. It does not configure DNS, certificates or a reverse proxy. For a TLS proxy, set `MODEL_ROUTER_PUBLIC_URL` to the same HTTPS origin. Keep the operator console private.
2. Enter the SMTP server, sender email and encryption mode. The usual ports are 587 for STARTTLS and 465 for TLS from connection. Enter the SMTP username and app password if required. A relay accepting encrypted connections without login can use blank credentials.
3. Choose **Save email settings**. Enter a test recipient, choose **Send test email** and check their inbox. The test contains no account link. You can test before enabling automatic delivery.
4. Turn on **Email invitations and password resets** and save. Enter each recipient's email in **Invite user** or open an existing account and save its address. Changing an address cancels outstanding links. Uncheck the email option for a one-off manual handoff. Missing addresses and disabled accounts use manual sharing.
5. The link dialog reports whether the mail server accepted the message. If delivery fails, use that same link. Issuing a replacement invalidates it. Lost-authenticator recovery always uses a manual handoff.

**Add two-step verification.** In the portal's **Account** tab, connect an authenticator app. Scan the QR code or enter the setup key, then confirm with your password and a fresh six-digit code. Store the single-use recovery code somewhere safe. Using it with your password signs out other browsers and removes the lost authenticator. Set up a replacement right away.

**Help a user sign in.** In **Settings → Accounts**, find the user and open their account. **Issue password-reset link** signs them out and keeps their authenticator and API keys in place. If both their app and recovery code are lost, verify their identity separately. Open **Lost authenticator and recovery code** and confirm with your operator key. Give the resulting 15-minute link privately to that user. Redeeming it changes their password and removes the old authenticator. Revoke compromised API keys separately.

**Before external access**, finish setup on a private connection, enable operator sign-in, configure `MODEL_ROUTER_PUBLIC_URL` with the correct HTTPS origin and keep administration private. Limit the public proxy to the portal, its assets and portal API. Keep device pre-registration off. Configure key requirements separately on each inference route you intend to share. An invitation controls portal membership only.

**Connect an app.** Open the activation link and choose a password. Under **API keys**, name the app and select **Create key**. Copy the key, base URL and a ready model name into the app. Save the key securely before selecting **I saved the key**. Send a short request, then open **Usage** and select **Refresh usage**. Match the key name and short ID to its request count. If a key is lost, create a replacement, update the app, verify its first request and revoke the old key.

**Read the budget.** Every key on your account shares its limits. Available tokens exclude both finished usage and reservations for active requests. A reservation is an estimate that the router adjusts when a request ends. If all slots or remaining tokens are held, check again when work finishes. If the budget is spent, wait until the displayed reset. An unlimited account still shows usage. History periods use UTC calendar days, independent of the budget window. Change the period to compare totals by key and model. Usage reports estimate costs at current prices. The Overview balance shows posted charges.

**Manage access.** Devices shows recent connections and, when enabled, device registration. Account lets you change your password or sign out. A password change signs out other browsers and keeps your API keys working.

## Discovery belongs to the application

Fresh installations have automatic discovery, automatic registration, and mDNS disabled. Settings selects targets, complete TCP ranges, attempt rate, address budget, and sweep timing. `8000-8100` is the initial editable range; `1-65535` enables full TCP coverage.

The portable TCP scanner needs no external binary or packet privileges. It inventories open ports without sending application payloads. HTTP catalog inspection runs on explicitly approved ports, or across every open port when **Inspect all open ports as HTTP** is enabled. Choose that broader mode only for services which can safely receive HTTP requests. Every observed open port remains visible, including unverified and credential-protected surfaces.

Discovery and admission are separate switches. Automatic registration trusts recognized endpoints in the selected scope to receive client requests. With it off, discovered catalogs remain available for operator connection. Every admitted engine still passes client permissions. The Discover action creates an identifiable job; Network shows progress, incomplete responses, failures, and cancellation.

Optional adapters:

```sh
uv sync --frozen --extra discovery
```

This enables loopback-listener inventory through psutil and scoped `_model-serving._tcp.local.` announcements through zeroconf. The Nmap scanner is separately installed and selected in Settings. Missing dependencies and denied inventory permissions appear as errors or warnings. [Architecture](docs/DESIGN.md) explains worker ownership and the external-worker option.

## Protocol and operating scope

Chat transport supports `/v1/chat/completions` and `/v1/completions`, including streaming, tool and image message payloads when the selected model declares those capabilities. Catalog adapters support OpenAI-compatible and native Ollama metadata. Observed speech, embedding, transcription and image-generation surfaces remain visible in Network, labelled as inventory when chat routing is unavailable. A dedicated [paid speech route](docs/ROUTE_OPTIONS.md) supports WebSocket delivery with explicit grants.

The current service is one process. Requests have admission limits and explicit connection ownership; restarts interrupt in-flight work. Multi-process admission and high availability require further work. A catalog proves advertisement, not inference success. Per-user memory injection also remains open work.

The versioned management API is `/api/v1`; `/api` remains an installed-client alias. OpenAPI is at `/openapi.json`.

## Verification and review

```sh
uv run python -m pytest -q
uv run ruff check gateway tests
npm run test:ui
npm run build
```

Tests use controlled HTTP services, loopback sockets and scanner-process fixtures. They do not initiate LAN scans, exercise a real cloud account, establish visual acceptance, or authorize deployment. [DESIGN.md](docs/DESIGN.md) records ownership and flow. [THREAT_MODEL.md](docs/THREAT_MODEL.md) records the access, discovery and credential assumptions.

## Contributing

Issues and pull requests are welcome. Start with the focused tests for the area you change, then run the complete verification commands above. Keep endpoint addresses, provider credentials and runtime state in local configuration; do not commit them.


## Optional extras
Nothing here is required. The router runs unchanged without any of it.
- [Origin policy](docs/ORIGIN_POLICY.md): per-origin privacy marking, metadata stripping, route/path allowlists and a maintenance gate. Off unless a policy file exists.
- [Example origin policy](examples/origin_policy.example.json): placeholder values to copy.
- [Tag resolvers](gateway/origin_resolvers.py): static-CIDR default, optional Tailscale plugin, or your own callable.
- [Gate toggle script](scripts/origin-gate.sh): POSIX `sh` helper to turn a maintenance flag file on or off.
