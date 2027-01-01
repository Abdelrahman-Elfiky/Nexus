import 'package:material_ui/material_ui.dart';

import '../../../design/load_failure.dart';
import '../../../core/failure_text.dart';

import '../../../app/scope.dart';
import '../../../core/load_state.dart';
import '../../../core/plural.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../domain/dashboard_repository.dart';
import 'source_banner.dart';
import '../../datasources/presentation/source_proposals.dart';
import '../../proposals/presentation/proposal_screens.dart';
import 'viewer_screen.dart';

class LibraryScreen extends StatelessWidget {
  const LibraryScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final library = AppScope.of(context).library;
    return Scaffold(
      appBar: AppBar(title: const Text('Dashboards')),
      body: Column(
        children: [
          // The source banner says where the list on screen came from, so it appears only once a list is on screen (never beside an offline or error state).
          ListenableBuilder(listenable: library, builder: (context, _) => library.status == LoadStatus.ready || library.status == LoadStatus.empty ? const SourceBanner() : const SizedBox.shrink()),
          const Padding(
            padding: EdgeInsets.symmetric(horizontal: Space.l),
            child: Column(children: [ProposalsCard(), SourceProposalsCard()]),
          ),
          Expanded(
            child: ListenableBuilder(
              listenable: library,
              builder: (context, _) => switch (library.status) {
                LoadStatus.loading => const LoadingState(label: 'Loading dashboards'),
                LoadStatus.empty => const StateMessage(icon: Icons.space_dashboard_outlined, title: 'No dashboards yet', body: 'Dashboards appear here once your account has some.'),
                LoadStatus.offline => LoadFailureState(offline: true, title: 'Cannot reach Nexus', message: library.message ?? offlineFallback, onRetry: library.load),
                LoadStatus.error => LoadFailureState(
                  title: 'Something went wrong',
                  message: library.message ?? 'The dashboards could not be read.',
                  needsSignIn: library.needsSignIn,
                  onRetry: library.load,
                ),
                LoadStatus.ready => PageBody(
                  children: [
                    TextFormField(
                      key: const ValueKey('library-search'),
                      initialValue: library.query,
                      onChanged: library.search,
                      decoration: const InputDecoration(prefixIcon: Icon(Icons.search_rounded), hintText: 'Search dashboards'),
                    ),
                    const SizedBox(height: Space.m),
                    Wrap(
                      spacing: Space.s,
                      runSpacing: Space.s,
                      children: [
                        ChoiceChip(label: const Text('All'), selected: library.collection == null, onSelected: (_) => library.showCollection(null)),
                        for (final c in library.collections) ChoiceChip(label: Text(c), selected: library.collection == c, onSelected: (_) => library.showCollection(c)),
                      ],
                    ),
                    const SizedBox(height: Space.m),
                    if (library.visible.isEmpty)
                      const Padding(
                        padding: EdgeInsets.all(Space.xxl),
                        child: Text('No dashboard matches.', textAlign: TextAlign.center),
                      ),
                    for (final d in library.visible)
                      Padding(
                        padding: const EdgeInsets.only(bottom: Space.m),
                        child: DashboardTile(summary: d, favorite: library.favorites.contains(d.id), selected: library.selectedId == d.id, onFavorite: () => library.toggleFavorite(d.id)),
                      ),
                  ],
                ),
              },
            ),
          ),
        ],
      ),
    );
  }
}

class DashboardTile extends StatelessWidget {
  const DashboardTile({super.key, required this.summary, required this.favorite, required this.onFavorite, this.selected = false});
  final DashboardSummary summary;
  final bool favorite;
  final bool selected;
  final VoidCallback onFavorite;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.textTheme.bodySmall?.copyWith(color: Palette.of(context).muted);
    return AppCard(
      key: ValueKey('dashboard-${summary.id}'),
      onTap: () {
        // Without this the keyboard reopens on the way back.
        FocusManager.instance.primaryFocus?.unfocus();
        // Opening a dashboard also makes it the one the Assistant knows about.
        AppScope.of(context).library.select(summary.id);
        Navigator.of(context).push(
          MaterialPageRoute<void>(
            builder: (_) => ViewerScreen(id: summary.id, title: summary.title, live: summary.live),
          ),
        );
      },
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          IconTile(summary.live ? Icons.insights_rounded : Icons.space_dashboard_rounded, tone: summary.live ? Tone.accent : Tone.neutral),
          const SizedBox(width: Space.m),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(summary.title, style: theme.textTheme.titleMedium),
                const SizedBox(height: Space.xxs),
                Text('${summary.collection} · ${count(summary.widgetCount, 'component')} · ${summary.sources.join(', ')}', style: muted),
                const SizedBox(height: Space.s),
                Wrap(
                  spacing: Space.s,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    if (summary.live) const DemoBadge(label: 'LIVE') else if (summary.synthetic) const DemoBadge(),
                    Text(summary.live ? 'Read ${summary.updatedAt.toIso8601String().substring(11, 16)}' : 'Snapshot ${summary.updatedAt.toIso8601String().substring(0, 10)}', style: muted),
                    if (selected)
                      Text(
                        'Selected for the Assistant',
                        key: ValueKey('selected-${summary.id}'),
                        style: muted?.copyWith(fontWeight: FontWeight.w600),
                      ),
                  ],
                ),
              ],
            ),
          ),
          IconButton(
            tooltip: favorite ? 'Remove favorite' : 'Add favorite',
            onPressed: onFavorite,
            icon: AnimatedSwitcher(
              duration: Motion.fast,
              child: Icon(favorite ? Icons.star_rounded : Icons.star_outline_rounded, key: ValueKey(favorite), color: favorite ? Palette.of(context).warn : Palette.of(context).muted),
            ),
          ),
        ],
      ),
    );
  }
}
