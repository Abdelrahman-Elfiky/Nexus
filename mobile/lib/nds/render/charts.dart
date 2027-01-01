/// Charts drawn with CustomPainter: no charting package.
library;

import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import '../../design/tokens.dart';
import '../model/dashboard.dart';
import 'format.dart';

const _maxPoints = 200;
const _maxSlices = 6;

double _number(Object? v) => v is num && v.isFinite ? v.toDouble() : 0;

class ChartView extends StatefulWidget {
  const ChartView({super.key, required this.spec, required this.rows, this.height = 190, this.onSelect});
  final ChartWidget spec;
  final List<Map<String, Object?>> rows;
  final double height;

  /// Called with the x value of the tapped mark.
  final ValueChanged<String>? onSelect;

  @override
  State<ChartView> createState() => _ChartViewState();
}

class _ChartViewState extends State<ChartView> {
  int? _selected;

  @override
  void didUpdateWidget(ChartView old) {
    super.didUpdateWidget(old);
    if (old.rows != widget.rows) _selected = null;
  }

  @override
  Widget build(BuildContext context) {
    final palette = Palette.of(context);
    final spec = widget.spec;
    final rows = widget.rows.take(_maxPoints).toList();
    final small = Theme.of(context).textTheme.labelSmall!.copyWith(color: palette.muted);
    if (spec.kind == ChartKind.pie) return _pie(context, rows, palette);

    final series = spec.y.take(palette.series.length).toList();
    final selected = _selected != null && _selected! < rows.length ? _selected : null;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (series.length > 1) _Legend([for (var i = 0; i < series.length; i++) (palette.series[i], series[i])]),
      Text(
        selected == null ? 'Tap the chart to read a value' : '${formatValue(rows[selected][spec.x])}  ·  ${series.map((s) => formatValue(rows[selected][s])).join('  ·  ')}',
        style: small,
      ),
      const SizedBox(height: Space.s),
      LayoutBuilder(builder: (context, box) {
        return Semantics(
          label: '${spec.kind.name} chart, ${spec.title ?? spec.id}, ${rows.length} points',
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTapDown: (details) {
              final plot = box.maxWidth - _CartesianPainter.gutter;
              final i = ((details.localPosition.dx - _CartesianPainter.gutter) / plot * rows.length).floor().clamp(0, rows.length - 1);
              setState(() => _selected = i);
              widget.onSelect?.call('${rows[i][spec.x]}');
            },
            child: CustomPaint(
              size: Size(box.maxWidth, widget.height),
              painter: _CartesianPainter(spec: spec, rows: rows, series: series, palette: palette, label: small, selected: selected),
            ),
          ),
        );
      }),
    ]);
  }

  Widget _pie(BuildContext context, List<Map<String, Object?>> rows, Palette palette) {
    final value = widget.spec.y.first;
    // Colours are never reused: everything past the sixth slice is folded into "Other".
    final head = rows.length > _maxSlices ? rows.take(_maxSlices - 1) : rows;
    final parts = <(String, double)>[for (final r in head) (formatValue(r[widget.spec.x]), math.max(0, _number(r[value])))];
    if (rows.length > _maxSlices) parts.add(('Other', rows.skip(_maxSlices - 1).fold(0.0, (a, r) => a + math.max(0, _number(r[value])))));
    final total = parts.fold(0.0, (a, p) => a + p.$2);
    if (total <= 0) return const Text('No data');
    return Column(children: [
      Semantics(label: 'pie chart, ${widget.spec.title ?? widget.spec.id}', child: CustomPaint(size: Size.square(widget.height), painter: _PiePainter([for (final p in parts) p.$2 / total], palette))),
      const SizedBox(height: Space.m),
      _Legend([for (var i = 0; i < parts.length; i++) (palette.series[i], '${parts[i].$1}  ${formatNumber(parts[i].$2)} (${(parts[i].$2 / total * 100).round()}%)')]),
    ]);
  }
}

class _Legend extends StatelessWidget {
  const _Legend(this.items);
  final List<(Color, String)> items;

  @override
  Widget build(BuildContext context) => Wrap(spacing: Space.l, runSpacing: Space.xs, children: [
        for (final (color, label) in items)
          Row(mainAxisSize: MainAxisSize.min, children: [
            Container(width: 10, height: 10, decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(3))),
            const SizedBox(width: Space.xs),
            Flexible(child: Text(label, style: Theme.of(context).textTheme.labelMedium)),
          ]),
      ]);
}

class _CartesianPainter extends CustomPainter {
  _CartesianPainter({required this.spec, required this.rows, required this.series, required this.palette, required this.label, required this.selected});
  final ChartWidget spec;
  final List<Map<String, Object?>> rows;
  final List<String> series;
  final Palette palette;
  final TextStyle label;
  final int? selected;

  static const gutter = 40.0;
  static const _axis = 18.0;

  @override
  void paint(Canvas canvas, Size size) {
    final values = [for (final r in rows) for (final s in series) _number(r[s])];
    final top = math.max(0.0, values.reduce(math.max)), bottom = math.min(0.0, values.reduce(math.min));
    final span = top - bottom == 0 ? 1.0 : top - bottom;
    final height = size.height - _axis;
    final step = (size.width - gutter) / rows.length;
    double y(double v) => 4 + (top - v) / span * (height - 4);
    double x(int i) => gutter + step * i + step / 2;

    final line = Paint()
      ..color = palette.grid
      ..strokeWidth = 1;
    for (final v in {top, bottom + span / 2, bottom}) {
      canvas.drawLine(Offset(gutter, y(v)), Offset(size.width, y(v)), line);
      _text(canvas, compactNumber(v), Offset(0, y(v) - 7), gutter - 4);
    }
    if (selected != null) {
      canvas.drawRect(Rect.fromLTWH(gutter + step * selected!, 0, step, height), Paint()..color = palette.grid.withValues(alpha: 0.6));
    }

    for (var k = 0; k < series.length; k++) {
      final color = palette.series[k];
      if (spec.kind == ChartKind.bar) {
        final width = math.max(1.0, step * 0.7 / series.length - 2);
        for (var i = 0; i < rows.length; i++) {
          final v = _number(rows[i][series[k]]);
          final left = x(i) - step * 0.35 + (width + 2) * k;
          final rect = Rect.fromLTRB(left, math.min(y(v), y(0)), left + width, math.max(y(v), y(0)));
          const round = Radius.circular(4);
          canvas.drawRRect(v >= 0 ? RRect.fromRectAndCorners(rect, topLeft: round, topRight: round) : RRect.fromRectAndCorners(rect, bottomLeft: round, bottomRight: round), Paint()..color = color);
        }
        continue;
      }
      final path = Path();
      for (var i = 0; i < rows.length; i++) {
        final p = Offset(x(i), y(_number(rows[i][series[k]])));
        i == 0 ? path.moveTo(p.dx, p.dy) : path.lineTo(p.dx, p.dy);
      }
      if (spec.kind == ChartKind.area) {
        final fill = Path.from(path)
          ..lineTo(x(rows.length - 1), y(0))
          ..lineTo(x(0), y(0))
          ..close();
        canvas.drawPath(fill, Paint()..color = color.withValues(alpha: 0.18));
      }
      canvas.drawPath(
          path,
          Paint()
            ..color = color
            ..style = PaintingStyle.stroke
            ..strokeWidth = 2);
      if (selected != null) canvas.drawCircle(Offset(x(selected!), y(_number(rows[selected!][series[k]]))), 4, Paint()..color = color);
    }

    final every = math.max(1, (rows.length / math.max(1, (size.width - gutter) ~/ 76)).ceil());
    for (var i = 0; i < rows.length; i += every) {
      var text = formatValue(rows[i][spec.x]);
      if (RegExp(r'^\d{4}-\d\d-\d\d$').hasMatch(text)) text = text.substring(5);
      final width = math.min(step * every, 72.0);
      _text(canvas, text, Offset(x(i) - width / 2, height + 4), width, center: true);
    }
  }

  void _text(Canvas canvas, String text, Offset at, double width, {bool center = false}) {
    final painter = TextPainter(
      text: TextSpan(text: text, style: label),
      textDirection: TextDirection.ltr,
      textAlign: center ? TextAlign.center : TextAlign.left,
      maxLines: 1,
      ellipsis: '…',
    )..layout(minWidth: width, maxWidth: width);
    painter.paint(canvas, at);
    painter.dispose();
  }

  @override
  bool shouldRepaint(_CartesianPainter old) => old.rows != rows || old.selected != selected || old.palette != palette || old.spec != spec;
}

class _PiePainter extends CustomPainter {
  _PiePainter(this.shares, this.palette);
  final List<double> shares;
  final Palette palette;

  @override
  void paint(Canvas canvas, Size size) {
    final rect = Offset.zero & size;
    var start = -math.pi / 2;
    for (var i = 0; i < shares.length; i++) {
      final sweep = shares[i] * 2 * math.pi;
      canvas.drawArc(rect, start, sweep, true, Paint()..color = palette.series[i]);
      // A 2px gap in the card colour separates neighbouring slices.
      if (shares[i] < 0.999) {
        canvas.drawArc(
            rect,
            start,
            sweep,
            true,
            Paint()
              ..color = palette.card
              ..style = PaintingStyle.stroke
              ..strokeWidth = 2);
      }
      start += sweep;
    }
  }

  @override
  bool shouldRepaint(_PiePainter old) => old.shares != shares || old.palette != palette;
}
