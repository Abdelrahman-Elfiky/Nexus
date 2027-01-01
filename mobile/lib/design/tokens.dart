/// Design tokens: the single source for spacing, shape, motion and colour. Screens use these names and never write their own numbers or colours.
library;

import 'package:material_ui/material_ui.dart';

/// A 4-point spacing scale.
abstract final class Space {
  static const xxs = 2.0, xs = 4.0, s = 8.0, m = 12.0, l = 16.0, xl = 24.0, xxl = 32.0, huge = 48.0;
}

/// Corner radii. Cards use [l], controls [m], pills and chips [pill].
abstract final class Corner {
  static const xs = 6.0, s = 10.0, m = 12.0, l = 18.0, xl = 24.0, pill = 999.0;
}

/// Motion: short, calm, and always the same curve, so nothing in the app feels like it belongs to another app.
abstract final class Motion {
  static const fast = Duration(milliseconds: 140), base = Duration(milliseconds: 220), slow = Duration(milliseconds: 420);
  static const curve = Curves.easeOutCubic;
}

/// The smallest size anything tappable may have (Material and WCAG touch-target guidance).
const kTouchTarget = 48.0;

/// Screen-width breakpoints that pick the NDS layout class.
abstract final class Breakpoint {
  static const medium = 600.0, wide = 1000.0;
}

/// Nexus colour roles, light and dark. Chart and status colours are semantic: a screen asks for `good`, `warn` or `accent`, never for a hex value.
/// The categorical series order is colour-blind validated; do not reorder or cycle it.
class Palette extends ThemeExtension<Palette> {
  const Palette({
    required this.series,
    required this.good,
    required this.bad,
    required this.grid,
    required this.muted,
    required this.card,
    required this.outline,
    required this.background,
    required this.subtle,
    required this.ink,
    required this.accent,
    required this.onAccent,
    required this.accentSoft,
    required this.goodSoft,
    required this.badSoft,
    required this.warn,
    required this.warnSoft,
    required this.shadow,
  });
  final List<Color> series;

  /// Status colours (and their soft backgrounds): used together with an icon or a word, never alone.
  final Color good, bad, warn, goodSoft, badSoft, warnSoft;

  /// Chart grid lines, secondary text, card surface, hairlines.
  final Color grid, muted, card, outline;

  /// Page background, a slightly recessed surface (inputs, table headers, tracks), and primary text.
  final Color background, subtle, ink;

  /// The one accent (selection, primary actions, links), its text colour, and its soft tint.
  final Color accent, onAccent, accentSoft;

  /// Colour of card shadows (very low alpha).
  final Color shadow;

  static const light = Palette(
    series: [Color(0xFF257DE0), Color(0xFFF47230), Color(0xFF00B894), Color(0xFFF2A600), Color(0xFFEE7FAC), Color(0xFF008A17), Color(0xFF6A4CE2), Color(0xFFEC4647)],
    good: Color(0xFF0F7B3F),
    bad: Color(0xFFC62828),
    warn: Color(0xFFA85A00),
    goodSoft: Color(0xFFE6F4EC),
    badSoft: Color(0xFFFCEAEA),
    warnSoft: Color(0xFFFDF0DC),
    grid: Color(0xFFE6E8EE),
    muted: Color(0xFF5A6171),
    card: Color(0xFFFFFFFF),
    outline: Color(0xFFE4E6EC),
    background: Color(0xFFF6F7F9),
    subtle: Color(0xFFF0F1F5),
    ink: Color(0xFF12151C),
    accent: Color(0xFF4F46E5),
    onAccent: Color(0xFFFFFFFF),
    accentSoft: Color(0xFFEEEFFF),
    shadow: Color(0x14101828),
  );

  static const dark = Palette(
    series: [Color(0xFF338CED), Color(0xFFE76624), Color(0xFF00A888), Color(0xFFD28E05), Color(0xFFE24D8B), Color(0xFF0AAC23), Color(0xFF9887EF), Color(0xFFEB6263)],
    good: Color(0xFF4CC38A),
    bad: Color(0xFFFF8A80),
    warn: Color(0xFFF2B35A),
    goodSoft: Color(0xFF12291F),
    badSoft: Color(0xFF331A1A),
    warnSoft: Color(0xFF30230F),
    grid: Color(0xFF272C37),
    muted: Color(0xFFA3AAB8),
    card: Color(0xFF14171E),
    outline: Color(0xFF262B36),
    background: Color(0xFF0B0D12),
    subtle: Color(0xFF1B1F28),
    ink: Color(0xFFECEEF3),
    accent: Color(0xFF8E96FF),
    onAccent: Color(0xFF0B0D12),
    accentSoft: Color(0xFF1E2145),
    shadow: Color(0x66000000),
  );

  static Palette of(BuildContext context) => Theme.of(context).extension<Palette>() ?? light;

  @override
  Palette copyWith() => this;

  @override
  Palette lerp(Palette? other, double t) => other == null || t < 0.5 ? this : other;
}
