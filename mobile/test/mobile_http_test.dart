// R2: the app's HTTP client as a signed-in person. A local stand-in server records exactly what the client sends: the mobile routes, the
// OAuth access token as the bearer, and no Origin header (the backend refuses any request that carries one).
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/features/devmcp/data/http_dev_backend.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

void main() {
  late HttpServer server;
  late HttpDevBackend backend;
  final seen = <({String method, String path, String? auth, String? origin})>[];
  var meStatus = 200;

  setUp(() async {
    seen.clear();
    meStatus = 200;
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    backend = HttpDevBackend(port: server.port, host: '127.0.0.1');
    server.listen((req) async {
      await utf8.decoder.bind(req).join();
      seen.add((method: req.method, path: req.uri.path, auth: req.headers.value('authorization'), origin: req.headers.value('origin')));
      req.response.headers.contentType = ContentType.json;
      if (req.uri.path == '/api/mobile/v1/me') {
        req.response.statusCode = meStatus;
        req.response.write(jsonEncode(meStatus == 200 ? {'userId': 'user_1', 'orgId': 'org_1', 'role': 'editor', 'clientId': 'c', 'scopes': [], 'expiresAt': 1} : {'error': 'x'}));
      } else if (req.uri.path == '/api/mobile/v1/logout') {
        req.response.write('{"ok":true}');
      } else if (req.uri.path == '/api/mobile/v1/dashboards') {
        req.response.write('[]');
      } else if (req.uri.path == '/api/mobile/v1/proposals') {
        req.response.write('[]');
      } else if (req.uri.path == '/api/dashboards') {
        req.response.write('[]');
      } else {
        req.response.statusCode = 404;
        req.response.write('{}');
      }
      await req.response.close();
    });
  });
  tearDown(() => server.close(force: true));

  final oauth = DevCredentials(mcpToken: '', sessionToken: 'OAUTH-ACCESS', expiresAt: DateTime.utc(2030), viaOAuth: true);
  final dev = DevCredentials(mcpToken: 'm', sessionToken: 'DEV-SESSION', expiresAt: DateTime.utc(2030));

  test('whoAmI asks the mobile route with the bearer token and no Origin, and reads the backend\'s answer', () async {
    final who = await backend.whoAmI('OAUTH-ACCESS');
    expect((who.userId, who.orgId, who.role), ('user_1', 'org_1', 'editor'));
    expect(seen.single.path, '/api/mobile/v1/me');
    expect(seen.single.auth, 'Bearer OAUTH-ACCESS');
    expect(seen.single.origin, isNull);
  });

  test('a refused token is unauthorized, a refused account is forbidden', () async {
    meStatus = 401;
    await expectLater(backend.whoAmI('x'), throwsA(isA<BackendFailure>().having((f) => f.kind, 'kind', FailureKind.unauthorized)));
    meStatus = 403;
    await expectLater(backend.whoAmI('x'), throwsA(isA<BackendFailure>().having((f) => f.kind, 'kind', FailureKind.forbidden)));
    meStatus = 500;
    await expectLater(backend.whoAmI('x'), throwsA(isA<BackendFailure>()));
  });

  test('signing out posts to the mobile logout route with that token', () async {
    await backend.signOutToken('OAUTH-ACCESS');
    expect((seen.single.method, seen.single.path, seen.single.auth), ('POST', '/api/mobile/v1/logout', 'Bearer OAUTH-ACCESS'));
  });

  test('dashboards and proposals use the mobile routes for a real sign-in and the old routes (with Origin) for a development pairing', () async {
    await backend.listDashboards(oauth);
    await backend.listProposals(oauth);
    expect(seen.map((s) => s.path), ['/api/mobile/v1/dashboards', '/api/mobile/v1/proposals']);
    expect(seen.every((s) => s.origin == null && s.auth == 'Bearer OAUTH-ACCESS'), isTrue);
    seen.clear();
    await backend.listDashboards(dev);
    expect(seen.single.path, '/api/dashboards');
    expect(seen.single.origin, isNotNull, reason: 'the development pairing path is unchanged');
    expect(seen.single.auth, 'Bearer DEV-SESSION');
  });
}
