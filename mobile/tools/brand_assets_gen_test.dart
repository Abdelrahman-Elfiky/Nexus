// Regenerates the Nexus brand files from the vector geometry in lib/design/brand.dart:
//   flutter test tools/brand_assets_gen_test.dart
// Writes the Android launcher/splash PNGs under android/app/src/main/res and the SVG + 512px icon under assets/brand.
// It is a generator, not a check: it runs only when asked for by path.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/painting.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/design/brand.dart';

const _res = 'android/app/src/main/res';

Future<void> _png(String path, int px, void Function(Canvas c, double s) draw) async {
  final rec = ui.PictureRecorder();
  final canvas = Canvas(rec);
  draw(canvas, px.toDouble());
  final img = await rec.endRecording().toImage(px, px);
  final data = await img.toByteData(format: ui.ImageByteFormat.png);
  File(path)
    ..createSync(recursive: true)
    ..writeAsBytesSync(data!.buffer.asUint8List());
}

void _mark(Canvas c, double box, double at, Color line, Color spark) {
  c.save();
  c.translate(at, at);
  NexusMarkPainter(line: line, spark: spark).paint(c, Size.square(box));
  c.restore();
}

void _tile(Canvas c, double s) {
  final rrect = RRect.fromRectAndRadius(Rect.fromLTWH(0, 0, s, s), Radius.circular(s * 0.22));
  c.drawRRect(rrect, Paint()..shader = ui.Gradient.linear(Offset.zero, Offset(s, s), [Brand.indigo, Brand.indigoDeep]));
  _mark(c, s * 0.64, s * 0.18, Brand.white, Brand.spark);
}

String _markSvg(String line, String spark) =>
    '<g fill="none" stroke="$line" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 78 L22 22 L78 78 L78 22"/></g>'
    '<circle cx="22" cy="78" r="9" fill="$line"/><circle cx="22" cy="22" r="9" fill="$line"/><circle cx="78" cy="78" r="9" fill="$line"/><circle cx="78" cy="22" r="12" fill="$spark"/>';

String _wordSvg(String color, double x, double y, double scale) {
  final d = wordmarkLetters.map((l) => '<path transform="translate(${l.$1} 0)" d="${l.$2}"/>').join();
  return '<g transform="translate($x $y) scale($scale)" fill="none" stroke="$color" stroke-width="$wordmarkStroke" stroke-linecap="round" stroke-linejoin="round">$d</g>';
}

String _svg(double w, double h, String body, {String? bg}) =>
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w.toStringAsFixed(0)} ${h.toStringAsFixed(0)}" width="${w.toStringAsFixed(0)}" height="${h.toStringAsFixed(0)}" role="img" aria-label="Nexus">'
    '${bg ?? ''}$body</svg>\n';

String _logoSvg(String line, String spark, String word) {
  const s = 0.886;
  final body = '${_markSvg(line, spark)}${_wordSvg(word, 124, (100 - wordmarkHeight * s) / 2, s)}';
  return _svg(124 + wordmarkWidth * s, 100, body);
}

void main() {
  testWidgets('generate Nexus brand assets', (tester) async {
    await tester.runAsync(() async {
      // Legacy launcher icons (pre-Android 8): the full rounded tile.
      for (final e in {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}.entries) {
        await _png('$_res/mipmap-${e.key}/ic_launcher.png', e.value, _tile);
      }
      // Adaptive icon layers (108dp canvas; the symbol stays inside the 66dp safe zone) and the themed (monochrome) layer.
      for (final e in {'mdpi': 108, 'hdpi': 162, 'xhdpi': 216, 'xxhdpi': 324, 'xxxhdpi': 432}.entries) {
        await _png('$_res/mipmap-${e.key}/ic_launcher_foreground.png', e.value, (c, s) => _mark(c, s * 0.56, s * 0.22, Brand.white, Brand.spark));
        await _png('$_res/mipmap-${e.key}/ic_launcher_monochrome.png', e.value, (c, s) => _mark(c, s * 0.56, s * 0.22, Brand.white, Brand.white));
      }
      // Splash symbol: indigo on the light splash, soft indigo on the dark one.
      await _png('$_res/drawable-nodpi/splash_mark.png', 256, (c, s) => _mark(c, s, 0, Brand.indigo, Brand.sparkOnLight));
      await _png('$_res/drawable-night-nodpi/splash_mark.png', 256, (c, s) => _mark(c, s, 0, Brand.indigoLight, Brand.spark));
      // Store / reference icon.
      await _png('assets/brand/nexus-app-icon-512.png', 512, _tile);
    });

    const tile =
        '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4F46E5"/><stop offset="1" stop-color="#3730A3"/></linearGradient></defs><rect width="100" height="100" rx="22" fill="url(#g)"/>';
    final files = <String, String>{
      'nexus-app-icon.svg': _svg(100, 100, '<g transform="translate(18 18) scale(.64)">${_markSvg('#FFFFFF', '#22D3EE')}</g>', bg: tile),
      'nexus-mark-light.svg': _svg(100, 100, _markSvg('#4F46E5', '#0891B2')),
      'nexus-mark-dark.svg': _svg(100, 100, _markSvg('#8B8FFF', '#22D3EE')),
      'nexus-mark-mono.svg': _svg(100, 100, _markSvg('#12151C', '#12151C')),
      'nexus-logo-light.svg': _logoSvg('#4F46E5', '#0891B2', '#12151C'),
      'nexus-logo-dark.svg': _logoSvg('#8B8FFF', '#22D3EE', '#F2F3F7'),
      'nexus-logo-mono.svg': _logoSvg('#12151C', '#12151C', '#12151C'),
    };
    for (final e in files.entries) {
      File('assets/brand/${e.key}')
        ..createSync(recursive: true)
        ..writeAsStringSync(e.value);
    }
  });
}
