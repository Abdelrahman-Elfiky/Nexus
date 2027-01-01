import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';

import 'bytes.dart';
import 'errors.dart';

/// Inner messages (spec §8) and size padding (§8.1).
final _nameRe = RegExp(r'^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)*$');

Map<String, Object?> validateInner(Object? o) {
  ProtocolException bad(String m) => ProtocolException(ProtocolErrorCode.invalid, m);
  if (o is! Map<String, Object?>) throw bad('message must be an object');
  final id = o['id'];
  switch (o['k']) {
    case 'req':
      final m = o['m'];
      if (id is! String || !RegExp(r'^[A-Za-z0-9_-]{22}$').hasMatch(id)) throw bad('bad req id');
      final iat = o['iat'], exp = o['exp'];
      if (iat is! int || exp is! int || iat < 0 || exp <= iat) throw bad('bad command lifetime');
      if (m is! String || !_nameRe.hasMatch(m) || m.length > 64) throw bad('bad method');
      if (o['p'] is! Map) throw bad('bad params');
    case 'res':
      if (id is! String || id.isEmpty || id.length > 64) throw bad('bad res id');
      if (o.containsKey('r') == o.containsKey('e')) throw bad('res needs exactly one of r/e');
      final e = o['e'];
      if (o.containsKey('e') && (e is! Map || e['code'] is! String || e['message'] is! String)) throw bad('bad error');
    case 'evt':
      final t = o['topic'];
      if (t is! String || !_nameRe.hasMatch(t) || t.length > 64) throw bad('bad topic');
    default:
      throw bad('unknown message kind');
  }
  return o;
}

int paddedLength(int n) {
  const minBucket = 256, largeStep = 64 * 1024;
  if (n <= minBucket) return minBucket;
  if (n <= largeStep) return 1 << (math.log(n - 1) / math.ln2).floor() + 1;
  return ((n + largeStep - 1) ~/ largeStep) * largeStep;
}

Uint8List encodeInner(Map<String, Object?> msg) {
  final json = utf8Bytes(jsonEncode(validateInner(msg)));
  final out = Uint8List(paddedLength(json.length))..fillRange(0, paddedLength(json.length), 0x20);
  out.setRange(0, json.length, json);
  return out;
}

Map<String, Object?> decodeInner(List<int> bytes) {
  final Object? parsed;
  try {
    parsed = jsonDecode(fromUtf8(bytes));
  } on FormatException {
    throw const ProtocolException(ProtocolErrorCode.invalid, 'inner message is not JSON');
  }
  return validateInner(parsed);
}
