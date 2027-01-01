# Using Bionic Phone Away From Home (No VPN)

Bionic Phone can connect over mobile data or any Wi-Fi network **without a VPN and without opening ports on your router**.

It does this through a tiny **end-to-end encrypted (E2EE) blind relay**:

```
Phone (cellular / any Wi-Fi) ──outbound TLS──▶ Blind Relay ◀──outbound TLS── PC Bridge
                             ◀════════════ E2EE (AES-256-GCM) ════════════▶
                                   (relay sees only opaque ciphertext)
```

## Why It Is Safe

- **No inbound ports or router changes:** your PC makes a single outbound HTTPS/WSS connection, so it works behind CGNAT and university/apartment Wi-Fi.
- **End-to-end encrypted with forward secrecy:** every session negotiates fresh ephemeral **P-256 ECDH** keys authenticated by your pairing secret and the PC's certificate fingerprint, then encrypts all traffic with **AES-256-GCM** using strictly monotonic sequence numbers (blocking tampering and replays).
- **The relay is blind:** it only sees SHA-256 hashes of derived relay auth tokens and opaque encrypted bytes — never your pairing token, chats, prompts, files, or answers.
- **Pairing stays LAN-only:** `/pair/start` and `/pair/finish` are blocked over the relay. Only already-paired phones can connect.
- **Instant revocation:** removing a phone in **Paired phones** immediately disconnects it from the relay and blocks reconnects.
- **Command approvals are off by default remotely:** even if you allow command approvals on home Wi-Fi, remote approvals stay blocked unless you separately enable **Allow command approvals away from home**.
- **LAN-first:** the app always tries your home Wi-Fi first and only falls back to the relay when it can't reach your PC directly.

## Set Up Away Access

No relay is bundled with the app: you deploy your own end-to-end encrypted blind relay on your own Cloudflare account (free) or a VPS, then point the bridge at it. The relay only forwards encrypted bytes; it never sees your tokens, chats, files or keys.

1. **Deploy a relay** (see below) on your own account.
2. **On your PC:** click the tray icon next to the clock and set **Settings > Work away from home without a VPN...** to your relay's URL.
3. **On your phone:** open the app once on **home Wi-Fi** so it learns your PC. From then on, when you leave home, the app uses the relay automatically.

## Deploy Your Own Relay

Run your own relay on your own Cloudflare account or VPS:

### Option 1: Free Cloudflare Worker (SQLite + WebSocket Hibernation)

1. Open a terminal in the `relay` folder:
   ```powershell
   cd relay
   npx wrangler login
   npx wrangler deploy
   ```
   The worker's name (set in `wrangler.toml`, `bionic-phone-relay-v2` by default) becomes part of its URL.
2. Click the tray icon → **Settings > Work away from home without a VPN...** and paste the `https://<your-worker>.<your-subdomain>.workers.dev` URL Wrangler prints.

> **Changing your relay later:** `wrangler deploy` **replaces** the worker that has the same name. If your phone is already using a relay, deploying over that name cuts the phone off until it next opens the app on home Wi-Fi and learns the new address. To switch relays safely, deploy the new one under a **new name** (`wrangler deploy --name bionic-phone-relay-v3`), point the PC at the new URL, open the app once on home Wi-Fi so the phone learns it, and only then retire the old worker.

### Option 2: Self-Host the Node.js Relay

Run `relay/server.mjs` behind any HTTPS/WSS reverse proxy (Caddy, Nginx, etc.):

```bash
PORT=8790 node relay/server.mjs
```

Health check: `GET /health` returns `{"ok":true}`.

## Turn It Off

Click the tray icon next to the clock, open **Settings > Work away from home without a VPN...**, and clear the relay address (leave it blank). Only your own network or a VPN can reach the PC after that.
