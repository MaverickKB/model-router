# Offer a shared route and separate customer plans

## Keep current callers working

A software update preserves existing route names, caller keys and shared policies. Leave the current shared route unchanged during a rollout. Use a second route to try new policies. Check **Traffic** for the caller, identity and selected model after sending a real request.

For a private free route, open **Routes**, edit the route and select **Limit keyless access to LAN and Tailscale**. A direct peer must be loopback, RFC 1918 IPv4, shared IPv4 space (100.64.0.0/10) or IPv6 unique local space. The router rejects keyless access on requests carrying forwarding headers. A valid key still needs permission for that route. **Require a caller key** also closes direct shared access.

This switch checks the network address. Shared addresses can also belong to networks outside your tailnet. Keep proxy headers disabled in the application server, restrict who can connect, and make every reverse proxy add a forwarding header. A proxy that strips all forwarding evidence can look like a direct local peer. Before public exposure, check from an actual external network with no key and with a placeholder key. Close any other anonymous paths, including direct model access. Use HTTPS, require operator credentials and keep administrative APIs private.

## Assign access

1. In **Settings → Accounts**, create a level. Select only the routes, engines and model patterns the users need. Leave direct model access off when only route names should work.
2. For a private owner level, assign the owner first, then choose **Close this level to new members**. Existing members stay assigned. Reopen the level before adding another person. A VIP level gives unlimited use within its route permissions. Service capacity limits still apply.
3. A standard level supports optional limits. A paid level requires a plan before it can serve requests. Set the monetary rate percentage for that tier. For example, 80% of a $5 per million rate is $4 per million. Token allowances and checkout prices are separate. A VIP must have billing off.
4. Invite the user to the intended level. Set up each billing plan under **Settings → Billing**. Prepaid and subscription plans need credit or a paid period before use. The billing ledger records actual debits. The Usage page gives a base rate estimate.
5. For administrative automation, create one **Service** caller per customer under **Callers**. Assign its routes and issue its own key. Keep that key with the operator's automation. Check **Usage** for a separate total per service. A service key grants inference within the policy, with no customer login or administrative access.

## Connect a provider

Choose a local engine for self-hosted models. Use a cloud engine for an external service. Choose the engine and allowed models in the route's primary or backup selection, then grant cloud access on the relevant levels.

Billed requests to external providers require a static API key, an HTTPS agreement reference and explicit approval for each exact model ID. Save the provider and key first. Reopen the engine and approve only models whose terms you verified permit resale. Clear approval before changing credentials or moving providers and review the new terms before approving again. The reference is an operator attestation. The router cannot interpret an agreement or detect a change in its terms. Keep credentials and signed URLs out of that field. Personal OAuth credentials remain available for unbilled internal work. Billing checks cover direct selections, retries and backups.

## Match the request

Choose **Match the task and balance load**. Set capabilities and specialties per model in the engine editor. Tools, streaming, vision and video are required when the request uses them. Image input requires vision. Video input requires a model and upstream that support video. A model with vision alone cannot serve the image generation endpoint.

The router prefers a matching coding or reasoning specialty based on reasoning effort and simple cues in the latest user message. A specialty offsets half of the engine's capacity in the load comparison. A model explicitly reported unloaded carries a quarter-capacity penalty. Full engines drop out. Backups follow eligible primary candidates. Use the route explanation and a sample request to verify the choice. Text in a chat prompt does not change the API operation. Select an image or audio task explicitly.

| Task | Endpoint | Required capability |
| --- | --- | --- |
| Create one image | `/v1/images/generations` | `image_generation` |
| Read text aloud | `/v1/audio/speech` | `speech` |
| Transcribe one file | `/v1/audio/transcriptions` | `transcription` |

Set the API base URL through `/v1`. For a local OpenAI-compatible server without a model catalog, enable **List local media models manually** and enter the served IDs and operations. The router checks endpoint availability with OPTIONS. Confirm real output with a sample. Media calls return complete responses, with up to 1 MiB of JSON or a 25 MiB audio file on the inference API. Portal uploads have a smaller request limit of 2 MiB including form data. For billed accounts, enter a price per successful call in the plan's units for each operation and model, including backups.

## Connect a user's devices

Open **Chat** in the portal to use the signed-in account's available tasks. Web chat stays in that tab. Under **Downloads**, choose a route and save the Hermes configuration for a fresh install. Keep any existing configuration backed up. Create a separate personal API key for each device and put it in the device's `MODEL_ROUTER_API_KEY` environment variable. The downloaded file contains the URL and route. It contains no secret.

Desktop packages appear only when the administrator supplies compatible archives in the router state directory under `downloads/`. Use `router-desktop-mac-arm64.zip` for Apple silicon or `desktop-windows.zip` for a combined x64 and ARM64 installer. Put the installer at the archive root alongside the setup file the router will add. The existing `router-desktop-windows-x64.zip` format uses a nested application folder. Keep this directory outside the web root and source control. Configure `MODEL_ROUTER_PUBLIC_URL` with the HTTPS origin for remote users. Allow `POST /v1/account/enroll`, authenticated `GET /v1/account/client` and the chat endpoint through the proxy. Direct private HTTP setup uses the local socket address and requires a trusted network.

From **Downloads**, select a chat route and your platform. Keep the archive private. Extract it completely, confirm the address and connect while signed in. The router adds `router-setup.json` beside the app with the API base URL, route and a single-use setup key. It expires within 30 minutes, on sign-out or on replacement for the same platform. The app exchanges it for a revocable personal device key. Manage issued keys separately under **API keys**. Protect your local files and operating system account.

## Publish Mac and Windows walkthroughs

Portal Help links to both guides. Downloads shows a guide for each available platform. Keep generic instructions in `public/assets/help/mac.html` and `public/assets/help/windows.html`. Retain site-specific illustrated guides outside the checkout. After each build, stage each approved image folder under `dist/assets/help/` (`mac/` or `windows/`) and replace the matching HTML file in the deployment copy. Use relative links to `help.css`, `help.js`, `portal.html` and the images. Keep a copy of the previous guide for rollback.

Everything under `/assets` can be read without signing in. Capture only the intended application window using example accounts and addresses. Check each full-resolution image for shared folders, desktop and taskbar contents, identifiers, metadata and credentials. Exclude original screenshots, QR codes, invitation links, personal setup files and installers. Verify Help from both sign-in screens and inside each site, test the topic links on a phone-sized viewport and open every image before sharing.
