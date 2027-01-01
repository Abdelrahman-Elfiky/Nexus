import 'dart:convert';
import 'dart:io';

import 'package:nexus_protocol/nexus_protocol.dart';
import 'package:test/test.dart';

/// Cross-language conformance: the Dart implementation must reproduce the vectors produced by the
/// TypeScript implementation byte-for-byte (protocol/test-vectors/v1.json).
void main() {
  final v = jsonDecode(File('../../protocol/test-vectors/v1.json').readAsStringSync()) as Map<String, dynamic>;
  late Identity agent;
  late Identity client;

  setUpAll(() async {
    final ids = v['identities'] as Map<String, dynamic>;
    Future<Identity> load(String k) {
      final j = ids[k] as Map<String, dynamic>;
      return Identity.fromSeeds(fromHex(j['signSeed'] as String), fromHex(j['kxPriv'] as String));
    }

    agent = await load('agent');
    client = await load('client');
  });

  test('frame', () {
    for (final c in (v['frame'] as List).cast<Map<String, dynamic>>()) {
      final parts = (c['parts'] as List).cast<Map<String, dynamic>>().map<Object>((p) => p.containsKey('str') ? p['str'] as String : fromHex(p['hex'] as String)).toList();
      expect(toHex(frame(parts)), c['hex']);
    }
  });

  test('base32', () {
    for (final c in (v['base32'] as List).cast<Map<String, dynamic>>()) {
      expect(base32(fromHex(c['inHex'] as String)), c['out']);
    }
  });

  test('identities derive identical public keys and device ids', () {
    final ids = v['identities'] as Map<String, dynamic>;
    for (final (name, id) in [('agent', agent), ('client', client)]) {
      final j = ids[name] as Map<String, dynamic>;
      expect(toHex(id.spk), j['spk'], reason: '$name spk');
      expect(toHex(id.kpk), j['kpk'], reason: '$name kpk');
      expect(id.id, j['id'], reason: '$name id');
    }
  });

  test('x25519 shared secret', () async {
    final x = v['x25519'] as Map<String, dynamic>;
    expect(toHex(await x25519(fromHex(x['priv'] as String), fromHex(x['peerPub'] as String))), x['shared']);
  });

  test('sealed: identical ciphertext, and Dart opens the TS-produced message', () async {
    final s = v['sealed'] as Map<String, dynamic>;
    final body = await seal(
      sender: agent,
      recipientId: client.id,
      recipientKpk: client.kpk,
      messageId: s['messageId'] as String,
      ts: s['ts'] as int,
      plaintext: utf8Bytes(s['plaintext'] as String),
      ephemeralPrivate: fromHex(s['ephemeralPrivate'] as String),
    );
    expect(body.toJson(), s['body']);
    final opened = await open(
      recipient: client,
      senderId: agent.id,
      messageId: s['messageId'] as String,
      ts: s['ts'] as int,
      body: SealedBody.fromJson(s['body']),
      expectedSenderKpk: agent.kpk,
    );
    expect(fromUtf8(opened.plaintext), s['plaintext']);
  });

  test('pairing: code, proof, SAS and request match; agent-side verify accepts', () async {
    final p = v['pairing'] as Map<String, dynamic>;
    final now = p['now'] as int;
    final token = fromHex(p['token'] as String);
    final offer = await createPairingOffer(agent: agent, hub: p['hub'] as String, name: p['name'] as String, now: now, ttlSec: p['ttlSec'] as int, token: token);
    expect(offer.code, p['code']);
    final parsed = await parsePairingCode(p['code'] as String, now);
    expect(parsed.agent.id, agent.id);
    expect(await tokenHash(token), p['tokenHashB64']);
    expect(toHex(await pairingProof(token, agent.public, client.public)), p['proof']);
    expect(await shortAuthString(agent.spk, client.spk, token), p['sas']);
    final req = await buildPairRequest(client, parsed, p['clientName'] as String, p['platform'] as String);
    expect(req, p['request']);
    final res = await verifyPairRequest(agent, token, p['request'], client.kpk);
    expect(res.sas, p['sas']);
  });

  test('handshake: identical wire messages, session id and data frames', () async {
    final h = v['handshake'] as Map<String, dynamic>;
    final now = h['now'] as int;
    final start = await initiatorStart(
      me: client, peer: agent.public, now: now,
      ephemeralPrivate: fromHex(h['initiatorEphemeral'] as String), nonce: fromHex(h['initiatorNonce'] as String),
    );
    expect(start.wire, h['hs1']);
    final resp = await responderRespond(
      me: agent, lookupPeer: (id) => id == client.id ? client.public : null, wire: h['hs1'], now: now,
      ephemeralPrivate: fromHex(h['responderEphemeral'] as String), nonce: fromHex(h['responderNonce'] as String),
    );
    expect(resp.wire, h['hs2']);
    final clientChan = await initiatorFinish(start.state, h['hs2'], now);
    expect(toHex(clientChan.sid), h['sid']);
    expect(toHex(resp.channel.sid), h['sid']);

    for (final f in (h['framesI2R'] as List).cast<Map<String, dynamic>>()) {
      final mine = await clientChan.encrypt(utf8Bytes(f['pt'] as String));
      expect(mine.toJson(), {'c': f['c'], 'ct': f['ct']});
      expect(fromUtf8(await resp.channel.decrypt(DataFrame(f['c'] as int, f['ct'] as String))), f['pt']);
    }
    for (final f in (h['framesR2I'] as List).cast<Map<String, dynamic>>()) {
      expect(fromUtf8(await clientChan.decrypt(DataFrame(f['c'] as int, f['ct'] as String))), f['pt']);
    }
  });

  test('identity rotation: identical wire and verification', () async {
    final r = v['rotation'] as Map<String, dynamic>;
    final n = r['newIdentity'] as Map<String, dynamic>;
    final rotated = await Identity.fromSeeds(fromHex(n['signSeed'] as String), fromHex(n['kxPriv'] as String));
    expect(await createRotation(client, rotated, r['now'] as int), r['wire']);
    final updated = await verifyRotation(client.public, r['wire'], r['now'] as int);
    expect(updated.id, n['id']);
  });

  test('padded inner message encoding', () {
    final p = v['paddedInner'] as Map<String, dynamic>;
    final bytes = encodeInner((p['message'] as Map).cast<String, Object?>());
    expect(toHex(bytes), p['hex']);
    expect(decodeInner(fromHex(p['hex'] as String))['m'], 'task.list');
  });
}
