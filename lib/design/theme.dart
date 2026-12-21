import 'package:material_ui/material_ui.dart';

import 'tokens.dart';

ThemeData nexusTheme(Brightness brightness) {
  final dark = brightness == Brightness.dark;
  final palette = dark ? Palette.dark : Palette.light;
  final scheme = ColorScheme.fromSeed(seedColor: const Color(0xFF3346C9), brightness: brightness).copyWith(surface: dark ? const Color(0xFF0E1116) : const Color(0xFFF5F6FA));
  final base = ThemeData(useMaterial3: true, colorScheme: scheme);
  return base.copyWith(
    scaffoldBackgroundColor: scheme.surface,
    extensions: [palette],
    textTheme: base.textTheme.copyWith(
      headlineMedium: base.textTheme.headlineMedium?.copyWith(fontWeight: FontWeight.w700, letterSpacing: -0.5),
      titleLarge: base.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700, letterSpacing: -0.2),
      titleMedium: base.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600),
    ),
    appBarTheme: AppBarTheme(backgroundColor: scheme.surface, surfaceTintColor: Colors.transparent, centerTitle: false),
    cardTheme: CardThemeData(
      color: palette.card,
      elevation: 0,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Corner.m), side: BorderSide(color: palette.outline)),
    ),
    navigationBarTheme: NavigationBarThemeData(backgroundColor: palette.card, surfaceTintColor: Colors.transparent, height: 68),
    chipTheme: base.chipTheme.copyWith(shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Corner.s))),
  );
}
