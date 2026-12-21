import 'package:material_ui/material_ui.dart';

import '../../../app/scope.dart';
import '../../../core/load_state.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../../../nds/model/dashboard.dart';
import '../../../nds/render/format.dart';
import '../../activity/domain/activity.dart';
import '../../dashboards/presentation/library_screen.dart';

class _Headline {
  const _Headline(this.label, this.from, this.value);
  final String label;
  final String from;
  final String value;
}

/// Headline figures (each dashboard's first metric), favorites and recent activity.
class OverviewScreen extends StatefulWidget {
  const OverviewScreen({super.key, required this.onShowLibrary, required this.onShowActivity});
  final VoidCallback onShowLibrary;
  final VoidCallback onShowActivity;

  @override
  State<OverviewScreen> createState() => _OverviewScreenState();
}

class _OverviewScreenState extends State<OverviewScreen> {
  Future<(List<_Headline>, List<ActivityEvent>)>? _future;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _future ??= _load();
  }

  Future<(List<_Headline>, List<ActivityEvent>)> _load() async {
    final scope = AppScope.of(context);
    final headlines = <_Headline>[];
    for (final summary in await scope.dashboards.list()) {
      final dashboard = await scope.dashboards.definition(summary.id);
      final metric = dashboard.widgets.whereType<MetricWidget>().firstOrNull;
      if (metric == null) continue;
      final data = await scope.dashboards.data(summary.id, const {});
      final value = data.results[metric.data]?.rows.firstOrNull?[metric.field];
      if (value is num) headlines.add(_Headline(metric.title ?? metric.field, summary.title, formatNumber(value, metric.format)));
    }
    return (headlines, await scope.activity.recent());
  }

  @override
  Widget build(BuildContext context) {
    final library = AppScope.of(context).library;
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('Nexus'), actions: const [Padding(padding: EdgeInsets.only(right: Space.l), child: DemoBadge(label: 'DEMO'))]),
      body: FutureBuilder(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.hasError) {
            return StateMessage(icon: Icons.error_outline, title: 'Overview unavailable', body: 'The overview could not be loaded.', actionLabel: 'Try again', onAction: () => setState(() => _future = _load()));
          }
          if (!snapshot.hasData) return const Center(child: CircularProgressIndicator());
          final (headlines, events) = snapshot.data!;
          return ListenableBuilder(
            listenable: library,
            builder: (context, _) => PageBody(children: [
              Text('Overview', style: theme.textTheme.headlineMedium),
              const SizedBox(height: Space.xs),
              Text('You are looking at synthetic demo data. No account or source is connected.', style: TextStyle(color: Palette.of(context).muted)),
              if (headlines.isNotEmpty) ...[
                const SectionHeader('Headlines'),
                Wrap(spacing: Space.m, runSpacing: Space.m, children: [
                  for (final h in headlines)
                    SizedBox(
                      width: 170,
                      child: AppCard(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(h.label, style: theme.textTheme.labelLarge),
                          FittedBox(child: Text(h.value, style: theme.textTheme.headlineMedium)),
                          Text(h.from, style: theme.textTheme.bodySmall?.copyWith(color: Palette.of(context).muted), maxLines: 1, overflow: TextOverflow.ellipsis),
                        ]),
                      ),
                    ),
                ]),
              ],
              SectionHeader(library.favorites.isEmpty ? 'Dashboards' : 'Favorites', action: TextButton(onPressed: widget.onShowLibrary, child: const Text('See all'))),
              if (library.status == LoadStatus.empty) const Text('No dashboards yet.'),
              for (final d in library.visible.where((d) => library.favorites.isEmpty || library.favorites.contains(d.id)).take(3))
                Padding(
                  padding: const EdgeInsets.only(bottom: Space.m),
                  child: DashboardTile(summary: d, favorite: library.favorites.contains(d.id), onFavorite: () => library.toggleFavorite(d.id)),
                ),
              SectionHeader('Recent activity', action: TextButton(onPressed: widget.onShowActivity, child: const Text('See all'))),
              if (events.isEmpty) const Text('Nothing yet.'),
              for (final e in events.take(2))
                Padding(
                  padding: const EdgeInsets.only(bottom: Space.s),
                  child: AppCard(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(e.title, style: theme.textTheme.titleSmall), Text(e.detail, style: theme.textTheme.bodySmall)])),
                ),
            ]),
          );
        },
      ),
    );
  }
}
