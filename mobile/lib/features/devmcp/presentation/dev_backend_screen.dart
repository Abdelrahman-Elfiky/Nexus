/// DEVELOPMENT ONLY: pair with the isolated development backend, grant consent, and try the approved MCP tools.
library;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../application/dev_session_controller.dart';
import '../domain/dev_session.dart';

class DevBackendScreen extends StatefulWidget {
  const DevBackendScreen({super.key, required this.controller});
  final DevSessionController controller;

  @override
  State<DevBackendScreen> createState() => _DevBackendScreenState();
}

class _DevBackendScreenState extends State<DevBackendScreen> {
  final _code = TextEditingController();

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  Future<bool> _confirm(String title, String body, String action) async =>
      await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(title),
          content: Text(body),
          actions: [
            TextButton(onPressed: () => Navigator.of(context).pop(false), child: const Text('Cancel')),
            FilledButton(onPressed: () => Navigator.of(context).pop(true), child: Text(action)),
          ],
        ),
      ) ??
      false;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.controller,
    builder: (context, _) {
      final c = widget.controller;
      final canPair = c.status != ConnectionStatus.connecting && !c.connected;
      return Scaffold(
        appBar: AppBar(title: const Text('Development backend')),
        body: PageBody(
          children: [
            _StatusCard(c),
            if (canPair) ...[const SizedBox(height: Space.m), _pairingCard(c)],
            if (c.connected) ...[
              const SizedBox(height: Space.m),
              _consentCard(c),
              const SectionHeader('MCP tools'),
              for (final t in c.tools) _ToolCard(t, c.runs[t.name], c.consent, () => c.run(t.name)),
              if (c.tools.isEmpty) const Text('The backend lists no tools.'),
              const SizedBox(height: Space.xl),
              OutlinedButton.icon(
                key: const Key('revoke'),
                onPressed: c.busy
                    ? null
                    : () async {
                        if (await _confirm('Revoke session?', 'This ends every token the development server issued. You will have to pair again with a new code.', 'Revoke')) {
                          await c.revokeSession();
                        }
                      },
                icon: const Icon(Icons.link_off_rounded),
                label: const Text('Revoke session'),
              ),
            ],
          ],
        ),
      );
    },
  );

  Widget _pairingCard(DevSessionController c) => AppCard(
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            const IconTile(Icons.pin_outlined),
            const SizedBox(width: Space.m),
            Expanded(child: Text('Pair with the backend', style: Theme.of(context).textTheme.titleMedium)),
          ],
        ),
        const SizedBox(height: Space.m),
        Text('Type the one-time pairing code shown in the PC console running the development server.', style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: Palette.of(context).muted)),
        const SizedBox(height: Space.m),
        TextField(
          key: const Key('code'),
          controller: _code,
          autocorrect: false,
          enableSuggestions: false,
          textCapitalization: TextCapitalization.characters,
          maxLength: 8,
          inputFormatters: [FilteringTextInputFormatter.allow(RegExp('[A-Za-z0-9]'))],
          decoration: const InputDecoration(labelText: 'Pairing code'),
          onSubmitted: (_) => _pair(c),
        ),
        const SizedBox(height: Space.s),
        FilledButton(key: const Key('connect'), onPressed: () => _pair(c), child: const Text('Connect')),
      ],
    ),
  );

  Future<void> _pair(DevSessionController c) async {
    final code = _code.text;
    _code.clear(); // a code is single use; it is not kept on screen
    await c.pair(code);
  }

  Widget _consentCard(DevSessionController c) {
    final granted = c.consent == ConsentStatus.granted;
    return AppCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              IconTile(granted ? Icons.verified_user_rounded : Icons.gpp_maybe_rounded, tone: granted ? Tone.good : Tone.warn),
              const SizedBox(width: Space.m),
              Expanded(
                child: Text(granted ? 'Consent granted' : 'Consent required', style: Theme.of(context).textTheme.titleMedium, key: const Key('consent-status')),
              ),
            ],
          ),
          const SizedBox(height: Space.m),
          Text(granted ? consentSummaryGranted : consentSummaryNeeded, style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: Palette.of(context).muted)),
          if (!granted) ...[
            const SizedBox(height: Space.m),
            FilledButton(
              key: const Key('grant'),
              onPressed: c.busy
                  ? null
                  : () async {
                      if (await _confirm('Grant consent?', consentConfirmText, 'Grant consent')) {
                        await c.grantConsent();
                      }
                    },
              child: const Text('Grant consent'),
            ),
          ],
        ],
      ),
    );
  }
}

bool _local(String address) => address.startsWith('localhost') || address.startsWith('127.0.0.1') || address.startsWith('[::1]');

class _StatusCard extends StatelessWidget {
  const _StatusCard(this.c);
  final DevSessionController c;

  static String label(ConnectionStatus s) => switch (s) {
    ConnectionStatus.disconnected => 'Disconnected',
    ConnectionStatus.connecting => 'Connecting',
    ConnectionStatus.connected => 'Connected',
    ConnectionStatus.invalidCode => 'Invalid code',
    ConnectionStatus.unreachable => 'Backend unreachable',
    ConnectionStatus.expired => 'Session expired',
    ConnectionStatus.revoked => 'Session revoked',
  };

  @override
  Widget build(BuildContext context) {
    final ok = c.status == ConnectionStatus.connected;
    final bad = {ConnectionStatus.invalidCode, ConnectionStatus.unreachable, ConnectionStatus.expired, ConnectionStatus.revoked}.contains(c.status);
    final p = Palette.of(context);
    final color = ok ? p.good : (bad ? p.bad : p.muted);
    final until = c.expiresAt;
    String two(int n) => n.toString().padLeft(2, '0');
    return AppCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              c.status == ConnectionStatus.connecting
                  ? const InlineSpinner(size: 24)
                  : Icon(ok ? Icons.check_circle_rounded : (bad ? Icons.error_outline_rounded : Icons.link_off_rounded), color: color, size: 24),
              const SizedBox(width: Space.m),
              Expanded(
                child: Text(
                  label(c.status),
                  key: const Key('status'),
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(color: color),
                ),
              ),
              const DemoBadge(label: 'DEV SESSION'),
            ],
          ),
          if (c.message != null) ...[
            const SizedBox(height: Space.m),
            NoticeBar(key: const Key('message'), icon: bad ? Icons.error_outline : Icons.info_outline_rounded, tone: bad ? Tone.bad : Tone.neutral, text: c.message!),
          ],
          const SizedBox(height: Space.s),
          Text('Backend ${c.address} (${_local(c.address) ? 'local connection' : 'HTTPS'}) · synthetic data · egress off', style: Theme.of(context).textTheme.bodySmall),
          if (c.connected && until != null) Text('Development tokens expire at ${two(until.hour)}:${two(until.minute)}', style: Theme.of(context).textTheme.bodySmall),
          if (c.status == ConnectionStatus.unreachable && c.expiresAt != null) ...[const SizedBox(height: Space.s), OutlinedButton(onPressed: c.refresh, child: const Text('Retry'))],
        ],
      ),
    );
  }
}

class _ToolCard extends StatelessWidget {
  const _ToolCard(this.tool, this.run, this.consent, this.onRun);
  final McpToolInfo tool;
  final ToolRun? run;
  final ConsentStatus consent;
  final VoidCallback onRun;

  @override
  Widget build(BuildContext context) {
    final r = run ?? const ToolRun();
    final p = Palette.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: Space.m),
      child: AppCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              tool.name,
              key: Key('tool-${tool.name}'),
              style: Theme.of(context).textTheme.titleSmall?.copyWith(fontFamily: 'monospace'),
            ),
            if (tool.description.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: Space.xs),
                child: Text(tool.description, style: Theme.of(context).textTheme.bodySmall),
              ),
            const SizedBox(height: Space.m),
            if (!tool.approved)
              Text('Not run from this screen: only nexus_status and destination_list can be tried here. Other tools are for outside assistants.', style: Theme.of(context).textTheme.bodySmall)
            else
              Row(
                children: [
                  FilledButton(key: Key('run-${tool.name}'), onPressed: r.status == RunStatus.running ? null : onRun, child: const Text('Run')),
                  const SizedBox(width: Space.m),
                  if (r.status == RunStatus.running) const InlineSpinner(),
                  if (r.status == RunStatus.running)
                    const Padding(
                      padding: EdgeInsets.only(left: Space.s),
                      child: Text('Running…'),
                    ),
                  if (r.status == RunStatus.success) Icon(Icons.check_circle_rounded, color: p.good, size: 20),
                  if (r.status == RunStatus.success)
                    const Padding(
                      padding: EdgeInsets.only(left: Space.xs),
                      child: Text('Succeeded', key: Key('outcome')),
                    ),
                  if (r.status == RunStatus.failure) Icon(Icons.error_outline_rounded, color: p.bad, size: 20),
                  if (r.status == RunStatus.failure)
                    const Padding(
                      padding: EdgeInsets.only(left: Space.xs),
                      child: Text('Failed', key: Key('outcome')),
                    ),
                ],
              ),
            if (r.status == RunStatus.failure && r.error != null)
              Padding(
                padding: const EdgeInsets.only(top: Space.s),
                child: NoticeBar(key: const Key('error'), icon: Icons.error_outline, tone: Tone.bad, text: r.error!),
              ),
            if (r.status == RunStatus.success && r.result != null)
              Padding(
                padding: const EdgeInsets.only(top: Space.s),
                child: Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(Space.m),
                  decoration: BoxDecoration(color: p.subtle, borderRadius: BorderRadius.circular(Corner.s)),
                  child: SelectableText(
                    r.result!,
                    key: Key('result-${tool.name}'),
                    style: const TextStyle(fontFamily: 'monospace', fontSize: 12),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
