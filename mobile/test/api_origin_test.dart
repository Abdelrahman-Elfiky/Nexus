// The backend address: NEXUS_API_ORIGIN (https anywhere, http only for loopback) or, when absent, localhost:8787 for development and tests.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/features/devmcp/data/http_dev_backend.dart';

void main() {
  const tunnel = 'https://sounds-teams-psychiatry-kyle.trycloudflare.com';

  test('without an origin the backend is localhost:8787, as before', () {
    expect(HttpDevBackend().address, 'localhost:8787');
    expect(HttpDevBackend(host: '127.0.0.1', port: 4321).address, '127.0.0.1:4321');
  });

  test('an https origin sets the host, and the default https port is not shown', () {
    expect(HttpDevBackend(origin: tunnel).address, 'sounds-teams-psychiatry-kyle.trycloudflare.com');
    expect(HttpDevBackend(origin: '$tunnel/').address, 'sounds-teams-psychiatry-kyle.trycloudflare.com');
    expect(HttpDevBackend(origin: 'https://nexus.example.com:8443').address, 'nexus.example.com:8443');
  });

  test('an origin wins over host and port', () {
    expect(HttpDevBackend(host: 'localhost', port: 8787, origin: tunnel).address, 'sounds-teams-psychiatry-kyle.trycloudflare.com');
  });

  test('plain http is refused for anything but a loopback host', () {
    for (final bad in ['http://sounds-teams-psychiatry-kyle.trycloudflare.com', 'http://192.168.1.5:8787', 'http://example.com']) {
      expect(() => HttpDevBackend(origin: bad), throwsArgumentError, reason: bad);
    }
    expect(HttpDevBackend(origin: 'http://localhost:8787').address, 'localhost:8787');
    expect(HttpDevBackend(origin: 'http://127.0.0.1:9000').address, '127.0.0.1:9000');
  });

  test('anything that is not a bare origin is refused', () {
    for (final bad in ['ftp://example.com', 'example.com', 'https://', 'https://user:pw@example.com', 'https://example.com/api', 'https://example.com/?a=1', 'https://example.com/#x']) {
      expect(() => HttpDevBackend(origin: bad), throwsArgumentError, reason: bad);
    }
  });

  test('a loopback origin carries the real requests to that address with the OAuth bearer and no Origin header', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    final seen = <String>[];
    server.listen((req) {
      seen.add('${req.method} ${req.uri.path} auth=${req.headers.value('authorization') != null} origin=${req.headers.value('origin')}');
      req.response.headers.contentType = ContentType.json;
      req.response.write(jsonEncode({'userId': 'user_1', 'orgId': 'org_1', 'role': 'editor', 'clientId': 'c', 'scopes': [], 'expiresAt': 1}));
      req.response.close();
    });
    final backend = HttpDevBackend(origin: 'http://127.0.0.1:${server.port}');
    await backend.whoAmI('test-token');
    expect(seen, ['GET /api/mobile/v1/me auth=true origin=null']);
  });
}
