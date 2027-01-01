import 'dart:convert';
import 'dart:typed_data';

import 'bytes.dart';
import 'crypto.dart';
import 'errors.dart';
import 'identity.dart';

const pairingPrefix = 'nexus1:';
const maxOfferTtlSec = 600;
const _maxCodeLen = 2048;
const platforms = ['android', 'ios', 'windows', 'macos', 'linux', 'web', 'cli'];

bool isAllowedHubUrl(String hub) {
  final u = Uri.tryParse(hub);
  if (u == null || !u.hasAuthority) return false;
  if (u.scheme == 'wss') return true;
  return u.scheme == 'ws' && const ['localhost', '127.0.0.1', '::1'].contains(u.host);
}

Future<String> tokenHash(List<int> token) async => b64u(await sha256(token));

class ParsedOffer {
  final String hub;
  final String name;
  final int exp;
  final PublicIdentity agent;
  final Uint8List token;
  const ParsedOffer({required this.hub, required this.name, required this.exp, required this.agent, required this.token});
}

/// Agent side (spec §4.1). The app normally only parses offers; this exists for parity and tests.
Future<({String code, Uint8List token})> createPairingOffer({
  required Identity agent,
  required String hub,
  required String name,
  required int now,
  int ttlSec = maxOfferTtlSec,
  List<int>? token,
}) async {
  if (ttlSec <= 0 || ttlSec > maxOfferTtlSec) throw const ProtocolException(ProtocolErrorCode.invalid, 'offer ttl out of range');
  if (!isAllowedHubUrl(hub)) throw const ProtocolException(ProtocolErrorCode.invalid, 'hub URL must use wss://');
  final tok = Uint8List.fromList(token ?? randomBytes(32));
  final offer = {
    'v': 1,
    'hub': hub,
    'agent': agent.id,
    'name': name,
    'spk': b64u(agent.spk),
    'kpk': b64u(agent.kpk),
    'tok': b64u(tok),
    'exp': now + ttlSec,
  };
  return (code: pairingPrefix + b64u(utf8Bytes(jsonEncode(offer))), token: tok);
}

Future<ParsedOffer> parsePairingCode(String code, int now) async {
  final t = code.trim();
  if (t.length > _maxCodeLen || !t.startsWith(pairingPrefix)) {
    throw const ProtocolException(ProtocolErrorCode.invalid, 'not a Nexus pairing code');
  }
  final Object? decoded;
  try {
    decoded = jsonDecode(fromUtf8(fromB64u(t.substring(pairingPrefix.length))));
  } on FormatException {
    throw const ProtocolException(ProtocolErrorCode.invalid, 'pairing code is not valid JSON');
  }
  if (decoded is! Map || decoded['v'] != 1) throw const ProtocolException(ProtocolErrorCode.invalid, 'unsupported pairing version');
  for (final f in const ['hub', 'agent', 'name', 'spk', 'kpk', 'tok']) {
    if (decoded[f] is! String) throw ProtocolException(ProtocolErrorCode.invalid, 'pairing field $f missing');
  }
  final exp = decoded['exp'];
  if (exp is! int) throw const ProtocolException(ProtocolErrorCode.invalid, 'pairing exp missing');
  final hub = decoded['hub'] as String;
  final name = decoded['name'] as String;
  if (!isAllowedHubUrl(hub)) throw const ProtocolException(ProtocolErrorCode.invalid, 'hub URL not allowed');
  if (name.length > 64) throw const ProtocolException(ProtocolErrorCode.invalid, 'agent name too long');
  final spk = fromB64u(decoded['spk'] as String, length: 32);
  final kpk = fromB64u(decoded['kpk'] as String, length: 32);
  final token = fromB64u(decoded['tok'] as String, length: 32);
  final agentId = decoded['agent'] as String;
  if (await deviceId(spk) != agentId) throw const ProtocolException(ProtocolErrorCode.invalid, 'agent id does not match key');
  if (exp <= now) throw const ProtocolException(ProtocolErrorCode.expired, 'pairing code expired');
  if (exp > now + maxOfferTtlSec + 60) throw const ProtocolException(ProtocolErrorCode.invalid, 'pairing code lifetime too long');
  return ParsedOffer(hub: hub, name: name, exp: exp, agent: PublicIdentity(id: agentId, spk: spk, kpk: kpk), token: token);
}

Future<Uint8List> pairingProof(List<int> token, PublicIdentity agent, PublicIdentity client) =>
    hmacSha256(token, frame(['nexus/v1/pair-proof', agent.id, client.id, agent.spk, agent.kpk, client.spk, client.kpk]));

Future<String> shortAuthString(List<int> agentSpk, List<int> clientSpk, List<int> token) async {
  final h = await sha256(frame(['nexus/v1/sas', agentSpk, clientSpk, token]));
  return (readU32be(h) % 1000000).toString().padLeft(6, '0');
}

Future<Map<String, String>> buildPairRequest(Identity client, ParsedOffer offer, String name, String platform) async => {
      't': 'pair.request',
      'client': client.id,
      'spk': b64u(client.spk),
      'kpk': b64u(client.kpk),
      'name': name,
      'platform': platform,
      'proof': b64u(await pairingProof(offer.token, offer.agent, client.public)),
    };

/// Agent side of spec §4.2. Token expiry / single-use tracking is the caller's responsibility.
Future<({PublicIdentity client, String name, String platform, String sas})> verifyPairRequest(
  Identity agent,
  List<int> token,
  Object? req,
  List<int> sealedSenderKpk,
) async {
  if (req is! Map || req['t'] != 'pair.request') throw const ProtocolException(ProtocolErrorCode.invalid, 'not a pair request');
  for (final f in const ['client', 'spk', 'kpk', 'name', 'platform', 'proof']) {
    if (req[f] is! String) throw ProtocolException(ProtocolErrorCode.invalid, 'pair request field $f missing');
  }
  final name = req['name'] as String;
  final platform = req['platform'] as String;
  if (name.isEmpty || name.length > 64) throw const ProtocolException(ProtocolErrorCode.invalid, 'device name length');
  if (!platforms.contains(platform)) throw const ProtocolException(ProtocolErrorCode.invalid, 'unknown platform');
  final spk = fromB64u(req['spk'] as String, length: 32);
  final kpk = fromB64u(req['kpk'] as String, length: 32);
  if (await deviceId(spk) != req['client']) throw const ProtocolException(ProtocolErrorCode.invalid, 'client id does not match key');
  if (!equalBytes(kpk, sealedSenderKpk)) throw const ProtocolException(ProtocolErrorCode.auth, 'sealed sender key mismatch');
  final client = PublicIdentity(id: req['client'] as String, spk: spk, kpk: kpk);
  final expected = await pairingProof(token, agent, client);
  if (!equalBytes(expected, fromB64u(req['proof'] as String, length: 32))) {
    throw const ProtocolException(ProtocolErrorCode.auth, 'invalid pairing proof');
  }
  return (client: client, name: name, platform: platform, sas: await shortAuthString(agent.spk, spk, token));
}
