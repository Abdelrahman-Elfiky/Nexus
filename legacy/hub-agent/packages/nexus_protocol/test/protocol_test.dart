import 'dart:convert';

import 'package:nexus_protocol/nexus_protocol.dart';
import 'package:test/test.dart';

const now = 1765800000;
final throwsProtocol = throwsA(isA<ProtocolException>());
Matcher throwsCode(ProtocolErrorCode c) => throwsA(isA<ProtocolException>().having((e) => e.code, 'code', c));

void main() {
  group('RFC known-answer tests', () {
    test('X25519 (RFC 7748 §6.1)', () async {
      final a = fromHex('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
      final b = fromHex('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb');
      expect(toHex(await x25519PublicKey(a)), '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
      expect(toHex(await x25519(a, await x25519PublicKey(b))), '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742');
    });

    test('X25519 rejects all-zero output', () async {
      final a = fromHex('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
      await expectLater(x25519(a, List<int>.filled(32, 0)), throwsProtocol);
    });

    test('Ed25519 (RFC 8032 test 1)', () async {
      final sk = fromHex('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60');
      final pk = await ed25519PublicKey(sk);
      expect(toHex(pk), 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a');
      final sig = await ed25519Sign(sk, []);
      expect(toHex(sig), 'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b');
      expect(await ed25519Verify(pk, [], sig), isTrue);
      sig[0] ^= 1;
      expect(await ed25519Verify(pk, [], sig), isFalse);
    });

    test('ChaCha20-Poly1305 (RFC 8439 §2.8.2)', () async {
      final key = fromHex('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f');
      final nonce = fromHex('070000004041424344454647');
      final aad = fromHex('50515253c0c1c2c3c4c5c6c7');
      final pt = utf8Bytes("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.");
      final ct = await aeadEncrypt(key, nonce, pt, aad);
      expect(toHex(ct.sublist(ct.length - 16)), '1ae10b594f09e26a7e902ecbd0600691');
      expect(await aeadDecrypt(key, nonce, ct, aad), pt);
      ct[3] ^= 0x80;
      await expectLater(aeadDecrypt(key, nonce, ct, aad), throwsCode(ProtocolErrorCode.auth));
    });

    test('HKDF-SHA256 (RFC 5869 A.1)', () async {
      final okm = await hkdf(List<int>.filled(22, 0x0b), fromHex('000102030405060708090a0b0c'), fromHex('f0f1f2f3f4f5f6f7f8f9'), 42);
      expect(toHex(okm), '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865');
    });
  });

  group('encodings', () {
    test('base32 RFC 4648 vectors', () {
      const cases = {'': '', 'f': 'my', 'fo': 'mzxq', 'foo': 'mzxw6', 'foob': 'mzxw6yq', 'fooba': 'mzxw6ytb', 'foobar': 'mzxw6ytboi'};
      cases.forEach((i, o) => expect(base32(utf8Bytes(i)), o));
    });

    test('strict base64url', () {
      expect(b64u([255, 254]), '__4');
      expect(fromB64u('__4'), [255, 254]);
      expect(() => fromB64u('__4='), throwsProtocol);
      expect(() => fromB64u('+/4'), throwsProtocol);
      expect(() => fromB64u('__5'), throwsProtocol);
      expect(() => fromB64u('AAAA', length: 2), throwsProtocol);
    });

    test('u64be', () {
      expect(toHex(u64be(1)), '0000000000000001');
      expect(toHex(u64be(1 << 40)), '0000010000000000');
      expect(() => u64be(-1), throwsProtocol);
    });
  });

  group('sealed', () {
    test('round-trip and tamper detection', () async {
      final a = await Identity.generate();
      final b = await Identity.generate();
      final body = await seal(sender: a, recipientId: b.id, recipientKpk: b.kpk, messageId: 'm1', ts: now, plaintext: utf8Bytes('hi'));
      final out = await open(recipient: b, senderId: a.id, messageId: 'm1', ts: now, body: body, expectedSenderKpk: a.kpk);
      expect(fromUtf8(out.plaintext), 'hi');
      await expectLater(open(recipient: b, senderId: a.id, messageId: 'm2', ts: now, body: body), throwsCode(ProtocolErrorCode.auth));
      final m = await Identity.generate();
      await expectLater(
        open(recipient: b, senderId: a.id, messageId: 'm1', ts: now, body: body, expectedSenderKpk: m.kpk),
        throwsCode(ProtocolErrorCode.auth),
      );
    });
  });

  group('pairing', () {
    test('rejects wrong token, expired code, insecure hub', () async {
      final agent = await Identity.generate();
      final client = await Identity.generate();
      final offer = await createPairingOffer(agent: agent, hub: 'wss://h.example', name: 'L', now: now, ttlSec: 60);
      final parsed = await parsePairingCode(offer.code, now);
      final forged = ParsedOffer(hub: parsed.hub, name: parsed.name, exp: parsed.exp, agent: parsed.agent, token: randomBytes(32));
      final req = await buildPairRequest(client, forged, 'P', 'ios');
      await expectLater(verifyPairRequest(agent, offer.token, req, client.kpk), throwsCode(ProtocolErrorCode.auth));
      await expectLater(parsePairingCode(offer.code, now + 61), throwsCode(ProtocolErrorCode.expired));
      await expectLater(createPairingOffer(agent: agent, hub: 'ws://evil.example', name: 'L', now: now), throwsProtocol);
      await expectLater(parsePairingCode('nexus1:${b64u(utf8.encode('{"v":2}'))}', now), throwsProtocol);
    });
  });

  group('handshake', () {
    test('channels interoperate and reject replays', () async {
      final app = await Identity.generate();
      final agent = await Identity.generate();
      final s = await initiatorStart(me: app, peer: agent.public, now: now);
      final r = await responderRespond(me: agent, lookupPeer: (id) => id == app.id ? app.public : null, wire: s.wire, now: now);
      final appChan = await initiatorFinish(s.state, r.wire, now);
      final f0 = await appChan.encrypt(utf8Bytes('a'));
      final f1 = await appChan.encrypt(utf8Bytes('b'));
      expect(fromUtf8(await r.channel.decrypt(f1)), 'b');
      await expectLater(r.channel.decrypt(f0), throwsCode(ProtocolErrorCode.replay));
      expect(fromUtf8(await appChan.decrypt(await r.channel.encrypt(utf8Bytes('pong')))), 'pong');
    });

    test('rejects unknown initiator and stale timestamp', () async {
      final app = await Identity.generate();
      final agent = await Identity.generate();
      final s = await initiatorStart(me: app, peer: agent.public, now: now - 301);
      await expectLater(responderRespond(me: agent, lookupPeer: (_) => null, wire: s.wire, now: now), throwsCode(ProtocolErrorCode.auth));
      await expectLater(
        responderRespond(me: agent, lookupPeer: (_) => app.public, wire: s.wire, now: now),
        throwsCode(ProtocolErrorCode.expired),
      );
    });
  });

  group('envelope', () {
    test('validates structure', () async {
      final a = await Identity.generate();
      final b = await Identity.generate();
      final good = {'v': 1, 'id': 'm1', 'from': a.id, 'to': b.id, 'ts': now, 'mode': 'session', 'body': {'sid': 'AAAA', 'c': 0, 'ct': 'AAAA'}};
      expect(parseEnvelope(jsonEncode(good)).mode, 'session');
      for (final bad in [
        {...good, 'v': 2},
        {...good, 'to': a.id},
        {...good, 'id': 'has space'},
        {...good, 'mode': 'plain'},
        {...good, 'body': {'sid': 'AAAA', 'c': -1, 'ct': 'AAAA'}},
      ]) {
        expect(() => parseEnvelope(jsonEncode(bad)), throwsProtocol);
      }
    });
  });

  group('replay guard + padding', () {
    test('replay guard verdicts and eviction floor', () {
      final g = SealedReplayGuard(maxEntries: 3);
      for (var i = 0; i < 4; i++) {
        expect(g.check('s', 'm$i', now + i, now + 10), ReplayVerdict.ok);
      }
      expect(g.check('s', 'm3', now + 3, now + 10), ReplayVerdict.replay);
      expect(g.check('s', 'm0', now, now + 10), ReplayVerdict.tooOld);
      expect(g.check('s', 'x', now + 3600, now), ReplayVerdict.future);
      expect(SealedReplayGuard.fromJson(g.toJson(), maxEntries: 3).check('s', 'm3', now + 3, now + 10), ReplayVerdict.replay);
    });

    test('padded lengths match the TS buckets', () {
      expect([paddedLength(1), paddedLength(256), paddedLength(257), paddedLength(4096), paddedLength(4097), paddedLength(70000)],
          [256, 256, 512, 4096, 8192, 131072]);
    });
  });
}
