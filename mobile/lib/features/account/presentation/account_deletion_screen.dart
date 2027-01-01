import 'package:material_ui/material_ui.dart';

import '../../../core/load_state.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../application/account_deletion_controller.dart';
import '../domain/account_deletion.dart';

/// Delete my account. Explains exactly what goes, asks for a typed confirmation, shows the grace period and how to cancel, and says honestly when the
/// sign-in account itself is not yet removed. Nothing here decides anything: the backend does.
class AccountDeletionScreen extends StatefulWidget {
  const AccountDeletionScreen({super.key, required this.controller});
  final AccountDeletionController controller;

  @override
  State<AccountDeletionScreen> createState() => _AccountDeletionScreenState();
}

class _AccountDeletionScreenState extends State<AccountDeletionScreen> {
  AccountDeletionController get c => widget.controller;
  @override
  void initState() {
    super.initState();
    c.load();
  }

  String _date(DateTime? d) {
    if (d == null) return 'soon';
    final l = d.toLocal();
    return '${l.year}-${l.month.toString().padLeft(2, '0')}-${l.day.toString().padLeft(2, '0')}';
  }

  Future<void> _start() async {
    if (!await c.prepare() || !mounted) return;
    final p = c.preview!;
    final typed = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => AlertDialog(
          title: const Text('Delete your account?'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('This will permanently delete, after ${p.graceDays} days:', style: const TextStyle(fontWeight: FontWeight.w700)),
                const SizedBox(height: Space.s),
                Text(
                  '• ${p.dashboards} dashboards\n• ${p.sources} data sources (${p.rows} rows of CSV data)\n• ${p.pendingProposals} proposals waiting for you\n• ${p.conversations} conversations\n• your Claude connections and sharing choices\n• your sign-in account',
                ),
                const SizedBox(height: Space.s),
                Text('You are signed out of every device now. Sign in again within ${p.graceDays} days to cancel. After that nothing can be recovered.'),
                const SizedBox(height: Space.m),
                TextField(
                  key: const Key('delete-confirm-field'),
                  controller: typed,
                  autocorrect: false,
                  decoration: const InputDecoration(labelText: 'Type DELETE to confirm'),
                  onChanged: (_) => set(() {}),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(key: const Key('delete-cancel'), onPressed: () => Navigator.pop(ctx, false), child: const Text('Keep my account')),
            FilledButton(key: const Key('delete-confirm'), onPressed: typed.text.trim() == deletionPhrase ? () => Navigator.pop(ctx, true) : null, child: const Text('Delete my account')),
          ],
        ),
      ),
    );
    if (ok == true) await c.confirm(typed.text);
  }

  Widget _body(BuildContext context) {
    final d = c.deletion;
    if (c.requestedHere || d.phase == DeletionPhase.pending) {
      return AppCard(
        key: const Key('deletion-pending'),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('Deletion scheduled', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
            const SizedBox(height: Space.s),
            Text('Your account and all its data will be deleted on ${_date(d.purgeAfter)}. Until then everything is blocked: dashboards, sources and Claude access.'),
            if (c.requestedHere) ...[const SizedBox(height: Space.s), const Text('You were signed out. Sign in again before that date if you want to cancel.')],
            if (d.canCancel && !c.requestedHere) ...[
              const SizedBox(height: Space.m),
              FilledButton(key: const Key('delete-undo'), onPressed: c.busy ? null : c.cancel, child: const Text('Cancel deletion')),
            ],
          ],
        ),
      );
    }
    if (d.phase == DeletionPhase.purging) {
      return const AppCard(key: Key('deletion-purging'), child: Text('Your data is being deleted now. It can no longer be recovered.'));
    }
    if (d.phase == DeletionPhase.awaitingIdentity) {
      return AppCard(
        key: const Key('deletion-awaiting-identity'),
        child: Text(d.dataRemoved ? 'Your Nexus data is deleted. Your sign-in account is not removed yet; Nexus keeps retrying and this is not finished until it is.' : 'Deletion is in progress.'),
      );
    }
    if (d.phase == DeletionPhase.completed) {
      return const AppCard(key: Key('deletion-completed'), child: Text('Your account and data have been deleted.'));
    }
    return AppCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('Delete my account', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
          const SizedBox(height: Space.s),
          Text(
            'Deleting removes your dashboards, data sources and their CSV data, proposals, conversations, Claude connections and your sign-in account, from Nexus and from its backups. You get ${c.preview?.graceDays ?? 7} days to change your mind; sign in again to cancel. Other people in your workspace are not affected.',
          ),
          const SizedBox(height: Space.m),
          FilledButton(key: const Key('delete-start'), onPressed: c.busy ? null : _start, child: const Text('Delete my account…')),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: c,
    builder: (context, _) => Scaffold(
      appBar: AppBar(title: const Text('Delete account')),
      body: PageBody(
        children: [
          if (c.status == LoadStatus.loading && c.deletion.phase == DeletionPhase.none) const LinearProgressIndicator(),
          _body(context),
          if (c.message != null)
            Padding(
              padding: const EdgeInsets.only(top: Space.m),
              child: Text(c.message!, key: const Key('deletion-message')),
            ),
        ],
      ),
    ),
  );
}
