// The Assistant tab: a signed-in person is told how Claude is used (Claude Desktop), never offered the scripted test chat as if it were Claude.
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/app/app.dart';
import 'package:nexus_mobile/features/activity/domain/activity.dart';
import 'package:nexus_mobile/design/components.dart' show NoticeBar;
import 'package:nexus_mobile/features/connections/application/connections_controller.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_chat_controller.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

import 'connections_test.dart' show FakeConnections;
import 'devchat_test.dart' show FakeChat;
import 'devmcp_test.dart' show FakeBackend;
import 'support.dart';

Future<void> _open(WidgetTester tester, {required bool signedIn, bool withConnections = false, bool withSession = true}) async {
  tester.view.physicalSize = const Size(390, 1800);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  DevSessionController? session;
  DevChatController? chat;
  ConnectionsController? connections;
  if (withSession) {
    session = DevSessionController(FakeBackend());
    if (signedIn) {
      session.adoptOAuth(DevCredentials(mcpToken: '', sessionToken: 'T', expiresAt: DateTime.now().add(const Duration(hours: 1)), viaOAuth: true));
    } else {
      await session.pair('ABCD2345');
    }
    chat = DevChatController(session, FakeChat());
    if (withConnections) connections = ConnectionsController(session, FakeConnections());
  }
  await tester.pumpWidget(NexusApp(dashboards: FakeRepository(), activity: DemoActivityRepository(), devSession: session, devChat: chat, connections: connections));
  await tester.pumpAndSettle();
  await tester.tap(find.descendant(of: find.byType(NavigationBar), matching: find.text('Assistant')));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('signed in: the Assistant tab explains Claude Desktop step by step, and says Claude proposes while the person approves in Nexus', (tester) async {
    await _open(tester, signedIn: true);
    expect(find.byKey(const ValueKey('assistant-guide')), findsOneWidget);
    expect(find.text('Ask Claude in Claude Desktop'), findsOneWidget);
    expect(find.textContaining('There is no chat in this app'), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const ValueKey('assistant-guide-step-1'))).data, contains('Open Claude Desktop'));
    expect(tester.widget<Text>(find.byKey(const ValueKey('assistant-guide-step-2'))).data, allOf(contains('Connect Nexus'), contains('Account > Claude connection')));
    expect(tester.widget<Text>(find.byKey(const ValueKey('assistant-guide-step-3'))).data, allOf(contains('attach your CSV files'), contains('Claude Desktop')));
    expect(tester.widget<Text>(find.byKey(const ValueKey('assistant-guide-step-4'))).data, contains('dashboard proposal'));
    expect(tester.widget<Text>(find.byKey(const ValueKey('assistant-guide-step-5'))).data, allOf(contains('Review it'), contains('approve it here')));
    expect(find.byKey(const ValueKey('assistant-guide-step-6')), findsNothing);
    final approval = tester.widget<NoticeBar>(find.byKey(const ValueKey('assistant-guide-approval'))).text;
    expect(approval, allOf(contains('Claude proposes dashboards'), contains('You approve them here in Nexus'), contains('cannot approve')));
  });

  testWidgets('signed in: the scripted test chat is never presented as the real Claude, and nothing here can send or grant anything', (tester) async {
    await _open(tester, signedIn: true);
    expect(find.textContaining('TEST PROVIDER'), findsNothing);
    expect(find.textContaining('NOT CLAUDE'), findsNothing);
    expect(find.byKey(const ValueKey('chat-grant')), findsNothing, reason: 'no consent button on the guide');
    expect(find.byType(TextField), findsNothing, reason: 'no message box: there is no chat here');
    expect(find.byIcon(Icons.arrow_upward_rounded), findsNothing);
    expect(find.text('Connected'), findsNothing, reason: 'no connection status the app cannot know');
    expect(find.text('Chat sharing status unknown'), findsNothing);
  });

  testWidgets('signed in: Open Claude connection goes to the real connection screen (only when it exists)', (tester) async {
    await _open(tester, signedIn: true, withConnections: true);
    await tester.tap(find.byKey(const ValueKey('assistant-open-connection')));
    await tester.pumpAndSettle();
    expect(find.text('Claude connection'), findsWidgets);
    expect(find.byKey(const ValueKey('assistant-guide')), findsNothing, reason: 'the guide is behind the pushed screen');
  });

  testWidgets('signed in without a connection controller: no button that leads nowhere', (tester) async {
    await _open(tester, signedIn: true);
    expect(find.byKey(const ValueKey('assistant-open-connection')), findsNothing);
  });

  testWidgets('a development pairing (not a signed-in account) keeps the chat, which still says TEST PROVIDER, NOT CLAUDE', (tester) async {
    await _open(tester, signedIn: false);
    expect(find.byKey(const ValueKey('assistant-guide')), findsNothing);
    expect(find.textContaining('TEST PROVIDER — NOT CLAUDE'), findsOneWidget);
  });

  testWidgets('signed out: the separate placeholder says the assistant is not connected and points to Claude Desktop, with no guide and no chat', (tester) async {
    await _open(tester, signedIn: false, withSession: false);
    expect(find.byKey(const ValueKey('assistant-guide')), findsNothing);
    expect(find.text('Not connected'), findsOneWidget);
    expect(find.textContaining('There is no chat in this app'), findsOneWidget);
    expect(find.textContaining('TEST PROVIDER'), findsNothing);
  });
}
