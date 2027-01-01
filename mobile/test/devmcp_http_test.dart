// The real HTTP client against a local stand-in HTTP server that follows the backend's wire contract (status codes and shapes taken from
// the development server's own tests). No widget binding here, so dart:io sockets work. The live check against the real backend is
// below and runs only when NEXUS_DEV_LIVE_PORT and NEXUS_DEV_LIVE_CODE are set.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/features/devmcp/data/http_dev_backend.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

void main() {
  late HttpServer server;
  late HttpDevBackend backend;
  final seen = <String>[];
  var mcpMode = 'json';
  var mcpStatus = 200;
  var toolText = '{"connected":true}';
  var toolIsError = false;

  setUp(() async {
    seen.clear();
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    backend = HttpDevBackend(port: server.port, host: '127.0.0.1');
    server.listen((req) async {
      final body = await utf8.decoder.bind(req).join();
      seen.add('${req.method} ${req.uri.path} auth=${req.headers.value('authorization') != null} origin=${req.headers.value('origin')}');
      req.response.headers.contentType = ContentType.json;
      void send(int s, Object o) => req.response
        ..statusCode = s
        ..write(o is String ? o : jsonEncode(o));
      if (req.uri.path == '/dev/pair') {
        final code = (jsonDecode(body) as Map)['code'];
        if (code == 'GOODCODE') {
          send(200, {'mcpToken': 'm', 'sessionToken': 's', 'expiresAt': 4102444800, 'resource': 'x'});
        } else if (code == 'OLDCODE1') {
          send(401, {'error': 'code_expired'});
        } else if (code == 'LOCKED11') {
          send(429, {'error': 'locked'});
        } else {
          send(401, {'error': 'wrong_code'});
        }
      } else if (req.uri.path == '/mcp') {
        if (mcpStatus != 200) {
          send(mcpStatus, {'error': 'invalid_token'});
        } else {
          final rpc = jsonDecode(body) as Map;
          final payload = rpc['method'] == 'tools/list'
              ? {
                  'jsonrpc': '2.0',
                  'id': rpc['id'],
                  'result': {
                    'tools': [
                      {'name': 'nexus_status', 'description': 'd'},
                    ],
                  },
                }
              : {
                  'jsonrpc': '2.0',
                  'id': rpc['id'],
                  'result': {
                    'isError': toolIsError,
                    'content': [
                      {'type': 'text', 'text': toolText},
                    ],
                  },
                };
          if (mcpMode == 'sse') {
            req.response.headers.contentType = ContentType('text', 'event-stream');
            send(200, 'event: message\ndata: ${jsonEncode(payload)}\n\n');
          } else {
            send(200, payload);
          }
        }
      } else if (req.uri.path == '/api/consent') {
        send(200, {
          'mcp': [
            {'clientId': 'nexus-mobile-dev', 'active': true, 'tier': 'T1', 'revision': 3},
          ],
        });
      } else {
        send(404, {'error': 'not_found'});
      }
      await req.response.close();
    });
    mcpMode = 'json';
    mcpStatus = 200;
    toolText = '{"connected":true}';
    toolIsError = false;
  });
  tearDown(() => server.close(force: true));

  Future<DevCredentials> creds() => backend.pair('goodcode');

  test('pairing: a good code returns credentials; wrong, expired and locked map to their reasons', () async {
    final c = await creds();
    expect(c.expiresAt.isAfter(DateTime(2100)), isTrue);
    expect('$c', isNot(contains('m')), reason: 'redacted');
    Future<FailureKind> kind(String code) async {
      try {
        await backend.pair(code);
      } on BackendFailure catch (f) {
        return f.kind;
      }
      throw StateError('should have failed');
    }

    expect(await kind('nope0000'), FailureKind.wrongCode);
    expect(await kind('OLDCODE1'), FailureKind.codeExpired);
    expect(await kind('LOCKED11'), FailureKind.locked);
  });

  test('an unreachable backend (nothing listening) is reported as unreachable', () async {
    final dead = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final port = dead.port;
    await dead.close(force: true);
    await expectLater(HttpDevBackend(port: port, host: '127.0.0.1').pair('GOODCODE'), throwsA(isA<BackendFailure>().having((f) => f.kind, 'kind', FailureKind.unreachable)));
  });

  test('tool calls go to /mcp with the MCP token; plain JSON and event-stream answers both parse; the answer is pretty-printed', () async {
    final c = await creds();
    expect((await backend.listTools(c)).single.name, 'nexus_status');
    expect(await backend.callTool(c, 'nexus_status'), '{\n  "connected": true\n}');
    mcpMode = 'sse';
    expect(await backend.callTool(c, 'nexus_status'), '{\n  "connected": true\n}');
    expect(seen.where((s) => s.startsWith('POST /mcp')).every((s) => s.contains('auth=true') && s.contains('origin=null')), isTrue, reason: 'native client: no Origin on /mcp');
  });

  test('consent calls carry the session token and this origin', () async {
    final c = await creds();
    expect((await backend.consent(c)).active, isTrue);
    expect(seen.last, contains('GET /api/consent auth=true origin=http://127.0.0.1:${server.port}'));
  });

  test('only the two approved tools can ever be sent', () async {
    final c = await creds();
    seen.clear();
    for (final name in ['create_dashboard', 'list_dashboards', 'source_query', '']) {
      await expectLater(backend.callTool(c, name), throwsA(isA<BackendFailure>().having((f) => f.kind, 'kind', FailureKind.notPermitted)));
    }
    expect(seen, isEmpty, reason: 'nothing reached the network');
  });

  test('401, consent_required and other tool refusals map to clear failures', () async {
    final c = await creds();
    toolIsError = true;
    toolText = '{"error":"consent_required"}';
    await expectLater(backend.callTool(c, 'nexus_status'), throwsA(isA<BackendFailure>().having((f) => f.kind, 'kind', FailureKind.consentRequired)));
    toolText = '{"error":"blocked_content"}';
    await expectLater(backend.callTool(c, 'nexus_status'), throwsA(isA<BackendFailure>().having((f) => f.message, 'message', contains('blocked_content'))));
    mcpStatus = 401;
    await expectLater(backend.callTool(c, 'nexus_status'), throwsA(isA<BackendFailure>().having((f) => f.kind, 'kind', FailureKind.unauthorized)));
  });

  final livePort = Platform.environment['NEXUS_DEV_LIVE_PORT'], liveCode = Platform.environment['NEXUS_DEV_LIVE_CODE'];
  test('LIVE against the real development server: pair, consent required, grant, both tools, revoke', () async {
    final b = HttpDevBackend(port: int.parse(livePort!));
    final c = await b.pair(liveCode!);
    final tools = await b.listTools(c);
    expect(tools.map((t) => t.name).toSet(), {'nexus_status', 'destination_list'});
    await expectLater(b.callTool(c, 'destination_list'), throwsA(isA<BackendFailure>().having((f) => f.kind, 'kind', FailureKind.consentRequired)));
    expect((await b.consent(c)).active, isFalse);
    await b.grantConsent(c);
    expect((await b.consent(c)).active, isTrue);
    final status = jsonDecode(await b.callTool(c, 'nexus_status'));
    expect(status, isA<Map>());
    final dests = jsonDecode(await b.callTool(c, 'destination_list')) as List;
    expect(dests.map((d) => d['name']).toSet(), {'Sales overview', 'Support queue', 'Operations health'});
    await b.revoke(c);
    await expectLater(b.callTool(c, 'nexus_status'), throwsA(isA<BackendFailure>().having((f) => f.kind, 'kind', FailureKind.unauthorized)));
  }, skip: livePort == null || liveCode == null ? 'set NEXUS_DEV_LIVE_PORT and NEXUS_DEV_LIVE_CODE (a second dev server) to run' : false);
}
