// The development chat (milestone A1): controller and view. The backend is a TEST DOUBLE here; the real conversation routes, bridge and tools
// are exercised in devchat_live_test.dart (against the isolated dev server) and on the phone. Nothing in lib/ holds a canned reply or tool result.
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_chat_controller.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_chat.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';
import 'package:nexus_mobile/features/devmcp/presentation/dev_chat_view.dart';

import 'devmcp_test.dart' show FakeBackend;

class FakeChat implements DevChatBackend {
  bool? consent = false;
  bool unauthorized = false, up = true, approvalPending = true;
  String? processedCode;
  final calls = <String>[];
  List<ChatMessage> stored = [];
  bool storedTurn = false;
  StreamController<ChatEvent>? stream;
  int opened = 0;

  void _check() {
    if (unauthorized) throw const BackendFailure(FailureKind.unauthorized, 'no');
    if (!up) throw const BackendFailure(FailureKind.unreachable, 'Cannot reach the development backend.');
  }

  @override
  Future<bool?> chatConsent(DevCredentials c) async {
    _check();
    return consent;
  }

  @override
  Future<void> grantChatConsent(DevCredentials c) async {
    _check();
    calls.add('grant');
    consent = true;
  }

  @override
  Future<String> createConversation(DevCredentials c) async {
    _check();
    calls.add('create');
    return 'conv1';
  }

  @override
  Future<ConversationState> read(DevCredentials c, String id) async {
    _check();
    calls.add('read');
    return ConversationState(stored, storedTurn, 'Scripted test provider', true);
  }

  @override
  Future<SendOutcome> send(DevCredentials c, String id, String text) async {
    _check();
    calls.add('send:$text');
    if (processedCode != null) {
      stored = [ChatMessage(id: 'u', role: 'user', text: text, status: 'not_processed')];
      return SendOutcome(processed: false, code: processedCode);
    }
    return const SendOutcome(processed: true);
  }

  @override
  Stream<ChatEvent> events(DevCredentials c, String id) {
    opened++;
    stream = StreamController<ChatEvent>();
    return stream!.stream;
  }

  void emit(ChatEvent e) => stream!.add(e);

  @override
  Future<bool> cancel(DevCredentials c, String id) async {
    calls.add('cancel');
    return true;
  }

  @override
  Future<bool> answerApproval(DevCredentials c, String id, String approvalId, {required bool approve}) async {
    calls.add('${approve ? 'approve' : 'decline'}:$approvalId');
    return approvalPending;
  }
}

Future<void> settle() => Future<void>.delayed(Duration.zero);

({DevSessionController session, DevChatController chat, FakeChat backend, FakeBackend mcp}) make() {
  final mcp = FakeBackend();
  final backend = FakeChat();
  final session = DevSessionController(mcp);
  return (session: session, chat: DevChatController(session, backend), backend: backend, mcp: mcp);
}

Future<void> connected(DevSessionController s) async {
  await s.pair('ABCD2345');
}

const user = ChatMessage(id: 'u', role: 'user', text: 'list my destinations', status: 'saved');

void main() {
  test('a real (OAuth) sign-in never makes the development chat call the browser-style /api/consent', () async {
    final x = make();
    x.session.adoptOAuth(DevCredentials(mcpToken: '', sessionToken: 'oauth-token', expiresAt: DateTime.now().add(const Duration(hours: 1)), viaOAuth: true));
    await settle();
    await settle();
    expect(x.backend.calls.where((c) => c.contains('consent')), isEmpty);
    expect(x.chat.consentActive, isNull);
    // a refresh hands over a new token: still no call, so a refused call can no longer start a refresh loop
    x.session.adoptOAuth(DevCredentials(mcpToken: '', sessionToken: 'oauth-token-2', expiresAt: DateTime.now().add(const Duration(hours: 1)), viaOAuth: true), refreshed: true);
    await settle();
    expect(x.backend.calls, isEmpty);
    await x.chat.refreshConsent(); // the Assistant tab asking directly
    expect(x.backend.calls, isEmpty);
  });

  test('nothing is sent before the person grants chat; granting is explicit and then allows a message', () async {
    final x = make();
    await connected(x.session);
    await x.chat.refreshConsent();
    expect(x.chat.consentActive, isFalse);
    await x.chat.send('hello');
    expect(x.backend.calls, isNot(contains('send:hello')), reason: 'no consent: no request');
    await x.chat.grantConsent();
    expect(x.backend.calls, contains('grant'));
    expect(x.chat.consentActive, isTrue);
    expect(x.chat.ready, isTrue);
  });

  test('a reply streams in order: tool row, then growing text, then complete; the final state is re-read from the backend', () async {
    final x = make();
    await connected(x.session);
    x.backend.consent = true;
    await x.chat.refreshConsent();
    final done = x.chat.send('list my destinations');
    await settle();
    await settle();
    expect(x.chat.turnActive, isTrue);
    x.backend.emit(const SnapshotEvent([], true, 'Scripted test provider'));
    x.backend.emit(const MessageEvent(user));
    x.backend.emit(const MessageEvent(ChatMessage(id: 't', role: 'tool', text: 'destination_list', status: 'running')));
    await settle();
    expect(x.chat.messages.map((m) => m.role), ['user', 'tool']);
    x.backend.emit(const MessageEvent(ChatMessage(id: 't', role: 'tool', text: 'destination_list', status: 'ok')));
    x.backend.emit(const MessageEvent(ChatMessage(id: 'a', role: 'assistant', text: 'You have ', status: 'streaming', provider: 'TEST PROVIDER — NOT CLAUDE')));
    x.backend.emit(const MessageEvent(ChatMessage(id: 'a', role: 'assistant', text: 'You have 3 destinations.', status: 'complete', provider: 'TEST PROVIDER — NOT CLAUDE')));
    x.backend.stored = [user, const ChatMessage(id: 'a', role: 'assistant', text: 'You have 3 destinations.', status: 'complete')];
    x.backend.emit(const TurnEvent(false));
    await done;
    expect(x.chat.turnActive, isFalse);
    expect(x.chat.messages.length, 2, reason: 'upserts by id: a repeated id never duplicates a row');
    expect(x.chat.messages.last.text, 'You have 3 destinations.');
    expect(x.backend.calls, contains('read'));
  });

  test('a message the backend did not process is shown as such, and consent is re-asked', () async {
    final x = make();
    await connected(x.session);
    x.backend.consent = true;
    await x.chat.refreshConsent();
    x.backend.processedCode = 'consent_required';
    await x.chat.send('hello');
    expect(x.chat.consentActive, isFalse);
    expect(x.chat.error, contains('not processed'));
    expect(x.chat.messages.single.status, 'not_processed');
    expect(x.chat.turnActive, isFalse);
  });

  test('approval: only the person answers; a stale card is reported, and Stop asks the backend to cancel', () async {
    final x = make();
    await connected(x.session);
    x.backend.consent = true;
    await x.chat.refreshConsent();
    final done = x.chat.send('open sales overview');
    await settle();
    await settle();
    x.backend.emit(const MessageEvent(ChatMessage(id: 't', role: 'tool', text: 'The assistant asks to open “Sales overview”.', status: 'running', approvalId: 'ap1')));
    await settle();
    expect(x.chat.pendingApproval?.approvalId, 'ap1');
    await x.chat.answer('ap1', approve: false);
    expect(x.backend.calls, contains('decline:ap1'));
    x.backend.approvalPending = false;
    await x.chat.answer('ap1', approve: true);
    expect(x.chat.error, contains('no longer waiting'));
    await x.chat.stop();
    expect(x.backend.calls, contains('cancel'));
    x.backend.emit(const TurnEvent(false));
    await done;
  });

  test('a lost connection stops with a visible error and Reconnect picks the reply up again', () async {
    final x = make();
    await connected(x.session);
    x.backend.consent = true;
    await x.chat.refreshConsent();
    final done = x.chat.send('slow');
    await settle();
    await settle();
    x.backend.stream!.addError(const BackendFailure(FailureKind.unreachable, 'The connection to the development backend was lost.'));
    await done;
    expect(x.chat.connectionLost, isTrue);
    expect(x.chat.error, contains('lost'));
    x.backend.stored = [user];
    x.backend.storedTurn = true;
    final again = x.chat.reconnect();
    await settle();
    await settle();
    await settle();
    expect(x.backend.opened, 2, reason: 'the stream was reopened');
    x.backend.emit(const TurnEvent(false));
    await again;
    expect(x.chat.connectionLost, isFalse);
  });

  test('revoking or losing the session clears the chat; an unauthorized answer ends the session', () async {
    final x = make();
    await connected(x.session);
    x.backend.consent = true;
    await x.chat.refreshConsent();
    x.chat.messages.add(user);
    await x.session.revokeSession();
    expect(x.chat.messages, isEmpty);
    expect(x.chat.consentActive, isNull);
    expect(x.chat.hasConversation, isFalse);
    await connected(x.session);
    x.backend.unauthorized = true;
    await x.chat.refreshConsent();
    expect(x.session.status, ConnectionStatus.expired);
    expect(x.session.liveCredentials, isNull);
  });

  testWidgets('the view always says TEST PROVIDER; it asks for an explicit grant; approval buttons only for a waiting action', (tester) async {
    tester.view.physicalSize = const Size(900, 2200);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final x = make();
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: DevChatView(session: x.session, chat: x.chat),
        ),
      ),
    );
    expect(find.textContaining('TEST PROVIDER — NOT CLAUDE'), findsOneWidget);
    expect(find.byKey(const ValueKey('chat-not-connected')), findsOneWidget);
    expect(find.byKey(const ValueKey('assistant-input')), findsNothing);

    await connected(x.session);
    await tester.pump();
    await tester.pump();
    expect(find.byKey(const ValueKey('chat-grant')), findsOneWidget);
    expect(x.backend.calls, isNot(contains('grant')), reason: 'showing the card grants nothing');
    await tester.tap(find.byKey(const ValueKey('chat-grant')));
    await tester.pumpAndSettle();
    expect(x.backend.calls, isNot(contains('grant')), reason: 'the dialog has not been confirmed yet');
    await tester.tap(find.byKey(const ValueKey('chat-grant-confirm')));
    await tester.pumpAndSettle();
    expect(x.backend.calls, contains('grant'));
    expect(find.byKey(const ValueKey('assistant-input')), findsOneWidget);

    await tester.enterText(find.byKey(const ValueKey('assistant-input')), 'open sales overview');
    await tester.tap(find.byKey(const ValueKey('send')));
    await tester.pump();
    await tester.pump();
    x.backend.emit(const MessageEvent(user));
    x.backend.emit(const MessageEvent(ChatMessage(id: 't', role: 'tool', text: 'The assistant asks to open “Sales overview”.', status: 'running', approvalId: 'ap1')));
    x.backend.emit(const MessageEvent(ChatMessage(id: 't2', role: 'tool', text: 'destination_list', status: 'ok')));
    await tester.pump();
    expect(find.byKey(const ValueKey('approve')), findsOneWidget, reason: 'only the waiting row gets buttons');
    expect(find.byKey(const ValueKey('decline')), findsOneWidget);
    expect(find.byKey(const ValueKey('stop')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('approve')));
    await tester.pump();
    expect(x.backend.calls, contains('approve:ap1'));
    x.backend.emit(const TurnEvent(false));
    await tester.pump();
  });
}
