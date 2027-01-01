// The development-backend session: controller states and the screen. The backend is a TEST DOUBLE here (the real one is exercised on a
// phone and in devmcp_http_test.dart); nothing in lib/ contains a canned tool answer.
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';
import 'package:nexus_mobile/features/devmcp/presentation/dev_backend_screen.dart';

class FakeBackend implements DevBackend {
  @override
  String get address => 'localhost:8787';
  BackendFailure? pairFailure, toolFailure;
  bool granted = false, up = true;
  DateTime expires = DateTime(2100);
  final calls = <String>[];

  void _check() {
    if (!up) throw const BackendFailure(FailureKind.unreachable, 'Cannot reach the development backend.');
  }

  @override
  Future<DevCredentials> pair(String code) async {
    _check();
    calls.add('pair');
    if (pairFailure != null) throw pairFailure!;
    return DevCredentials(mcpToken: 'secret-mcp-token', sessionToken: 'secret-session-token', expiresAt: expires);
  }

  @override
  Future<List<McpToolInfo>> listTools(DevCredentials c) async {
    _check();
    return const [
      McpToolInfo(name: 'destination_list', description: 'List destinations'),
      McpToolInfo(name: 'nexus_status', description: 'Status'),
      McpToolInfo(name: 'create_dashboard', description: 'must never run'),
    ];
  }

  @override
  Future<ConsentView> consent(DevCredentials c) async {
    _check();
    return ConsentView(active: granted);
  }

  @override
  Future<void> grantConsent(DevCredentials c) async {
    _check();
    calls.add('grant');
    granted = true;
  }

  @override
  Future<String> callTool(DevCredentials c, String name) async {
    _check();
    calls.add('call:$name');
    if (toolFailure != null) throw toolFailure!;
    if (!granted) throw const BackendFailure(FailureKind.consentRequired, 'Consent is required before this tool can run. Grant consent first.');
    return '{\n  "tool": "$name"\n}';
  }

  @override
  Future<void> revoke(DevCredentials c) async {
    _check();
    calls.add('revoke');
  }
}

void main() {
  late FakeBackend backend;
  late DevSessionController c;
  setUp(() {
    backend = FakeBackend();
    c = DevSessionController(backend);
  });
  tearDown(() => c.dispose());

  test('starts disconnected; a valid code connects and lists the tools the backend reports', () async {
    expect(c.status, ConnectionStatus.disconnected);
    await c.pair('ABCD2345');
    expect(c.status, ConnectionStatus.connected);
    expect(c.tools.map((t) => t.name), ['destination_list', 'nexus_status', 'create_dashboard']);
    expect(c.consent, ConsentStatus.required, reason: 'connecting never grants consent');
    expect(backend.calls, ['pair']);
  });

  test('invalid, expired and locked codes are rejected without a session', () async {
    for (final (kind, text) in [(FailureKind.wrongCode, 'not correct'), (FailureKind.codeExpired, 'expired'), (FailureKind.locked, 'Too many')]) {
      backend.pairFailure = BackendFailure(kind, 'That is $text.');
      await c.pair('AAAAAAAA');
      expect(c.status, ConnectionStatus.invalidCode);
      expect(c.connected, isFalse);
      expect(c.tools, isEmpty);
    }
  });

  test('an unreachable backend is reported as such, at pairing and during a run', () async {
    backend.up = false;
    await c.pair('ABCD2345');
    expect(c.status, ConnectionStatus.unreachable);
    backend.up = true;
    await c.pair('ABCD2345');
    expect(c.connected, isTrue);
    backend.up = false;
    await c.run('nexus_status');
    expect(c.status, ConnectionStatus.unreachable);
    expect(c.runs['nexus_status']!.status, RunStatus.failure);
    backend.up = true;
    await c.refresh();
    expect(c.status, ConnectionStatus.connected, reason: 'the session survives a lost connection');
  });

  test('a tool is refused until consent is granted, then both approved tools run and show the backend answer', () async {
    await c.pair('ABCD2345');
    await c.run('nexus_status');
    expect(c.runs['nexus_status']!.status, RunStatus.failure);
    expect(c.runs['nexus_status']!.error, contains('Consent is required'));
    expect(c.consent, ConsentStatus.required);
    await c.grantConsent();
    expect(c.consent, ConsentStatus.granted);
    await c.run('nexus_status');
    await c.run('destination_list');
    expect(c.runs['nexus_status']!.status, RunStatus.success);
    expect(c.runs['nexus_status']!.result, contains('nexus_status'));
    expect(c.runs['destination_list']!.result, contains('destination_list'));
  });

  test('no other tool can be run, even by calling the controller directly', () async {
    await c.pair('ABCD2345');
    await c.grantConsent();
    await c.run('create_dashboard');
    await c.run('list_dashboards');
    expect(backend.calls.where((x) => x.startsWith('call:')), isEmpty);
  });

  test('an expired session is detected before any call and forgets the tokens', () async {
    var now = DateTime(2030);
    c = DevSessionController(backend, now: () => now);
    backend.expires = DateTime(2030, 1, 1, 0, 15);
    await c.pair('ABCD2345');
    await c.grantConsent();
    now = DateTime(2030, 1, 1, 0, 16);
    backend.calls.clear();
    await c.run('nexus_status');
    expect(c.status, ConnectionStatus.expired);
    expect(c.connected, isFalse);
    expect(backend.calls, isEmpty, reason: 'no request is sent with expired tokens');
  });

  test('a 401 from the backend (tokens revoked elsewhere) ends the session as expired', () async {
    await c.pair('ABCD2345');
    await c.grantConsent();
    backend.toolFailure = const BackendFailure(FailureKind.unauthorized, 'The development session is no longer valid.');
    await c.run('nexus_status');
    expect(c.status, ConnectionStatus.expired);
    expect(c.connected, isFalse);
  });

  test('revoking the session ends it, clears results, and prevents further runs', () async {
    await c.pair('ABCD2345');
    await c.grantConsent();
    await c.run('nexus_status');
    await c.revokeSession();
    expect(c.status, ConnectionStatus.revoked);
    expect(c.runs['nexus_status']!.status, RunStatus.idle);
    backend.calls.clear();
    await c.run('nexus_status');
    await c.grantConsent();
    expect(backend.calls, isEmpty);
  });

  test('revoking while the backend is down still forgets the tokens here, and says what to do', () async {
    await c.pair('ABCD2345');
    backend.up = false;
    await c.revokeSession();
    expect(c.status, ConnectionStatus.revoked);
    expect(c.message, contains('revoke'));
    expect(c.connected, isFalse);
  });

  test('credentials never print', () {
    expect('${DevCredentials(mcpToken: 'a-secret', sessionToken: 'b-secret', expiresAt: DateTime(2100))}', isNot(contains('secret')));
    expect('${const BackendFailure(FailureKind.wrongCode, 'x')}', isNot(contains('secret')));
  });

  Future<void> open(WidgetTester t) async {
    t.view.physicalSize = const Size(900, 2600);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    await t.pumpWidget(MaterialApp(home: DevBackendScreen(controller: c)));
  }

  testWidgets('screen: pairing field, connect, status, consent only on tap, run shows the actual answer, revoke', (t) async {
    await open(t);
    expect(find.text('Disconnected'), findsOneWidget);
    await t.enterText(find.byKey(const Key('code')), 'abcd2345');
    await t.tap(find.byKey(const Key('connect')));
    await t.pumpAndSettle();
    expect(find.text('Connected'), findsOneWidget);
    expect(find.text('DEV SESSION'), findsOneWidget);
    expect(find.text('Consent required'), findsOneWidget);
    expect(backend.calls, ['pair'], reason: 'nothing was granted automatically');
    expect(find.byKey(const Key('run-create_dashboard'), skipOffstage: false), findsNothing);
    expect(find.textContaining('Not run from this screen', skipOffstage: false), findsOneWidget);
    await t.tap(find.byKey(const Key('run-nexus_status')));
    await t.pumpAndSettle();
    expect(find.text('Failed'), findsOneWidget);
    expect(find.textContaining('Grant consent first'), findsWidgets);
    await t.ensureVisible(find.byKey(const Key('grant')));
    await t.tap(find.byKey(const Key('grant')));
    await t.pumpAndSettle();
    expect(backend.calls, isNot(contains('grant')), reason: 'a confirmation comes first');
    await t.tap(find.text('Cancel'));
    await t.pumpAndSettle();
    expect(backend.granted, isFalse);
    await t.tap(find.byKey(const Key('grant')));
    await t.pumpAndSettle();
    for (final tool in ['destination_list', 'nexus_status', 'schema_get', 'propose_dashboard']) {
      expect(find.textContaining(tool, findRichText: true), findsWidgets, reason: 'the confirmation names $tool');
    }
    expect(find.textContaining('cannot approve or save'), findsWidgets);
    await t.tap(find.widgetWithText(FilledButton, 'Grant consent').last);
    await t.pumpAndSettle();
    expect(find.text('Consent granted'), findsOneWidget);
    expect(find.textContaining('propose_dashboard: submit a dashboard proposal'), findsOneWidget);
    expect(find.textContaining('two read-only'), findsNothing);
    await t.ensureVisible(find.byKey(const Key('run-destination_list')));
    await t.tap(find.byKey(const Key('run-destination_list')));
    await t.pumpAndSettle();
    expect(find.text('Succeeded'), findsOneWidget);
    expect(find.byKey(const Key('result-destination_list')), findsOneWidget);
    await t.ensureVisible(find.byKey(const Key('revoke')));
    await t.tap(find.byKey(const Key('revoke')));
    await t.pumpAndSettle();
    await t.tap(find.widgetWithText(FilledButton, 'Revoke'));
    await t.pumpAndSettle();
    expect(find.text('Session revoked'), findsOneWidget);
    expect(find.byKey(const Key('code')), findsOneWidget, reason: 'pairing is offered again');
  });

  testWidgets('screen: a wrong code shows Invalid code and the reason, and clears the field', (t) async {
    backend.pairFailure = const BackendFailure(FailureKind.wrongCode, 'That pairing code is not correct.');
    await open(t);
    await t.enterText(find.byKey(const Key('code')), 'ZZZZ2222');
    await t.tap(find.byKey(const Key('connect')));
    await t.pumpAndSettle();
    expect(find.text('Invalid code'), findsOneWidget);
    expect(find.text('That pairing code is not correct.'), findsOneWidget);
    expect(find.text('ZZZZ2222'), findsNothing);
  });
}
