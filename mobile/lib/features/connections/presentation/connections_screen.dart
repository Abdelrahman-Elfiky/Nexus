import 'package:material_ui/material_ui.dart';

import '../../../core/load_state.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../application/connections_controller.dart';
import '../domain/claude_connection.dart';

/// Account → Claude connection. Shows who is asking and exactly what each choice lets them do, and nothing happens until the person taps.
class ConnectionsScreen extends StatefulWidget {
  const ConnectionsScreen({super.key, required this.controller});
  final ConnectionsController controller;

  @override
  State<ConnectionsScreen> createState() => _ConnectionsScreenState();
}

class _ConnectionsScreenState extends State<ConnectionsScreen> {
  @override
  void initState() {
    super.initState();
    widget.controller.load();
  }

  Future<void> _confirm(ClaudeConnection c, String tier, (String, String) choice) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Allow ${choice.$1.toLowerCase()}?'),
        content: Text('${c.label} will be able to act for you only within this:\n\n${choice.$2}\n\nYou can turn this off at any time. It also ends when Nexus restarts.'),
        actions: [
          TextButton(key: const Key('consent-cancel'), onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(key: const Key('consent-confirm'), onPressed: () => Navigator.pop(ctx, true), child: const Text('Allow')),
        ],
      ),
    );
    if (ok == true) await widget.controller.allow(c, tier);
  }

  Future<void> _confirmSharing(bool enable) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(enable ? 'Let Claude connect to your workspace?' : 'Turn off sharing with Claude?'),
        content: Text(enable ? sharingExplanation : 'Claude will stop working with your workspace immediately, including any connection that is already open. You can turn it on again later.'),
        actions: [
          TextButton(key: const Key('sharing-cancel'), onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(key: const Key('sharing-confirm'), onPressed: () => Navigator.pop(ctx, true), child: Text(enable ? 'Turn on' : 'Turn off')),
        ],
      ),
    );
    if (ok == true) await widget.controller.setWorkspaceSharing(enabled: enable);
  }

  Widget _workspaceCard(ConnectionsController ctl) {
    final w = ctl.workspace;
    if (w == null) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(bottom: Space.l),
      child: AppCard(
        key: const Key('workspace-sharing'),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                IconTile(w.enabled ? Icons.link_rounded : Icons.link_off_rounded, tone: w.active ? Tone.good : Tone.accent, size: 36),
                const SizedBox(width: Space.m),
                Expanded(child: Text('Sharing with Claude', style: Theme.of(context).textTheme.titleMedium)),
                StatusPill(w.enabled ? 'On' : 'Off', key: const Key('workspace-sharing-state'), tone: w.enabled ? Tone.good : Tone.neutral),
              ],
            ),
            const SizedBox(height: Space.s),
            Text(
              w.enabled
                  ? 'Claude can reach your workspace once you sign in to it from Claude. Dashboards it proposes always wait for your approval here. It stays on until you turn it off.'
                  : 'Off. Claude cannot reach your workspace until you turn this on.',
              style: Theme.of(context).textTheme.bodySmall,
            ),
            if (w.enabled && !w.available)
              const Padding(
                padding: EdgeInsets.only(top: Space.s),
                child: NoticeBar(
                  key: Key('workspace-sharing-unavailable'),
                  icon: Icons.pause_circle_outline,
                  tone: Tone.warn,
                  text: 'Claude connections are paused for everyone by Nexus right now. Your choice is kept.',
                ),
              ),
            const SizedBox(height: Space.m),
            if (!w.canChange)
              Text('Only the owner of this workspace can change this.', key: const Key('workspace-sharing-owner-only'), style: Theme.of(context).textTheme.bodySmall)
            else if (w.enabled)
              OutlinedButton(key: const Key('workspace-sharing-off'), onPressed: ctl.busy ? null : () => _confirmSharing(false), child: const Text('Turn off sharing'))
            else
              FilledButton(key: const Key('workspace-sharing-on'), onPressed: ctl.busy ? null : () => _confirmSharing(true), child: const Text('Turn on sharing with Claude')),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.controller,
    builder: (context, _) {
      final ctl = widget.controller;
      final s = ctl.state;
      return Scaffold(
        appBar: AppBar(
          title: const Text('Claude connection'),
          actions: [IconButton(tooltip: 'Refresh', onPressed: ctl.busy ? null : ctl.load, icon: const Icon(Icons.refresh_rounded))],
        ),
        body: PageBody(
          children: [
            const NoticeBar(
              icon: Icons.verified_user_outlined,
              tone: Tone.accent,
              text: 'An outside assistant such as Claude can only reach Nexus after you allow it here. Claude proposes dashboards; only you can approve and save them.',
            ),
            const SizedBox(height: Space.l),
            _workspaceCard(ctl),
            if (ctl.status == LoadStatus.ready)
              Builder(
                builder: (_) {
                  final st = describeClaudeStatus(ctl.workspace, ctl.state, DateTime.now());
                  return NoticeBar(
                    key: Key('claude-status-${st.phase.name}'),
                    icon: st.phase == ClaudePhase.connected ? Icons.check_circle_outline_rounded : Icons.info_outline_rounded,
                    tone: switch (st.phase) {
                      ClaudePhase.connected => Tone.good,
                      ClaudePhase.expired || ClaudePhase.paused => Tone.warn,
                      _ => Tone.accent,
                    },
                    text: '${st.title}. ${st.nextStep}',
                  );
                },
              ),
            if (ctl.message != null)
              Padding(
                padding: const EdgeInsets.only(bottom: Space.s),
                child: NoticeBar(key: const Key('consent-message'), icon: Icons.error_outline, tone: Tone.bad, text: ctl.message!),
              ),
            if (ctl.status == LoadStatus.loading && s.connections.isEmpty)
              const Padding(
                padding: EdgeInsets.all(Space.xl),
                child: Center(child: InlineSpinner(size: 28)),
              ),
            if (ctl.status == LoadStatus.ready && !s.organizationEnabled)
              const NoticeBar(
                key: Key('consent-org-off'),
                icon: Icons.block_rounded,
                tone: Tone.warn,
                text: 'Sharing with Claude is off for your workspace. Turn it on above before you can allow anything.',
              ),
            if (ctl.status == LoadStatus.ready && s.connections.isEmpty)
              const NoticeBar(
                key: Key('consent-none'),
                icon: Icons.hourglass_empty_rounded,
                text: 'No assistant has asked to connect yet. In Claude, connect Nexus and ask it to use it; it will appear here.',
              ),
            for (final c in s.connections)
              Padding(
                padding: const EdgeInsets.only(bottom: Space.m),
                child: AppCard(
                  key: Key('connection-${c.clientId}'),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          IconTile(Icons.smart_toy_outlined, tone: c.active ? Tone.good : Tone.accent, size: 36),
                          const SizedBox(width: Space.m),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(c.label, style: Theme.of(context).textTheme.titleMedium),
                                Text(c.clientId, style: Theme.of(context).textTheme.bodySmall, maxLines: 1, overflow: TextOverflow.ellipsis),
                              ],
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: Space.m),
                      const Padding(
                        padding: EdgeInsets.symmetric(vertical: Space.m),
                        child: Divider(),
                      ),
                      _Choice(
                        keyName: 'conversation',
                        title: conversationChoice.$1,
                        body: conversationChoice.$2,
                        on: c.conversation,
                        enabled: s.organizationEnabled && !ctl.busy && !c.conversation,
                        action: 'Allow',
                        onTap: () => _confirm(c, 'T0', conversationChoice),
                      ),
                      const Padding(
                        padding: EdgeInsets.symmetric(vertical: Space.m),
                        child: Divider(),
                      ),
                      _Choice(
                        keyName: 'navigation',
                        title: navigationChoice.$1,
                        body: navigationChoice.$2,
                        on: c.navigation,
                        enabled: s.organizationEnabled && !ctl.busy && c.conversation && !c.navigation,
                        action: 'Allow',
                        onTap: () => _confirm(c, 'T1', navigationChoice),
                      ),
                      const Padding(
                        padding: EdgeInsets.symmetric(vertical: Space.m),
                        child: Divider(),
                      ),
                      _Choice(
                        keyName: 'sources',
                        title: sourcesChoice.$1,
                        body: sourcesChoice.$2,
                        on: c.sources,
                        enabled: s.organizationEnabled && !ctl.busy && c.navigation && !c.sources,
                        action: 'Allow',
                        onTap: () => _confirm(c, 'T2', sourcesChoice),
                      ),
                      const Padding(
                        padding: EdgeInsets.symmetric(vertical: Space.m),
                        child: Divider(),
                      ),
                      _Choice(
                        keyName: 'files',
                        title: filesChoice.$1,
                        body: filesChoice.$2,
                        on: c.files,
                        enabled: s.organizationEnabled && !ctl.busy && c.sources && !c.files,
                        action: 'Allow',
                        onTap: () => _confirm(c, 'T3', filesChoice),
                      ),
                      if (c.active) ...[
                        const SizedBox(height: Space.s),
                        OutlinedButton(key: const Key('consent-off'), onPressed: ctl.busy ? null : () => ctl.turnOff(c), child: const Text('Turn off sharing')),
                      ],
                    ],
                  ),
                ),
              ),
          ],
        ),
      );
    },
  );
}

class _Choice extends StatelessWidget {
  const _Choice({required this.keyName, required this.title, required this.body, required this.on, required this.enabled, required this.action, required this.onTap});
  final String keyName, title, body, action;
  final bool on, enabled;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Row(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Expanded(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(title, style: Theme.of(context).textTheme.titleSmall),
            const SizedBox(height: Space.xs),
            Text(body, style: Theme.of(context).textTheme.bodySmall),
            const SizedBox(height: Space.m),
            const NoticeBar(
              key: Key('claude-how-to'),
              icon: Icons.help_outline_rounded,
              text: 'To connect: in Claude, open Settings, then Connectors, add Nexus with the address your administrator gave you, and sign in with your own Nexus account. Come back here, turn sharing on and allow the connection. To disconnect, revoke it below or turn sharing off. After a revoke, allow it here again to reconnect. Each person connects their own Claude; you only ever see your own connections.',
            ),
          ],
        ),
      ),
      const SizedBox(width: Space.m),
      on ? StatusPill('On', key: Key('$keyName-on'), tone: Tone.good, icon: Icons.check_rounded) : FilledButton(key: Key('$keyName-allow'), onPressed: enabled ? onTap : null, child: Text(action)),
    ],
  );
}
