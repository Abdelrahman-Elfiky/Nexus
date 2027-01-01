// The Claude connection screen. The backend is a TEST DOUBLE; the real rules (verified person, own workspace, operator switch, T0 then T1)
// are proved by the backend's mobile-consent.test.mjs. Here: nothing happens without a tap and a confirmation, and the two choices stay apart.
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/features/account/presentation/account_screen.dart' show SignedInGate;
import 'package:nexus_mobile/features/connections/application/connections_controller.dart';
import 'package:nexus_mobile/features/connections/domain/claude_connection.dart';
import 'package:nexus_mobile/features/connections/presentation/connections_screen.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

import 'devmcp_test.dart' show FakeBackend;

import 'dart:convert';

import 'package:nexus_mobile/features/devmcp/data/http_dev_backend.dart' show HttpDevBackend;

const _id = 'https://claude.ai/oauth/client.json';

class FakeConnections implements ConnectionsBackend {
  FakeConnections({this.enabled = true, this.known = true, this.canChange = true});
  bool enabled, known, canChange;
  String? tier;
  final calls = <String>[];
  SharingState get _s => SharingState(
    organizationEnabled: enabled,
    connections: known ? [ClaudeConnection(clientId: _id, active: tier != null, tier: tier, revision: 'boot.0', expiresAt: null)] : const [],
  );
  WorkspaceSharing get _w => WorkspaceSharing(enabled: enabled, active: enabled, available: true, canChange: canChange);
  @override
  Future<WorkspaceSharing> workspaceSharing(DevCredentials c) async => _w;
  @override
  Future<WorkspaceSharing> setWorkspaceSharing(DevCredentials c, {required bool enabled}) async {
    calls.add(enabled ? 'ws on' : 'ws off');
    if (!canChange) throw const BackendFailure(FailureKind.server, 'Only the owner of this workspace can change this.');
    this.enabled = enabled;
    return _w;
  }

  @override
  Future<SharingState> sharing(DevCredentials c) async => _s;
  @override
  Future<SharingState> allow(DevCredentials c, ClaudeConnection connection, String t) async {
    calls.add('allow $t');
    tier = t;
    return _s;
  }

  @override
  Future<SharingState> turnOff(DevCredentials c, ClaudeConnection connection) async {
    calls.add('off');
    tier = null;
    return _s;
  }
}

Future<ConnectionsController> _pump(WidgetTester tester, FakeConnections b) async {
  final session = DevSessionController(FakeBackend());
  await session.pair('ABCD2345');
  final ctl = ConnectionsController(session, b);
  await tester.pumpWidget(MaterialApp(home: ConnectionsScreen(controller: ctl)));
  await tester.pumpAndSettle();
  return ctl;
}

void main() {
  realShapeTests();
  statusTests();
  testWidgets('the Claude connection row stays while signed in, through loading, empty lists, failures and a flapping backend session, and goes only on sign-out', (tester) async {
    final session = DevSessionController(FakeBackend());
    var person = true;
    final tick = ValueNotifier(0);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SignedInGate(
            listenable: Listenable.merge([session, tick]),
            visible: () => session.viaOAuth || person,
            child: const ListTile(key: Key('claude-connection'), title: Text('Claude connection')),
          ),
        ),
      ),
    );
    for (var i = 0; i < 4; i++) {
      session.sessionRejected();
      tick.value++;
      await tester.pump();
      expect(find.byKey(const Key('claude-connection')), findsOneWidget);
    }
    person = false;
    tick.value++;
    await tester.pump();
    expect(find.byKey(const Key('claude-connection')), findsNothing);
  });

  testWidgets('shows the assistant, both choices apart, and nothing is allowed until the person confirms', (tester) async {
    final b = FakeConnections();
    await _pump(tester, b);
    expect(find.text('Claude'), findsOneWidget);
    expect(find.text('Conversation text'), findsOneWidget);
    expect(find.text('Navigation and dashboard proposals'), findsOneWidget);
    expect(tester.widget<FilledButton>(find.byKey(const Key('navigation-allow'))).onPressed, isNull, reason: 'navigation is a later choice');
    await tester.ensureVisible(find.byKey(const Key('conversation-allow')));
    await tester.tap(find.byKey(const Key('conversation-allow')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('consent-cancel')));
    await tester.pumpAndSettle();
    expect(b.calls, isEmpty);
    await tester.ensureVisible(find.byKey(const Key('conversation-allow')));
    await tester.tap(find.byKey(const Key('conversation-allow')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('consent-confirm')));
    await tester.pumpAndSettle();
    expect(b.calls, ['allow T0']);
    expect(find.byKey(const Key('conversation-on')), findsOneWidget);
    await tester.ensureVisible(find.byKey(const Key('navigation-allow')));
    await tester.tap(find.byKey(const Key('navigation-allow')));
    await tester.pumpAndSettle();
    expect(find.textContaining('PROPOSAL'), findsWidgets);
    await tester.tap(find.byKey(const Key('consent-confirm')));
    await tester.pumpAndSettle();
    expect(b.calls, ['allow T0', 'allow T1']);
    // the third choice is its own tap and its own confirmation, and says plainly what it shows and what it never shows
    expect(b.calls.contains('allow T2'), isFalse);
    await tester.ensureVisible(find.byKey(const Key('sources-allow')));
    await tester.tap(find.byKey(const Key('sources-allow')));
    await tester.pumpAndSettle();
    expect(find.textContaining('Column names can themselves be personal'), findsWidgets);
    expect(find.textContaining('never receives the rows'), findsWidgets);
    await tester.tap(find.byKey(const Key('consent-cancel')));
    await tester.pumpAndSettle();
    expect(b.calls, ['allow T0', 'allow T1'], reason: 'cancelling sends nothing');
    await tester.ensureVisible(find.byKey(const Key('sources-allow')));
    await tester.tap(find.byKey(const Key('sources-allow')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('consent-confirm')));
    await tester.pumpAndSettle();
    expect(b.calls, ['allow T0', 'allow T1', 'allow T2']);
    expect(find.byKey(const Key('sources-on')), findsOneWidget);
    expect(find.byKey(const Key('navigation-on')), findsOneWidget, reason: 'T2 includes the first two');
    // the fourth choice (sending data files for approval) is separate again, and says that information flows INTO Nexus
    expect(b.calls.contains('allow T3'), isFalse);
    await tester.ensureVisible(find.byKey(const Key('files-allow')));
    await tester.pump(); // the scroll is applied on the next frame; the taller card now starts this button below the fold
    await tester.ensureVisible(find.byKey(const Key('files-allow')));
    await tester.tap(find.byKey(const Key('files-allow')));
    await tester.pumpAndSettle();
    expect(find.textContaining('INTO Nexus'), findsWidgets);
    expect(find.textContaining('only you can'), findsWidgets);
    await tester.tap(find.byKey(const Key('consent-cancel')));
    await tester.pumpAndSettle();
    expect(b.calls, ['allow T0', 'allow T1', 'allow T2'], reason: 'cancelling sends nothing');
    await tester.ensureVisible(find.byKey(const Key('files-allow')));
    await tester.tap(find.byKey(const Key('files-allow')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('consent-confirm')));
    await tester.pumpAndSettle();
    expect(b.calls, ['allow T0', 'allow T1', 'allow T2', 'allow T3']);
    expect(find.byKey(const Key('files-on')), findsOneWidget);
    expect(find.byKey(const Key('sources-on')), findsOneWidget, reason: 'T3 includes the ones below it');
    await tester.ensureVisible(find.byKey(const Key('consent-off')));
    await tester.tap(find.byKey(const Key('consent-off')));
    await tester.pumpAndSettle();
    expect(b.calls.last, 'off');
    expect(find.byKey(const Key('navigation-allow')), findsOneWidget);
  });

  testWidgets('the sources choice is disabled until navigation is allowed', (tester) async {
    final b = FakeConnections();
    await _pump(tester, b);
    expect(tester.widget<FilledButton>(find.byKey(const Key('sources-allow'))).onPressed, isNull);
    await tester.ensureVisible(find.byKey(const Key('conversation-allow')));
    await tester.tap(find.byKey(const Key('conversation-allow')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('consent-confirm')));
    await tester.pumpAndSettle();
    expect(tester.widget<FilledButton>(find.byKey(const Key('sources-allow'))).onPressed, isNull, reason: 'T0 alone is not enough');
    expect(tester.widget<FilledButton>(find.byKey(const Key('files-allow'))).onPressed, isNull, reason: 'files need names and columns first');
  });

  testWidgets('with the operator switch off nothing can be allowed', (tester) async {
    await _pump(tester, FakeConnections(enabled: false));
    expect(find.byKey(const Key('consent-org-off')), findsOneWidget);
    expect(tester.widget<FilledButton>(find.byKey(const Key('conversation-allow'))).onPressed, isNull);
  });

  testWidgets('workspace sharing is off by default, needs the explanation to be confirmed, and then shows On', (tester) async {
    final b = FakeConnections(enabled: false);
    await _pump(tester, b);
    expect(find.descendant(of: find.byKey(const Key('workspace-sharing-state')), matching: find.text('Off')), findsOneWidget);
    expect(find.byKey(const Key('workspace-sharing-off')), findsNothing);
    await tester.ensureVisible(find.byKey(const Key('workspace-sharing-on')));
    await tester.tap(find.byKey(const Key('workspace-sharing-on')));
    await tester.pumpAndSettle();
    expect(find.textContaining('stays on until you turn it off'), findsOneWidget, reason: 'the explanation is shown before anything changes');
    expect(find.textContaining('only you can approve a proposal'), findsOneWidget);
    await tester.tap(find.byKey(const Key('sharing-cancel')));
    await tester.pumpAndSettle();
    expect(b.calls, isEmpty, reason: 'cancel changes nothing');
    await tester.tap(find.byKey(const Key('workspace-sharing-on')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('sharing-confirm')));
    await tester.pumpAndSettle();
    expect(b.calls, ['ws on']);
    expect(find.descendant(of: find.byKey(const Key('workspace-sharing-state')), matching: find.text('On')), findsOneWidget);
    expect(find.byKey(const Key('consent-org-off')), findsNothing, reason: 'connections can now be allowed');
  });

  testWidgets('the person can turn sharing off, and it is shown as Off', (tester) async {
    final b = FakeConnections();
    await _pump(tester, b);
    await tester.ensureVisible(find.byKey(const Key('workspace-sharing-off')));
    await tester.tap(find.byKey(const Key('workspace-sharing-off')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('sharing-confirm')));
    await tester.pumpAndSettle();
    expect(b.calls, ['ws off']);
    expect(find.descendant(of: find.byKey(const Key('workspace-sharing-state')), matching: find.text('Off')), findsOneWidget);
    expect(find.byKey(const Key('consent-org-off')), findsOneWidget);
  });

  testWidgets('someone who is not the workspace owner sees the state but has no switch; a refused change shows the reason and changes nothing', (tester) async {
    final b = FakeConnections(canChange: false);
    final ctl = await _pump(tester, b);
    expect(find.byKey(const Key('workspace-sharing-owner-only')), findsOneWidget);
    expect(find.byKey(const Key('workspace-sharing-on')), findsNothing);
    expect(find.byKey(const Key('workspace-sharing-off')), findsNothing);
    await ctl.setWorkspaceSharing(enabled: false);
    await tester.pumpAndSettle();
    expect(find.text('Only the owner of this workspace can change this.'), findsWidgets);
    expect(ctl.workspace!.enabled, isTrue, reason: 'the shown state is the backend\'s, not a guess');
  });

  testWidgets('after an app restart and after switching account the screen shows that account\'s own state, never the previous one', (tester) async {
    final session = DevSessionController(FakeBackend());
    await session.pair('ABCD2345');
    final persisted = FakeConnections(); // the backend remembers: On
    var ctl = ConnectionsController(session, persisted);
    await ctl.load();
    expect(ctl.workspace!.enabled, isTrue);
    ctl = ConnectionsController(session, persisted); // a new process: nothing in memory
    expect(ctl.workspace, isNull, reason: 'nothing is assumed before the backend answers');
    await ctl.load();
    expect(ctl.workspace!.enabled, isTrue);
    // signed out: the previous account's state is dropped at once
    session.disconnect();
    await ctl.load();
    expect(ctl.workspace, isNull);
    // the next account has its own, off
    await session.pair('ABCD2345');
    final other = ConnectionsController(session, FakeConnections(enabled: false));
    await other.load();
    expect(other.workspace!.enabled, isFalse);
  });

  test('the sharing answer is understood completely or not at all', () {
    expect(WorkspaceSharing.parse({'enabled': true, 'mode': 'standing', 'active': true, 'available': true, 'canChange': true})!.enabled, isTrue);
    expect(WorkspaceSharing.parse({'enabled': 'yes', 'active': true, 'available': true, 'canChange': true}), isNull);
    expect(WorkspaceSharing.parse({'enabled': true}), isNull);
    expect(() => HttpDevBackend.parseWorkspaceSharing(403, '{"error":"forbidden"}'), throwsA(isA<BackendFailure>()));
    expect(() => HttpDevBackend.parseWorkspaceSharing(401, ''), throwsA(isA<BackendFailure>()));
    expect(HttpDevBackend.parseWorkspaceSharing(200, '{"enabled":false,"mode":"off","active":false,"available":true,"canChange":true}').enabled, isFalse);
  });

  testWidgets('with no assistant it says so', (tester) async {
    await _pump(tester, FakeConnections(known: false));
    expect(find.byKey(const Key('consent-none')), findsOneWidget);
  });

  test('a client id shows only its host', () {
    expect(const ClaudeConnection(clientId: _id, active: false, tier: null, revision: 'boot.0', expiresAt: null).label, 'Claude');
    expect(const ClaudeConnection(clientId: 'https://evil.example/x', active: false, tier: null, revision: 'boot.0', expiresAt: null).label, 'evil.example');
  });
}

/// Answers in order: a response (status, body) or a failure.
class ScriptedConnections implements ConnectionsBackend {
  ScriptedConnections(this.script);
  final List<(int, String)> script;
  var calls = 0;
  @override
  Future<WorkspaceSharing> workspaceSharing(DevCredentials c) async => WorkspaceSharing.off;
  @override
  Future<WorkspaceSharing> setWorkspaceSharing(DevCredentials c, {required bool enabled}) async => throw UnimplementedError();
  @override
  Future<SharingState> sharing(DevCredentials c) async {
    final (status, body) = script[calls < script.length ? calls++ : script.length - 1];
    return HttpDevBackend.parseSharing(status, body);
  }

  @override
  Future<SharingState> allow(DevCredentials c, ClaudeConnection connection, String t) async => throw UnimplementedError();
  @override
  Future<SharingState> turnOff(DevCredentials c, ClaudeConnection connection) async => throw UnimplementedError();
}

// The exact SHAPE the backend sends (consent.mjs describe()): revision is a string "<boot>.<n>"; tier and expiresAt are null before consent.
final _real = jsonEncode({
  'organizationEnabled': true,
  'provider': null,
  'chat': null,
  'mcp': [
    {'clientId': _id, 'tier': null, 'active': false, 'expiresAt': null, 'revision': 'k3f9a.0'},
  ],
});

void realShapeTests() {
  test('the backend response with one MCP entry (string revision) becomes one connection', () {
    final s = HttpDevBackend.parseSharing(200, _real);
    expect(s.organizationEnabled, isTrue);
    expect(s.connections, hasLength(1));
    expect(s.connections.single.revision, 'k3f9a.0');
  });
  testWidgets('HTTP 200 with one entry shows the Claude card, not the empty message', (tester) async {
    final session = DevSessionController(FakeBackend());
    await session.pair('ABCD2345');
    final ctl = ConnectionsController(session, ScriptedConnections([(200, _real)]));
    await tester.pumpWidget(MaterialApp(home: ConnectionsScreen(controller: ctl)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('consent-none')), findsNothing);
    expect(find.byKey(const Key('connection-$_id')), findsOneWidget);
  });
  testWidgets('HTTP 403 shows an error and never claims there are no assistants; a later 200 replaces it with the card', (tester) async {
    final session = DevSessionController(FakeBackend());
    await session.pair('ABCD2345');
    final ctl = ConnectionsController(session, ScriptedConnections([(403, '{"error":"forbidden"}'), (200, _real)]));
    await tester.pumpWidget(MaterialApp(home: ConnectionsScreen(controller: ctl)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('consent-message')), findsOneWidget);
    expect(find.byKey(const Key('consent-none')), findsNothing, reason: 'an error is not "nobody asked"');
    await ctl.load();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('consent-message')), findsNothing);
    expect(find.byKey(const Key('consent-none')), findsNothing);
    expect(find.byKey(const Key('connection-$_id')), findsOneWidget);
  });
}

void statusTests() {
  const on = WorkspaceSharing(enabled: true, active: true, available: true, canChange: true);
  final now = DateTime.utc(2027, 1, 1);
  ClaudeConnection c({bool active = true, DateTime? exp}) => ClaudeConnection(clientId: 'x', active: active, tier: 'T1', revision: 'a.1', expiresAt: exp);
  SharingState st(List<ClaudeConnection> l) => SharingState(organizationEnabled: true, connections: l);
  test('every customer-facing state has its own words and one next step', () {
    expect(describeClaudeStatus(null, st([]), now).phase, ClaudePhase.notConnected);
    expect(
      describeClaudeStatus(const WorkspaceSharing(enabled: false, active: false, available: true, canChange: true), st([c()]), now).phase,
      ClaudePhase.notConnected,
      reason: 'sharing off wins over any old connection',
    );
    expect(describeClaudeStatus(const WorkspaceSharing(enabled: true, active: false, available: false, canChange: true), st([]), now).phase, ClaudePhase.paused);
    expect(describeClaudeStatus(on, st([]), now).phase, ClaudePhase.waiting);
    expect(describeClaudeStatus(on, st([c(active: false)]), now).phase, ClaudePhase.needsAllow, reason: 'revoked or not yet allowed');
    expect(describeClaudeStatus(on, st([c(exp: DateTime.utc(2026, 12, 31))]), now).phase, ClaudePhase.expired);
    expect(describeClaudeStatus(on, st([c(exp: DateTime.utc(2027, 1, 2))]), now).phase, ClaudePhase.connected);
    expect(describeClaudeStatus(on, st([c(active: false), c()]), now).phase, ClaudePhase.connected);
    expect(describeClaudeStatus(on, st([c()]), now).nextStep, contains('cannot approve'));
  });
}
