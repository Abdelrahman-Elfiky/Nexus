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
        combos = [
          for (final a in combos)
            for (final v in values) {...a, c.id: v},
        ];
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

  test('the main manifest asks for no Android permission, and no code opens a connection except the backend client and the https-only sign-in client', () {
    expect(File('android/app/src/main/AndroidManifest.xml').readAsStringSync(), isNot(contains('uses-permission')));
    expect(File('android/app/src/main/AndroidManifest.xml').readAsStringSync(), isNot(contains('networkSecurityConfig')));
    expect(File('android/app/src/main/AndroidManifest.xml').readAsStringSync(), isNot(contains('usesCleartextTraffic')));
    expect(Directory('android/app/src/main/res/xml').listSync().map((e) => e.path).where((p) => p.contains('network_security')), isEmpty);
    // The only file that may open a connection is the development backend client. Everything else stays network-free.
    const devClient = 'lib/features/devmcp/data/http_dev_backend.dart';
    // R2 adds exactly one more: the sign-in client, which refuses every address that is not https.
    const signInClient = 'lib/features/auth/data/oauth_http.dart';
    for (final f in Directory('lib').listSync(recursive: true).whereType<File>()) {
      final path = f.path.replaceAll('\\', '/');
      final code = f.readAsStringSync();
      for (final forbidden in ['dart:io', 'HttpClient']) {
        expect(code.contains(forbidden), path.endsWith(devClient) || path.endsWith(signInClient) ? isTrue : isFalse, reason: '$forbidden in $path');
      }
      for (final forbidden in ['package:http', 'WebSocket', 'WebView', 'https://']) {
        expect(code.contains(forbidden), isFalse, reason: '$forbidden in $path (forbidden everywhere, the development client included)');
      }
    }
    // It is constructed only in main.dart, and only from the validated build-time origin (release builds need a valid https one, see BackendConfig).
    final users = Directory('lib').listSync(recursive: true).whereType<File>().where((f) => f.readAsStringSync().contains('HttpDevBackend(')).map((f) => f.path.replaceAll('\\', '/')).toList();
    expect(users.where((p) => !p.endsWith(devClient)), ['lib/main.dart']);
    // The sign-in client is likewise constructed only in main.dart, and its code refuses anything but https.
    final oauthUsers = Directory('lib').listSync(recursive: true).whereType<File>().where((f) => f.readAsStringSync().contains('DartIoOAuthHttp(')).map((f) => f.path.replaceAll('\\', '/')).toList();
    expect(oauthUsers.where((p) => !p.endsWith(signInClient)), ['lib/main.dart']);
    expect(File(signInClient).readAsStringSync(), contains("uri.scheme != 'https'"));
    final main = File('lib/main.dart').readAsStringSync();
    expect(main, contains('BackendConfig.resolve(debug: kDebugMode, origin: apiOrigin)'));
    expect(main, contains('HttpDevBackend(origin: backend.origin!)'));
    expect(main, contains('devChat: !kDebugMode ? null'), reason: 'the scripted TEST chat stays debug-only');
    expect(main, isNot(contains('HttpDevBackend()')), reason: 'no unconfigured construction');
    // Cleartext is allowed only by a debug-source-set config, only for localhost.
    final debugConfig = File('android/app/src/debug/res/xml/network_security_config.xml').readAsStringSync();
    expect(RegExp('<domain [^>]*>([^<]*)</domain>').allMatches(debugConfig).map((m) => m.group(1)).toList(), ['localhost']);
    expect(debugConfig, contains('<base-config cleartextTrafficPermitted="false"'));
  });
}
