import 'dart:typed_data';

import 'bytes.dart';
import 'crypto.dart';
import 'errors.dart';
import 'identity.dart';

const maxPlaintext = 1024 * 1024;
final messageIdRe = RegExp(r'^[A-Za-z0-9_-]{1,64}$');
final _zeroNonce = Uint8List(12);

class SealedBody {
  final String eph;
  final String skp;
  final String ct;
  const SealedBody({required this.eph, required this.skp, required this.ct});

  Map<String, String> toJson() => {'eph': eph, 'skp': skp, 'ct': ct};

  static SealedBody fromJson(Object? j) {
    if (j is! Map || j['eph'] is! String || j['skp'] is! String || j['ct'] is! String) {
      throw const ProtocolException(ProtocolErrorCode.invalid, 'bad sealed body');
    }
    return SealedBody(eph: j['eph'] as String, skp: j['skp'] as String, ct: j['ct'] as String);
  }
}

Uint8List _header(String senderId, String recipientId, String messageId, int ts, List<int> eph) {
  if (!messageIdRe.hasMatch(messageId)) throw const ProtocolException(ProtocolErrorCode.invalid, 'invalid message id');
  return frame(['nexus/v1/sealed', senderId, recipientId, messageId, u64be(ts), eph]);
}

Future<Uint8List> _key(List<int> hdr, List<int> ikm, List<int> senderKpk, List<int> recipientKpk) async {
  final salt = await sha256(frame([hdr, senderKpk, recipientKpk]));
  return hkdf(ikm, salt, 'nexus/v1/sealed-key', 32);
}

/// Spec §6. [ephemeralPrivate] is a test-vector hook only.
Future<SealedBody> seal({
  required Identity sender,
  required String recipientId,
  required List<int> recipientKpk,
  required String messageId,
  required int ts,
  required List<int> plaintext,
  List<int>? ephemeralPrivate,
}) async {
  if (plaintext.length > maxPlaintext) throw const ProtocolException(ProtocolErrorCode.tooLarge, 'plaintext too large');
  final ePriv = Uint8List.fromList(ephemeralPrivate ?? randomBytes(32));
  final ePub = await x25519PublicKey(ePriv);
  final hdr = _header(sender.id, recipientId, messageId, ts, ePub);
  final ikm = concatBytes([await x25519(ePriv, recipientKpk), await x25519(sender.kxPriv, recipientKpk)]);
  final key = await _key(hdr, ikm, sender.kpk, recipientKpk);
  final ct = await aeadEncrypt(key, _zeroNonce, plaintext, hdr);
  ePriv.fillRange(0, ePriv.length, 0);
  return SealedBody(eph: b64u(ePub), skp: b64u(sender.kpk), ct: b64u(ct));
}

class Opened {
  final Uint8List plaintext;
  final Uint8List senderKpk;
  const Opened(this.plaintext, this.senderKpk);
}

/// [expectedSenderKpk] may be omitted ONLY for pair.request (authenticated by the pairing proof).
Future<Opened> open({
  required Identity recipient,
  required String senderId,
  required String messageId,
  required int ts,
  required SealedBody body,
  List<int>? expectedSenderKpk,
}) async {
  final ePub = fromB64u(body.eph, length: 32);
  final senderKpk = fromB64u(body.skp, length: 32);
  final ct = fromB64u(body.ct);
  if (ct.length > maxPlaintext + 16) throw const ProtocolException(ProtocolErrorCode.tooLarge, 'ciphertext too large');
  if (expectedSenderKpk != null && !equalBytes(expectedSenderKpk, senderKpk)) {
    throw const ProtocolException(ProtocolErrorCode.auth, 'sender key mismatch');
  }
  final hdr = _header(senderId, recipient.id, messageId, ts, ePub);
  final ikm = concatBytes([await x25519(recipient.kxPriv, ePub), await x25519(recipient.kxPriv, senderKpk)]);
  final key = await _key(hdr, ikm, senderKpk, recipient.kpk);
  return Opened(await aeadDecrypt(key, _zeroNonce, ct, hdr), senderKpk);
}
