import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/app/app.dart';
import 'package:nexus_mobile/core/load_state.dart';
import 'package:nexus_mobile/features/activity/domain/activity.dart';
import 'package:nexus_mobile/features/dashboards/application/viewer_controller.dart';
import 'package:nexus_mobile/features/dashboards/domain/dashboard_repository.dart';

import 'support.dart';

Future<void> launch(WidgetTester tester, {DashboardRepository? repository, Size size = const Size(390, 844)}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(NexusApp(dashboards: repository ?? demoRepository(), activity: DemoActivityRepository()));
  await tester.pumpAndSettle();
}

Future<void> tab(WidgetTester tester, String label) async {
  await tester.tap(find.descendant(of: find.byType(NavigationBar), matching: find.text(label)));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('the five tabs and integrations are reachable, with no overflow on a small phone', (tester) async {
    await launch(tester, size: const Size(320, 640));
    expect(find.text('Overview'), findsOneWidget);
    await tab(tester, 'Library');
    expect(find.byKey(const ValueKey('library-search')), findsOneWidget);
    await tab(tester, 'Assistant');
    expect(find.textContaining('Nothing you see in this app is sent'), findsOneWidget);
    expect(tester.widget<TextField>(find.byKey(const ValueKey('assistant-input'))).enabled, isFalse);
    await tab(tester, 'Activity');
    expect(find.text('Events'), findsOneWidget);
    await tab(tester, 'Account');
    expect(find.text('Demo mode'), findsOneWidget);
    await tester.tap(find.text('Integrations'));
    await tester.pumpAndSettle();
    expect(find.text('Not available yet'), findsWidgets);
    expect(tester.takeException(), isNull);
  });

  testWidgets('a wide screen uses a side rail', (tester) async {
    await launch(tester, size: const Size(1100, 800));
    expect(find.byType(NavigationRail), findsOneWidget);
    expect(find.byType(NavigationBar), findsNothing);
  });

  testWidgets('library search and favorites, then open a dashboard and filter it', (tester) async {
    await launch(tester);
    await tab(tester, 'Library');
    await tester.enterText(find.byKey(const ValueKey('library-search')), 'health');
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('dashboard-demo-operations')), findsOneWidget);
    expect(find.byKey(const ValueKey('dashboard-demo-sales')), findsNothing);
    await tester.enterText(find.byKey(const ValueKey('library-search')), 'zzz');
    await tester.pumpAndSettle();
    expect(find.text('No dashboard matches.'), findsOneWidget);
    await tester.enterText(find.byKey(const ValueKey('library-search')), '');
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Add favorite').first);
    await tester.pumpAndSettle();
    expect(find.byTooltip('Remove favorite'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('dashboard-demo-sales')));
    await tester.pumpAndSettle();
    expect(find.textContaining('Synthetic data, saved 2026-12-21'), findsOneWidget);
    await tester.tap(find.byType(DropdownButtonFormField<String>).first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Last 7 days').last);
    await tester.pumpAndSettle();
    expect(find.text('Last 7 days'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.text('Dashboards'), findsOneWidget);
  });

  testWidgets('an empty account and a lost connection are explained', (tester) async {
    await launch(tester, repository: FakeRepository());
    await tab(tester, 'Library');
    expect(find.text('No dashboards yet'), findsOneWidget);

    await tester.pumpWidget(const SizedBox());
    final offline = FakeRepository()..failure = const OfflineException('Cannot reach the Nexus service at nexus.example. Check your connection and try again.');
    await launch(tester, repository: offline);
    await tab(tester, 'Library');
    expect(find.text('Cannot reach Nexus'), findsOneWidget);
    expect(find.textContaining('Cannot reach the Nexus service at nexus.example'), findsOneWidget, reason: 'the reason, not a generic line');
    offline.failure = null;
    await tester.tap(find.text('Try again').hitTestable());
    await tester.pumpAndSettle();
    expect(find.text('No dashboards yet'), findsOneWidget);
  });

  group('viewer states', () {
    final dashboard = reader().readDashboard(jsonEncode(document()));

    test('a failed first load is offline or error', () async {
      final repository = FakeRepository(dashboard: dashboard)..failure = const OfflineException();
      final viewer = ViewerController(repository, 'd1');
      await viewer.load();
      expect(viewer.status, LoadStatus.offline);
      repository.failure = const RepositoryException('No access.');
      await viewer.load();
      expect((viewer.status, viewer.message), (LoadStatus.error, 'No access.'));
    });

    test('a failed refresh keeps the data and says it is not current', () async {
      final repository = FakeRepository(dashboard: dashboard);
      final viewer = ViewerController(repository, 'd1');
      await viewer.load();
      repository.failure = const OfflineException();
      await viewer.load();
      expect(viewer.status, LoadStatus.ready);
      expect(viewer.data, isNotNull);
      expect(viewer.notice, contains('offline'));
    });

    test('data becomes stale with time', () async {
      var now = DateTime.utc(2026, 11, 21, 10);
      final viewer = ViewerController(FakeRepository(dashboard: dashboard), 'd1', clock: () => now);
      await viewer.load();
      expect(viewer.stale, isFalse);
      now = now.add(const Duration(minutes: 16));
      expect(viewer.stale, isTrue);
    });

    test('control choices are sent as values only', () async {
      final repository = FakeRepository(dashboard: dashboard);
      final viewer = ViewerController(repository, 'd1');
      await viewer.setControl('region', 'North');
      await viewer.setControl('region', null);
      expect(repository.requests, [
        {'region': 'North'},
        {'region': ''},
      ]);
    });
  });
}
