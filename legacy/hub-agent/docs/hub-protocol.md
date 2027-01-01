# Nexus Hub Control Protocol v1

Status: **Draft v1 (Phase 2)**. Implementations: hub `services/hub`, client `packages/protocol-ts/src/hub-client.ts`.
The hub is an **untrusted relay** (security.md §1). Everything here is metadata it is allowed to see; all content travels inside end-to-end encrypted envelopes (protocol.md §5–7).

## 1. Transport
* One WebSocket per device. Text frames, each a single JSON object with a string field `t`.
* `wss://` in production. `ws://` only on loopback, or in LAN mode with explicit opt-in (§9).
* Max frame 2 MiB. Every client request may carry `ref` (≤ 32 chars); the hub echoes it in the reply.
* A newer authenticated connection for the same device replaces the older one (close code 4001).

## 2. Authentication (device keys, no passwords)
```
C→H {"t":"hello","v":1,"id":"<deviceId>","spk":"<b64u>"}
H→C {"t":"challenge","hub":"<hubName>","nonce":"<b64u 32 B>"}
C→H {"t":"auth","sig":"<b64u>"}       sig = Ed25519(sk, frame("nexus/v1/hub-auth", hubName, nonce, id, spk))
H→C {"t":"ready","queued":<n>}
```
* Hub checks `id == deviceId(spk)` (so a device ID cannot be claimed without its key), verifies `sig`, and allows 10 s for the exchange. The nonce is fresh per connection, so recorded `auth` messages cannot be replayed.
* `hubName` binds the signature to this hub deployment. Clients use the name from their configuration (pairing offer), not just what the hub claims; a mismatch aborts.
* No other request is accepted before `ready`.

### 2.1 Closed enrolment (since P1S)
Proving a key is not enough: the device must be a member of an account. An unknown device gets `ready` but may only send `enrol`, `pair.send` (with a valid ticket) and `ping`; after 3 other requests it is closed (4403).
```
operator, on the Hub machine:   nexus-hub enrol-code          → one-time code (only its hash is stored, 10 min)
Core    {"t":"enrol","code":"<43 b64u>"}                      → ok   (becomes the Core of a new account)
Core    {"t":"device.register","device":"<id>","spk":"<b64u>"} → ok   (id must be the hash of spk)
Core    {"t":"device.unregister","device":"<id>"}              → ok   (deletes grants, mailbox, push token; closes 4004)
Core    {"t":"device.list"}                                    → {"t":"devices","devices":[…]}
```
Routing needs the same account **and** mutual grants. `pair.open` is Core only. Failed enrolments and authentications are limited per IP; messages are also limited per account.

## 3. Routing authorisation — mutual grants
The hub routes `A → B` only if **A granted B and B granted A**. Each device manages its own grants:
```
{"t":"grant.add","peer":"<deviceId>"}      {"t":"grant.remove","peer":"<deviceId>"}      {"t":"grant.list"}
```
* Grants contain only device IDs — never names, roles, or anything about projects.
* `grant.remove` by either side immediately stops routing in both directions and deletes queued mailbox items between the two devices. This is the hub half of **revocation**; the agent half (refusing the key) is authoritative and lives in the agent.
* This is defence in depth: endpoints never rely on it for security, but it prevents unrelated devices (other users) from even reaching each other.

## 4. Sending
```
C→H {"t":"send","ref":"r1","env":<Envelope>}
H→C {"t":"ack","ref":"r1","id":"<env.id>","status":"delivered|queued|offline|duplicate"}
H→C (to recipient) {"t":"deliver","env":<Envelope>,"seq":<n>?}
```
* `env.from` MUST equal the authenticated device, else `forbidden`. Envelope structure is validated (protocol.md §7); content is not (and cannot be) inspected.
* Mode `hs` / `session`: live only. If the recipient is offline → `offline`, nothing is stored.
* Mode `sealed`: always stored in the recipient's mailbox (dedup on `(from, id)` → `duplicate`), then pushed live if connected (`seq` present), otherwise a content-free push wake-up may be sent (§7).

## 5. Mailbox
* Delivered on `ready` and live; each mailbox delivery carries `seq`. The client acknowledges with `{"t":"mailbox.ack","seqs":[…]}` after it has processed (decrypted + replay-checked) the message. Unacknowledged items are redelivered on the next connection (at-least-once; recipients deduplicate by `(from, id)`).
* Limits: TTL 7 days; 500 items and 16 MiB per recipient. Over quota → `ack` with error `quota_exceeded` to the sender.

## 6. Pairing relay
```
agent  {"t":"pair.open","th":"<b64u SHA256(token)>","exp":<unix>}     → ok   (max 5 open, exp ≤ now+600)
agent  {"t":"pair.close","th":"…"}                                     → ok
client {"t":"pair.send","th":"…","env":<sealed Envelope to the agent>} → ack
```
* The hub only ever sees the token **hash**; it cannot produce the HMAC proof (protocol.md §4.2), so it cannot pair itself.
* `pair.send` bypasses the grant check exactly once: the token is consumed on first use and `env.to` must be the agent that opened it. The request is stored in the agent's mailbox like any sealed message.

## 7. Push wake-ups (design; providers not enabled until accounts exist)
```
{"t":"push.register","provider":"fcm|apns","token":"<provider token>"}    {"t":"push.unregister"}
```
* When a sealed message is queued for an offline device with a push token, the hub sends a **content-free** wake-up: `{"n":1}` (FCM data message / APNs background or mutable-content notification). No sender, no message id, no text. The app connects, fetches the mailbox and builds any user-visible notification locally after decryption.
* At most one wake-up per device per 30 s (coalescing), which also limits timing leakage.
* Provider credentials live only in hub configuration. Push tokens are deleted on `push.unregister`, `retire`, or provider "unregistered" responses.

## 8. Other
* `{"t":"ping"}` → `{"t":"pong"}`.
* `{"t":"retire"}`: deletes the device's grants (both directions), mailbox, push token and pairing offers, then closes. Used when a device is decommissioned or its key is suspected compromised.
* `{"t":"presence","peer":"<id>","online":true|false}` is sent only to devices with a **mutual** grant.
* Errors: `{"t":"error","ref":…,"code":"bad_request|unauthenticated|forbidden|not_found|rate_limited|too_large|quota_exceeded|internal","message":"…"}`. Protocol violations before `ready` close the socket (4400/4401).

## 9. Deployment modes
| Mode | Transport | Notes |
|---|---|---|
| Loopback (dev) | `ws://127.0.0.1` | Default for development and tests |
| VPS / home server | `wss://` (hub terminates TLS, or a reverse proxy does) | Any provider; no provider-specific APIs |
| LAN only | `wss://` with a self-signed certificate pinned by fingerprint in the pairing offer (Phase 3), or `ws://` on a private address with explicit `allowInsecureLan` opt-in | E2E encryption still protects content; TLS adds metadata protection |

## 10. Metadata the hub can observe (complete list)
Device IDs and their public signing keys; which device pairs have grants; connection times and source IPs; envelope ids, modes, timestamps, padded sizes and counts; mailbox occupancy; push tokens; pairing token hashes and expiry. It never sees names, platforms, roles, project paths, dashboard titles, task content, or credentials.
