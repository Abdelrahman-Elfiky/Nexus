/// The builders for the twelve NDS 2 widget types.
library;

import 'package:material_ui/material_ui.dart';

import '../../../design/components.dart';
import '../../../design/tokens.dart';
import '../../model/dashboard.dart';
import '../charts.dart';
import '../format.dart';
import '../registry.dart';
import 'sideways_scroll.dart';

const _maxRows = 50;

Widget _note(BuildContext context, String text, {bool error = false}) => Text(text, style: TextStyle(color: error ? Palette.of(context).bad : Palette.of(context).muted));

/// Shows the error or empty state of a binding, otherwise hands the rows to [draw].
Widget _withRows(BuildContext context, DataWidget spec, RenderContext render, Widget Function(List<Map<String, Object?>> rows) draw) {
  final result = render.data.results[spec.data];
  if (result == null || result.error != null) return _note(context, 'Data unavailable (${result?.error ?? 'missing'})', error: true);
  if (result.rows.isEmpty) return _note(context, 'No data');
  final body = draw(result.rows);
  return result.truncated ? Column(crossAxisAlignment: CrossAxisAlignment.start, children: [body, _note(context, 'Only the first rows are shown.')]) : body;
}

double _num(Object? v) => v is num && v.isFinite ? v.toDouble() : 0;

WidgetRegistry defaultRegistry() {
  final registry = WidgetRegistry();

  registry.register<MetricWidget>(
    'metric',
    (context, spec, render) => _withRows(context, spec, render, (rows) {
      final value = rows.first[spec.field];
      return FittedBox(
        fit: BoxFit.scaleDown,
        alignment: Alignment.centerLeft,
        child: Text(value is num ? formatNumber(value, spec.format) : formatValue(value), style: Theme.of(context).textTheme.displaySmall?.copyWith(fontWeight: FontWeight.w700)),
      );
    }),
  );

  registry.register<ChartWidget>(
    'chart',
    (context, spec, render) => _withRows(
      context,
      spec,
      render,
      (rows) => ChartView(spec: spec, rows: rows, height: render.expanded ? 360 : 190, onSelect: spec.setControl == null ? null : (v) => render.select(spec.setControl, v)),
    ),
  );

  registry.register<TableWidget>(
    'table',
    (context, spec, render) => _withRows(
      context,
      spec,
      render,
      (rows) => SidewaysScroll(
        child: DataTable(
          // Tighter than the Material default so a few columns fit a phone; wider tables scroll.
          horizontalMargin: Space.s,
          columnSpacing: Space.l,
          headingRowHeight: 40,
          showCheckboxColumn: false,
          columns: [for (final c in spec.columns) DataColumn(label: Text(c), numeric: rows.first[c] is num)],
          rows: [
            for (final r in rows.take(render.expanded ? rows.length : _maxRows))
              DataRow(
                onSelectChanged: spec.setControl == null ? null : (_) => render.select(spec.setControl, '${r[spec.columns.first]}'),
                cells: [for (final c in spec.columns) DataCell(Text(formatValue(r[c])))],
              ),
          ],
        ),
      ),
    ),
  );

  registry.register<ListDataWidget>(
    'list',
    (context, spec, render) => _withRows(
      context,
      spec,
      render,
      (rows) => Column(
        children: [
          for (final r in rows.take(_maxRows))
            ListTile(
              contentPadding: EdgeInsets.zero,
              dense: true,
              title: Text(formatValue(r[spec.primary])),
              subtitle: spec.secondary == null ? null : Text(formatValue(r[spec.secondary])),
              onTap: spec.setControl == null ? null : () => render.select(spec.setControl, '${r[spec.primary]}'),
            ),
        ],
      ),
    ),
  );

  registry.register<StatusWidget>(
    'status',
    (context, spec, render) => _withRows(context, spec, render, (rows) {
      return Wrap(
        spacing: Space.s,
        runSpacing: Space.s,
        children: [
          for (final r in rows.take(_maxRows))
            Builder(
              builder: (context) {
                final ok = spec.okValues.contains('${r[spec.field]}');
                final name = r.entries.where((e) => e.key != spec.field && e.value is String).map((e) => formatValue(e.value)).firstOrNull ?? '';
                // Icon and text carry the state, so colour is never the only signal.
                return StatusPill('$name ${formatValue(r[spec.field])}'.trim(), tone: ok ? Tone.good : Tone.bad, icon: ok ? Icons.check_circle : Icons.warning_rounded);
              },
            ),
        ],
      );
    }),
  );

  registry.register<ProgressWidget>(
    'progress',
    (context, spec, render) => _withRows(context, spec, render, (rows) {
      final value = _num(rows.first[spec.field]);
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('${formatNumber(value)} of ${formatNumber(spec.max)}', style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: Space.s),
          LinearProgressIndicator(value: spec.max <= 0 ? 0 : (value / spec.max).clamp(0, 1), minHeight: 10, borderRadius: BorderRadius.circular(Corner.s), semanticsLabel: spec.title),
        ],
      );
    }),
  );

  Widget feed(BuildContext context, List<Map<String, Object?>> rows, String time, String text, String? severity) => Column(
    children: [
      for (final r in rows.take(_maxRows))
        Padding(
          padding: const EdgeInsets.symmetric(vertical: Space.xs),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SizedBox(width: 92, child: _note(context, formatValue(r[time]))),
              Expanded(child: Text(formatValue(r[text]))),
              if (severity != null) Text(formatValue(r[severity]), style: Theme.of(context).textTheme.labelMedium),
            ],
          ),
        ),
    ],
  );

  registry.register<TimelineWidget>('timeline', (context, spec, render) => _withRows(context, spec, render, (rows) => feed(context, rows, spec.time, spec.label, null)));
  registry.register<EventFeedWidget>('eventFeed', (context, spec, render) => _withRows(context, spec, render, (rows) => feed(context, rows, spec.time, spec.message, spec.severity)));

  registry.register<TextWidget>('text', (context, spec, render) => Text.rich(_markdown(spec.markdown)));

  Widget control(BuildContext context, ControlWidget spec, RenderContext render) {
    final c = render.dashboard.control(spec.control);
    if (c == null) return _note(context, 'Unknown control', error: true);
    final options = switch (c.type) {
      ControlType.dateRange => const {'24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days', '1y': 'Last year', 'all': 'All time'},
      ControlType.toggle => const {'': 'Any', 'true': 'On', 'false': 'Off'},
      ControlType.select => {'': 'All', for (final o in c.options) o: o},
    };
    final current = render.data.controls[c.id] ?? '';
    return DropdownButtonFormField<String>(
      key: ValueKey('control-${c.id}-$current'),
      initialValue: options.containsKey(current) ? current : null,
      isExpanded: true,
      decoration: InputDecoration(labelText: c.label, border: const OutlineInputBorder(), isDense: true),
      items: [for (final e in options.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
      onChanged: (v) => render.onControl(c.id, v == null || v.isEmpty ? null : v),
    );
  }

  registry.register<ControlWidget>('filter', control);
  registry.register<ControlWidget>('dateRange', control);

  // Actions need server authorization and confirmation, which do not exist yet: never pretend to run one.
  registry.register<ActionWidget>(
    'action',
    (context, spec, render) => Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        FilledButton.tonal(onPressed: null, child: Text(spec.label)),
        const SizedBox(height: Space.xs),
        _note(context, 'Actions are not available in this version.'),
      ],
    ),
  );

  return registry;
}

/// The restricted markdown NDS allows: bold, and links shown as their text (nothing opens).
TextSpan _markdown(String source) {
  final spans = <TextSpan>[];
  final pattern = RegExp(r'\*\*([^*]+)\*\*|\[([^\]]+)\]\([^)]*\)');
  var at = 0;
  for (final m in pattern.allMatches(source)) {
    if (m.start > at) spans.add(TextSpan(text: source.substring(at, m.start)));
    spans.add(
      TextSpan(
        text: m.group(1) ?? m.group(2),
        style: m.group(1) != null ? const TextStyle(fontWeight: FontWeight.w700) : null,
      ),
    );
    at = m.end;
  }
  spans.add(TextSpan(text: source.substring(at)));
  return TextSpan(children: spans);
}
