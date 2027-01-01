import 'dart:convert';
import 'dart:typed_data';

import 'errors.dart';

Uint8List utf8Bytes(String s) => Uint8List.fromList(utf8.encode(s));

String fromUtf8(List<int> b) {
  try {
    return const Utf8Decoder(allowMalformed: false).convert(b);
  } on FormatException {
    throw const ProtocolException(ProtocolErrorCode.encoding, 'invalid UTF-8');
  }
}

Uint8List concatBytes(Iterable<List<int>> parts) {
  final b = BytesBuilder(copy: false);
  for (final p in parts) {
    b.add(p);
  }
  return b.toBytes();
}

Uint8List u16be(int n) {
  if (n < 0 || n > 0xffff) throw ProtocolException(ProtocolErrorCode.encoding, 'u16 out of range: $n');
  return Uint8List.fromList([(n >> 8) & 0xff, n & 0xff]);
}

/// Big-endian u64. Dart VM/AOT ints are 64-bit; values used by the protocol are < 2^53.
Uint8List u64be(int n) {
  if (n < 0 || n > 0x1fffffffffffff) throw ProtocolException(ProtocolErrorCode.encoding, 'u64 out of range: $n');
  final out = Uint8List(8);
  var v = n;
  for (var i = 7; i >= 0; i--) {
    out[i] = v & 0xff;
    v = v >> 8;
  }
  return out;
}

int readU32be(List<int> b) => (b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3];

/// Length-prefixed framing (spec §1). Parts are `String` (UTF-8 encoded) or `List<int>`.
Uint8List frame(List<Object> parts) {
  final b = BytesBuilder(copy: false);
  for (final p in parts) {
    final bytes = switch (p) {
      String s => utf8Bytes(s),
      List<int> l => l,
      _ => throw ArgumentError('frame part must be String or List<int>'),
    };
    b.add(u16be(bytes.length));
    b.add(bytes);
  }
  return b.toBytes();
}

final _b64uRe = RegExp(r'^[A-Za-z0-9_-]*$');

String b64u(List<int> b) => base64Url.encode(b).replaceAll('=', '');

/// Strict base64url decode: no padding, no foreign characters, canonical only.
Uint8List fromB64u(String s, {int? length}) {
  if (!_b64uRe.hasMatch(s) || s.length % 4 == 1) {
    throw const ProtocolException(ProtocolErrorCode.encoding, 'invalid base64url');
  }
  final padded = s + '=' * ((4 - s.length % 4) % 4);
  final Uint8List out;
  try {
    out = base64Url.decode(padded);
  } on FormatException {
    throw const ProtocolException(ProtocolErrorCode.encoding, 'invalid base64url');
  }
  if (b64u(out) != s) throw const ProtocolException(ProtocolErrorCode.encoding, 'non-canonical base64url');
  if (length != null && out.length != length) {
    throw ProtocolException(ProtocolErrorCode.encoding, 'expected $length bytes, got ${out.length}');
  }
  return out;
}

const _b32 = 'abcdefghijklmnopqrstuvwxyz234567';

/// RFC 4648 base32, lowercase, no padding.
String base32(List<int> b) {
  final out = StringBuffer();
  var bits = 0;
  var value = 0;
  for (final byte in b) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out.write(_b32[(value >> (bits - 5)) & 31]);
      bits -= 5;
    }
  }
  if (bits > 0) out.write(_b32[(value << (5 - bits)) & 31]);
  return out.toString();
}

/// Constant-time comparison.
bool equalBytes(List<int> a, List<int> b) {
  if (a.length != b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff == 0;
}

String toHex(List<int> b) => b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();

Uint8List fromHex(String s) {
  if (!RegExp(r'^(?:[0-9a-f]{2})*$').hasMatch(s)) throw const ProtocolException(ProtocolErrorCode.encoding, 'invalid hex');
  return Uint8List.fromList([for (var i = 0; i < s.length; i += 2) int.parse(s.substring(i, i + 2), radix: 16)]);
}
