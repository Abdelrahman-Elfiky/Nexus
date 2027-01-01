/// The Nexus theme: one function that turns the tokens into every Material component's look, so no screen styles a control by itself.
library;

import 'package:material_ui/material_ui.dart';

import 'tokens.dart';

ThemeData nexusTheme(Brightness brightness) {
  final dark = brightness == Brightness.dark;
  final p = dark ? Palette.dark : Palette.light;
  final scheme = ColorScheme.fromSeed(seedColor: p.accent, brightness: brightness).copyWith(
    primary: p.accent,
    onPrimary: p.onAccent,
    primaryContainer: p.accentSoft,
    onPrimaryContainer: p.accent,
    secondary: p.muted,
    secondaryContainer: p.subtle,
    onSecondaryContainer: p.ink,
    tertiaryContainer: p.accentSoft,
    onTertiaryContainer: p.accent,
    surface: p.background,
    onSurface: p.ink,
    onSurfaceVariant: p.muted,
    surfaceContainerLowest: p.card,
    surfaceContainerLow: p.card,
    surfaceContainer: p.card,
    surfaceContainerHigh: p.card,
    surfaceContainerHighest: p.subtle,
    outline: p.muted,
    outlineVariant: p.outline,
    error: p.bad,
    errorContainer: p.badSoft,
    onErrorContainer: p.bad,
    shadow: p.shadow,
    surfaceTint: Colors.transparent,
  );

  final base = ThemeData(useMaterial3: true, colorScheme: scheme, brightness: brightness);
  const tabular = [FontFeature.tabularFigures()];
  final t = base.textTheme.apply(bodyColor: p.ink, displayColor: p.ink);
  final text = t.copyWith(
    displaySmall: t.displaySmall?.copyWith(fontSize: 34, fontWeight: FontWeight.w700, letterSpacing: -1.0, height: 1.1, fontFeatures: tabular),
    headlineMedium: t.headlineMedium?.copyWith(fontSize: 28, fontWeight: FontWeight.w700, letterSpacing: -0.7, height: 1.15),
    headlineSmall: t.headlineSmall?.copyWith(fontSize: 22, fontWeight: FontWeight.w700, letterSpacing: -0.4),
    titleLarge: t.titleLarge?.copyWith(fontSize: 19, fontWeight: FontWeight.w700, letterSpacing: -0.3),
    titleMedium: t.titleMedium?.copyWith(fontSize: 16, fontWeight: FontWeight.w600, letterSpacing: -0.15),
    titleSmall: t.titleSmall?.copyWith(fontSize: 14, fontWeight: FontWeight.w600, letterSpacing: -0.05),
    bodyLarge: t.bodyLarge?.copyWith(fontSize: 16, height: 1.45),
    bodyMedium: t.bodyMedium?.copyWith(fontSize: 14.5, height: 1.42),
    bodySmall: t.bodySmall?.copyWith(fontSize: 12.5, height: 1.38, color: p.muted),
    labelLarge: t.labelLarge?.copyWith(fontSize: 14, fontWeight: FontWeight.w600, letterSpacing: 0),
    labelMedium: t.labelMedium?.copyWith(fontSize: 12.5, fontWeight: FontWeight.w600),
    labelSmall: t.labelSmall?.copyWith(fontSize: 11, fontWeight: FontWeight.w700, letterSpacing: 0.3),
  );

  final hairline = BorderSide(color: p.outline);
  final controlShape = RoundedRectangleBorder(borderRadius: BorderRadius.circular(Corner.m));
  const minButton = Size(kTouchTarget, kTouchTarget);
  OutlineInputBorder field(Color color, [double width = 1]) => OutlineInputBorder(
    borderRadius: BorderRadius.circular(Corner.m),
    borderSide: BorderSide(color: color, width: width),
  );

  return base.copyWith(
    scaffoldBackgroundColor: p.background,
    canvasColor: p.card,
    extensions: [p],
    textTheme: text,
    primaryTextTheme: text,
    splashFactory: InkSparkle.splashFactory,
    dividerTheme: DividerThemeData(color: p.outline, thickness: 1, space: 1),
    pageTransitionsTheme: const PageTransitionsTheme(builders: {TargetPlatform.android: FadeForwardsPageTransitionsBuilder()}),
    appBarTheme: AppBarTheme(
      backgroundColor: p.background,
      foregroundColor: p.ink,
      surfaceTintColor: Colors.transparent,
      scrolledUnderElevation: 0,
      elevation: 0,
      centerTitle: false,
      titleSpacing: Space.l,
      titleTextStyle: text.titleLarge,
    ),
    cardTheme: CardThemeData(
      color: p.card,
      elevation: 0,
      margin: EdgeInsets.zero,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Corner.l), side: hairline),
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: p.card,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      height: 68,
      indicatorColor: p.accentSoft,
      indicatorShape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Corner.pill)),
      iconTheme: WidgetStateProperty.resolveWith((s) => IconThemeData(size: 24, color: s.contains(WidgetState.selected) ? p.accent : p.muted)),
      labelTextStyle: WidgetStateProperty.resolveWith(
        (s) => text.labelSmall!.copyWith(
          fontSize: 11.5,
          letterSpacing: 0.1,
          color: s.contains(WidgetState.selected) ? p.ink : p.muted,
          fontWeight: s.contains(WidgetState.selected) ? FontWeight.w700 : FontWeight.w600,
        ),
      ),
    ),
    navigationRailTheme: NavigationRailThemeData(
      backgroundColor: p.card,
      indicatorColor: p.accentSoft,
      selectedIconTheme: IconThemeData(color: p.accent),
      unselectedIconTheme: IconThemeData(color: p.muted),
      selectedLabelTextStyle: text.labelMedium?.copyWith(color: p.ink),
      unselectedLabelTextStyle: text.labelMedium?.copyWith(color: p.muted),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: minButton,
        padding: const EdgeInsets.symmetric(horizontal: Space.xl),
        shape: controlShape,
        textStyle: text.labelLarge,
        backgroundColor: p.accent,
        foregroundColor: p.onAccent,
        disabledBackgroundColor: p.subtle,
        disabledForegroundColor: p.muted.withValues(alpha: 0.6),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        minimumSize: minButton,
        padding: const EdgeInsets.symmetric(horizontal: Space.xl),
        shape: controlShape,
        textStyle: text.labelLarge,
        foregroundColor: p.ink,
        side: BorderSide(color: p.outline.withValues(alpha: 1), width: 1.2),
        disabledForegroundColor: p.muted.withValues(alpha: 0.6),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(minimumSize: minButton, shape: controlShape, textStyle: text.labelLarge, foregroundColor: p.accent),
    ),
    iconButtonTheme: IconButtonThemeData(
      style: IconButton.styleFrom(minimumSize: minButton, foregroundColor: p.ink),
    ),
    segmentedButtonTheme: SegmentedButtonThemeData(
      style: SegmentedButton.styleFrom(
        minimumSize: const Size(0, kTouchTarget),
        shape: controlShape,
        side: hairline,
        backgroundColor: p.card,
        foregroundColor: p.muted,
        selectedBackgroundColor: p.accentSoft,
        selectedForegroundColor: p.accent,
        textStyle: text.labelLarge,
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: p.card,
      isDense: true,
      contentPadding: const EdgeInsets.symmetric(horizontal: Space.l, vertical: Space.m + 2),
      hintStyle: text.bodyMedium?.copyWith(color: p.muted),
      labelStyle: text.bodyMedium?.copyWith(color: p.muted),
      floatingLabelStyle: text.labelMedium?.copyWith(color: p.accent),
      prefixIconColor: p.muted,
      border: field(p.outline),
      enabledBorder: field(p.outline),
      focusedBorder: field(p.accent, 1.6),
      errorBorder: field(p.bad),
      focusedErrorBorder: field(p.bad, 1.6),
      disabledBorder: field(p.outline.withValues(alpha: 0.6)),
    ),
    chipTheme: ChipThemeData(
      backgroundColor: p.card,
      selectedColor: p.accentSoft,
      disabledColor: p.subtle,
      side: hairline,
      shape: const StadiumBorder(),
      labelStyle: text.labelMedium?.copyWith(color: p.ink),
      secondaryLabelStyle: text.labelMedium?.copyWith(color: p.accent),
      checkmarkColor: p.accent,
      padding: const EdgeInsets.symmetric(horizontal: Space.xs, vertical: Space.xs),
      showCheckmark: false,
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: p.card,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Corner.xl), side: hairline),
      titleTextStyle: text.titleLarge,
      contentTextStyle: text.bodyMedium,
      actionsPadding: const EdgeInsets.fromLTRB(Space.l, 0, Space.l, Space.l),
    ),
    bottomSheetTheme: BottomSheetThemeData(
      backgroundColor: p.card,
      surfaceTintColor: Colors.transparent,
      showDragHandle: true,
      dragHandleColor: p.outline,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(Corner.xl))),
    ),
    snackBarTheme: SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      backgroundColor: dark ? p.subtle : p.ink,
      contentTextStyle: text.bodyMedium?.copyWith(color: dark ? p.ink : p.card),
      actionTextColor: dark ? p.accent : p.accentSoft,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Corner.m)),
      insetPadding: const EdgeInsets.all(Space.l),
    ),
    listTileTheme: ListTileThemeData(
      iconColor: p.muted,
      textColor: p.ink,
      contentPadding: const EdgeInsets.symmetric(horizontal: Space.l),
      minVerticalPadding: Space.m,
    ),
    progressIndicatorTheme: ProgressIndicatorThemeData(color: p.accent, linearTrackColor: p.subtle, circularTrackColor: Colors.transparent, linearMinHeight: 8, refreshBackgroundColor: p.card),
    tooltipTheme: TooltipThemeData(
      decoration: BoxDecoration(color: p.ink, borderRadius: BorderRadius.circular(Corner.s)),
      textStyle: text.labelMedium?.copyWith(color: p.card),
    ),
    dataTableTheme: DataTableThemeData(
      headingRowColor: WidgetStatePropertyAll(p.subtle),
      headingTextStyle: text.labelMedium?.copyWith(color: p.muted, letterSpacing: 0.2),
      dataTextStyle: text.bodyMedium?.copyWith(fontFeatures: tabular),
      dividerThickness: 1,
      dataRowMinHeight: 44,
      dataRowMaxHeight: 52,
      horizontalMargin: Space.m,
      columnSpacing: Space.xl,
    ),
    popupMenuTheme: PopupMenuThemeData(
      color: p.card,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Corner.m), side: hairline),
    ),
    scrollbarTheme: ScrollbarThemeData(thumbColor: WidgetStatePropertyAll(p.muted.withValues(alpha: 0.45)), radius: const Radius.circular(Corner.pill), thickness: const WidgetStatePropertyAll(3)),
  );
}
