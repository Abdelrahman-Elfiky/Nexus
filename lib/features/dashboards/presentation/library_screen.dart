import 'package:material_ui/material_ui.dart';

import '../../../app/scope.dart';
import '../../../core/load_state.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../domain/dashboard_repository.dart';
import 'viewer_screen.dart';

class LibraryScreen extends StatelessWidget {
  const LibraryScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final library = AppScope.of(context).library;
    return Scaffold(
      appBar: AppBar(title: const Text('Dashboards')),
      body: ListenableBuilder(
        listenable: library,
        builder: (context, _) => switch (library.status) {
          LoadStatus.loading => const Center(child: CircularProgressIndicator()),
          LoadStatus.empty => const StateMessage(icon: Icons.dashboard_outlined, title: 'No dashboards yet', body: 'Dashboards appear here once your account has some.'),
          LoadStatus.offline => StateMessage(icon: Icons.cloud_off, title: 'You are offline', body: 'Connect to load your dashboards.', actionLabel: 'Try again', onAction: library.load),
          LoadStatus.error => StateMessage(icon: Icons.error_outline, title: 'Something went wrong', body: library.message ?? '', actionLabel: 'Try again', onAction: library.load),
          LoadStatus.ready => PageBody(children: [
              TextFormField(
                key: const ValueKey('library-search'),
                initialValue: library.query,
                onChanged: library.search,
                decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'Search dashboards', border: OutlineInputBorder(), isDense: true),
              ),
              const SizedBox(height: Space.m),
              Wrap(spacing: Space.s, children: [
                ChoiceChip(label: const Text('All'), selected: library.collection == null, onSelected: (_) => library.showCollection(null)),
                for (final c in library.collections) ChoiceChip(label: Text(c), selected: library.collection == c, onSelected: (_) => library.showCollection(c)),
              ]),
              const SizedBox(height: Space.m),
              if (library.visible.isEmpty) const Padding(padding: EdgeInsets.all(Space.xxl), child: Text('No dashboard matches.', textAlign: TextAlign.center)),
              for (final d in library.visible)
                Padding(
                  padding: const EdgeInsets.only(bottom: Space.m),
                  child: DashboardTile(summary: d, favorite: library.favorites.contains(d.id), onFavorite: () => library.toggleFavorite(d.id)),
                ),
            ]),
        },
      ),
    );
  }
}

class DashboardTile extends StatelessWidget {
  const DashboardTile({super.key, required this.summary, required this.favorite, required this.onFavorite});
  final DashboardSummary summary;
  final bool favorite;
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
        Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ViewerScreen(id: summary.id, title: summary.title)));
      },
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(summary.title, style: theme.textTheme.titleMedium),
            const SizedBox(height: Space.xs),
            Text('${summary.collection} · ${summary.widgetCount} components · ${summary.sources.join(', ')}', style: muted),
            const SizedBox(height: Space.s),
            Wrap(spacing: Space.s, crossAxisAlignment: WrapCrossAlignment.center, children: [
              if (summary.synthetic) const DemoBadge(),
              Text('Snapshot ${summary.updatedAt.toIso8601String().substring(0, 10)}', style: muted),
            ]),
          ]),
        ),
        IconButton(tooltip: favorite ? 'Remove favorite' : 'Add favorite', onPressed: onFavorite, icon: Icon(favorite ? Icons.star_rounded : Icons.star_outline_rounded)),
      ]),
    );
  }
}
