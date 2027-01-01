// LIVE: the real HttpDevBackend and BackendDashboardRepository against a REAL isolated development server (synthetic data, real query engine).
// Skipped unless NEXUS_DEV_LIVE_PORT and NEXUS_DEV_LIVE_CODE are set.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/core/load_state.dart';
import 'package:nexus_mobile/features/dashboards/data/backend_dashboard_repository.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/data/http_dev_backend.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

import 'support.dart';

void main() {
  final port = int.tryParse(Platform.environment['NEXUS_DEV_LIVE_PORT'] ?? ''), code = Platform.environment['NEXUS_DEV_LIVE_CODE'];
  test('live: several backend dashboards list, open, filter and stop working after revoke', () async {
    final http = HttpDevBackend(port: port!);
    final session = DevSessionController(http);
    final repo = BackendDashboardRepository(session, http, FileBundle());
    await session.pair(code!);
    expect(session.status, ConnectionStatus.connected, reason: session.message);
    final list = await repo.list();
    expect(list.length, greaterThanOrEqualTo(4));
    expect(list.map((d) => d.title), containsAll(['Monthly sales (backend)', 'Sales trends (backend)', 'Service health (backend)']));
    expect(list.every((d) => d.live), isTrue);
    expect(repo.skipped, 0, reason: 'every backend dashboard is readable by the renderer model');

    for (final d in list) {
      final def = await repo.definition(d.id);
      final data = await repo.data(d.id, const {});
      for (final binding in def.widgets) {
        expect(binding.id, isNotEmpty);
      }
      expect(data.results.length, def.sources.isEmpty ? 0 : greaterThan(0), reason: d.title);
      for (final r in data.results.values) {
        expect(r.rows.length, lessThanOrEqualTo(1000), reason: 'the backend bounds every result');
      }
    }

    final sales = list.firstWhere((d) => d.title == 'Monthly sales (backend)');
    final all = await repo.data(sales.id, const {});
    final north = await repo.data(sales.id, {'region': 'North'});
    expect(north.controls['region'], 'North');
    expect(north.results['total']!.rows.first, isNot(equals(all.results['total']!.rows.first)));

    await session.revokeSession();
    await expectLater(repo.list(), throwsA(isA<RepositoryException>()));
  }, skip: (port == null || code == null) ? 'needs NEXUS_DEV_LIVE_PORT and NEXUS_DEV_LIVE_CODE' : false);
}
