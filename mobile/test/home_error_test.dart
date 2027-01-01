// The Home screen when the live backend cannot be read. These tests walk the SAME path as the phone: NexusApp -> Home (OverviewScreen) ->
// SwitchingDashboardRepository -> BackendDashboardRepository (_call) -> the backend. The failure used to be flattened to "The overview could not
// be loaded." in that repository, which turned every BackendFailure into a message-less OfflineException; Home then fell back to generic text.
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/app/app.dart';
import 'package:nexus_mobile/core/load_state.dart';
import 'package:nexus_mobile/features/activity/domain/activity.dart';
import 'package:nexus_mobile/features/dashboards/data/switching_dashboard_repository.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_chat_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';
import 'package:nexus_mobile/features/overview/presentation/overview_screen.dart';

import 'backend_dashboards_test.dart' show make;
import 'devchat_test.dart' show FakeChat;
import 'support.dart';

const _dns = BackendFailure(FailureKind.unreachable, 'The Nexus address old-tunnel.example cannot be found. This build may point at a retired address; install an updated build.');
const _refused = BackendFailure(FailureKind.unreachable, 'Cannot reach the Nexus service at nexus.example. Check your connection and try again.');
const _timeout = BackendFailure(FailureKind.unreachable, 'The Nexus service at nexus.example did not answer in time. Try again.');
const _tls = BackendFailure(FailureKind.server, 'A secure connection to the Nexus service at nexus.example could not be made, so the connection was not trusted. Try again later.');
const _server = BackendFailure(FailureKind.server, 'The Nexus service reported a server error (HTTP 503). Try again later.');
const _forbidden = BackendFailure(FailureKind.forbidden, 'Your account does not have permission to see dashboards. Check your Nexus access.');

Future<({dynamic x, DevChatController chat})> _home(WidgetTester tester, {required BackendFailure? failure, bool pair = true}) async {
  tester.view.physicalSize = const Size(390, 1600);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final x = make();
  x.backend.failure = failure;
  // A cold start with the sign-in already restored (the phone case): the session is live before Home first builds.
  if (pair) await x.session.pair('ABCD2345');
  final chat = DevChatController(x.session, FakeChat());
  final repo = SwitchingDashboardRepository(session: x.session, backend: x.repo, demo: demoRepository());
  await tester.pumpWidget(NexusApp(dashboards: repo, activity: DemoActivityRepository(), devSession: x.session, devChat: chat));
  await tester.pumpAndSettle();
  return (x: x, chat: chat);
}

void main() {
  group('Home shows the specific reason the live backend failed', () {
    for (final (name, failure, expected) in <(String, BackendFailure, String)>[
      ('a retired address (DNS)', _dns, 'retired address'),
      ('an unreachable service (connection refused)', _refused, 'Cannot reach the Nexus service'),
      ('a timeout', _timeout, 'did not answer in time'),
      ('a connection-security failure (TLS)', _tls, 'secure connection'),
      ('a server error (5xx)', _server, 'server error'),
      ('a missing permission (403)', _forbidden, 'does not have permission'),
    ]) {
      testWidgets('$name: the message reaches Home, no demo data, no leaked detail', (tester) async {
        await _home(tester, failure: failure);
        expect(find.text('Overview unavailable'), findsOneWidget);
        expect(find.textContaining(expected), findsOneWidget, reason: 'Home must show what the backend layer said');
        expect(find.text('The overview could not be loaded.'), findsNothing, reason: 'the generic text must not replace a specific one');
        expect(find.textContaining('synthetic demo data'), findsNothing);
        expect(find.byKey(const ValueKey('dashboard-demo-sales')), findsNothing, reason: 'the demo is never shown instead of a failed live backend');
        expect(find.text('Try again'), findsOneWidget);
      });
    }

    testWidgets('a rejected sign-in (401) stays distinguishable: it says to sign in again and ends the session', (tester) async {
      final r = await _home(tester, failure: const BackendFailure(FailureKind.unauthorized, 'The development session is no longer valid.'));
      expect(find.textContaining('sign in again'), findsOneWidget);
      expect(find.textContaining('server error'), findsNothing);
      expect(find.textContaining('cannot be found'), findsNothing);
      expect(r.x.session.connected, isFalse, reason: 'a rejected sign-in is not "offline": the session is ended, unlike an unreachable backend');
    });

    testWidgets('an unknown failure keeps the safe generic fallback', (tester) async {
      await _home(tester, failure: null);
      // Not paired to a failing backend: simulate an unexpected exception type reaching the screen.
      expect(overviewErrorText(StateError('internal detail with a secret')), 'The overview could not be loaded.');
      expect(overviewErrorText(const FormatException('raw dump')), isNot(contains('raw dump')));
      expect(overviewErrorText(const OfflineException()), contains('cannot reach the backend'));
    });

    testWidgets('Try again reads the backend again and recovers when it is back; the error does not stick', (tester) async {
      final r = await _home(tester, failure: _refused);
      expect(find.textContaining('Cannot reach the Nexus service'), findsOneWidget);
      final calls = (r.x.backend.calls as List<String>).where((c) => c == 'list').length;
      r.x.backend.failure = null;
      await tester.tap(find.text('Try again'));
      await tester.pumpAndSettle();
      expect(find.text('Overview unavailable'), findsNothing);
      expect(find.text('Overview'), findsWidgets);
      expect((r.x.backend.calls as List<String>).where((c) => c == 'list').length, greaterThan(calls), reason: 'the retry really asked the backend again');
    });

    testWidgets('Try again while still down shows the specific message again (no loop, no stale success)', (tester) async {
      final r = await _home(tester, failure: _dns);
      await tester.tap(find.text('Try again'));
      await tester.pumpAndSettle();
      expect(find.textContaining('retired address'), findsOneWidget);
      expect(find.text('Overview'), findsNothing);
      expect(r.x.session.connected, isTrue, reason: 'unreachable does not end the session');
    });
  });
}
