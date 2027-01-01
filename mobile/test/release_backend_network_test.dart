// The configured origin and the signed-in session on the wire, against a local stand-in server. No widget binding, so real sockets work.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/features/account/domain/account_deletion.dart';
import 'package:nexus_mobile/features/devmcp/data/http_dev_backend.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

const _secret = 'SECRET-ACCESS-TOKEN-VALUE';
final _creds = DevCredentials(mcpToken: 'mcp', sessionToken: _secret, expiresAt: DateTime.utc(2099), viaOAuth: true);

void main() {
  group('the configured origin is what the client talks to, with the signed-in session', () {
    late HttpServer server;
    late List<HttpRequest> seen;
    late int status;
    setUp(() async {
      seen = [];
      status = 200;
      server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      server.listen((req) async {
        seen.add(req);
        req.response.statusCode = status;
        req.response.headers.contentType = ContentType.json;
        req.response.write(jsonEncode({'state': 'none'}));
        await req.response.close();
      });
    });
    tearDown(() => server.close(force: true));

    test('requests go to the configured host, on the mobile route, with the bearer session token and no Origin header', () async {
      final b = HttpDevBackend(origin: 'http://127.0.0.1:${server.port}');
      final st = await b.deletionStatus(_creds);
      expect(st.phase, DeletionPhase.none);
      final req = seen.single;
      expect(req.uri.path, '/api/mobile/v1/account/deletion');
      expect(req.headers.value('authorization'), 'Bearer $_secret');
      expect(req.headers.value('origin'), isNull, reason: 'a native app sends no Origin');
    });

    test('an unauthorized answer is reported as signed out, never with a token in the message', () async {
      status = 401;
      final b = HttpDevBackend(origin: 'http://127.0.0.1:${server.port}');
      await expectLater(b.deletionStatus(_creds), throwsA(isA<BackendFailure>().having((f) => f.kind, 'kind', FailureKind.unauthorized).having((f) => f.message, 'message', isNot(contains(_secret)))));
    });

    test('an unavailable backend (503) is a safe failure', () async {
      status = 503;
      final b = HttpDevBackend(origin: 'http://127.0.0.1:${server.port}');
      await expectLater(b.deletionStatus(_creds), throwsA(isA<BackendFailure>().having((f) => f.message, 'message', isNot(contains(_secret)))));
    });
  });

  test('a backend that cannot be reached is reported as unreachable without exposing the token', () async {
    final probe = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final port = probe.port;
    await probe.close(force: true); // nothing listens here now
    final b = HttpDevBackend(origin: 'http://127.0.0.1:$port');
    await expectLater(b.deletionStatus(_creds), throwsA(isA<BackendFailure>().having((f) => f.kind, 'kind', FailureKind.unreachable).having((f) => f.message, 'message', isNot(contains(_secret)))));
  });

  group('connection failures', () {
    setUp(() => HttpDevBackend.retryPause = const Duration(milliseconds: 10));
    tearDown(() => HttpDevBackend.retryPause = const Duration(milliseconds: 800));

    test('a retired address (name does not resolve) is reported as such, with no retry and no token', () async {
      final b = HttpDevBackend(origin: 'https://retired-nexus-address.invalid');
      await expectLater(
        b.deletionStatus(_creds),
        throwsA(
          isA<BackendFailure>()
              .having((f) => f.kind, 'kind', FailureKind.unreachable)
              .having((f) => f.message, 'message', allOf(contains('retired-nexus-address.invalid'), contains('cannot be found'), isNot(contains(_secret)))),
        ),
      );
    });

    test('a GET that drops the connection once is retried once and then succeeds; it is never an endless loop', () async {
      var hits = 0;
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      server.listen((req) async {
        hits++;
        if (hits == 1) {
          (await req.response.detachSocket()).destroy();
          return;
        }
        req.response.headers.contentType = ContentType.json;
        req.response.write(jsonEncode({'state': 'none'}));
        await req.response.close();
      });
      final st = await HttpDevBackend(origin: 'http://127.0.0.1:${server.port}').deletionStatus(_creds);
      expect(st.phase, DeletionPhase.none);
      expect(hits, 2);
    });

    test('a GET that keeps failing is tried exactly twice, then reported', () async {
      var hits = 0;
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      server.listen((req) async {
        hits++;
        (await req.response.detachSocket()).destroy();
      });
      await expectLater(HttpDevBackend(origin: 'http://127.0.0.1:${server.port}').deletionStatus(_creds), throwsA(isA<BackendFailure>().having((f) => f.kind, 'kind', FailureKind.unreachable)));
      expect(hits, 2);
    });
  });
}
