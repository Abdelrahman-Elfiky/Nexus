// A dashboard at the size of a real report (29 widgets, 11 bindings, about 80 KB of results, one table of 800+ rows) must be listed, opened and drawn by
// the phone app through the real repository and viewer, with no error and no blank screen. The fixture is SYNTHETIC: the structure of a real
// customer report with generated labels and numbers (test/fixtures/scale-dashboard.json).
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/app/app.dart';
import 'package:nexus_mobile/features/activity/domain/activity.dart';
import 'package:nexus_mobile/features/dashboards/data/backend_dashboard_repository.dart';
import 'package:nexus_mobile/features/dashboards/data/demo_dashboard_repository.dart';
import 'package:nexus_mobile/features/dashboards/data/switching_dashboard_repository.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_chat_controller.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_dashboards.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

import 'devchat_test.dart' show FakeChat;
import 'devmcp_test.dart' show FakeBackend;
import 'support.dart';

class _Scale implements DevDashboardBackend {
  final _j = jsonDecode(File('test/fixtures/scale-dashboard.json').readAsStringSync()) as Map<String, dynamic>;
  Map<String, dynamic> get def => Map<String, dynamic>.from(_j['definition'] as Map);
  @override
  Future<List<Map<String, dynamic>>> listDashboards(DevCredentials c) async => [def];
  @override
  Future<Map<String, dynamic>> dashboardDefinition(DevCredentials c, String id) async => def;
  @override
  Future<Map<String, dynamic>> dashboardData(DevCredentials c, String id, Map<String, String> controls) async => Map<String, dynamic>.from(_j['data'] as Map);
}

void main() {
  test('the fixture is the size it claims to be', () {
    final j = jsonDecode(File('test/fixtures/scale-dashboard.json').readAsStringSync()) as Map<String, dynamic>;
    expect(((j['definition'] as Map)['widgets'] as List).length, 29);
    expect(((j['data'] as Map)['data'] as Map).length, 11);
    expect(jsonEncode(j['data']).length, greaterThan(60000));
  });

  testWidgets('a 29-widget dashboard is listed, opened and drawn: no skipped definition, no exception, content on screen', (tester) async {
    tester.view.physicalSize = const Size(390, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final session = DevSessionController(FakeBackend());
    final backend = _Scale();
    final repo = BackendDashboardRepository(session, backend, FileBundle());
    final switching = SwitchingDashboardRepository(session: session, backend: repo, demo: demoRepository());
    await tester.pumpWidget(NexusApp(dashboards: switching, activity: DemoActivityRepository(), devSession: session, devChat: DevChatController(session, FakeChat())));
    await tester.pumpAndSettle();
    await session.pair('ABCD2345');
    await tester.pumpAndSettle();
    await tester.tap(find.descendant(of: find.byType(NavigationBar), matching: find.text('Library')));
    await tester.pumpAndSettle();
    final id = backend.def['id'] as String;
    expect(find.byKey(ValueKey('dashboard-$id')), findsOneWidget, reason: 'the dashboard is in the library');
    expect(repo.skipped, 0, reason: 'the app could read its definition');
    await tester.tap(find.byKey(ValueKey('dashboard-$id')));
    await tester.pumpAndSettle(const Duration(seconds: 2));
    expect(tester.takeException(), isNull);
    expect(find.text('Cannot show this dashboard'), findsNothing);
    expect(find.text('Cannot reach Nexus'), findsNothing);
    final shown = tester.widgetList<Text>(find.byType(Text)).map((t) => t.data ?? '').where((t) => t.isNotEmpty).length;
    expect(shown, greaterThan(20), reason: 'real content is drawn, not an empty screen');
  });
}
