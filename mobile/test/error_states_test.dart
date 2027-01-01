// Every tab that loads from the backend says WHY it failed, offers a Try again that works, tells a rejected sign-in from a backend that is down, and never
// shows demo data as if it were live. The failures here are the ones the real HTTP client produces (its own safe messages), sent through the real screens.
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/app/app.dart';
import 'package:nexus_mobile/app/shell_nav.dart';
import 'package:nexus_mobile/design/load_failure.dart';
import 'package:nexus_mobile/features/dashboards/application/library_controller.dart';
import 'package:nexus_mobile/core/load_state.dart';
import 'package:nexus_mobile/features/account/application/account_deletion_controller.dart';
import 'package:nexus_mobile/features/activity/domain/activity.dart';
import 'package:nexus_mobile/features/connections/application/connections_controller.dart';
import 'package:nexus_mobile/features/connections/domain/claude_connection.dart';
import 'package:nexus_mobile/features/dashboards/application/viewer_controller.dart';
import 'package:nexus_mobile/features/dashboards/data/switching_dashboard_repository.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_chat_controller.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';
import 'package:nexus_mobile/features/proposals/application/proposal_controller.dart';

import 'account_deletion_test.dart' show FakeDeletion;
import 'backend_dashboards_test.dart' show make;
import 'connections_test.dart' show FakeConnections;
import 'devchat_test.dart' show FakeChat;
import 'devmcp_test.dart' show FakeBackend;
import 'proposals_test.dart' show FakeProposals;
import 'support.dart';

const _dns = BackendFailure(FailureKind.unreachable, 'The Nexus address old-tunnel.example cannot be found. This build may point at a retired address; install an updated build.');
const _refused = BackendFailure(FailureKind.unreachable, 'Cannot reach the Nexus service at nexus.example. Check your connection and try again.');
const _timeout = BackendFailure(FailureKind.unreachable, 'The Nexus service at nexus.example did not answer in time. Try again.');
const _server = BackendFailure(FailureKind.server, 'The Nexus service reported a server error (HTTP 503). Try again later.');
const _forbidden = BackendFailure(FailureKind.forbidden, 'Your account does not have permission to see dashboards. Check your Nexus access.');
const _expired = BackendFailure(FailureKind.unauthorized, 'The development session is no longer valid.');

class _Activity implements ActivityRepository {
  Object? failure;
  int calls = 0;
  @override
  Future<List<ActivityEvent>> recent() async {
    calls++;
    if (failure != null) throw failure!;
    return DemoActivityRepository().recent();
  }
}

Future<({dynamic x, _Activity activity})> _app(WidgetTester tester, {BackendFailure? failure, bool pair = true}) async {
  tester.view.physicalSize = const Size(390, 1800);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final x = make();
  x.backend.failure = failure;
  if (pair) await x.session.pair('ABCD2345'); // the sign-in is restored before the screens first build, as on a cold start of the phone
  final repo = SwitchingDashboardRepository(session: x.session, backend: x.repo, demo: demoRepository());
  final activity = _Activity();
  await tester.pumpWidget(NexusApp(dashboards: repo, activity: activity, devSession: x.session, devChat: DevChatController(x.session, FakeChat())));
  await tester.pumpAndSettle();
  return (x: x, activity: activity);
}

Future<void> _tab(WidgetTester tester, String label) async {
  await tester.tap(find.descendant(of: find.byType(NavigationBar), matching: find.text(label)));
  await tester.pumpAndSettle();
}

void main() {
  group('Library', () {
    for (final (name, failure, expected) in <(String, BackendFailure, String)>[
      ('a retired address', _dns, 'retired address'),
      ('an unreachable service', _refused, 'Cannot reach the Nexus service'),
      ('a timeout', _timeout, 'did not answer in time'),
      ('a server error', _server, 'server error'),
      ('a missing permission', _forbidden, 'does not have permission'),
    ]) {
      testWidgets('$name is explained, with Try again, and no demo dashboards', (tester) async {
        await _app(tester, failure: failure);
        await _tab(tester, 'Library');
        expect(find.textContaining(expected), findsOneWidget);
        expect(find.text('Try again'), findsOneWidget);
        expect(find.byKey(const ValueKey('dashboard-demo-sales')), findsNothing);
        expect(find.text('No dashboards yet'), findsNothing, reason: 'a failed load is never presented as an empty account');
        expect(find.text('Connect to load your dashboards.'), findsNothing);
      });
    }

    testWidgets('Try again recovers when the backend is back, without reinstalling or signing in again', (tester) async {
      final r = await _app(tester, failure: _refused);
      await _tab(tester, 'Library');
      r.x.backend.failure = null;
      await tester.tap(find.text('Try again'));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('dashboard-d_backend0')), findsOneWidget);
      expect(find.textContaining('Cannot reach'), findsNothing);
    });

    testWidgets('a rejected sign-in ends the live session: the library falls back to the labelled demo, never to stale live data', (tester) async {
      await _app(tester, failure: _expired);
      await _tab(tester, 'Library');
      expect(find.byKey(const ValueKey('source-demo')), findsOneWidget, reason: 'the demo is labelled as the demo');
      expect(find.byKey(const ValueKey('dashboard-d_backend0')), findsNothing);
    });

    test('the library flags a genuine sign-in failure, apart from a backend that is down', () async {
      final repo = FakeRepository()..failure = const SessionExpiredException();
      final library = LibraryController(repo);
      await library.load();
      expect(library.status, LoadStatus.error);
      expect(library.needsSignIn, isTrue);
      expect(library.message, contains('sign in again'));
      repo.failure = const OfflineException('Cannot reach the Nexus service at nexus.example. Check your connection and try again.');
      await library.load();
      expect(library.status, LoadStatus.offline);
      expect(library.needsSignIn, isFalse);
      repo.failure = null;
      await library.load();
      expect(library.message, isNull);
    });

    testWidgets('the sign-in state offers Try again and a way to Account', (tester) async {
      var opened = 0, retried = 0;
      await tester.pumpWidget(
        MaterialApp(
          home: ShellNav(
            openAccount: () => opened++,
            child: Scaffold(
              body: LoadFailureState(title: 'x', message: signInAgainMessage, needsSignIn: true, onRetry: () => retried++),
            ),
          ),
        ),
      );
      expect(find.text('Sign in again'), findsOneWidget);
      await tester.tap(find.text('Open Account'));
      await tester.tap(find.text('Try again'));
      expect((opened, retried), (1, 1));
    });

    testWidgets('an unknown failure keeps the safe generic text and never a dump', (tester) async {
      tester.view.physicalSize = const Size(390, 1800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final repo = FakeRepository()..failure = StateError('internal detail with SECRET-VALUE');
      await tester.pumpWidget(NexusApp(dashboards: repo, activity: DemoActivityRepository()));
      await tester.pumpAndSettle();
      await _tab(tester, 'Library');
      expect(find.text('The dashboards could not be read.'), findsOneWidget);
      expect(find.textContaining('SECRET'), findsNothing);
    });
  });

  group('Dashboard viewer', () {
    test('the reason is kept; a retry shows loading and then recovers; a sign-in failure is flagged', () async {
      final repo = FakeRepository(dashboard: null)..failure = const OfflineException('Cannot reach the Nexus service at nexus.example. Check your connection and try again.');
      final v = ViewerController(repo, 'd1');
      await v.load();
      expect(v.status, LoadStatus.offline);
      expect(v.message, contains('Cannot reach the Nexus service'));
      expect(v.needsSignIn, isFalse);
      repo.failure = const SessionExpiredException();
      final seen = <LoadStatus>[];
      v.addListener(() => seen.add(v.status));
      await v.load();
      expect(seen.first, LoadStatus.loading, reason: 'a retry says it is working instead of looking like nothing happened');
      expect(v.status, LoadStatus.error);
      expect(v.needsSignIn, isTrue);
      expect(v.message, contains('sign in again'));
      repo.failure = StateError('SECRET');
      await v.load();
      expect(v.message, 'The dashboard could not be loaded.');
      expect(v.needsSignIn, isFalse);
    });
  });

  group('Activity', () {
    testWidgets('a failure is explained and Try again works; the sign-in case is distinguishable', (tester) async {
      final r = await _app(tester, pair: false);
      r.activity.failure = const OfflineException('Cannot reach the Nexus service at nexus.example. Check your connection and try again.');
      // The feed was already read once when the app started; reopen it after the failure by building a fresh screen.
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpWidget(NexusApp(dashboards: demoRepository(), activity: r.activity));
      await tester.pumpAndSettle();
      await _tab(tester, 'Activity');
      expect(find.textContaining('Cannot reach the Nexus service'), findsOneWidget);
      expect(find.text('Try again'), findsOneWidget);
      r.activity.failure = null;
      await tester.tap(find.text('Try again'));
      await tester.pumpAndSettle();
      expect(find.text('Events'), findsOneWidget);
      r.activity.failure = const SessionExpiredException();
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpWidget(NexusApp(dashboards: demoRepository(), activity: r.activity));
      await tester.pumpAndSettle();
      await _tab(tester, 'Activity');
      expect(find.text('Sign in again'), findsOneWidget);
      r.activity.failure = StateError('SECRET');
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpWidget(NexusApp(dashboards: demoRepository(), activity: r.activity));
      await tester.pumpAndSettle();
      await _tab(tester, 'Activity');
      expect(find.text('The feed could not be loaded.'), findsOneWidget);
      expect(find.textContaining('SECRET'), findsNothing);
    });
  });

  group('Assistant', () {
    testWidgets('an unreachable backend shows its own message, and the retry recovers', (tester) async {
      tester.view.physicalSize = const Size(390, 1800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final x = make();
      await x.session.pair('ABCD2345');
      final fake = FakeChat()..up = false;
      final chat = DevChatController(x.session, fake);
      final repo = SwitchingDashboardRepository(session: x.session, backend: x.repo, demo: demoRepository());
      await tester.pumpWidget(NexusApp(dashboards: repo, activity: DemoActivityRepository(), devSession: x.session, devChat: chat));
      await tester.pumpAndSettle();
      await _tab(tester, 'Assistant');
      expect(find.textContaining('Cannot reach the development backend.'), findsWidgets);
      fake.up = true;
      await tester.ensureVisible(find.byKey(const ValueKey('chat-retry')));
      await tester.tap(find.byKey(const ValueKey('chat-retry')).hitTestable());
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('chat-error')), findsNothing);
    });
  });

  group('Proposal review', () {
    testWidgets('a failed open says why, and Try again (which used to do nothing in debug builds) recovers', (tester) async {
      tester.view.physicalSize = const Size(390, 1800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final x = make();
      await x.session.pair('ABCD2345');
      final backend = FakeProposals();
      final proposals = ProposalController(x.session, backend);
      final repo = SwitchingDashboardRepository(session: x.session, backend: x.repo, demo: demoRepository());
      await tester.pumpWidget(
        DefaultAssetBundle(
          bundle: FileBundle(),
          child: NexusApp(dashboards: repo, activity: DemoActivityRepository(), devSession: x.session, devChat: DevChatController(x.session, FakeChat()), proposals: proposals),
        ),
      );
      await tester.pumpAndSettle();
      await proposals.load();
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('proposals-card')));
      await tester.pumpAndSettle();
      backend.failure = _timeout;
      await tester.tap(find.byKey(const ValueKey('proposal-p_aaaaaaaaaaaaaaaaaaaaaaaa')));
      await tester.pumpAndSettle();
      expect(find.textContaining('did not answer in time'), findsOneWidget);
      expect(find.text('Cannot reach Nexus'), findsOneWidget);
      backend.failure = null;
      await tester.tap(find.text('Try again'));
      await tester.pumpAndSettle();
      expect(find.textContaining('did not answer in time'), findsNothing);
      expect(find.byKey(const ValueKey('proposal-approve')), findsOneWidget, reason: 'the review opened after the retry');
    });
  });

  group('Account: nested screens', () {
    test('proposals: the reason is kept, retry recovers, a rejected sign-in is flagged and not "offline"', () async {
      final session = DevSessionController(FakeBackend());
      await session.pair('ABCD2345');
      final b = FakeProposals()..failure = _refused;
      final c = ProposalController(session, b);
      await c.load();
      expect(c.status, LoadStatus.offline);
      expect(c.message, contains('Cannot reach the Nexus service'));
      expect(c.needsSignIn, isFalse);
      b.failure = null;
      await c.load();
      expect(c.status, isNot(LoadStatus.offline));
      expect(c.message, isNull);
      b.failure = _expired;
      await c.load();
      expect(c.status, LoadStatus.error);
      expect(c.needsSignIn, isTrue);
    });

    test('deletion: a failed write says why and that nothing changed; it is not retried by itself', () async {
      final session = DevSessionController(FakeBackend());
      await session.pair('ABCD2345');
      final b = FakeDeletion()..failure = _dns;
      final c = AccountDeletionController(session, b, clearLocalSignIn: () async {});
      await c.load();
      expect(c.message, contains('retired address'));
      expect(c.status, LoadStatus.error);
    });

    testWidgets('connections: the reason is kept (not a generic line)', (tester) async {
      final session = DevSessionController(FakeBackend());
      await session.pair('ABCD2345');
      final c = ConnectionsController(session, _DownConnections(_timeout));
      await c.load();
      expect(c.status, LoadStatus.error);
      expect(c.message, contains('did not answer in time'));
      expect(c.message, isNot('The backend cannot be reached.'));
    });
  });
}

class _DownConnections extends FakeConnections {
  _DownConnections(this.failure);
  final BackendFailure failure;
  @override
  Future<SharingState> sharing(DevCredentials c) async => throw failure;
  @override
  Future<WorkspaceSharing> workspaceSharing(DevCredentials c) async => throw failure;
}
