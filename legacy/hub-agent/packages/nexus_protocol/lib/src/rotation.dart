import 'bytes.dart';
import 'crypto.dart';
import 'errors.dart';
import 'identity.dart';

/// Routine identity key rotation (spec §10). Not a remedy for key compromise — use revocation.
const rotationMaxAgeSec = 24 * 3600;

List<int> _bytes(String oldId, String newId, List<int> spk, List<int> kpk, int ts) =>
    frame(['nexus/v1/rotate', oldId, newId, spk, kpk, u64be(ts)]);

Future<Map<String, Object>> createRotation(Identity oldIdentity, Identity newIdentity, int now) async {
  final m = _bytes(oldIdentity.id, newIdentity.id, newIdentity.spk, newIdentity.kpk, now);
  return {
    't': 'key.rotate',
    'old': oldIdentity.id,
    'new': newIdentity.id,
    'spk': b64u(newIdentity.spk),
    'kpk': b64u(newIdentity.kpk),
    'ts': now,
    'sigOld': b64u(await ed25519Sign(oldIdentity.signSeed, m)),
    'sigNew': b64u(await ed25519Sign(newIdentity.signSeed, m)),
  };
}

Future<PublicIdentity> verifyRotation(PublicIdentity stored, Object? wire, int now) async {
  final w = wire;
  if (w is! Map || w['t'] != 'key.rotate' || w['old'] is! String || w['new'] is! String || w['spk'] is! String ||
      w['kpk'] is! String || w['ts'] is! int || w['sigOld'] is! String || w['sigNew'] is! String) {
    throw const ProtocolException(ProtocolErrorCode.invalid, 'malformed rotation');
  }
  final oldId = w['old'] as String, newId = w['new'] as String, ts = w['ts'] as int;
  if (oldId != stored.id) throw const ProtocolException(ProtocolErrorCode.auth, 'rotation is not from the stored identity');
  if ((now - ts).abs() > rotationMaxAgeSec) throw const ProtocolException(ProtocolErrorCode.expired, 'rotation outside time window');
  final spk = fromB64u(w['spk'] as String, length: 32);
  final kpk = fromB64u(w['kpk'] as String, length: 32);
  if (await deviceId(spk) != newId) throw const ProtocolException(ProtocolErrorCode.invalid, 'new id does not match key');
  if (newId == oldId) throw const ProtocolException(ProtocolErrorCode.invalid, 'rotation to the same key');
  final m = _bytes(oldId, newId, spk, kpk, ts);
  if (!await ed25519Verify(stored.spk, m, fromB64u(w['sigOld'] as String, length: 64))) {
    throw const ProtocolException(ProtocolErrorCode.auth, 'bad old-key signature');
  }
  if (!await ed25519Verify(spk, m, fromB64u(w['sigNew'] as String, length: 64))) {
    throw const ProtocolException(ProtocolErrorCode.auth, 'bad new-key signature');
  }
  return PublicIdentity(id: newId, spk: spk, kpk: kpk);
}
