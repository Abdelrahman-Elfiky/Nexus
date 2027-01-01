import 'package:flutter/foundation.dart' show kDebugMode, visibleForTesting;
import 'package:material_ui/material_ui.dart';

import '../../../app/scope.dart';
import '../../../core/failure_text.dart';
import '../../../core/load_state.dart';
import '../../../design/load_failure.dart';
import '../../../design/brand.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../../../nds/model/dashboard.dart';
import '../../../nds/render/format.dart';
import '../../activity/domain/activity.dart';
import '../../dashboards/data/switching_dashboard_repository.dart';
import '../../dashboards/presentation/library_screen.dart';
import '../../dashboards/presentation/source_banner.dart';
import '../../datasources/presentation/source_proposals.dart';
import '../../proposals/presentation/proposal_screens.dart';

/// The words under "Overview unavailable". Every layer below keeps its own safe message; this only picks it up. Anything unknown stays generic.
@visibleForTesting
String overviewErrorText(Object? error) => failureText(error, fallback: 'The overview could not be loaded.');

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
  int? _generation;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _future ??= _start();
    _generation ??= AppScope.of(context).library.generation;
  }

  /// A load whose result is read by the FutureBuilder. A load that was replaced before it finished (the list was reloaded meanwhile) is no longer listened to, so its
  /// failure is marked handled instead of surfacing as an uncaught error; the FutureBuilder still receives it when it is the current one.
  Future<(List<_Headline>, List<ActivityEvent>)> _start() => _load()..ignore();

  Future<(List<_Headline>, List<ActivityEvent>)> _load() async {
    final scope = AppScope.of(context);
    final headlines = <_Headline>[];
    // At most this many dashboards are asked for a headline, so a large account cannot make the overview fire dozens of requests.
    for (final summary in (await scope.dashboards.list()).take(6)) {
      try {
        final dashboard = await scope.dashboards.definition(summary.id);
        final metric = dashboard.widgets.whereType<MetricWidget>().firstOrNull;
        if (metric == null) continue;
        final data = await scope.dashboards.data(summary.id, const {});
        final value = data.results[metric.data]?.rows.firstOrNull?[metric.field];
        if (value is num) headlines.add(_Headline(metric.title ?? metric.field, summary.title, formatNumber(value, metric.format)));
      } on OfflineException {
        rethrow;
      } catch (_) {
        // One dashboard that cannot be read does not hide the others.
      }
    }
    return (headlines, await scope.activity.recent());
  }

  @override
  Widget build(BuildContext context) {
    final scope = AppScope.of(context);
    final library = scope.library;
    final theme = Theme.of(context);
    // The list was replaced (the source changed, or it was reloaded): headlines are read again.
    if (_generation != library.generation) {
      _generation = library.generation;
      _future = _start();
    }
    final session = scope.devSession;
    Widget badge() => DemoBadge(label: scope.dashboards is SwitchingDashboardRepository && (scope.dashboards as SwitchingDashboardRepository).live ? (kDebugMode ? 'DEV BACKEND' : 'LIVE') : 'DEMO');
    return Scaffold(
      appBar: AppBar(
        title: const NexusLogo(height: 22),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: Space.l),
            child: session == null ? badge() : ListenableBuilder(listenable: session, builder: (context, _) => badge()),
          ),
        ],
      ),
      body: FutureBuilder(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.hasError) {
            return LoadFailureState(
              offline: snapshot.error is OfflineException,
              needsSignIn: failureNeedsSignIn(snapshot.error),
              title: 'Overview unavailable',
              message: overviewErrorText(snapshot.error),
              // A block, not an arrow: an arrow would return the Future, which setState rejects in debug builds (the screen then never rebuilt).
              onRetry: () => setState(() {
                _future = _start();
              }),
            );
          }
          if (!snapshot.hasData) return const LoadingState(label: 'Loading overview');
          final (headlines, events) = snapshot.data!;
          return ListenableBuilder(
            listenable: library,
            builder: (context, _) {
              // A saved favorite may point at a dashboard that is gone or no longer visible.
              final hasFavorites = library.all.any((d) => library.favorites.contains(d.id));
              return PageBody(
                children: [
                  const PageTitle('Overview'),
                  if (session == null) const NoticeBar(icon: Icons.inventory_2_outlined, text: 'You are looking at synthetic demo data. No account or source is connected.') else const SourceBanner(),
                  const SizedBox(height: Space.m),
                  const ProposalsCard(),
                  const SourceProposalsCard(),
                  if (headlines.isNotEmpty) ...[const SectionHeader('Headlines'), _HeadlineGrid(headlines)],
                  SectionHeader(
                    hasFavorites ? 'Favorites' : 'Dashboards',
                    action: TextButton(onPressed: widget.onShowLibrary, child: const Text('See all')),
                  ),
                  if (library.status == LoadStatus.empty) const Text('No dashboards yet.'),
                  for (final d in library.visible.where((d) => !hasFavorites || library.favorites.contains(d.id)).take(3))
                    Padding(
                      padding: const EdgeInsets.only(bottom: Space.m),
                      child: DashboardTile(summary: d, favorite: library.favorites.contains(d.id), onFavorite: () => library.toggleFavorite(d.id)),
                    ),
                  SectionHeader(
                    'Recent activity',
                    action: TextButton(onPressed: widget.onShowActivity, child: const Text('See all')),
                  ),
                  if (session != null && session.connected) const Text('A live activity feed is not available in this version.') else if (events.isEmpty) const Text('Nothing yet.'),
                  for (final e in (session != null && session.connected ? const <ActivityEvent>[] : events).take(2))
                    Padding(
                      padding: const EdgeInsets.only(bottom: Space.s),
                      child: AppCard(
                        child: Row(
                          children: [
                            const IconTile(Icons.bolt_rounded, tone: Tone.neutral, size: 36),
                            const SizedBox(width: Space.m),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(e.title, style: theme.textTheme.titleSmall),
                                  Text(e.detail, style: theme.textTheme.bodySmall),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                ],
              );
            },
          );
        },
      ),
    );
  }
}

/// Equal-width cards that fill the row: two on a phone, up to four on a wider screen.
class _HeadlineGrid extends StatelessWidget {
  const _HeadlineGrid(this.headlines);
  final List<_Headline> headlines;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, box) {
      final fit = box.maxWidth >= Breakpoint.medium ? 4 : (box.maxWidth >= 280 ? 2 : 1);
      final perRow = headlines.length < fit ? headlines.length : fit;
      Widget card(_Headline h) => AppCard(
        key: ValueKey('headline-${h.from}'),
        child: KpiTile(label: h.label, value: h.value, caption: h.from),
      );
      return Column(
        children: [
          for (var i = 0; i < headlines.length; i += perRow) ...[
            if (i > 0) const SizedBox(height: Space.m),
            IntrinsicHeight(
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  for (var k = 0; k < perRow; k++) ...[if (k > 0) const SizedBox(width: Space.m), Expanded(child: i + k < headlines.length ? card(headlines[i + k]) : const SizedBox.shrink())],
                ],
              ),
            ),
          ],
        ],
      );
    },
  );
}
