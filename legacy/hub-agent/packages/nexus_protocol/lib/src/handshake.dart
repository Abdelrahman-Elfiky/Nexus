import 'dart:typed_data';

import 'bytes.dart';
import 'crypto.dart';
import 'errors.dart';
import 'identity.dart';

const maxClockSkewSec = 300;
const _maxCounter = 1 << 32;

class DataFrame {
  final int c;
  final String ct;
  const DataFrame(this.c, this.ct);
  Map<String, Object> toJson() => {'c': c, 'ct': ct};
}

/// Bidirectional encrypted channel (spec §5.1). Calls must be serialised per channel
/// (await each encrypt/decrypt before the next) so counters stay ordered.
class SecureChannel {
  final Uint8List sid;
  final PublicIdentity peer;
  final int establishedAt;
  final Uint8List _sendKey;
  final Uint8List _recvKey;
  int _sendCounter = 0;
  int _lastRecv = -1;

  SecureChannel._(this.sid, this._sendKey, this._recvKey, this.peer, this.establishedAt);

  String get sidB64 => b64u(sid);

  bool needsRekey(int now) => _sendCounter >= _maxCounter - 1024 || now - establishedAt > 24 * 3600;

  Future<DataFrame> encrypt(List<int> plaintext) async {
    final c = _sendCounter;
    if (c >= _maxCounter) throw const ProtocolException(ProtocolErrorCode.invalid, 'session exhausted; re-handshake required');
    _sendCounter = c + 1;
    return DataFrame(c, b64u(await aeadEncrypt(_sendKey, _nonce(c), plaintext, _aad(sid, c))));
  }

  Future<Uint8List> decrypt(DataFrame f) async {
    if (f.c < 0 || f.c >= _maxCounter) throw const ProtocolException(ProtocolErrorCode.invalid, 'bad counter');
    if (f.c <= _lastRecv) throw const ProtocolException(ProtocolErrorCode.replay, 'replayed or reordered frame');
    final pt = await aeadDecrypt(_recvKey, _nonce(f.c), fromB64u(f.ct), _aad(sid, f.c));
    _lastRecv = f.c; // only advance after successful authentication
    return pt;
  }
}

Uint8List _nonce(int c) => concatBytes([Uint8List(4), u64be(c)]);
Uint8List _aad(List<int> sid, int c) => frame(['nexus/v1/data', sid, u64be(c)]);

Future<({Uint8List kI2R, Uint8List kR2I, Uint8List sid})> _derive(List<int> hs1, List<int> hs2, List<int> ikm) async {
  final transcript = await sha256(frame([hs1, hs2]));
  final okm = await hkdf(ikm, transcript, 'nexus/v1/session', 64);
  final sid = (await sha256(frame(['nexus/v1/sid', transcript]))).sublist(0, 16);
  return (kI2R: okm.sublist(0, 32), kR2I: okm.sublist(32, 64), sid: Uint8List.fromList(sid));
}

Uint8List _hs1Bytes(String i, String r, List<int> e, int ts, List<int> n) =>
    frame(['nexus/v1/hs1', i, r, e, u64be(ts), n]);

class InitiatorState {
  final Identity me;
  final PublicIdentity peer;
  final Uint8List _ePriv;
  final Uint8List _hs1Bytes;
  InitiatorState._(this.me, this.peer, this._ePriv, this._hs1Bytes);
}

/// [ephemeralPrivate] and [nonce] are test-vector hooks only.
Future<({Map<String, Object> wire, InitiatorState state})> initiatorStart({
  required Identity me,
  required PublicIdentity peer,
  required int now,
  List<int>? ephemeralPrivate,
  List<int>? nonce,
}) async {
  final ePriv = Uint8List.fromList(ephemeralPrivate ?? randomBytes(32));
  final e = await x25519PublicKey(ePriv);
  final n = Uint8List.fromList(nonce ?? randomBytes(16));
  final hs1 = _hs1Bytes(me.id, peer.id, e, now, n);
  final sig = await ed25519Sign(me.signSeed, hs1);
  return (
    wire: <String, Object>{'t': 'hs1', 'i': me.id, 'r': peer.id, 'e': b64u(e), 'ts': now, 'n': b64u(n), 'sig': b64u(sig)},
    state: InitiatorState._(me, peer, ePriv, hs1),
  );
}

Future<({Map<String, Object> wire, SecureChannel channel})> responderRespond({
  required Identity me,
  required PublicIdentity? Function(String id) lookupPeer,
  required Object? wire,
  required int now,
  bool Function(String initiatorId, String nonceB64)? checkNonce,
  List<int>? ephemeralPrivate,
  List<int>? nonce,
}) async {
  final w = wire;
  if (w is! Map || w['t'] != 'hs1' || w['i'] is! String || w['r'] is! String || w['e'] is! String ||
      w['n'] is! String || w['sig'] is! String || w['ts'] is! int) {
    throw const ProtocolException(ProtocolErrorCode.invalid, 'malformed hs1');
  }
  final iId = w['i'] as String, rId = w['r'] as String, ts = w['ts'] as int, nB64 = w['n'] as String;
  if (rId != me.id) throw const ProtocolException(ProtocolErrorCode.invalid, 'hs1 addressed to another device');
  final peer = lookupPeer(iId);
  if (peer == null) throw const ProtocolException(ProtocolErrorCode.auth, 'unknown initiator');
  if ((now - ts).abs() > maxClockSkewSec) throw const ProtocolException(ProtocolErrorCode.expired, 'hs1 timestamp outside window');
  final eI = fromB64u(w['e'] as String, length: 32);
  final nI = fromB64u(nB64, length: 16);
  final hs1 = _hs1Bytes(iId, rId, eI, ts, nI);
  if (!await ed25519Verify(peer.spk, hs1, fromB64u(w['sig'] as String, length: 64))) {
    throw const ProtocolException(ProtocolErrorCode.auth, 'bad hs1 signature');
  }
  if (checkNonce != null && !checkNonce(iId, nB64)) throw const ProtocolException(ProtocolErrorCode.replay, 'hs1 replay');

  final ePriv = Uint8List.fromList(ephemeralPrivate ?? randomBytes(32));
  final eR = await x25519PublicKey(ePriv);
  final nR = Uint8List.fromList(nonce ?? randomBytes(16));
  final hs2 = frame(['nexus/v1/hs2', await sha256(hs1), eR, nR]);
  final sig = await ed25519Sign(me.signSeed, hs2);
  final ikm = concatBytes([await x25519(ePriv, eI), await x25519(me.kxPriv, eI), await x25519(ePriv, peer.kpk)]);
  ePriv.fillRange(0, 32, 0);
  final k = await _derive(hs1, hs2, ikm);
  return (
    wire: <String, Object>{'t': 'hs2', 'e': b64u(eR), 'n': b64u(nR), 'sig': b64u(sig)},
    channel: SecureChannel._(k.sid, k.kR2I, k.kI2R, peer, now),
  );
}

Future<SecureChannel> initiatorFinish(InitiatorState state, Object? wire, int now) async {
  final w = wire;
  if (w is! Map || w['t'] != 'hs2' || w['e'] is! String || w['n'] is! String || w['sig'] is! String) {
    throw const ProtocolException(ProtocolErrorCode.invalid, 'malformed hs2');
  }
  final eR = fromB64u(w['e'] as String, length: 32);
  final nR = fromB64u(w['n'] as String, length: 16);
  final hs2 = frame(['nexus/v1/hs2', await sha256(state._hs1Bytes), eR, nR]);
  if (!await ed25519Verify(state.peer.spk, hs2, fromB64u(w['sig'] as String, length: 64))) {
    throw const ProtocolException(ProtocolErrorCode.auth, 'bad hs2 signature');
  }
  final ikm = concatBytes([
    await x25519(state._ePriv, eR),
    await x25519(state._ePriv, state.peer.kpk),
    await x25519(state.me.kxPriv, eR),
  ]);
  state._ePriv.fillRange(0, 32, 0);
  final k = await _derive(state._hs1Bytes, hs2, ikm);
  return SecureChannel._(k.sid, k.kI2R, k.kR2I, state.peer, now);
}
