# Nexus Protocol v1 — Normative Specification

Status: **Draft v1 (Phase 1)**. Implementations: `packages/protocol-ts` (TypeScript), `packages/nexus_protocol` (Dart).
Conformance is checked against `protocol/test-vectors/v1.json`. If this document and the vectors disagree, that is a bug — fix both.

The key words MUST, MUST NOT, SHOULD are used as in RFC 2119.

## 1. Encodings

| Name | Definition |
|---|---|
| `utf8(s)` | UTF-8 bytes of string `s` |
| `b64u(x)` | Base64url **without** padding (RFC 4648 §5). Decoders MUST reject padding and characters outside `[A-Za-z0-9_-]`. |
| `base32(x)` | RFC 4648 base32 alphabet, **lowercase**, no padding |
| `u16be(n)`, `u64be(n)` | Big-endian unsigned integers (2 and 8 bytes) |
| `a ‖ b` | Byte concatenation |
| `frame(p1, …, pn)` | `u16be(len(p1)) ‖ p1 ‖ … ‖ u16be(len(pn)) ‖ pn`. String parts are `utf8`-encoded first. Each part MUST be < 65 536 bytes. |

`frame` is used for every signature, MAC, KDF salt and AEAD associated-data input so that both implementations produce byte-identical inputs without relying on JSON canonicalisation.

## 2. Primitives

| Function | Definition |
|---|---|
| `SHA256(x)` | SHA-256 |
| `HMAC(k, x)` | HMAC-SHA256 |
| `HKDF(ikm, salt, info, L)` | HKDF-SHA256 (RFC 5869), `info = utf8(info)` |
| `DH(priv, pub)` | X25519 (RFC 7748). Implementations MUST reject an all-zero result. |
| `SIGN(sk, m)` / `VERIFY(pk, m, sig)` | Ed25519 (RFC 8032), 32-byte seeds as private keys |
| `AEAD_ENC(k, nonce, pt, aad)` | ChaCha20-Poly1305 (RFC 8439). Output `ct ‖ tag(16)`. |

## 3. Identities

Each app install and each agent holds:

* `sk_sign` (Ed25519 seed, 32 B) → `spk` (32 B)
* `sk_kx` (X25519 private, 32 B) → `kpk` (32 B)

`deviceId(spk) = first 26 characters of base32(SHA256(spk))` (130 bits).
A **public identity** is `{ id, spk, kpk }`; receivers MUST check `id == deviceId(spk)`.

## 4. Pairing

### 4.1 Offer (agent → user, out of band)
JSON object, keys in this order:

```json
{"v":1,"hub":"wss://hub.example","agent":"<deviceId>","name":"Work laptop",
 "spk":"<b64u>","kpk":"<b64u>","tok":"<b64u 32 bytes>","exp":1765800000}
```

* `tok`: 32 random bytes, single use. `exp`: Unix seconds; lifetime MUST be ≤ 600 s.
* **Pairing code** = `"nexus1:" ‖ b64u(utf8(JSON))`. Rendered as a QR code or copied as text.
* The agent registers only `tokenHash = b64u(SHA256(tok))` with the hub.
* Parsers MUST verify `v == 1`, `agent == deviceId(spk)`, key/token lengths, `exp > now`, and that `hub` uses `wss://` (or `ws://` with host `localhost`/`127.0.0.1`/`[::1]`).

### 4.2 Proof and request (app → agent, sealed, §6)

```
proof = HMAC(tok, frame("nexus/v1/pair-proof", agentId, clientId, agent.spk, agent.kpk, client.spk, client.kpk))
```

Sealed plaintext (JSON):
```json
{"t":"pair.request","client":"<deviceId>","spk":"<b64u>","kpk":"<b64u>",
 "name":"Pixel 9","platform":"android","proof":"<b64u>"}
```
The agent MUST: check `client == deviceId(spk)`, check the sealed sender key `skp == kpk`, verify `proof` in constant time, check the token is unexpired and unused, then mark it used.

### 4.3 Short Authentication String
```
h   = SHA256(frame("nexus/v1/sas", agent.spk, client.spk, tok))
sas = zero-padded 6-digit decimal of (u32be(h[0..4]) mod 1 000 000)
```
Both sides display it. The agent operator confirms equality when the code was transferred as text (MUST) or via QR (SHOULD).

## 5. Live session handshake

Initiator `I` (normally the app) and responder `R` (normally the agent) know each other's public identities from pairing.

**hs1** (I → R): fresh ephemeral X25519 `eI/EI`, 16-byte random `nI`, timestamp `ts` (Unix s).
```
hs1Bytes = frame("nexus/v1/hs1", I.id, R.id, EI, u64be(ts), nI)
sig1     = SIGN(I.sk_sign, hs1Bytes)
wire: {"t":"hs1","i":I.id,"r":R.id,"e":b64u(EI),"ts":ts,"n":b64u(nI),"sig":b64u(sig1)}
```
R MUST verify `sig1` with the stored `I.spk`, require `|now − ts| ≤ 300`, and reject a previously seen `(I.id, nI)` within the skew window.

**hs2** (R → I): fresh ephemeral `eR/ER`, 16-byte random `nR`.
```
hs2Bytes = frame("nexus/v1/hs2", SHA256(hs1Bytes), ER, nR)
sig2     = SIGN(R.sk_sign, hs2Bytes)
wire: {"t":"hs2","e":b64u(ER),"n":b64u(nR),"sig":b64u(sig2)}
```

**Key schedule** (both sides compute the same values):
```
transcript = SHA256(frame(hs1Bytes, hs2Bytes))
ikm        = DH(eI, ER) ‖ DH(eI, R.kpk) ‖ DH(I.sk_kx, ER)
           = DH(eR, EI) ‖ DH(R.sk_kx, EI) ‖ DH(eR, I.kpk)      (responder view)
okm        = HKDF(ikm, transcript, "nexus/v1/session", 64)
k_I2R      = okm[0..32]      k_R2I = okm[32..64]
sid        = SHA256(frame("nexus/v1/sid", transcript))[0..16]
```
Ephemeral private keys MUST be erased after the key schedule.

### 5.1 Data frames
Each direction keeps a send counter `c` starting at 0.
```
nonce = 0x00000000 ‖ u64be(c)
aad   = frame("nexus/v1/data", sid, u64be(c))
wire: {"c":c,"ct":b64u(AEAD_ENC(k_dir, nonce, plaintext, aad))}
```
Receivers MUST reject a frame whose `c` is not strictly greater than the last accepted `c` (replay / reorder protection). Gaps are permitted (dropped frames). A session MUST be re-established before `c` reaches 2³², and SHOULD be after 24 h.

## 6. Sealed messages (offline / asynchronous)

Used for pairing requests and for messages to a device that is not online. Sender `S`, recipient `R`, message id `mid` (1–64 chars `[A-Za-z0-9_-]`), timestamp `ts`.

```
header = frame("nexus/v1/sealed", S.id, R.id, mid, u64be(ts), E)     // E = fresh ephemeral X25519 public
ikm    = DH(e, R.kpk) ‖ DH(S.sk_kx, R.kpk)
salt   = SHA256(frame(header, S.kpk, R.kpk))
key    = HKDF(ikm, salt, "nexus/v1/sealed-key", 32)
ct     = AEAD_ENC(key, 0^12, plaintext, header)
body:  {"eph":b64u(E),"skp":b64u(S.kpk),"ct":b64u(ct)}
```
The all-zero nonce is safe because `key` is unique per message (fresh `e`).
Recipients MUST compare `skp` to the stored key of `S` (except `pair.request`, where §4.2 authenticates it). Plaintext MUST be ≤ 1 MiB.

### 6.1 Sealed replay protection
Recipients MUST, after successful decryption, reject a sealed message whose `(sender, mid)` was already accepted, whose `ts` is older than 7 days, or more than 300 s in the future. Bounded implementations MUST NOT re-open a window on eviction: evicting an entry raises a floor timestamp at or below which everything is rejected (reference: `SealedReplayGuard`, TS and Dart).

## 7. Outer envelope (visible to the hub)

```json
{"v":1,"id":"<mid>","from":"<deviceId>","to":"<deviceId>","mode":"hs|session|sealed","ts":1765800000,"body":{...}}
```
| mode | body |
|---|---|
| `hs` | the `hs1` or `hs2` wire object |
| `session` | `{"sid":b64u(sid),"c":c,"ct":b64u}` |
| `sealed` | §6 body |

Validators MUST reject unknown `v`, malformed ids, `from == to`, and envelopes whose serialized size exceeds 1.5 MiB.

## 8. Inner messages (inside AEAD)

UTF-8 JSON, one of:
```
{"k":"req","id":"<22 b64u>","m":"<method>","p":{...},"iat":<unix s>,"exp":<unix s>}
{"k":"res","id":"<string>","r":{...}}             | {"k":"res","id":"…","e":{"code":"…","message":"…"}}
{"k":"evt","topic":"<string>","d":{...}}
```
Method catalogue and dashboard schema (NDS) are in [`protocol/contracts/v1/`](../protocol/contracts/v1/).

### Command lifetime and replay (enforced by the Core since P1S)
* `id` is 128 random bits and is the command id. `iat < exp`; all three fields are required.
* `exp - iat` is at most 60 s for changing and sensitive methods, 120 s for reads. The command is dead at `exp`, judged by the Core's clock; `iat` may be at most 30 s ahead of it.
* The Core persists accepted ids, with their outcome, until they expire, also across restarts. An identical repeat (same device, `id`, `iat`, `exp`, method, parameters) gets the recorded response and is not run again (`in_progress` while running, `outcome_unknown` if no result was kept). A different command under the same `id` is `replayed`.
* Expiry is checked again immediately before the work starts, including after any queue; expired work fails with `expired`.
* Approval: the Core answers `approval_required` with an approval id. The sender repeats the **same** command (same `id`, `iat`, `exp`, method and parameters) with `p.confirm` set to it. The requester cannot approve: another paired admin device (`approval.decide`) or the passphrase on the Core must. Until then the answer is `approval_pending`. The approval is usable once and only for that command.
* A `req` is executed only when it arrives over a live session. A `req` in a `sealed` message (which the hub can store) is never executed. Responses are never queued.
* The Core sends `core.time` after each handshake so the app can date commands by the Core's clock.

### 8.1 Size padding
Senders SHOULD encode inner messages as UTF-8 JSON followed by ASCII spaces (0x20) up to a bucket: 256 bytes minimum; powers of two up to 64 KiB; then multiples of 64 KiB. JSON parsers ignore trailing whitespace, so no length field is needed. The relay learns only the bucket (reference: `encodeInner` / `decodeInner`).

## 9. Versioning
All domain-separation labels contain `v1`. A future v2 changes labels and the envelope `v`, so v1 and v2 material can never be confused.

## 10. Identity key rotation (routine)
```
m      = frame("nexus/v1/rotate", old.id, new.id, new.spk, new.kpk, u64be(ts))
wire:  {"t":"key.rotate","old":old.id,"new":new.id,"spk":b64u,"kpk":b64u,"ts":ts,
        "sigOld":b64u(SIGN(old.sk_sign, m)),"sigNew":b64u(SIGN(new.sk_sign, m))}
```
Sent inside an authenticated message (session or sealed). The receiver MUST check `old` is the stored identity of the sender, `|now − ts| ≤ 86400`, `new == deviceId(spk)`, `new != old`, and both signatures; it then replaces the stored identity and updates its hub grant (remove old id, add new id).
Rotation is **not** a compromise remedy — whoever holds the old key can rotate. A suspected compromise is handled by revocation and re-pairing (security.md §8).
