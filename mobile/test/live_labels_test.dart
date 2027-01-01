// Demo, live, offline: one honest label at a time. A signed-in phone never shows bundled sample activity as its own, and the "Live from..." banner
// never sits beside an offline error.
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/app/app.dart';
import 'package:nexus_mobile/features/activity/domain/activity.dart';
import 'package:nexus_mobile/features/dashboards/data/switching_dashboard_repository.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_chat_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

import 'backend_dashboards_test.dart' show make;
import 'devchat_test.dart' show FakeChat;
import 'support.dart';

Future<void> _app(WidgetTester tester, {BackendFailure? failure, bool pair = true}) async {
  tester.view.physicalSize = const Size(390, 1800);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final x = make();
  x.backend.failure = failure;
  if (pair) await x.session.pair('ABCD2345');
  final repo = SwitchingDashboardRepository(session: x.session, backend: x.repo, demo: demoRepository());
  await tester.pumpWidget(NexusApp(dashboards: repo, activity: DemoActivityRepository(), devSession: x.session, devChat: DevChatController(x.session, FakeChat())));
  await tester.pumpAndSettle();
}

Future<void> _tab(WidgetTester tester, String label) async {
  await tester.tap(find.descendant(of: find.byType(NavigationBar), matching: find.text(label)));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('signed in: Activity does not present the bundled sample events as live activity', (tester) async {
    await _app(tester);
    await _tab(tester, 'Activity');
    expect(find.text('No live activity yet'), findsOneWidget);
    expect(find.text('DEMO DATA'), findsNothing);
  });

  testWidgets('signed in: Overview does not list sample events as recent activity', (tester) async {
    await _app(tester);
    expect(find.textContaining('live activity feed is not available'), findsOneWidget);
    expect(find.text('Nothing yet.'), findsNothing);
  });

  testWidgets('signed out: the sample events stay, labelled as demo', (tester) async {
    await _app(tester, pair: false);
    await _tab(tester, 'Activity');
    expect(find.text('DEMO DATA'), findsOneWidget);
  });

  testWidgets('offline: Library shows the error and no "Live" banner beside it', (tester) async {
    await _app(tester, failure: const BackendFailure(FailureKind.unreachable, 'Cannot reach the Nexus service at nexus.example. Check your connection and try again.'));
    await _tab(tester, 'Library');
    expect(find.textContaining('Cannot reach the Nexus service'), findsOneWidget);
    expect(find.byKey(const ValueKey('source-live')), findsNothing);
    expect(find.byKey(const ValueKey('source-demo')), findsNothing);
  });

  testWidgets('loaded: Library shows the live banner', (tester) async {
    await _app(tester);
    await _tab(tester, 'Library');
    expect(find.byKey(const ValueKey('source-live')), findsOneWidget);
  });
}
