# Events and notifications architecture

Decision **D3** (approved 2026-12-15): FCM for Android, APNs for iOS, designed now; **no external accounts created yet**.

## 1. Pipeline

```
Agent                             Hub (untrusted)                      App
─────                             ───────────────                      ───
event source (task failed,        stores sealed envelope in            on wake-up / launch:
hook error, budget threshold)     recipient mailbox (ciphertext)       connect → fetch mailbox
  │                                  │                                  → decrypt → replay check
  ▼                                  │ recipient offline + push token?  → apply local rules
alert rule match (on agent)          ▼                                  → show local notification
  │                               content-free wake-up {"n":1}          → update widget data
  ▼                               via FCM / APNs (coalesced 30 s)
redact + build alert
  │
  ▼
seal to each subscribed device ──► send
```

* **Alerts are generated on the agent**, so rules can look at local data without exporting it.
* The **notification text is composed on the phone after decryption**; the push provider and hub never see it.
* Severity, dedupe key and expiry travel inside the encrypted alert.

## 2. Push payload (fixed)
| Provider | Message |
|---|---|
| FCM (Android) | Data-only, high priority: `{"data":{"n":"1"}}`. No `notification` block, no collapse key derived from content. |
| APNs (iOS) | `{"aps":{"content-available":1}}` background push, or `{"aps":{"alert":{"title":"Nexus"},"mutable-content":1},"n":1}` so the **Notification Service Extension** can fetch, decrypt and replace the generic text within its time budget. |

Never in a payload: sender or recipient ids, message ids, titles, project names, paths, error text, credentials, counts.

## 3. Components and status
| Component | Status |
|---|---|
| Hub `push.register` / `push.unregister`, token storage, coalescing, fixed payload, token cleanup | **Implemented + tested** (Phase 2) with a recording test provider |
| Hub `DisabledPush` default (mailbox still works; push off) | **Implemented** |
| FCM HTTP v1 sender (service-account JWT) | Not implemented — needs a Firebase project (owner action) |
| APNs sender (token-based `.p8` auth, HTTP/2) | Not implemented — needs Apple Developer Program (paid, owner action) |
| Agent alert rules + sealed alert fan-out | Phase 7 (not implemented) |
| App: FCM/APNs registration, background fetch, iOS Notification Service Extension, local notifications | Phase 7 |
| UnifiedPush/ntfy option for de-Googled Android | Phase 7 (optional) |

## 4. Account prerequisites (for the owner, later)
* **Firebase**: free project, Android app registered, service account with `cloudmessaging` scope. `google-services.json` goes into the app build locally (gitignored); the service-account JSON goes only into hub configuration.
* **Apple**: Developer Program membership, an APNs auth key (`.p8`), Team ID, Key ID, app bundle id. The key goes only into hub configuration.
