// Live check of the app's HTTP client against the REAL backend app (real verifier, synthetic key and people): integration/mobile-live-server.mjs.
// Runs only when NEXUS_MOBILE_LIVE_PORT and NEXUS_MOBILE_LIVE_TOKEN are set. Not a Clerk sign-in.
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/features/datasources/domain/data_source.dart';
import 'package:nexus_mobile/features/devmcp/data/http_dev_backend.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

void main() {
  final port = int.tryParse(Platform.environment['NEXUS_MOBILE_LIVE_PORT'] ?? '');
  final token = Platform.environment['NEXUS_MOBILE_LIVE_TOKEN'];
  final skip = port == null || token == null ? 'needs NEXUS_MOBILE_LIVE_PORT and NEXUS_MOBILE_LIVE_TOKEN' : null;

  test('uploaded CSV: the real backend validates, stores, lists, builds a dashboard from it and computes the numbers; a bad file is refused', () async {
    final b = HttpDevBackend(port: port!, host: '127.0.0.1');
    final c = DevCredentials(mcpToken: '', sessionToken: token!, expiresAt: DateTime.now().add(const Duration(minutes: 5)), viaOAuth: true);
    final csv = Uint8List.fromList(utf8.encode('region,units\nNorth,10\nSouth,4\nNorth,3\n'));
    final info = await b.uploadSource(c, 'Live upload ${DateTime.now().microsecondsSinceEpoch}', csv);
    expect(info.rowCount, 3);
    expect([for (final f in info.fields) '${f.name}:${f.type}'], ['region:string', 'units:integer']);
    expect((await b.listSources(c)).map((s) => s.id), contains(info.id));
    await expectLater(
      b.uploadSource(c, 'broken ${DateTime.now().microsecondsSinceEpoch}', Uint8List.fromList(utf8.encode('a,b\n1,2\n3\n'))),
      throwsA(isA<BackendFailure>().having((f) => f.message, 'message', contains('Row 3'))),
    );
    final id = await b.createDashboard(c, info.id, const SourceMapping(title: 'Live units', dimension: 'region', measure: 'units'));
    final data = await b.dashboardData(c, id, const {});
    final rows = ((data['data'] as Map)['byGroup'] as Map)['rows'] as List;
    expect({for (final r in rows) (r as Map)['region']: r['units_sum']}, {'North': 13, 'South': 4});
    await expectLater(b.deleteSource(c, info.id), throwsA(isA<BackendFailure>().having((f) => f.message, 'message', contains('dashboards use'))));
  }, skip: skip);

  test('a signed-in person: who am I, own dashboards, proposals, then sign-out kills exactly that token', () async {
    final b = HttpDevBackend(port: port!, host: '127.0.0.1');
    final who = await b.whoAmI(token!);
    expect(who.role, 'editor');
    expect(who.orgId, 'synthetic-org-a');
    final c = DevCredentials(mcpToken: '', sessionToken: token, expiresAt: DateTime.now().add(const Duration(minutes: 5)), viaOAuth: true);
    final dashboards = await b.listDashboards(c);
    expect(dashboards, isNotEmpty);
    expect(dashboards.any((d) => '${d['title']}'.contains('A_PRIVATE_DATA')), isTrue);
    expect(dashboards.any((d) => '${d['title']}'.contains('B_PRIVATE_DATA')), isFalse, reason: 'only this person\'s own');
    expect(await b.listProposals(c), isA<List<Map<String, dynamic>>>());
    await b.signOutToken(token);
    await expectLater(b.whoAmI(token), throwsA(isA<BackendFailure>().having((f) => f.kind, 'kind', FailureKind.unauthorized)));
  }, skip: skip);

  test('a garbage token is unauthorized', () async {
    final b = HttpDevBackend(port: port!, host: '127.0.0.1');
    await expectLater(b.whoAmI('not.a.token'), throwsA(isA<BackendFailure>().having((f) => f.kind, 'kind', FailureKind.unauthorized)));
  }, skip: skip);
}
