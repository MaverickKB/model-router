# Identify a busy caller

Open **Routes** and choose **Map**. Each busy host shows a row per request. **Running** marks work in progress. **Waiting**, **Routing** and **Recovering** describe the other live states. Select a row for its full session, job and process details when available. Select the host for access and past observations. A finished request drops off on the next successful refresh. **Idle** means the router has no live requests for that source. **Unknown agent** means the request lacks an agent or service name.

In **Overview**, choose **Active** above Request history. Each machine lists its live callers. Select a caller to see just its requests, then open a request for full identifiers. The two counts show calls currently in progress and calls in the loaded history. History includes the latest 100 requests, older requests still in progress, and up to 20 recent orphaned records. A long-running request appears once.

**Traffic** searches full session IDs, conversation IDs, profiles, job IDs, job names, process IDs and services. Click a caller to inspect its reported details, direct peer and permission policy. Scheduled runs share a row by job and profile. Each run retains its own session in the request details. **Callers** shows retained observations, which include model listings and failed authentication attempts.

## Send identity with a model request

Choose a short stable application name. Send only identifiers safe for operators to retain. Keep the same session ID across calls within one conversation and give concurrent conversations distinct IDs. Example HTTP headers for a scheduled task follow.

```http
X-Router-Caller: Indexer
X-Router-Profile: library
X-Router-Platform: cron
X-Router-Job-Id: daily-index
X-Router-Job-Name: Update library index
X-Router-Session: run-20261217-1
X-Router-Pid: 4182
```

All fields are optional. Use printable ASCII, up to 100 characters for the app and 180 for other labels. Send each field once. Use a decimal PID. Auxiliary calls can use `X-Router-Conversation` when only a logical conversation is known. Keep prompts, secrets, bearer tokens and login session cookies out of these fields. The router records labels separately from access and accounting, and does not pass them to upstream chat engines.

## Enable the Hermes plugin

Copy `integrations/hermes-router-identity` into each participating Hermes home under `plugins/`. Merge the settings below into that home's configuration. Keep the existing enabled plugins and change the example origin to the router's scheme, hostname and port. Include each trusted router alias you actually use. Origin entries have no API path.

```yaml
plugins:
  enabled:
    - hermes-router-identity
  entries:
    hermes-router-identity:
      settings:
        origins:
          - http://router.example:8680
```

On each matching router provider, add the following fields alongside its base URL for clients such as auxiliary calls that bypass the main turn middleware. Set the profile label to the owning profile. Remove these fields if the provider is repointed elsewhere.

```yaml
extra_headers:
  X-Router-Caller: Hermes
  X-Router-Profile: library
session_affinity_header: X-Router-Conversation
```

Reload the gateway plugins and start fresh client processes to pick up changed configuration. Verify a real turn and a scheduled run in Traffic. The plugin reads the current run's profile, platform, session, PID and scheduler context on each request. It recognizes legacy timestamped cron session identifiers when a job context is unavailable.

## Evidence and limits

Reported fields are client claims. A client can omit them or supply a misleading label. Linux also checks same-address local inference connections against the live reverse TCP socket and a process descriptor owned by the router's OS user. When available, process name, PID and systemd service identify the immediate connection owner. A gateway or proxy can own many sessions. Correlate the session and job IDs with its records. Other machines must report their own identity.

Unknown agent means the router lacks an application or service name. Old requests retain the evidence available when they were recorded. Access checks continue to use the established key, account, device and network policies.
