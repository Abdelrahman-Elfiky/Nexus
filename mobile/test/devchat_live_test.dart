// LIVE: the real HttpDevBackend and chat controller against a REAL isolated development server (scripted TEST provider, real tools).
// Skipped unless NEXUS_DEV_LIVE_PORT and NEXUS_DEV_LIVE_CODE are set, so the normal suite never needs a server.
// Run:  $env:NEXUS_DEV_LIVE_PORT='8789'; $env:NEXUS_DEV_LIVE_CODE='<code from the server console>'; flutter test test/devchat_live_test.dart
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_chat_controller.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/data/http_dev_backend.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

Future<void> until(bool Function() ok, {int ms = 10000}) async {
  for (var t = 0; t < ms && !ok(); t += 25) {
    await Future<void>.delayed(const Duration(milliseconds: 25));
  }
  expect(ok(), isTrue, reason: 'timed out');
}

void main() {
  final port = int.tryParse(Platform.environment['NEXUS_DEV_LIVE_PORT'] ?? ''), code = Platform.environment['NEXUS_DEV_LIVE_CODE'];
  test('live: pair, grant chat, real tools through the bridge, approval, stop, revoke', () async {
    final backend = HttpDevBackend(port: port!);
    final session = DevSessionController(backend);
    final chat = DevChatController(session, backend);
    await session.pair(code!);
    expect(session.status, ConnectionStatus.connected);
    await until(() => chat.consentActive != null);
    expect(chat.consentActive, isFalse, reason: 'chat sharing starts off');

    await chat.send('list my destinations');
    expect(chat.messages.where((m) => m.role == 'tool'), isEmpty, reason: 'no consent: no tool ran');

    await chat.grantConsent();
    expect(chat.consentActive, isTrue);

    await chat.send('list my destinations');
    expect(chat.turnActive, isFalse);
    final tool = chat.messages.firstWhere((m) => m.role == 'tool');
    expect(tool.status, 'ok');
    final reply = chat.messages.lastWhere((m) => m.role == 'assistant');
    expect(reply.status, 'complete');
    for (final n in ['Operations health', 'Sales overview', 'Support queue']) {
      expect(reply.text, contains(n));
    }
    expect(reply.provider, contains('NOT CLAUDE'));

    await chat.send('what is the status');
    final status = chat.messages.lastWhere((m) => m.role == 'assistant');
    expect(status.text, contains('connected = no'));

    // An action waits for the person.
    final open = chat.send('open sales overview');
    await until(() => chat.pendingApproval != null);
    expect(chat.turnActive, isTrue);
    await chat.answer(chat.pendingApproval!.approvalId!, approve: true);
    await open;
    expect(chat.messages.lastWhere((m) => m.role == 'assistant').text, contains('nothing was opened'));

    // Stop a long reply.
    final slow = chat.send('slow');
    await until(() => chat.messages.any((m) => m.role == 'assistant' && m.text.contains('Part 2')));
    await chat.stop();
    await slow;
    expect(chat.messages.lastWhere((m) => m.role == 'assistant').status, 'cancelled');

    // A provider failure is shown as such.
    await chat.send('fail');
    expect(chat.messages.lastWhere((m) => m.role == 'assistant').status, 'error');

    // Revoking ends everything: nothing of the chat stays, and the old session cannot talk any more.
    await session.revokeSession();
    expect(chat.messages, isEmpty);
    expect(chat.consentActive, isNull);
    expect(session.status, ConnectionStatus.revoked);
  }, skip: (port == null || code == null) ? 'needs NEXUS_DEV_LIVE_PORT and NEXUS_DEV_LIVE_CODE' : false);
}
