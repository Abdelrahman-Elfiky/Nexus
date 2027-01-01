import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/features/dashboards/data/demo_dashboard_repository.dart';
import 'package:nexus_mobile/nds/model/dashboard.dart';
import 'package:nexus_mobile/nds/render/format.dart';

import 'support.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('every demo file says it is synthetic', () {
    for (final file in Directory('assets/demo').listSync().whereType<File>()) {
      expect(jsonDecode(file.readAsStringSync())['synthetic'], true, reason: file.path);
    }
  });

  test('the packaged asset bundle loads all demo dashboards', () async {
    final list = await DemoDashboardRepository(rootBundle).list();
    expect(list.map((d) => d.id), ['demo-sales', 'demo-trends', 'demo-operations']);
    expect(list.every((d) => d.synthetic), isTrue);
  });

  test('the demo covers all twelve widget types and all four chart kinds', () async {
    final repository = demoRepository();
    final types = <String>{};
    final charts = <ChartKind>{};
    for (final s in await repository.list()) {
      final d = await repository.definition(s.id);
      types.addAll(d.widgets.map((w) => w.type));
      charts.addAll(d.widgets.whereType<ChartWidget>().map((c) => c.kind));
    }
    expect(types, {'metric', 'chart', 'table', 'list', 'status', 'progress', 'timeline', 'eventFeed', 'text', 'filter', 'dateRange', 'action'});
    expect(charts, ChartKind.values.toSet());
  });

  test('there is data for every combination of control values, with every binding', () async {
    const periods = ['24h', '7d', '30d', '90d', '1y', 'all'];
    final repository = demoRepository();
    for (final s in await repository.list()) {
      final d = await repository.definition(s.id);
      var combos = <Map<String, String>>[{}];
      for (final c in d.controls) {
        final values = c.type == ControlType.dateRange ? periods : ['', ...c.options];
        combos = [for (final a in combos) for (final v in values) {...a, c.id: v}];
      }
      final bindings = d.widgets.whereType<DataWidget>().map((w) => w.data).toSet();
      for (final chosen in combos) {
        final data = await repository.data(s.id, chosen);
        expect(data.results.keys.toSet(), containsAll(bindings), reason: '${s.id} $chosen');
        expect(data.results.values.where((r) => r.error != null), isEmpty);
      }
    }
  });

  test('choosing a region changes the figures', () async {
    final repository = demoRepository();
    final all = await repository.data('demo-sales', {});
    final north = await repository.data('demo-sales', {'region': 'North'});
    expect(north.results['total']!.rows.first['revenue_sum'], lessThan(all.results['total']!.rows.first['revenue_sum'] as num));
  });

  test('numbers are grouped and never show trailing zeros', () {
    expect(formatNumber(1234567), '1,234,567');
    expect(formatNumber(-1234.5), '-1,234.5');
    expect(formatNumber(56.25, ValueFormat.percent), '56.25%');
    expect(formatNumber(double.nan), '–');
    expect(compactNumber(25000), '25k');
    expect(compactNumber(6265), '6.3k', reason: 'axis labels must fit the gutter');
    expect(formatValue('2026-11-21T00:00:00.000Z'), '2026-11-21');
  });

  test('release builds ask for no Android permission, and no code opens a connection', () {
    expect(File('android/app/src/main/AndroidManifest.xml').readAsStringSync(), isNot(contains('uses-permission')));
    final code = Directory('lib').listSync(recursive: true).whereType<File>().map((f) => f.readAsStringSync()).join();
    for (final forbidden in ['dart:io', 'package:http', 'HttpClient', 'WebSocket', 'WebView', 'https://']) {
      expect(code.contains(forbidden), isFalse, reason: forbidden);
    }
  });
}
