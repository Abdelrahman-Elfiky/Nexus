/// Which builder draws which NDS widget type. The renderer knows nothing about where data came from.
library;

import 'package:material_ui/material_ui.dart';

import '../model/dashboard.dart';

class RenderContext {
  const RenderContext({required this.dashboard, required this.data, required this.onControl, this.expanded = false});
  final NdsDashboard dashboard;
  final DashboardData data;

  /// Sets a control; `null` clears it.
  final void Function(String controlId, String? value) onControl;

  /// True on the full-screen view of one widget.
  final bool expanded;

  /// Cross-filtering: only a value the target control actually offers is applied.
  void select(String? controlId, String value) {
    final control = controlId == null ? null : dashboard.control(controlId);
    if (control != null && control.options.contains(value)) onControl(control.id, value);
  }
}

typedef WidgetBuilderFn = Widget Function(BuildContext context, NdsWidget spec, RenderContext render);

class WidgetRegistry {
  final Map<String, WidgetBuilderFn> _builders = {};

  /// Registers or replaces the builder for one type. Each builder receives only specs of that type.
  void register<T extends NdsWidget>(String type, Widget Function(BuildContext, T, RenderContext) builder) {
    _builders[type] = (context, spec, render) => builder(context, spec as T, render);
  }

  Set<String> get types => _builders.keys.toSet();

  Widget build(BuildContext context, NdsWidget spec, RenderContext render) {
    final builder = _builders[spec.type];
    if (builder != null) return builder(context, spec, render);
    final name = spec is UnsupportedWidget ? spec.originalType : spec.type;
    return Text('This version of Nexus cannot show “$name” components.');
  }
}
