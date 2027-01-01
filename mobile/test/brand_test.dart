// The Nexus identity: drawn as vectors, readable on both themes, and no default Flutter branding is left in the Android project or the UI.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/design/brand.dart';
import 'package:nexus_mobile/design/theme.dart';

double _contrast(Color a, Color b) {
  final la = a.computeLuminance(), lb = b.computeLuminance();
  final hi = la > lb ? la : lb, lo = la > lb ? lb : la;
  return (hi + 0.05) / (lo + 0.05);
}

void main() {
  // Writes a brand sheet for review (light, dark, monochrome, sizes) when NEXUS_SHOTS_DIR is set.
  testWidgets('brand sheet', (tester) async {
    final dir = Platform.environment['NEXUS_SHOTS_DIR'];
    if (dir == null) return;
    final key = GlobalKey();
    Widget panel(Brightness b, Color? mono) => Theme(
      data: nexusTheme(b),
      child: Builder(
        builder: (c) => Container(
          color: Theme.of(c).scaffoldBackgroundColor,
          padding: const EdgeInsets.all(16),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              NexusLogo(height: 44, monochrome: mono),
              const SizedBox(width: 24),
              NexusLogo(height: 22, monochrome: mono),
              const SizedBox(width: 24),
              NexusMark(size: 48, monochrome: mono),
              const SizedBox(width: 12),
              NexusMark(size: 24, monochrome: mono),
              const SizedBox(width: 12),
              NexusMark(size: 16, monochrome: mono),
            ],
          ),
        ),
      ),
    );
    await tester.binding.setSurfaceSize(const Size(900, 560));
    await tester.pumpWidget(
      Directionality(
        textDirection: TextDirection.ltr,
        child: RepaintBoundary(
          key: key,
          child: Column(children: [panel(Brightness.light, null), panel(Brightness.dark, null), panel(Brightness.light, const Color(0xFF12151C))]),
        ),
      ),
    );
    await tester.runAsync(() async {
      final img = await (key.currentContext!.findRenderObject()! as RenderRepaintBoundary).toImage(pixelRatio: 2);
      final data = await img.toByteData(format: ui.ImageByteFormat.png);
      File('$dir/brand-sheet.png')
        ..createSync(recursive: true)
        ..writeAsBytesSync(data!.buffer.asUint8List());
    });
  });

  testWidgets('the logo and the symbol render in both themes without errors', (tester) async {
    for (final b in [Brightness.light, Brightness.dark]) {
      await tester.pumpWidget(
        MaterialApp(
          theme: nexusTheme(b),
          home: const Scaffold(
            body: Center(child: Column(children: [NexusLogo(height: 34), NexusLogo(height: 16), NexusMark(size: 24)])),
          ),
        ),
      );
      expect(tester.takeException(), isNull);
      expect(find.bySemanticsLabel('Nexus'), findsWidgets);
    }
  });

  test('the symbol keeps WCAG graphical-object contrast (3:1) against both backgrounds', () {
    expect(_contrast(Brand.indigo, const Color(0xFFF6F7F9)), greaterThan(3));
    expect(_contrast(Brand.sparkOnLight, const Color(0xFFF6F7F9)), greaterThan(3));
    expect(_contrast(Brand.indigoLight, const Color(0xFF0B0D12)), greaterThan(3));
    expect(_contrast(Brand.spark, const Color(0xFF0B0D12)), greaterThan(3));
    expect(_contrast(Brand.white, const Color(0xFF4338CA)), greaterThan(3), reason: 'the launcher symbol on the icon background');
  });

  test('every launcher density has its own icon, adaptive layers and the Android project names Nexus', () {
    const res = 'android/app/src/main/res';
    for (final d in ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
      for (final f in ['ic_launcher', 'ic_launcher_foreground', 'ic_launcher_monochrome']) {
        final file = File('$res/mipmap-$d/$f.png');
        expect(file.existsSync(), isTrue, reason: '$d $f');
        expect(file.lengthSync(), greaterThan(300));
      }
    }
    expect(File('$res/mipmap-anydpi-v26/ic_launcher.xml').readAsStringSync(), allOf(contains('adaptive-icon'), contains('monochrome')));
    expect(File('$res/drawable-nodpi/splash_mark.png').existsSync() && File('$res/drawable-night-nodpi/splash_mark.png').existsSync(), isTrue);
    expect(File('$res/drawable/launch_background.xml').readAsStringSync(), contains('splash_mark'));
    expect(File('android/app/src/main/AndroidManifest.xml').readAsStringSync(), allOf(contains('android:label="Nexus"'), contains('@mipmap/ic_launcher')));
  });

  test('no default Flutter logo is used in the UI code', () {
    for (final f in Directory('lib').listSync(recursive: true).whereType<File>().where((f) => f.path.endsWith('.dart'))) {
      expect(f.readAsStringSync().contains('FlutterLogo'), isFalse, reason: f.path);
    }
  });
}
