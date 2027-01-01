import * as nodeCrypto from "node:crypto";
import { concat, fromHex } from "./bytes.js";
import { ProtocolError } from "./errors.js";

// DER prefixes for wrapping raw 32-byte keys (RFC 8410).
const PKCS8_X25519 = fromHex("302e020100300506032b656e04220420");
const PKCS8_ED25519 = fromHex("302e020100300506032b657004220420");
const SPKI_X25519 = fromHex("302a300506032b656e032100");
const SPKI_ED25519 = fromHex("302a300506032b6570032100");

function assertLen(b: Uint8Array, n: number, what: string): void {
  if (!(b instanceof Uint8Array) || b.length !== n) throw new ProtocolError("crypto", `${what} must be ${n} bytes`);
}

function privKey(prefix: Uint8Array, raw: Uint8Array): nodeCrypto.KeyObject {
  assertLen(raw, 32, "private key");
  return nodeCrypto.createPrivateKey({ key: Buffer.from(concat(prefix, raw)), format: "der", type: "pkcs8" });
}

function pubKey(prefix: Uint8Array, raw: Uint8Array): nodeCrypto.KeyObject {
  assertLen(raw, 32, "public key");
  return nodeCrypto.createPublicKey({ key: Buffer.from(concat(prefix, raw)), format: "der", type: "spki" });
}

function rawPublic(key: nodeCrypto.KeyObject): Uint8Array {
  const der = key.export({ format: "der", type: "spki" });
  return new Uint8Array(der.subarray(der.length - 32));
}

export function randomBytes(n: number): Uint8Array {
  return new Uint8Array(nodeCrypto.randomBytes(n));
}

export function sha256(data: Uint8Array): Uint8Array {
  return new Uint8Array(nodeCrypto.createHash("sha256").update(data).digest());
}

export function hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array {
  return new Uint8Array(nodeCrypto.createHmac("sha256", key).update(data).digest());
}

export function hkdf(ikm: Uint8Array, salt: Uint8Array, info: string | Uint8Array, length: number): Uint8Array {
  const infoBytes = typeof info === "string" ? Buffer.from(info, "utf8") : info;
  return new Uint8Array(nodeCrypto.hkdfSync("sha256", ikm, salt, infoBytes, length));
}

// ---- X25519 ----
export function x25519PublicKey(priv: Uint8Array): Uint8Array {
  return rawPublic(nodeCrypto.createPublicKey(privKey(PKCS8_X25519, priv)));
}

export function x25519(priv: Uint8Array, peerPublic: Uint8Array): Uint8Array {
  let shared: Buffer;
  try {
    shared = nodeCrypto.diffieHellman({ privateKey: privKey(PKCS8_X25519, priv), publicKey: pubKey(SPKI_X25519, peerPublic) });
  } catch {
    throw new ProtocolError("crypto", "X25519 failed");
  }
  if (shared.every((b) => b === 0)) throw new ProtocolError("crypto", "X25519 produced all-zero output");
  return new Uint8Array(shared);
}

// ---- Ed25519 ----
export function ed25519PublicKey(seed: Uint8Array): Uint8Array {
  return rawPublic(nodeCrypto.createPublicKey(privKey(PKCS8_ED25519, seed)));
}

export function ed25519Sign(seed: Uint8Array, message: Uint8Array): Uint8Array {
  return new Uint8Array(nodeCrypto.sign(null, message, privKey(PKCS8_ED25519, seed)));
}

export function ed25519Verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  if (signature.length !== 64) return false;
  try {
    return nodeCrypto.verify(null, message, pubKey(SPKI_ED25519, publicKey), signature);
  } catch {
    return false;
  }
}

// ---- ChaCha20-Poly1305 (IETF) ----
const TAG_LEN = 16;

export function aeadEncrypt(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Uint8Array {
  assertLen(key, 32, "AEAD key");
  assertLen(nonce, 12, "AEAD nonce");
  const c = nodeCrypto.createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: TAG_LEN });
  c.setAAD(aad, { plaintextLength: plaintext.length });
  const body = c.update(plaintext);
  c.final();
  return concat(new Uint8Array(body), new Uint8Array(c.getAuthTag()));
}

export function aeadDecrypt(key: Uint8Array, nonce: Uint8Array, ciphertext: Uint8Array, aad: Uint8Array): Uint8Array {
  assertLen(key, 32, "AEAD key");
  assertLen(nonce, 12, "AEAD nonce");
  if (ciphertext.length < TAG_LEN) throw new ProtocolError("crypto", "ciphertext too short");
  const body = ciphertext.subarray(0, ciphertext.length - TAG_LEN);
  const tag = ciphertext.subarray(ciphertext.length - TAG_LEN);
  try {
    const d = nodeCrypto.createDecipheriv("chacha20-poly1305", key, nonce, { authTagLength: TAG_LEN });
    d.setAAD(aad, { plaintextLength: body.length });
    d.setAuthTag(tag);
    const out = d.update(body);
    d.final();
    return new Uint8Array(out);
  } catch {
    throw new ProtocolError("auth", "decryption failed");
  }
}
