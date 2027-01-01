import { describe, expect, it } from "vitest";
import {
  aeadDecrypt, aeadEncrypt, base32, b64u, ed25519PublicKey, ed25519Sign, ed25519Verify, frame, fromB64u, fromHex,
  hkdf, ProtocolError, toHex, u64be, utf8, x25519, x25519PublicKey,
} from "../src/index.js";

// Known-answer tests from the RFCs — these prove the primitives, not just round-trips.
describe("RFC known-answer tests", () => {
  it("X25519 (RFC 7748 §6.1)", () => {
    const a = fromHex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
    const b = fromHex("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb");
    expect(toHex(x25519PublicKey(a))).toBe("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a");
    expect(toHex(x25519PublicKey(b))).toBe("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f");
    const k = "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742";
    expect(toHex(x25519(a, x25519PublicKey(b)))).toBe(k);
    expect(toHex(x25519(b, x25519PublicKey(a)))).toBe(k);
  });

  it("X25519 rejects low-order points (all-zero output)", () => {
    const a = fromHex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
    expect(() => x25519(a, new Uint8Array(32))).toThrow(ProtocolError);
  });

  it("Ed25519 (RFC 8032 §7.1 test 1)", () => {
    const sk = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
    const pk = ed25519PublicKey(sk);
    expect(toHex(pk)).toBe("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
    const sig = ed25519Sign(sk, new Uint8Array());
    expect(toHex(sig)).toBe(
      "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
    );
    expect(ed25519Verify(pk, new Uint8Array(), sig)).toBe(true);
    sig[0]! ^= 1;
    expect(ed25519Verify(pk, new Uint8Array(), sig)).toBe(false);
  });

  it("ChaCha20-Poly1305 (RFC 8439 §2.8.2)", () => {
    const key = fromHex("808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f");
    const nonce = fromHex("070000004041424344454647");
    const aad = fromHex("50515253c0c1c2c3c4c5c6c7");
    const pt = utf8("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.");
    const ct = aeadEncrypt(key, nonce, pt, aad);
    expect(toHex(ct.slice(0, 16))).toBe("d31a8d34648e60db7b86afbc53ef7ec2");
    expect(toHex(ct.slice(-16))).toBe("1ae10b594f09e26a7e902ecbd0600691");
    expect(aeadDecrypt(key, nonce, ct, aad)).toEqual(pt);
    ct[3]! ^= 0x80;
    expect(() => aeadDecrypt(key, nonce, ct, aad)).toThrow(/decryption failed/);
  });

  it("HKDF-SHA256 (RFC 5869 A.1)", () => {
    const okm = hkdf(new Uint8Array(22).fill(0x0b), fromHex("000102030405060708090a0b0c"), fromHex("f0f1f2f3f4f5f6f7f8f9"), 42);
    expect(toHex(okm)).toBe("3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865");
  });
});

describe("encodings", () => {
  it("frame is length-prefixed", () => {
    expect(toHex(frame("ab", new Uint8Array([1, 2, 3])))).toBe("000261620003010203");
    expect(toHex(frame(""))).toBe("0000");
  });

  it("u64be", () => {
    expect(toHex(u64be(1))).toBe("0000000000000001");
    expect(toHex(u64be(2 ** 40))).toBe("0000010000000000");
    expect(() => u64be(-1)).toThrow();
    expect(() => u64be(2 ** 60)).toThrow();
  });

  it("base32 matches RFC 4648 test vectors (lowercase)", () => {
    const cases: [string, string][] = [["", ""], ["f", "my"], ["fo", "mzxq"], ["foo", "mzxw6"], ["foob", "mzxw6yq"], ["fooba", "mzxw6ytb"], ["foobar", "mzxw6ytboi"]];
    for (const [i, o] of cases) expect(base32(utf8(i))).toBe(o);
  });

  it("strict base64url", () => {
    expect(b64u(new Uint8Array([255, 254]))).toBe("__4");
    expect(fromB64u("__4")).toEqual(new Uint8Array([255, 254]));
    expect(() => fromB64u("__4=")).toThrow();
    expect(() => fromB64u("+/4")).toThrow();
    expect(() => fromB64u("__5")).toThrow(/non-canonical/);
    expect(() => fromB64u("AAAA", 2)).toThrow(/expected 2/);
  });
});
