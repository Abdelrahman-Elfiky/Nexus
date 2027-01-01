// The Nexus identity, drawn entirely as vectors (no raster, no font): the connected-N symbol and the NEXUS wordmark.
// The same geometry produces the launcher icon, splash, SVG files (tools/brand_assets_gen_test.dart) and every in-app use.
import 'package:flutter/widgets.dart';

import 'tokens.dart';

/// Brand colours. The app UI uses [Palette]; these are for the symbol and the launcher icon only.
abstract final class Brand {
  static const indigo = Color(0xFF4F46E5);
  static const indigoDeep = Color(0xFF3730A3);
  static const indigoLight = Color(0xFF8B8FFF); // the symbol on dark backgrounds
  static const spark = Color(0xFF22D3EE); // the "insight" node
  static const sparkOnLight = Color(0xFF0891B2);
  static const white = Color(0xFFFFFFFF);
}

/// The symbol: four data nodes joined into an N, the last one lit. Drawn in a 100 x 100 box.
class NexusMarkPainter extends CustomPainter {
  const NexusMarkPainter({required this.line, required this.spark, this.node});

  /// Colour of the strokes and nodes; [spark] colours the highlighted node. For a monochrome mark pass the same colour for both.
  final Color line, spark;
  final Color? node;

  static const _pts = [Offset(22, 78), Offset(22, 22), Offset(78, 78), Offset(78, 22)];

  @override
  void paint(Canvas canvas, Size size) {
    final s = size.shortestSide / 100;
    canvas.save();
    canvas.translate((size.width - 100 * s) / 2, (size.height - 100 * s) / 2);
    canvas.scale(s);
    final stroke = Paint()
      ..color = line
      ..style = PaintingStyle.stroke
      ..strokeWidth = 8
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    canvas.drawPath(
      Path()
        ..moveTo(_pts[0].dx, _pts[0].dy)
        ..lineTo(_pts[1].dx, _pts[1].dy)
        ..lineTo(_pts[2].dx, _pts[2].dy)
        ..lineTo(_pts[3].dx, _pts[3].dy),
      stroke,
    );
    final fill = Paint()..color = node ?? line;
    for (var i = 0; i < 3; i++) {
      canvas.drawCircle(_pts[i], 9, fill);
    }
    canvas.drawCircle(_pts[3], 12, Paint()..color = spark);
    canvas.restore();
  }

  @override
  bool shouldRepaint(NexusMarkPainter old) => old.line != line || old.spark != spark || old.node != node;
}

/// SVG path data of the wordmark letters, one string per letter, in a 56-unit-high box, drawn as 7-unit round-capped strokes.
const wordmarkLetters = <(double, String)>[
  (0, 'M5 53 L5 3 L35 53 L35 3'), // N
  (52, 'M30 3 L5 3 L5 53 L30 53 M5 28 L25 28'), // E
  (96, 'M5 3 L35 53 M35 3 L5 53'), // X
  (142, 'M5 3 L5 33 C5 59 35 59 35 33 L35 3'), // U
  (188, 'M33 12 C33 5 27 3 19 3 C11 3 5 7 5 14 C5 22 12 25 19 28 C27 31 33 34 33 42 C33 49 27 53 19 53 C11 53 5 50 5 42'), // S
];
const wordmarkWidth = 228.0, wordmarkHeight = 56.0, wordmarkStroke = 7.0;

Path wordmarkPath() {
  final path = Path();
  for (final (dx, d) in wordmarkLetters) {
    final t = d.split(' ');
    var i = 0;
    while (i < t.length) {
      final c = t[i++];
      double n() => double.parse(t[i++]);
      if (c.startsWith('M')) {
        path.moveTo(dx + double.parse(c.substring(1)), n());
      } else if (c.startsWith('L')) {
        path.lineTo(dx + double.parse(c.substring(1)), n());
      } else if (c.startsWith('C')) {
        final x1 = double.parse(c.substring(1)), y1 = n(), x2 = n(), y2 = n(), x3 = n(), y3 = n();
        path.cubicTo(dx + x1, y1, dx + x2, y2, dx + x3, y3);
      }
    }
  }
  return path;
}

class NexusWordmarkPainter extends CustomPainter {
  const NexusWordmarkPainter(this.color);
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final s = size.height / wordmarkHeight;
    canvas.save();
    canvas.scale(s);
    canvas.drawPath(
      wordmarkPath(),
      Paint()
        ..color = color
        ..style = PaintingStyle.stroke
        ..strokeWidth = wordmarkStroke
        ..strokeCap = StrokeCap.round
        ..strokeJoin = StrokeJoin.round,
    );
    canvas.restore();
  }

  @override
  bool shouldRepaint(NexusWordmarkPainter old) => old.color != color;
}

/// The symbol, coloured for the current theme (indigo on light, soft indigo on dark) unless [monochrome] is given.
class NexusMark extends StatelessWidget {
  const NexusMark({super.key, this.size = 32, this.monochrome});
  final double size;
  final Color? monochrome;

  @override
  Widget build(BuildContext context) {
    final dark = Palette.of(context).background.computeLuminance() < 0.2;
    final line = monochrome ?? (dark ? Brand.indigoLight : Brand.indigo);
    final spark = monochrome ?? (dark ? Brand.spark : Brand.sparkOnLight);
    return Semantics(
      label: 'Nexus',
      image: true,
      child: ExcludeSemantics(
        child: CustomPaint(
          size: Size.square(size),
          painter: NexusMarkPainter(line: line, spark: spark),
        ),
      ),
    );
  }
}

/// Symbol plus wordmark. [height] is the height of both.
class NexusLogo extends StatelessWidget {
  const NexusLogo({super.key, this.height = 28, this.monochrome});
  final double height;
  final Color? monochrome;

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Semantics(
      label: 'Nexus',
      image: true,
      child: ExcludeSemantics(
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            NexusMark(size: height * 1.25, monochrome: monochrome),
            SizedBox(width: height * 0.3),
            CustomPaint(size: Size(height * wordmarkWidth / wordmarkHeight * 0.62, height * 0.62), painter: NexusWordmarkPainter(monochrome ?? p.ink)),
          ],
        ),
      ),
    );
  }
}
