import 'package:material_ui/material_ui.dart';

import '../../../app/scope.dart';
import '../../../core/load_state.dart';
import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../../../nds/render/dashboard_view.dart';
import '../application/viewer_controller.dart';

class ViewerScreen extends StatefulWidget {
  const ViewerScreen({super.key, required this.id, required this.title});
  final String id;
  final String title;

  @override
  State<ViewerScreen> createState() => _ViewerScreenState();
}

class _ViewerScreenState extends State<ViewerScreen> {
  ViewerController? _controller;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final scope = AppScope.of(context);
    _controller ??= ViewerController(scope.dashboards, widget.id, controls: scope.library.controls.putIfAbsent(widget.id, () => {}))..load();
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
          ListenableBuilder(
            listenable: scope.library,
            builder: (context, _) => IconButton(
              tooltip: 'Favorite',
              icon: Icon(scope.library.favorites.contains(widget.id) ? Icons.star_rounded : Icons.star_outline_rounded),
              onPressed: () => scope.library.toggleFavorite(widget.id),
            ),
          ),
          IconButton(tooltip: 'Refresh', icon: const Icon(Icons.refresh), onPressed: controller.load),
        ],
      ),
      body: SafeArea(
        child: ListenableBuilder(
          listenable: controller,
          builder: (context, _) => switch (controller.status) {
            LoadStatus.loading => const Center(child: CircularProgressIndicator()),
            LoadStatus.empty => const StateMessage(icon: Icons.widgets_outlined, title: 'Empty dashboard', body: 'It has no components yet.'),
            LoadStatus.offline => StateMessage(icon: Icons.cloud_off, title: 'You are offline', body: 'Connect to load this dashboard.', actionLabel: 'Try again', onAction: controller.load),
            LoadStatus.error => StateMessage(icon: Icons.error_outline, title: 'Cannot show this dashboard', body: controller.message ?? '', actionLabel: 'Try again', onAction: controller.load),
            LoadStatus.ready => Column(children: [
                if (controller.notice != null) NoticeBar(icon: Icons.cloud_off, text: controller.notice!),
                if (controller.notice == null && controller.stale) const NoticeBar(icon: Icons.schedule, text: 'This data may be out of date. Refresh to update.'),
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
                        child: Wrap(spacing: Space.s, crossAxisAlignment: WrapCrossAlignment.center, children: [
                          const DemoBadge(),
                          Text('Synthetic data, saved ${controller.data!.generatedAt.toIso8601String().substring(0, 10)}. Revision ${controller.dashboard!.revision}.',
                              style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Palette.of(context).muted)),
                        ]),
                      ),
                    ),
                  ),
                ),
              ]),
          },
        ),
      ),
    );
  }
}
