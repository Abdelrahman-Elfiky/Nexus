// Uploaded data sources on the phone: the controller, the HTTP calls it makes (bytes sent as text/csv, the mobile route, the bearer token and
// no Origin), what a refusal looks like to the person, and the card. The backend's own validation is tested in the backend project.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';

import 'data_sources_fakes.dart';

import 'package:nexus_mobile/features/datasources/application/data_sources_controller.dart';
import 'package:nexus_mobile/features/datasources/domain/data_source.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/data/http_dev_backend.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

void main() {
  group('controller', () {
    late DevSessionController session;
    late FakeSources backend;
    late FakePicker picker;
    late DataSourcesController c;
    setUp(() {
      session = signedIn();
      backend = FakeSources();
      picker = FakePicker();
      c = DataSourcesController(session, backend, picker);
    });

    test('is unavailable without a real sign-in, and then asks the backend nothing', () async {
      final dev = DevSessionController(NoBackend());
      final other = DataSourcesController(dev, backend, picker);
      expect(other.available, isFalse);
      await other.load();
      expect(await other.upload(), isFalse);
      expect(backend.calls, isEmpty);
    });

    test('load shows what the backend lists', () async {
      backend.list = [DataSourceInfo.parse(meta('Sales'))!];
      await c.load();
      expect(c.status, SourcesStatus.ready);
      expect([for (final s in c.sources) s.name], ['Sales']);
    });

    test('upload sends the picked bytes unchanged under a name made from the file name', () async {
      picker.next = PickedCsv('Quarterly sales.CSV', Uint8List.fromList(utf8.encode('a,b\n1,2\n')));
      expect(await c.upload(), isTrue);
      expect(backend.lastName, 'Quarterly sales');
      expect(utf8.decode(backend.lastBytes!), 'a,b\n1,2\n');
      expect(c.sources.single.name, 'Quarterly sales');
      expect(c.busy, isFalse);
    });

    test('cancelling the picker sends nothing', () async {
      picker.next = null;
      expect(await c.upload(), isFalse);
      expect(backend.calls, isEmpty);
      expect(c.message, isNull);
    });

    test('a refusal from the backend is shown as the reason it gave, and nothing is added', () async {
      picker.next = PickedCsv('bad.csv', Uint8List.fromList([1, 2, 3]));
      backend.failure = const BackendFailure(FailureKind.server, 'Row 3 has 2 values but the header has 3.');
      expect(await c.upload(), isFalse);
      expect(c.message, 'Row 3 has 2 values but the header has 3.');
      expect(c.sources, isEmpty);
      expect(c.busy, isFalse);
    });

    test('a file the picker cannot read is reported without calling the backend', () async {
      picker.failure = const PickFailure('That file is too large. The limit is 2 MB.');
      expect(await c.upload(), isFalse);
      expect(c.message, contains('too large'));
      expect(backend.calls, isEmpty);
    });

    test('an unreachable backend is offline and says why, in the failure own safe words', () async {
      backend.failure = const BackendFailure(FailureKind.unreachable, 'Cannot reach the Nexus service at nexus.example. Check your connection and try again.');
      await c.load();
      expect(c.status, SourcesStatus.offline);
      expect(c.message, contains('Cannot reach the Nexus service'));
    });

    test('an unauthorized answer ends the session so the person signs in again', () async {
      backend.failure = const BackendFailure(FailureKind.unauthorized, 'x');
      await c.load();
      expect(session.liveCredentials, isNull);
    });

    test('a second action while one is running is ignored', () async {
      final gate = Completer<PickedCsv?>();
      final slow = SlowPicker(gate.future);
      final slowCtl = DataSourcesController(session, backend, slow);
      final first = slowCtl.upload();
      expect(await slowCtl.upload(), isFalse);
      gate.complete(null);
      await first;
    });

    test('delete and create-dashboard go to the backend; creating reloads the library', () async {
      backend.list = [DataSourceInfo.parse(meta('Sales'))!];
      await c.load();
      var reloaded = 0;
      c.onDashboardCreated = () => reloaded++;
      expect(await c.createDashboard(id1, const SourceMapping(title: 'T', dimension: 'region', measure: 'units')), isTrue);
      expect(backend.lastMapping!.toJson(), {'title': 'T', 'dimension': 'region', 'measure': 'units', 'aggregate': 'sum', 'chart': 'bar'});
      expect(reloaded, 1);
      expect(await c.remove(id1), isTrue);
      expect(c.sources, isEmpty);
      expect(await c.remove('../x'), isFalse, reason: 'only a real source id is ever sent');
    });

    test('names: extension removed, control characters and length handled', () {
      expect(DataSourcesController.nameFor('  data.csv '), 'data');
      expect(DataSourcesController.nameFor('.csv'), 'Uploaded data');
      expect(DataSourcesController.nameFor('${'x' * 100}.csv').length, 60);
      expect(DataSourcesController.nameFor('a\tb.csv'), 'a b');
    });

    test('a source from the backend must have a real id', () {
      expect(DataSourceInfo.parse(meta('x', id: 'u_zz')), isNull);
      expect(DataSourceInfo.parse(meta('x', id: '../../etc')), isNull);
      expect(DataSourceInfo.parse(<String, Object?>{'id': id1}), isNull);
    });
  });

  group('HTTP calls', () {
    late HttpServer server;
    late HttpDevBackend backend;
    final seen = <({String method, String path, String query, String? type, String? auth, String? origin, String body})>[];
    var status = 200;
    var answer = '{}';

    setUp(() async {
      seen.clear();
      status = 200;
      answer = '{}';
      server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      backend = HttpDevBackend(port: server.port, host: '127.0.0.1');
      server.listen((req) async {
        final body = await utf8.decoder.bind(req).join();
        seen.add((
          method: req.method,
          path: req.uri.path,
          query: req.uri.query,
          type: req.headers.contentType?.mimeType,
          auth: req.headers.value('authorization'),
          origin: req.headers.value('origin'),
          body: body,
        ));
        req.response.statusCode = status;
        req.response.headers.contentType = ContentType.json;
        req.response.write(answer);
        await req.response.close();
      });
    });
    tearDown(() => server.close(force: true));
    final c = DevCredentials(mcpToken: '', sessionToken: 'OAUTH-ACCESS', expiresAt: DateTime.utc(2030), viaOAuth: true);

    test('upload: POST of the raw bytes as text/csv to the mobile route, bearer token, no Origin', () async {
      status = 201;
      answer = jsonEncode(meta('Q 1 & 2'));
      final info = await backend.uploadSource(c, 'Q 1 & 2', Uint8List.fromList(utf8.encode('a,b\n"é",2\n')));
      expect(info.id, id1);
      final r = seen.single;
      expect((r.method, r.path, r.type), ('POST', '/api/mobile/v1/datasets', 'text/csv'));
      expect(Uri.splitQueryString(r.query)['name'], 'Q 1 & 2');
      expect(r.auth, 'Bearer OAUTH-ACCESS');
      expect(r.origin, isNull);
      expect(r.body, 'a,b\n"é",2\n');
    });

    test('list, delete and create-dashboard use the mobile routes', () async {
      answer = jsonEncode({
        'sources': [meta('S')],
      });
      expect((await backend.listSources(c)).single.name, 'S');
      answer = '{"ok":true}';
      await backend.deleteSource(c, id1);
      status = 201;
      answer = '{"id":"d_abc","title":"T"}';
      expect(await backend.createDashboard(c, id1, const SourceMapping(title: 'T', dimension: 'region', aggregate: 'count')), 'd_abc');
      expect([for (final r in seen) '${r.method} ${r.path}'], ['GET /api/mobile/v1/datasets', 'DELETE /api/mobile/v1/datasets/$id1', 'POST /api/mobile/v1/datasets/$id1/dashboard']);
      expect(jsonDecode(seen.last.body), {'title': 'T', 'dimension': 'region', 'aggregate': 'count', 'chart': 'bar'});
    });

    test('refusals carry the backend\'s reason; 401 is unauthorized; sizes and types get their own words', () async {
      Future<BackendFailure> refused(int s, [String body = '{}']) async {
        status = s;
        answer = body;
        try {
          await backend.uploadSource(c, 'x', Uint8List(1));
        } on BackendFailure catch (f) {
          return f;
        }
        throw StateError('expected a failure');
      }

      expect((await refused(422, '{"error":"ragged_row","message":"Row 3 has 2 values but the header has 3."}')).message, 'Row 3 has 2 values but the header has 3.');
      expect((await refused(401)).kind, FailureKind.unauthorized);
      expect((await refused(413)).message, contains('2 MB'));
      expect((await refused(415)).message, contains('CSV'));
      expect((await refused(403)).kind, FailureKind.forbidden);
      expect((await refused(409, '{"message":"${'x' * 400}"}')).message, isNot(contains('xxxxxxxxxx')), reason: 'a long message is not shown');
    });

    test('ids are checked before anything is sent', () async {
      await expectLater(backend.deleteSource(c, '../x'), throwsA(isA<BackendFailure>()));
      await expectLater(backend.createDashboard(c, 'u_zz', const SourceMapping(title: 't', dimension: 'd')), throwsA(isA<BackendFailure>()));
      expect(seen, isEmpty);
    });
  });
}
