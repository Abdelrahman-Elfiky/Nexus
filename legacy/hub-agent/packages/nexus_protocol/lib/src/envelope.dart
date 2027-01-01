import 'dart:convert';

import 'errors.dart';
import 'identity.dart';
import 'sealed.dart';

const maxEnvelopeBytes = 1536 * 1024;
final _b64Re = RegExp(r'^[A-Za-z0-9_-]+$');
bool _isB64(Object? x) => x is String && _b64Re.hasMatch(x);

/// Outer envelope (spec §7). The body stays a JSON map; mode-specific code interprets it.
class Envelope {
  final String id;
  final String from;
  final String to;
  final int ts;
  final String mode;
  final Map<String, Object?> body;
  const Envelope({required this.id, required this.from, required this.to, required this.ts, required this.mode, required this.body});

  Map<String, Object?> toJson() => {'v': 1, 'id': id, 'from': from, 'to': to, 'ts': ts, 'mode': mode, 'body': body};
}

Envelope parseEnvelope(String raw) {
  if (utf8.encode(raw).length > maxEnvelopeBytes) throw const ProtocolException(ProtocolErrorCode.tooLarge, 'envelope too large');
  final Object? o;
  try {
    o = jsonDecode(raw);
  } on FormatException {
    throw const ProtocolException(ProtocolErrorCode.invalid, 'envelope is not JSON');
  }
  return validateEnvelope(o);
}

Envelope validateEnvelope(Object? o) {
  ProtocolException bad(String m) => ProtocolException(ProtocolErrorCode.invalid, m);
  if (o is! Map<String, Object?>) throw bad('envelope must be an object');
  if (o['v'] != 1) throw bad('unsupported envelope version');
  final id = o['id'], from = o['from'], to = o['to'], ts = o['ts'], mode = o['mode'], b = o['body'];
  if (id is! String || !messageIdRe.hasMatch(id)) throw bad('bad envelope id');
  if (from is! String || !deviceIdRe.hasMatch(from)) throw bad('bad from');
  if (to is! String || !deviceIdRe.hasMatch(to)) throw bad('bad to');
  if (from == to) throw bad('from == to');
  if (ts is! int || ts < 0) throw bad('bad ts');
  if (b is! Map<String, Object?>) throw bad('bad body');
  switch (mode) {
    case 'hs':
      if (b['t'] == 'hs1') {
        if (b['i'] is! String || b['r'] is! String || !_isB64(b['e']) || b['ts'] is! int || !_isB64(b['n']) || !_isB64(b['sig'])) {
          throw bad('bad hs1 body');
        }
        if (b['i'] != from || b['r'] != to) throw bad('hs1 ids do not match envelope');
      } else if (b['t'] == 'hs2') {
        if (!_isB64(b['e']) || !_isB64(b['n']) || !_isB64(b['sig'])) throw bad('bad hs2 body');
      } else {
        throw bad('unknown handshake message');
      }
    case 'session':
      final c = b['c'];
      if (!_isB64(b['sid']) || !_isB64(b['ct']) || c is! int || c < 0) throw bad('bad session body');
    case 'sealed':
      if (!_isB64(b['eph']) || !_isB64(b['skp']) || !_isB64(b['ct'])) throw bad('bad sealed body');
    default:
      throw bad('unknown mode');
  }
  return Envelope(id: id, from: from, to: to, ts: ts, mode: mode as String, body: b);
}
