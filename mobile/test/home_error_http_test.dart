// The real HTTP client and the real dashboard repository, over real sockets (no widget binding, so sockets work): the exact messages Home will show.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/core/load_state.dart';
import 'package:nexus_mobile/features/dashboards/data/backend_dashboard_repository.dart';
import 'package:nexus_mobile/features/devmcp/data/http_dev_backend.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';
import 'package:nexus_mobile/features/overview/presentation/overview_screen.dart' show overviewErrorText;

import 'backend_dashboards_test.dart' show make;
import 'support.dart' show FileBundle;

void main() {
  group('the HTTP layer says why, without bodies or tokens', () {
    final creds = DevCredentials(mcpToken: 'mcp', sessionToken: 'SECRET-ACCESS-TOKEN-VALUE', expiresAt: DateTime.utc(2099), viaOAuth: true);
    late HttpServer server;
    late int status;
    var hits = 0;
    setUp(() async {
      status = 200;
      hits = 0;
      HttpDevBackend.retryPause = const Duration(milliseconds: 10);
      server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      server.listen((req) async {
        hits++;
        req.response.statusCode = status;
        req.response.write(jsonEncode({'detail': 'SECRET-BODY-TEXT stack trace /srv/app.js'}));
        await req.response.close();
      });
    });
    tearDown(() async {
      HttpDevBackend.retryPause = const Duration(milliseconds: 800);
      await server.close(force: true);
    });

    Future<BackendFailure> failure() async {
      try {
        await HttpDevBackend(origin: 'http://127.0.0.1:${server.port}').listDashboards(creds);
      } on BackendFailure catch (f) {
        return f;
      }
      throw StateError('expected a failure');
    }

    test('403 is a permission problem, 5xx a server error, 401 an expired sign-in; none shows the body or the token', () async {
      status = 403;
      var f = await failure();
      expect(f.kind, FailureKind.forbidden);
      expect(f.message, contains('permission'));
      expect(f.message, allOf(isNot(contains('SECRET')), isNot(contains('stack'))));
      status = 502;
      f = await failure();
      expect(f.message, allOf(contains('server error'), contains('502'), isNot(contains('SECRET'))));
      expect(hits, 2, reason: 'a server answer is not retried');
      status = 401;
      f = await failure();
      expect(f.kind, FailureKind.unauthorized);
    });

    test('a TLS failure is its own safe message and is not retried', () async {
      final f = await (() async {
        try {
          await HttpDevBackend(origin: 'https://127.0.0.1:${server.port}').listDashboards(creds);
        } on BackendFailure catch (e) {
          return e;
        }
        throw StateError('expected a failure');
      })();
      expect(f.message, allOf(contains('secure connection'), contains('not trusted'), isNot(contains('SECRET'))));
      expect(f.message, isNot(contains('Handshake')));
      expect(hits, 0, reason: 'the plain-HTTP server never saw a request, and nothing was retried against it');
    });
  });

  test('through the repository the specific reason survives to the Home text: nothing listening, and a retired address', () async {
    HttpDevBackend.retryPause = const Duration(milliseconds: 10);
    addTearDown(() => HttpDevBackend.retryPause = const Duration(milliseconds: 800));
    final probe = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final port = probe.port;
    await probe.close(force: true);
    for (final (origin, expected) in [('http://127.0.0.1:$port', 'Cannot reach the Nexus service at 127.0.0.1'), ('https://retired-nexus-address.invalid', 'retired address')]) {
      final session = make().session;
      await session.pair('ABCD2345');
      final repo = BackendDashboardRepository(session, HttpDevBackend(origin: origin), FileBundle());
      Object? error;
      try {
        await repo.list();
      } catch (e) {
        error = e;
      }
      expect(error, isA<OfflineException>(), reason: 'the type the screens understand as offline');
      expect(overviewErrorText(error), contains(expected));
      expect(overviewErrorText(error), isNot(contains('could not be loaded')));
    }
  });
}
