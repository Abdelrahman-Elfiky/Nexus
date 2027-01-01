/// Design tokens: one place for spacing, shape and colour.
library;

import 'package:material_ui/material_ui.dart';

abstract final class Space {
  static const xs = 4.0, s = 8.0, m = 12.0, l = 16.0, xl = 24.0, xxl = 32.0;
}

abstract final class Corner {
  static const s = 8.0, m = 14.0, l = 20.0;
}

/// Screen-width breakpoints that pick the NDS layout class.
abstract final class Breakpoint {
  static const medium = 600.0, wide = 1000.0;
}

/// Chart and status colours. The categorical order is colour-blind validated; do not reorder or cycle it.
class Palette extends ThemeExtension<Palette> {
  const Palette({required this.series, required this.good, required this.bad, required this.grid, required this.muted, required this.card, required this.outline});
  final List<Color> series;
  final Color good, bad, grid, muted, card, outline;

  static const light = Palette(
    series: [Color(0xFF257DE0), Color(0xFFF47230), Color(0xFF00B894), Color(0xFFF2A600), Color(0xFFEE7FAC), Color(0xFF008A17), Color(0xFF6A4CE2), Color(0xFFEC4647)],
    good: Color(0xFF0A7D2C),
    bad: Color(0xFFC62828),
    grid: Color(0xFFE3E6EC),
    muted: Color(0xFF5E6472),
    card: Color(0xFFFFFFFF),
    outline: Color(0xFFE6E8EF),
  );

  static const dark = Palette(
    series: [Color(0xFF338CED), Color(0xFFE76624), Color(0xFF00A888), Color(0xFFD28E05), Color(0xFFE24D8B), Color(0xFF0AAC23), Color(0xFF9887EF), Color(0xFFEB6263)],
    good: Color(0xFF4CC38A),
    bad: Color(0xFFFF8A80),
    grid: Color(0xFF2A2F3A),
    muted: Color(0xFFA3A9B7),
    card: Color(0xFF171B23),
    outline: Color(0xFF262C38),
  );

  static Palette of(BuildContext context) => Theme.of(context).extension<Palette>() ?? light;

  @override
  Palette copyWith() => this;

  @override
  Palette lerp(Palette? other, double t) => other == null || t < 0.5 ? this : other;
}
