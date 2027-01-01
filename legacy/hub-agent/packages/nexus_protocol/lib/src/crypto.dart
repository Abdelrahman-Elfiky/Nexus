import 'dart:math';
import 'dart:typed_data';

import 'package:cryptography/cryptography.dart' as c;
import 'package:cryptography/dart.dart' as d;

import 'bytes.dart';
import 'errors.dart';

/// Thin wrappers over package:cryptography so the rest of the library speaks raw bytes, like the TS side.
///
/// The pure-Dart implementations are used explicitly so behaviour is identical on Android, iOS,
/// Windows, macOS and in tests. (A Flutter app may later swap in platform-accelerated versions via
/// cryptography_flutter; the conformance vectors guard that swap.)
const _x25519 = d.DartX25519();
final _ed25519 = d.DartEd25519();
const _aead = d.DartChacha20.poly1305Aead();
const _sha256 = d.DartSha256();
const _hmac = d.DartHmac(d.DartSha256());
final _rng = Random.secure();

void _len(List<int> b, int n, String what) {
  if (b.length != n) throw ProtocolException(ProtocolErrorCode.crypto, '$what must be $n bytes');
}

Uint8List randomBytes(int n) => Uint8List.fromList(List<int>.generate(n, (_) => _rng.nextInt(256)));

Future<Uint8List> sha256(List<int> data) async => Uint8List.fromList((await _sha256.hash(data)).bytes);

Future<Uint8List> hmacSha256(List<int> key, List<int> data) async {
  final mac = await _hmac.calculateMac(data, secretKey: c.SecretKey(List<int>.of(key)));
  return Uint8List.fromList(mac.bytes);
}

Future<Uint8List> hkdf(List<int> ikm, List<int> salt, Object info, int length) async {
  final infoBytes = info is String ? utf8Bytes(info) : info as List<int>;
  final k = await d.DartHkdf(hmac: _hmac, outputLength: length)
      .deriveKey(secretKey: c.SecretKey(List<int>.of(ikm)), nonce: salt, info: infoBytes);
  return Uint8List.fromList(await k.extractBytes());
}

// ---- X25519 ----
Future<Uint8List> x25519PublicKey(List<int> priv) async {
  _len(priv, 32, 'private key');
  final kp = await _x25519.newKeyPairFromSeed(List<int>.of(priv));
  return Uint8List.fromList((await kp.extractPublicKey()).bytes);
}

Future<Uint8List> x25519(List<int> priv, List<int> peerPublic) async {
  _len(priv, 32, 'private key');
  _len(peerPublic, 32, 'public key');
  final kp = await _x25519.newKeyPairFromSeed(List<int>.of(priv));
  final Uint8List shared;
  try {
    final k = await _x25519.sharedSecretKey(
      keyPair: kp,
      remotePublicKey: c.SimplePublicKey(List<int>.of(peerPublic), type: c.KeyPairType.x25519),
    );
    shared = Uint8List.fromList(await k.extractBytes());
  } catch (_) {
    throw const ProtocolException(ProtocolErrorCode.crypto, 'X25519 failed');
  }
  if (shared.every((b) => b == 0)) {
    throw const ProtocolException(ProtocolErrorCode.crypto, 'X25519 produced all-zero output');
  }
  return shared;
}

// ---- Ed25519 ----
Future<Uint8List> ed25519PublicKey(List<int> seed) async {
  _len(seed, 32, 'seed');
  final kp = await _ed25519.newKeyPairFromSeed(List<int>.of(seed));
  return Uint8List.fromList((await kp.extractPublicKey()).bytes);
}

Future<Uint8List> ed25519Sign(List<int> seed, List<int> message) async {
  _len(seed, 32, 'seed');
  final kp = await _ed25519.newKeyPairFromSeed(List<int>.of(seed));
  final sig = await _ed25519.sign(message, keyPair: kp);
  return Uint8List.fromList(sig.bytes);
}

Future<bool> ed25519Verify(List<int> publicKey, List<int> message, List<int> signature) async {
  if (publicKey.length != 32 || signature.length != 64) return false;
  try {
    return await _ed25519.verify(
      message,
      signature: c.Signature(signature, publicKey: c.SimplePublicKey(publicKey, type: c.KeyPairType.ed25519)),
    );
  } catch (_) {
    return false;
  }
}

// ---- ChaCha20-Poly1305 (IETF) ----
const _tagLen = 16;

Future<Uint8List> aeadEncrypt(List<int> key, List<int> nonce, List<int> plaintext, List<int> aad) async {
  _len(key, 32, 'AEAD key');
  _len(nonce, 12, 'AEAD nonce');
  final box = await _aead.encrypt(plaintext, secretKey: c.SecretKey(List<int>.of(key)), nonce: nonce, aad: aad);
  return concatBytes([box.cipherText, box.mac.bytes]);
}

Future<Uint8List> aeadDecrypt(List<int> key, List<int> nonce, List<int> ciphertext, List<int> aad) async {
  _len(key, 32, 'AEAD key');
  _len(nonce, 12, 'AEAD nonce');
  if (ciphertext.length < _tagLen) throw const ProtocolException(ProtocolErrorCode.crypto, 'ciphertext too short');
  final body = ciphertext.sublist(0, ciphertext.length - _tagLen);
  final tag = ciphertext.sublist(ciphertext.length - _tagLen);
  try {
    final pt = await _aead.decrypt(
      c.SecretBox(body, nonce: nonce, mac: c.Mac(tag)),
      secretKey: c.SecretKey(List<int>.of(key)),
      aad: aad,
    );
    return Uint8List.fromList(pt);
  } catch (_) {
    throw const ProtocolException(ProtocolErrorCode.auth, 'decryption failed');
  }
}
