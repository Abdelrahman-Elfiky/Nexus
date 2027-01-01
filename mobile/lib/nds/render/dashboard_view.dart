import 'package:material_ui/material_ui.dart';

import '../../design/components.dart';
import '../../design/tokens.dart';
import '../model/dashboard.dart';
import 'registry.dart';

LayoutClass layoutFor(double width) => width >= Breakpoint.wide
    ? LayoutClass.wide
    : width >= Breakpoint.medium
        ? LayoutClass.medium
        : LayoutClass.compact;

/// Draws a whole dashboard using the layout the definition declares for this width.
class DashboardView extends StatelessWidget {
  const DashboardView({super.key, required this.dashboard, required this.data, required this.registry, required this.onControl, this.header});
  final NdsDashboard dashboard;
  final DashboardData data;
  final WidgetRegistry registry;
  final void Function(String controlId, String? value) onControl;
  final Widget? header;

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, box) {
        final size = layoutFor(box.maxWidth);
        final rows = dashboard.rows(size);
        return ListView.builder(
          padding: const EdgeInsets.all(Space.l),
          itemCount: rows.length + 1,
          itemBuilder: (context, i) {
            if (i == 0) return header ?? const SizedBox.shrink();
            final row = rows[i - 1];
            // On a phone, rows are never squeezed side by side, whatever the definition says.
            final stack = size == LayoutClass.compact;
            final cards = [for (final w in row) _card(context, w)];
            return Padding(
              padding: const EdgeInsets.only(bottom: Space.m),
              child: stack
                  ? Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                      for (var k = 0; k < cards.length; k++) ...[if (k > 0) const SizedBox(height: Space.m), cards[k]],
                    ])
                  : Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      for (var k = 0; k < cards.length; k++) ...[if (k > 0) const SizedBox(width: Space.m), Expanded(child: cards[k])],
                    ]),
            );
          },
        );
      });

  Widget _card(BuildContext context, NdsWidget spec) {
    final render = RenderContext(dashboard: dashboard, data: data, onControl: onControl);
    final expandable = spec is ChartWidget || spec is TableWidget;
    if (spec is ControlWidget) return KeyedSubtree(key: ValueKey('widget-${spec.id}'), child: registry.build(context, spec, render));
    return AppCard(
      key: ValueKey('widget-${spec.id}'),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        if (spec.title != null || expandable)
          Row(children: [
            Expanded(child: Text(spec.title ?? '', style: Theme.of(context).textTheme.titleMedium)),
            if (expandable)
              IconButton(
                tooltip: 'Full screen',
                visualDensity: VisualDensity.compact,
                icon: const Icon(Icons.open_in_full, size: 18),
                onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => _FullScreen(spec: spec, dashboard: dashboard, data: data, registry: registry))),
              ),
          ]),
        if (spec.description != null) Padding(padding: const EdgeInsets.only(bottom: Space.s), child: Text(spec.description!, style: TextStyle(color: Palette.of(context).muted))),
        registry.build(context, spec, render),
      ]),
    );
  }
}

class _FullScreen extends StatelessWidget {
  const _FullScreen({required this.spec, required this.dashboard, required this.data, required this.registry});
  final NdsWidget spec;
  final NdsDashboard dashboard;
  final DashboardData data;
  final WidgetRegistry registry;

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(spec.title ?? dashboard.title)),
        body: SafeArea(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(Space.l),
            // A read-only look at the current data; filtering happens on the dashboard.
            child: registry.build(context, spec, RenderContext(dashboard: dashboard, data: data, onControl: (_, _) {}, expanded: true)),
          ),
        ),
      );
}
