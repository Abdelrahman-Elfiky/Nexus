import 'package:material_ui/material_ui.dart';

import '../../../design/load_failure.dart';
import '../../../core/failure_text.dart';

import '../../../app/scope.dart';
import '../../../core/load_state.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../../../nds/render/dashboard_view.dart';
import '../application/viewer_controller.dart';
import '../domain/dashboard_repository.dart';

class ViewerScreen extends StatefulWidget {
  const ViewerScreen({super.key, required this.id, required this.title, this.live = false, this.repository, this.bottom, this.badgeLabel, this.badgeText});
  final String id;
  final String title;

  /// True when the dashboard comes from the development backend rather than the bundled demo.
  final bool live;

  /// A proposal preview reads from its own repository and is not a library item: no favorite star, no library controls state.
  final DashboardRepository? repository;

  /// A bar under the dashboard (the decision bar of a proposal).
  final Widget? bottom;
  final String? badgeLabel;
  final String? badgeText;

  @override
  State<ViewerScreen> createState() => _ViewerScreenState();
}

class _ViewerScreenState extends State<ViewerScreen> {
  ViewerController? _controller;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final scope = AppScope.of(context);
    _controller ??= ViewerController(widget.repository ?? scope.dashboards, widget.id, controls: scope.library.controls.putIfAbsent(widget.id, () => {}))..load();
  }

  @override
  void dispose() {
    _controller?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final controller = _controller!;
    final scope = AppScope.of(context);
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.title),
        actions: [
          if (widget.repository == null)
            ListenableBuilder(
              listenable: scope.library,
              builder: (context, _) => IconButton(
                tooltip: 'Favorite',
                icon: Icon(
                  scope.library.favorites.contains(widget.id) ? Icons.star_rounded : Icons.star_outline_rounded,
                  color: scope.library.favorites.contains(widget.id) ? Palette.of(context).warn : null,
                ),
                onPressed: () => scope.library.toggleFavorite(widget.id),
              ),
            ),
          IconButton(tooltip: 'Refresh', icon: const Icon(Icons.refresh_rounded), onPressed: controller.load),
        ],
      ),
      bottomNavigationBar: widget.bottom,
      body: SafeArea(
        child: ListenableBuilder(
          listenable: controller,
          builder: (context, _) => switch (controller.status) {
            LoadStatus.loading => const LoadingState(label: 'Loading dashboard', cards: 2),
            LoadStatus.empty => const StateMessage(icon: Icons.widgets_rounded, title: 'Empty dashboard', body: 'It has no components yet.'),
            LoadStatus.offline => LoadFailureState(offline: true, title: 'Cannot reach Nexus', message: controller.message ?? offlineFallback, onRetry: controller.load),
            LoadStatus.error => LoadFailureState(
              title: 'Cannot show this dashboard',
              message: controller.message ?? 'The dashboard could not be loaded.',
              needsSignIn: controller.needsSignIn,
              onRetry: controller.load,
            ),
            LoadStatus.ready => Column(
              children: [
                if (controller.notice != null)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(Space.l, 0, Space.l, Space.s),
                    child: NoticeBar(icon: Icons.cloud_off, tone: Tone.warn, text: controller.notice!),
                  ),
                if (controller.notice == null && controller.stale)
                  const Padding(
                    padding: EdgeInsets.fromLTRB(Space.l, 0, Space.l, Space.s),
                    child: NoticeBar(icon: Icons.schedule, tone: Tone.warn, text: 'This data may be out of date. Refresh to update.'),
                  ),
                Expanded(
                  child: RefreshIndicator(
                    onRefresh: controller.load,
                    child: DashboardView(
                      dashboard: controller.dashboard!,
                      data: controller.data!,
                      registry: scope.registry,
                      onControl: controller.setControl,
                      header: Padding(
                        padding: const EdgeInsets.only(bottom: Space.m),
                        child: Wrap(
                          spacing: Space.s,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            DemoBadge(label: widget.badgeLabel ?? (widget.live ? 'LIVE' : 'DEMO DATA')),
                            Text(
                              widget.badgeText ??
                                  (widget.live
                                      ? 'Your data, read from Nexus at ${controller.data!.generatedAt.toIso8601String().substring(11, 16)}. Revision ${controller.dashboard!.revision}.'
                                      : 'Synthetic data, saved ${controller.data!.generatedAt.toIso8601String().substring(0, 10)}. Revision ${controller.dashboard!.revision}.'),
                              style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Palette.of(context).muted),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          },
        ),
      ),
    );
  }
}
