import 'package:material_ui/material_ui.dart';

import '../../../app/scope.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../../devmcp/domain/dev_session.dart';
import '../domain/data_source.dart';

/// "A file is waiting for your approval": shown at the top of the Library while an assistant has offered CSV files. Nothing is saved until the person approves.
class SourceProposalsCard extends StatelessWidget {
  const SourceProposalsCard({super.key});

  @override
  Widget build(BuildContext context) {
    final sources = AppScope.of(context).dataSources;
    if (sources == null) return const SizedBox.shrink();
    return ListenableBuilder(
      listenable: sources,
      builder: (context, _) {
        final n = sources.waiting.length;
        if (n == 0) return const SizedBox.shrink();
        return Padding(
          padding: const EdgeInsets.only(bottom: Space.m),
          child: AppCard(
            key: const ValueKey('source-proposals-card'),
            highlight: true,
            onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const SourceProposalListScreen())),
            child: Row(
              children: [
                const IconTile(Icons.upload_file_rounded),
                const SizedBox(width: Space.m),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(n == 1 ? '1 data file is waiting for your approval' : '$n data files are waiting for your approval', style: Theme.of(context).textTheme.titleSmall),
                      Text('An assistant sent ${n == 1 ? 'it' : 'them'}. Review before anything is saved.', style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Palette.of(context).muted)),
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

class SourceProposalListScreen extends StatelessWidget {
  const SourceProposalListScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final sources = AppScope.of(context).dataSources!;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Data files waiting'),
        actions: [IconButton(tooltip: 'Refresh', icon: const Icon(Icons.refresh_rounded), onPressed: sources.loadWaiting)],
      ),
      body: SafeArea(
        child: ListenableBuilder(
          listenable: sources,
          builder: (context, _) => sources.waiting.isEmpty
              ? const StateMessage(icon: Icons.inbox_rounded, title: 'Nothing is waiting', body: 'CSV files an assistant sends appear here for your approval.')
              : ListView(
                  padding: const EdgeInsets.all(Space.l),
                  children: [
                    for (final p in sources.waiting)
                      Padding(
                        padding: const EdgeInsets.only(bottom: Space.m),
                        child: AppCard(
                          key: ValueKey('source-proposal-${p.id}'),
                          onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => SourceProposalScreen(id: p.id))),
                          child: ListTile(
                            contentPadding: EdgeInsets.zero,
                            title: Text(p.name),
                            subtitle: Text('${p.rowCount} rows · ${p.fields.length} columns'),
                            leading: const IconTile(Icons.upload_file_rounded),
                            trailing: Icon(Icons.chevron_right_rounded, color: Palette.of(context).muted),
                          ),
                        ),
                      ),
                  ],
                ),
        ),
      ),
    );
  }
}

/// The review: the file's name, columns and first rows. The person approves exactly what they see (the fingerprint travels with the answer).
class SourceProposalScreen extends StatefulWidget {
  const SourceProposalScreen({super.key, required this.id});
  final String id;

  @override
  State<SourceProposalScreen> createState() => _SourceProposalScreenState();
}

class _SourceProposalScreenState extends State<SourceProposalScreen> {
  SourceProposal? _file;
  String? _error;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  Future<void> _load() async {
    try {
      final f = await AppScope.of(context).dataSources!.reviewFile(widget.id);
      if (mounted) {
        setState(() {
          _file = f;
          _loading = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = e is BackendFailure ? (e.kind == FailureKind.unreachable ? 'Cannot reach the backend.' : e.message) : 'Could not open this file.';
          _loading = false;
        });
      }
    }
  }

  Future<void> _decide(bool approve) async {
    final sources = AppScope.of(context).dataSources!;
    final f = _file!;
    final error = approve ? await sources.approveFile(f) : await sources.rejectFile(f);
    if (!mounted) return;
    if (error != null) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(error)));
      return;
    }
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(approve ? '"${f.name}" was added to your data sources.' : 'File rejected.')));
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final sources = AppScope.of(context).dataSources!;
    final f = _file;
    return Scaffold(
      appBar: AppBar(title: const Text('Review data file')),
      bottomNavigationBar: f == null
          ? null
          : ListenableBuilder(
              listenable: sources,
              builder: (context, _) => ActionBar(
                child: Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(key: const Key('source-reject'), onPressed: sources.busyFileId != null ? null : () => _decide(false), child: const Text('Reject')),
                    ),
                    const SizedBox(width: Space.m),
                    Expanded(
                      child: FilledButton(key: const Key('source-approve'), onPressed: sources.busyFileId != null ? null : () => _decide(true), child: const Text('Approve')),
                    ),
                  ],
                ),
              ),
            ),
      body: SafeArea(
        child: _loading
            ? const LoadingState(label: 'Loading', cards: 2)
            : f == null
            ? StateMessage(icon: Icons.error_outline, title: 'Cannot open this file', body: _error ?? '')
            : ListenableBuilder(
                listenable: sources,
                builder: (context, _) => ListView(
                  padding: const EdgeInsets.all(Space.l),
                  children: [
                    Row(
                      children: [
                        const IconTile(Icons.upload_file_rounded, size: 44),
                        const SizedBox(width: Space.m),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(f.name, key: const Key('review-name'), style: Theme.of(context).textTheme.titleLarge),
                              Text('${f.rowCount} rows · ${f.fields.length} columns', key: const Key('review-counts'), style: Theme.of(context).textTheme.bodySmall),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: Space.m),
                    const NoticeBar(
                      icon: Icons.verified_user_outlined,
                      tone: Tone.accent,
                      text: 'An assistant sent this file. It becomes one of your data sources only if you approve it, and only you can approve it.',
                    ),
                    const SectionHeader('Columns'),
                    Wrap(spacing: Space.s, runSpacing: Space.s, children: [for (final c in f.fields) StatusPill('${c.name} — ${c.type}')]),
                    const SectionHeader('First rows'),
                    SingleChildScrollView(
                      scrollDirection: Axis.horizontal,
                      child: DataTable(
                        key: const Key('review-preview'),
                        columns: [for (final c in f.fields) DataColumn(label: Text(c.name))],
                        rows: [
                          for (final r in f.preview) DataRow(cells: [for (final c in f.fields) DataCell(Text('${r[c.name] ?? ''}'))]),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
      ),
    );
  }
}
