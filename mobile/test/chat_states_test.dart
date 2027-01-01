// The Assistant chat must never leave the person with an endless spinner: a failed or impossible consent check ends in words, and a retry where one helps.
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/design/components.dart';
import 'package:nexus_mobile/design/theme.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_chat_controller.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/presentation/dev_chat_view.dart';

import 'devchat_test.dart' show FakeChat;
import 'devmcp_test.dart' show FakeBackend;

import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

Future<void> _show(WidgetTester tester, DevSessionController session, DevChatController chat) async {
  await tester.pumpWidget(
    MaterialApp(
      theme: nexusTheme(Brightness.light),
      home: Scaffold(
        body: DevChatView(session: session, chat: chat),
      ),
    ),
  );
  for (var i = 0; i < 4; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

void main() {
  testWidgets('an unreachable backend ends the consent check with a message and a Try again button, not a spinner', (tester) async {
    final session = DevSessionController(FakeBackend());
    await session.pair('ABCD2345');
    final backend = FakeChat()..up = false;
    final chat = DevChatController(session, backend);
    await _show(tester, session, chat);
    expect(find.byType(InlineSpinner), findsNothing);
    expect(find.byKey(const ValueKey('chat-error')), findsOneWidget);
    expect(find.text('Chat sharing status unknown'), findsOneWidget);
    backend.up = true;
    await tester.tap(find.byKey(const ValueKey('chat-retry')));
    for (var i = 0; i < 4; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(find.text('Chat sharing is off'), findsOneWidget, reason: 'the retry reached the backend and learned the real answer');
    expect(find.byKey(const ValueKey('chat-retry')), findsNothing);
  });

  testWidgets('a signed-in session has no chat-consent query: it says so and shows no spinner', (tester) async {
    final session = DevSessionController(FakeBackend());
    session.adoptOAuth(DevCredentials(mcpToken: '', sessionToken: 'T', expiresAt: DateTime.now().add(const Duration(hours: 1)), viaOAuth: true));
    final chat = DevChatController(session, FakeChat());
    await _show(tester, session, chat);
    expect(find.byType(InlineSpinner), findsNothing);
    expect(find.byKey(const ValueKey('chat-signed-in-note')), findsOneWidget);
    expect(tester.widget<FilledButton>(find.byKey(const ValueKey('chat-grant'))).onPressed, isNull, reason: 'consent is never granted blindly');
  });
}
