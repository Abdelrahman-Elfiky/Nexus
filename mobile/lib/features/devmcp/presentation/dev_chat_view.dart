/// DEVELOPMENT ONLY: the chat inside the Assistant tab, talking to the scripted TEST provider on the isolated development backend.
library;

import 'package:material_ui/material_ui.dart';

import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../application/dev_chat_controller.dart';
import '../application/dev_session_controller.dart';
import '../domain/dev_chat.dart';

class DevChatView extends StatefulWidget {
  const DevChatView({super.key, required this.session, required this.chat, this.contextBar});
  final DevSessionController session;
  final DevChatController chat;

  /// Shows and changes the dashboard the conversation is about (supplied by the Assistant screen).
  final Widget? contextBar;

  @override
  State<DevChatView> createState() => _DevChatViewState();
}

class _DevChatViewState extends State<DevChatView> {
  final _input = TextEditingController();
  final _scroll = ScrollController();
  int _lastCount = 0;

  DevChatController get chat => widget.chat;

  @override
  void initState() {
    super.initState();
    chat.addListener(_follow);
    if (widget.session.connected && chat.consentActive == null) chat.refreshConsent();
  }

  @override
  void dispose() {
    chat.removeListener(_follow);
    _input.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _follow() {
    if (chat.messages.length == _lastCount && !chat.turnActive) return;
    _lastCount = chat.messages.length;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) _scroll.jumpTo(_scroll.position.maxScrollExtent);
    });
  }

  Future<void> _confirmGrant() async {
    final yes = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Share the conversation with the test assistant?'),
        content: const Text(
          'This lets the development backend pass your chat messages and the names of your destinations to the scripted TEST provider. It is not Claude, runs on your PC, and nothing leaves your computer. You can revoke the whole session at any time.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(key: const ValueKey('chat-grant-confirm'), onPressed: () => Navigator.pop(context, true), child: const Text('Grant')),
        ],
      ),
    );
    if (yes == true) await chat.grantConsent();
  }

  void _send([String? preset]) {
    final text = preset ?? _input.text;
    if (text.trim().isEmpty) return;
    _input.clear();
    chat.send(text);
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([chat, widget.session]),
    builder: (context, _) {
      final connected = widget.session.connected;
      return Column(
        children: [
          _banner(context),
          ?widget.contextBar,
          Expanded(child: !connected ? _notConnected(context) : (chat.consentActive == true ? _conversation(context) : _consent(context))),
          if (connected && chat.consentActive == true) _composer(context),
        ],
      );
    },
  );

  Widget _banner(BuildContext context) {
    final p = Palette.of(context);
    return Container(
      key: const ValueKey('chat-banner'),
      width: double.infinity,
      color: p.accentSoft,
      padding: const EdgeInsets.symmetric(horizontal: Space.l, vertical: Space.s),
      child: Row(
        children: [
          Icon(Icons.science_outlined, size: 16, color: p.accent),
          const SizedBox(width: Space.s),
          Expanded(
            child: Text('$testProviderBanner · scripted, no AI model, nothing leaves your PC', style: Theme.of(context).textTheme.labelMedium?.copyWith(color: p.accent)),
          ),
        ],
      ),
    );
  }

  Widget _notConnected(BuildContext context) => ListView(
    padding: const EdgeInsets.all(Space.l),
    children: const [
      AppCard(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            IconTile(Icons.link_off_rounded, tone: Tone.warn, size: 36),
            SizedBox(width: Space.m),
            Expanded(child: Text(key: ValueKey('chat-not-connected'), 'Not connected. Open Account → Development backend, enter the pairing code shown on your PC, then come back here.')),
          ],
        ),
      ),
    ],
  );

  Widget _consent(BuildContext context) {
    // The status is unknown until the backend answers. A spinner shows only while a question is really in flight: a failure, or a sign-in session
    // (which has no chat-consent query), ends the wait with words and, where it helps, a retry.
    final unknown = chat.consentActive == null;
    final signedInSession = widget.session.viaOAuth;
    final checking = unknown && chat.error == null && !signedInSession;
    return ListView(
      padding: const EdgeInsets.all(Space.l),
      children: [
        if (chat.noAssistant)
          const AppCard(child: Text(key: ValueKey('chat-no-assistant'), 'The development backend has no assistant configured, so there is nothing to talk to.'))
        else
          AppCard(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    const IconTile(Icons.shield_outlined, tone: Tone.warn, size: 36),
                    const SizedBox(width: Space.m),
                    Expanded(child: Text(unknown ? (checking ? 'Checking chat sharing…' : 'Chat sharing status unknown') : 'Chat sharing is off', style: Theme.of(context).textTheme.titleMedium)),
                  ],
                ),
                const SizedBox(height: Space.m),
                Text(
                  'Until you grant it, messages are not processed and no tool runs. Granting lets the backend give your messages and your destination names to the scripted TEST provider (not Claude).',
                  style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: Palette.of(context).muted),
                ),
                const SizedBox(height: Space.m),
                Wrap(
                  spacing: Space.m,
                  runSpacing: Space.s,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    FilledButton(key: const ValueKey('chat-grant'), onPressed: chat.busy || chat.consentActive == null ? null : _confirmGrant, child: const Text('Grant chat consent')),
                    if (checking) const InlineSpinner(),
                    if (unknown && chat.error != null && !signedInSession)
                      TextButton(key: const ValueKey('chat-retry'), onPressed: chat.busy ? null : chat.refreshConsent, child: const Text('Try again')),
                  ],
                ),
                if (unknown && signedInSession) ...[
                  const SizedBox(height: Space.m),
                  const NoticeBar(
                    key: ValueKey('chat-signed-in-note'),
                    icon: Icons.info_outline_rounded,
                    text: 'Chat sharing cannot be checked from a signed-in session. To choose what Claude may do, open Account → Claude connection.',
                  ),
                ],
              ],
            ),
          ),
        if (chat.error != null)
          Padding(
            padding: const EdgeInsets.only(top: Space.m),
            child: NoticeBar(key: const ValueKey('chat-error'), icon: Icons.error_outline, tone: Tone.bad, text: chat.error!),
          ),
      ],
    );
  }

  Widget _conversation(BuildContext context) {
    final muted = Palette.of(context).muted;
    return ListView(
      controller: _scroll,
      padding: const EdgeInsets.all(Space.l),
      children: [
        if (chat.messages.isEmpty)
          AppCard(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Try one of these', style: Theme.of(context).textTheme.titleSmall),
                const SizedBox(height: Space.s),
                Wrap(
                  spacing: Space.s,
                  runSpacing: Space.s,
                  children: [
                    for (final p in const ['list my destinations', 'status', 'open Sales overview', 'help'])
                      ActionChip(key: ValueKey('prompt-$p'), label: Text(p), onPressed: chat.turnActive || chat.busy ? null : () => _send(p)),
                  ],
                ),
                const SizedBox(height: Space.s),
                Text('The test provider only understands a few words. Tool results are real; the words around them are scripted.', style: TextStyle(color: muted)),
              ],
            ),
          ),
        for (final m in chat.messages) _bubble(context, m),
        if (chat.error != null)
          Padding(
            padding: const EdgeInsets.only(top: Space.s),
            child: Row(
              children: [
                Expanded(
                  child: NoticeBar(key: const ValueKey('chat-error'), icon: Icons.error_outline, tone: Tone.bad, text: chat.error!),
                ),
                if (chat.connectionLost) TextButton(key: const ValueKey('chat-reconnect'), onPressed: chat.reconnect, child: const Text('Reconnect')),
              ],
            ),
          ),
        if (chat.messages.isNotEmpty && !chat.turnActive)
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(key: const ValueKey('chat-new'), onPressed: chat.newChat, icon: const Icon(Icons.add_comment_outlined), label: const Text('New chat')),
          ),
      ],
    );
  }

  Widget _bubble(BuildContext context, ChatMessage m) {
    final p = Palette.of(context);
    final muted = p.muted;
    switch (m.role) {
      case 'user':
        return Align(
          alignment: Alignment.centerRight,
          child: Container(
            margin: const EdgeInsets.only(top: Space.s, left: Space.xxl),
            padding: const EdgeInsets.all(Space.m),
            decoration: BoxDecoration(color: p.accent, borderRadius: BorderRadius.circular(Corner.l)),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Text(m.text, style: TextStyle(color: p.onAccent)),
                if (m.status == 'not_processed') Text('Not processed: nothing was sent and no tool ran', style: TextStyle(color: p.onAccent.withValues(alpha: 0.85), fontSize: 12)),
              ],
            ),
          ),
        );
      case 'tool':
        return Padding(
          padding: const EdgeInsets.only(top: Space.s, right: Space.xl),
          child: AppCard(
            padding: const EdgeInsets.all(Space.m),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              key: ValueKey('tool-${m.id}'),
              children: [
                Row(
                  children: [
                    _toolIcon(m.status, p),
                    const SizedBox(width: Space.s),
                    Expanded(child: Text(m.text, key: ValueKey('tool-text-${m.id}'))),
                  ],
                ),
                Text(
                  _toolState(m.status),
                  key: ValueKey('tool-status-${m.id}'),
                  style: TextStyle(color: muted, fontSize: 12),
                ),
                if (m.awaitingApproval)
                  Padding(
                    padding: const EdgeInsets.only(top: Space.s),
                    child: Row(
                      children: [
                        FilledButton(key: const ValueKey('approve'), onPressed: () => chat.answer(m.approvalId!, approve: true), child: const Text('Approve')),
                        const SizedBox(width: Space.s),
                        OutlinedButton(key: const ValueKey('decline'), onPressed: () => chat.answer(m.approvalId!, approve: false), child: const Text('Decline')),
                      ],
                    ),
                  ),
              ],
            ),
          ),
        );
      case 'system':
        return Padding(
          padding: const EdgeInsets.only(top: Space.s),
          child: Text(
            m.text,
            style: TextStyle(color: muted, fontStyle: FontStyle.italic),
          ),
        );
      default:
        return Padding(
          padding: const EdgeInsets.only(top: Space.s, right: Space.xl),
          child: Container(
            padding: const EdgeInsets.all(Space.m),
            decoration: BoxDecoration(color: p.subtle, borderRadius: BorderRadius.circular(Corner.l)),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  m.provider ?? testProviderBanner,
                  style: TextStyle(color: muted, fontSize: 12, fontWeight: FontWeight.w600),
                ),
                const SizedBox(height: Space.xs),
                SelectableText(m.text.isEmpty && m.status == 'streaming' ? '…' : m.text, key: ValueKey('reply-${m.id}')),
                if (m.status != 'complete')
                  Padding(
                    padding: const EdgeInsets.only(top: Space.xs),
                    child: Text(
                      _replyState(m.status),
                      key: ValueKey('reply-status-${m.id}'),
                      style: TextStyle(color: m.status == 'error' ? p.bad : muted, fontSize: 12),
                    ),
                  ),
              ],
            ),
          ),
        );
    }
  }

  Widget _toolIcon(String status, Palette p) => switch (status) {
    'running' => const SizedBox.square(dimension: 16, child: CircularProgressIndicator(strokeWidth: 2)),
    'ok' => Icon(Icons.check_circle_outline_rounded, size: 18, color: p.good),
    _ => Icon(Icons.error_outline_rounded, size: 18, color: p.bad),
  };

  String _toolState(String s) => switch (s) {
    'running' => 'Running',
    'ok' => 'Succeeded',
    'error' => 'Failed',
    'unconfirmed' => 'Outcome unknown',
    _ => s,
  };

  String _replyState(String s) => switch (s) {
    'streaming' => 'Writing…',
    'cancelled' => 'Stopped',
    'interrupted' => 'Interrupted',
    'error' => 'The assistant failed',
    _ => s,
  };

  Widget _composer(BuildContext context) => ActionBar(
    child: Row(
      children: [
        Expanded(
          child: TextField(
            key: const ValueKey('assistant-input'),
            controller: _input,
            enabled: !chat.turnActive && !chat.busy,
            textInputAction: TextInputAction.send,
            onSubmitted: (_) => _send(),
            decoration: const InputDecoration(hintText: 'Message the test assistant'),
          ),
        ),
        const SizedBox(width: Space.s),
        if (chat.turnActive)
          IconButton.filled(key: const ValueKey('stop'), tooltip: 'Stop', onPressed: chat.stop, icon: const Icon(Icons.stop_rounded))
        else
          IconButton.filled(key: const ValueKey('send'), tooltip: 'Send', onPressed: chat.busy ? null : _send, icon: const Icon(Icons.arrow_upward_rounded)),
      ],
    ),
  );
}
