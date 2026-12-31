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

## Quick Start (One-Click Default Relay)

Bionic Phone includes a built-in end-to-end encrypted blind relay (`wss://bionic-phone-relay.trentontong1.workers.dev`) so you don't need to host anything yourself:

1. **On your PC:** during install, leave **Work away from home without a VPN** checked — or after updating, click the tray icon next to the clock and turn on **Settings > Work away from home without a VPN**.
2. **On your phone:** open the updated Bionic Phone app once while on **home Wi-Fi** so it automatically learns your PC's relay address.
3. From then on, when you leave home (cellular data or another Wi-Fi), the app switches to the E2EE relay automatically.

## Self-Host Your Own Relay (Optional)

If you prefer to run your own relay on your own Cloudflare account or VPS:

### Option 1: Free Cloudflare Worker (SQLite + WebSocket Hibernation)

1. Open a terminal in the `relay` folder:
   ```powershell
   cd relay
   npx wrangler login
   npx wrangler deploy
   ```
2. Click the tray icon → **Settings > Custom relay address...** and paste the `https://bionic-phone-relay.<your-subdomain>.workers.dev` URL Wrangler prints.

### Option 2: Self-Host the Node.js Relay

Run `relay/server.mjs` behind any HTTPS/WSS reverse proxy (Caddy, Nginx, etc.):

```bash
PORT=8790 node relay/server.mjs
```

Health check: `GET /health` returns `{"ok":true}`.

## Turn It Off

Click the tray icon next to the clock and uncheck **Settings > Work away from home without a VPN**.
