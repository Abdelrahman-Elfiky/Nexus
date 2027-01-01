// Release API configuration: a build's backend address is a build-time value; a release build without a valid https one shows an error and NEVER demo data.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/app/backend_config.dart';
import 'package:nexus_mobile/app/config_error_app.dart';

void main() {
  group('BackendConfig.resolve', () {
    test('debug keeps the development workflow: empty means this machine, loopback http and https are accepted', () {
      expect(BackendConfig.resolve(debug: true, origin: '').ok, isTrue);
      expect(BackendConfig.resolve(debug: true, origin: '').origin, '');
      expect(BackendConfig.resolve(debug: true, origin: 'http://localhost:8787').ok, isTrue);
      expect(BackendConfig.resolve(debug: true, origin: 'https://nexus.example').origin, 'https://nexus.example');
    });

    test('debug with an invalid address is an error, not a silent default', () {
      for (final bad in ['not a url', 'http://nexus.example', 'ftp://x.example', 'https://u:p@nexus.example', 'https://nexus.example/path', 'https://nexus.example?x=1']) {
        expect(BackendConfig.resolve(debug: true, origin: bad).ok, isFalse, reason: bad);
      }
    });

    test('release needs a valid https origin: the configured one is used as given', () {
      final r = BackendConfig.resolve(debug: false, origin: ' https://nexus.example ');
      expect(r.ok, isTrue);
      expect(r.origin, 'https://nexus.example');
      expect(BackendConfig.resolve(debug: false, origin: 'https://nexus.example:8443').ok, isTrue);
    });

    test('release with a missing, plain-http (even loopback) or malformed origin fails safely with a clear message', () {
      for (final bad in ['', '   ', 'http://localhost:8787', 'http://nexus.example', 'nexus.example', 'https://', 'https://nexus.example/mcp', 'https://u:p@nexus.example']) {
        final r = BackendConfig.resolve(debug: false, origin: bad);
        expect(r.ok, isFalse, reason: 'origin "$bad"');
        expect(r.origin, isNull);
        expect(r.error, contains('NEXUS_API_ORIGIN'));
      }
    });
  });

  testWidgets('a configuration error shows the message and no dashboards, no demo, no sign-in', (tester) async {
    final r = BackendConfig.resolve(debug: false, origin: '');
    await tester.pumpWidget(ConfigErrorApp(message: r.error!));
    expect(find.byKey(const Key('config-error-title')), findsOneWidget);
    expect(find.textContaining('NEXUS_API_ORIGIN'), findsOneWidget);
    expect(find.textContaining('demo', findRichText: true), findsNothing);
    expect(find.byType(Scaffold), findsOneWidget);
  });

  test('no temporary hostname or tunnel address is compiled into the app', () {
    for (final f in Directory('lib').listSync(recursive: true).whereType<File>().where((f) => f.path.endsWith('.dart'))) {
      final text = f.readAsStringSync();
      expect(text.contains('trycloudflare'), isFalse, reason: f.path);
      expect(RegExp('https://[a-z0-9-]+\\.(trycloudflare|ngrok)').hasMatch(text), isFalse, reason: f.path);
    }
  });
}
