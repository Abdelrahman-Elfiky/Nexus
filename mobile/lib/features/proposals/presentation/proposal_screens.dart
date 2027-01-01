/// What a person sees of the dashboards an outside assistant proposed: a card on Home and in the Library, the list, and the review screen with
/// the same renderer as a saved dashboard and an explicit Approve / Reject bar. Nothing is saved until Approve.
library;

import 'package:material_ui/material_ui.dart';

import '../../../design/load_failure.dart';
import '../../../core/failure_text.dart';

import '../../../app/scope.dart';
import '../../../core/load_state.dart';
import '../../../core/plural.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../../dashboards/presentation/viewer_screen.dart';
import '../data/proposal_preview_repository.dart';
import '../domain/proposal.dart';

String _expiresIn(DateTime at) {
  final left = at.difference(DateTime.now());
  if (left.isNegative) return 'expired';
  if (left.inHours >= 1) return 'expires in ${left.inHours} h';
  return 'expires in ${left.inMinutes.clamp(1, 59)} min';
}

/// Shown only while something waits for this person.
class ProposalsCard extends StatelessWidget {
  const ProposalsCard({super.key});

  @override
  Widget build(BuildContext context) {
    final proposals = AppScope.of(context).proposals;
    if (proposals == null) return const SizedBox.shrink();
    return ListenableBuilder(
      listenable: proposals,
      builder: (context, _) {
        if (proposals.count == 0) return const SizedBox.shrink();
        final n = proposals.count;
        return Padding(
          padding: const EdgeInsets.only(bottom: Space.m),
          child: AppCard(
            key: const ValueKey('proposals-card'),
            highlight: true,
            onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const ProposalListScreen())),
            child: Row(
              children: [
                const IconTile(Icons.pending_actions_rounded),
                const SizedBox(width: Space.m),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(n == 1 ? '1 dashboard is waiting for your approval' : '$n dashboards are waiting for your approval', style: Theme.of(context).textTheme.titleSmall),
                      Text(
                        'An assistant proposed ${n == 1 ? 'it' : 'them'}. Review before anything is saved.',
                        style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Palette.of(context).muted),
                      ),
                    ],
                  ),
                ),
                Icon(Icons.chevron_right_rounded, color: Palette.of(context).accent),
              ],
            ),
          ),
        );
      },
    );
  }
}

class ProposalListScreen extends StatelessWidget {
  const ProposalListScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final proposals = AppScope.of(context).proposals!;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Waiting for approval'),
        actions: [IconButton(tooltip: 'Refresh', icon: const Icon(Icons.refresh_rounded), onPressed: proposals.load)],
      ),
      body: SafeArea(
        child: ListenableBuilder(
          listenable: proposals,
          builder: (context, _) => switch (proposals.status) {
            LoadStatus.loading => const LoadingState(label: 'Loading proposals', cards: 2),
            LoadStatus.empty => const StateMessage(icon: Icons.inbox_rounded, title: 'Nothing is waiting', body: 'Dashboards an assistant proposes appear here for your approval.'),
            LoadStatus.offline => LoadFailureState(offline: true, title: 'Cannot reach Nexus', message: proposals.message ?? offlineFallback, onRetry: proposals.load),
            LoadStatus.error => LoadFailureState(
              title: 'Cannot load proposals',
              message: proposals.message ?? 'The proposals could not be loaded.',
              needsSignIn: proposals.needsSignIn,
              onRetry: proposals.load,
            ),
            LoadStatus.ready => RefreshIndicator(
              onRefresh: proposals.load,
              child: PageBody(
                children: [
                  for (final p in proposals.pending)
                    Padding(
                      padding: const EdgeInsets.only(bottom: Space.m),
                      child: AppCard(
                        key: ValueKey('proposal-${p.id}'),
                        onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ProposalReviewScreen(summary: p))),
                        child: Row(
                          children: [
                            const IconTile(Icons.pending_actions_rounded),
                            const SizedBox(width: Space.m),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(p.title, style: Theme.of(context).textTheme.titleMedium),
                                  Text('${count(p.widgets, 'component')} · ${_expiresIn(p.expiresAt)}', style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Palette.of(context).muted)),
                                ],
                              ),
                            ),
                            Icon(Icons.chevron_right_rounded, color: Palette.of(context).muted),
                          ],
                        ),
                      ),
                    ),
                ],
              ),
            ),
          },
        ),
      ),
    );
  }
}

/// Opens one proposal exactly as the backend holds it, shows it, and sends back the person's decision with the fingerprint they were shown.
class ProposalReviewScreen extends StatefulWidget {
  const ProposalReviewScreen({super.key, required this.summary});
  final ProposalSummary summary;

  @override
  State<ProposalReviewScreen> createState() => _ProposalReviewScreenState();
}

class _ProposalReviewScreenState extends State<ProposalReviewScreen> {
  Future<ProposalDetail>? _detail;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _detail ??= AppScope.of(context).proposals!.detail(widget.summary.id);
  }

  // A block, not an arrow: the assignment would return the Future, which setState rejects in debug builds.
  void _retry() {
    final next = AppScope.of(context).proposals!.detail(widget.summary.id)..ignore();
    setState(() {
      _detail = next;
    });
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<ProposalDetail>(
      future: _detail,
      builder: (context, snap) {
        if (snap.connectionState != ConnectionState.done) {
          return Scaffold(
            appBar: AppBar(title: Text(widget.summary.title)),
            body: const LoadingState(label: 'Loading proposal', cards: 2),
          );
        }
        if (snap.hasError) {
          final error = snap.error;
          return Scaffold(
            appBar: AppBar(title: Text(widget.summary.title)),
            body: LoadFailureState(
              offline: error is OfflineException,
              needsSignIn: failureNeedsSignIn(error),
              title: error is OfflineException ? 'Cannot reach Nexus' : 'Cannot show this proposal',
              message: failureText(error, fallback: 'This proposal could not be loaded.'),
              onRetry: _retry,
            ),
          );
        }
        final detail = snap.data!;
        final scope = AppScope.of(context);
        return ViewerScreen(
          id: detail.summary.id,
          title: detail.summary.title,
          repository: ProposalPreviewRepository(scope.proposals!, detail, DefaultAssetBundle.of(context)),
          badgeLabel: 'PROPOSAL · NOT SAVED',
          badgeText: 'Proposed by an assistant. Preview data is read from the backend.',
          bottom: _DecisionBar(detail: detail),
        );
      },
    );
  }
}

class _DecisionBar extends StatelessWidget {
  const _DecisionBar({required this.detail});
  final ProposalDetail detail;

  Future<void> _decide(BuildContext context, {required bool approve}) async {
    final proposals = AppScope.of(context).proposals!;
    final messenger = ScaffoldMessenger.of(context);
    final navigator = Navigator.of(context);
    final error = approve ? await proposals.approve(detail) : await proposals.reject(detail.summary);
    if (error != null) {
      messenger.showSnackBar(SnackBar(content: Text(error)));
      return;
    }
    final files = detail.files.length;
    messenger.showSnackBar(
      SnackBar(
        content: Text(
          approve
              ? (files == 0 ? 'Saved to your library: ${detail.summary.title}' : 'Saved to your library: ${detail.summary.title} and ${count(files, 'data file')}')
              : 'Rejected. Nothing was saved.',
        ),
      ),
    );
    navigator.pop();
  }

  @override
  Widget build(BuildContext context) {
    final proposals = AppScope.of(context).proposals!;
    return ActionBar(
      child: ListenableBuilder(
        listenable: proposals,
        builder: (context, _) {
          final busy = proposals.busyId != null;
          return Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (detail.problem != null) ...[
                const NoticeBar(
                  key: ValueKey('proposal-problem'),
                  icon: Icons.error_outline,
                  tone: Tone.bad,
                  text: 'It refers to data Nexus cannot find, so it cannot be approved. You can reject it.',
                ),
                const SizedBox(height: Space.s),
              ],
              if (detail.files.isNotEmpty) ...[
                NoticeBar(
                  key: const ValueKey('proposal-bundle'),
                  icon: Icons.attach_file,
                  tone: Tone.accent,
                  text: detail.files.every((f) => f.existing)
                      ? 'Approving saves this dashboard. Its ${count(detail.files.length, 'data file')} (${detail.files.map((f) => f.name).join(', ')}) already ${detail.files.length == 1 ? 'is' : 'are'} in your data sources with identical data and will be used as they are.'
                      : 'Approving saves this dashboard and adds ${count(detail.files.where((f) => !f.existing).length, 'data file')} to your data sources: ${detail.files.where((f) => !f.existing).map((f) => f.name).join(', ')}.${detail.files.any((f) => f.existing) ? ' Already in your data sources with identical data, used as they are: ${detail.files.where((f) => f.existing).map((f) => f.name).join(', ')}.' : ''}',
                ),
                TextButton.icon(
                  key: const ValueKey('proposal-files'),
                  onPressed: () => showModalBottomSheet<void>(
                    context: context,
                    isScrollControlled: true,
                    showDragHandle: true,
                    builder: (_) => ProposalFilesSheet(files: detail.files),
                  ),
                  icon: const Icon(Icons.table_chart_outlined),
                  label: Text('Review ${count(detail.files.length, 'data file')} (names, rows and previews)'),
                ),
                const SizedBox(height: Space.xs),
              ],
              Text(
                'Nothing is saved until you approve. Fingerprint ${detail.summary.sha256.substring(0, 12)} · ${_expiresIn(detail.summary.expiresAt)}',
                style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Palette.of(context).muted),
              ),
              const SizedBox(height: Space.s),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(key: const ValueKey('proposal-reject'), onPressed: busy ? null : () => _decide(context, approve: false), child: const Text('Reject')),
                  ),
                  const SizedBox(width: Space.m),
                  Expanded(
                    child: FilledButton(
                      key: const ValueKey('proposal-approve'),
                      onPressed: busy || detail.problem != null ? null : () => _decide(context, approve: true),
                      child: Text(detail.files.isEmpty ? 'Approve and save' : 'Approve dashboard and ${count(detail.files.length, 'file')}'),
                    ),
                  ),
                ],
              ),
            ],
          );
        },
      ),
    );
  }
}

/// Every data file that comes with the dashboard, exactly as the backend holds it: name, rows, columns and the first rows. Read-only: the one decision is on the review screen.
class ProposalFilesSheet extends StatelessWidget {
  const ProposalFilesSheet({super.key, required this.files});
  final List<ProposalFile> files;

  @override
  Widget build(BuildContext context) {
    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.8,
      maxChildSize: 0.95,
      builder: (context, controller) => ListView(
        key: const ValueKey('proposal-files-sheet'),
        controller: controller,
        padding: const EdgeInsets.all(Space.l),
        children: [
          Text('Data files included', style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: Space.xs),
          Text(
            'Files not yet in your data sources are added only if you approve the dashboard. Files marked "already in your data sources" are identical to an existing source and are not added again.',
            style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Palette.of(context).muted),
          ),
          for (final f in files) ...[
            const SizedBox(height: Space.l),
            Text(f.name, key: ValueKey('file-name-${f.ref}'), style: Theme.of(context).textTheme.titleMedium),
            if (f.existing) StatusPill('already in your data sources · identical', key: ValueKey('file-existing-${f.ref}')),
            Text(
              '${count(f.rowCount, 'row')} · ${count(f.columnCount, 'column')}',
              key: ValueKey('file-counts-${f.ref}'),
              style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Palette.of(context).muted),
            ),
            const SizedBox(height: Space.s),
            Wrap(spacing: Space.s, runSpacing: Space.s, children: [for (final c in f.fields) StatusPill('${c.name} — ${c.type}')]),
            const SizedBox(height: Space.s),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: DataTable(
                key: ValueKey('file-preview-${f.ref}'),
                columns: [for (final c in f.fields) DataColumn(label: Text(c.name))],
                rows: [
                  for (final r in f.preview) DataRow(cells: [for (final c in f.fields) DataCell(Text('${r[c.name] ?? ''}'))]),
                ],
              ),
            ),
            if (f.rowCount > f.preview.length)
              Padding(
                padding: const EdgeInsets.only(top: Space.xs),
                child: Text('First ${f.preview.length} of ${f.rowCount} rows shown.', style: Theme.of(context).textTheme.bodySmall),
              ),
          ],
        ],
      ),
    );
  }
}
