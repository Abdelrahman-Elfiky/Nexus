import 'dart:typed_data';

import 'bytes.dart';
import 'crypto.dart';
import 'errors.dart';

final deviceIdRe = RegExp(r'^[a-z2-7]{26}$');

/// What a peer stores about another device.
class PublicIdentity {
  final String id;
  final Uint8List spk;
  final Uint8List kpk;
  const PublicIdentity({required this.id, required this.spk, required this.kpk});

  Map<String, String> toJson() => {'id': id, 'spk': b64u(spk), 'kpk': b64u(kpk)};

  /// Parses and validates (id must match spk).
  static Future<PublicIdentity> fromJson(Object? j) async {
    if (j is! Map) throw const ProtocolException(ProtocolErrorCode.invalid, 'identity must be an object');
    final id = j['id'], spkS = j['spk'], kpkS = j['kpk'];
    if (id is! String || spkS is! String || kpkS is! String) {
      throw const ProtocolException(ProtocolErrorCode.invalid, 'identity fields missing');
    }
    final spk = fromB64u(spkS, length: 32);
    final kpk = fromB64u(kpkS, length: 32);
    if (await deviceId(spk) != id) {
      throw const ProtocolException(ProtocolErrorCode.invalid, 'identity id does not match signing key');
    }
    return PublicIdentity(id: id, spk: spk, kpk: kpk);
  }
}

/// Private identity of one device. Never leaves the device; persist only via secure storage.
class Identity extends PublicIdentity {
  final Uint8List signSeed;
  final Uint8List kxPriv;
  const Identity._({required super.id, required super.spk, required super.kpk, required this.signSeed, required this.kxPriv});

  PublicIdentity get public => PublicIdentity(id: id, spk: spk, kpk: kpk);

  static Future<Identity> fromSeeds(List<int> signSeed, List<int> kxPriv) async {
    final spk = await ed25519PublicKey(signSeed);
    final kpk = await x25519PublicKey(kxPriv);
    return Identity._(
      id: await deviceId(spk),
      spk: spk,
      kpk: kpk,
      signSeed: Uint8List.fromList(signSeed),
      kxPriv: Uint8List.fromList(kxPriv),
    );
  }

  static Future<Identity> generate() => fromSeeds(randomBytes(32), randomBytes(32));

  /// At-rest form. Callers MUST keep it in platform secure storage (Keychain / Keystore / DPAPI).
  Map<String, Object> toSecretJson() => {'v': 1, 'sign': b64u(signSeed), 'kx': b64u(kxPriv)};

  static Future<Identity> fromSecretJson(Object? j) async {
    if (j is! Map || j['v'] != 1 || j['sign'] is! String || j['kx'] is! String) {
      throw const ProtocolException(ProtocolErrorCode.invalid, 'invalid identity secret');
    }
    return fromSeeds(fromB64u(j['sign'] as String, length: 32), fromB64u(j['kx'] as String, length: 32));
  }
}

Future<String> deviceId(List<int> spk) async => base32(await sha256(spk)).substring(0, 26);
