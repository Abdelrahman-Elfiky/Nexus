// The contract between the Dart ports and the native side. Android implements it in MainActivity.kt; an iOS build must implement exactly the same
// channel (docs/IOS-READINESS.md). These tests pin the method names, argument names and failure behavior, so a native implementation has a spec
// and neither side can drift without a test failing. The native side is a TEST DOUBLE here: nothing about Android or iOS itself is verified.
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/features/auth/data/platform_ports.dart';
import 'package:nexus_mobile/features/datasources/domain/data_source.dart' show PickFailure;

const _channel = MethodChannel('app.nexus.nexus_mobile/auth');

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final calls = <MethodCall>[];
  Object? Function(MethodCall)? answer;

  setUp(() {
    calls.clear();
    answer = null;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(_channel, (call) async {
      calls.add(call);
      return answer?.call(call);
    });
  });
  tearDown(() => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(_channel, null));

  test('the vault uses vaultRead / vaultWrite / vaultClear with a named slot', () async {
    const v = PlatformTokenVault();
    answer = (c) => c.method == 'vaultRead' ? 'stored' : null;
    expect(await v.read('tokens'), 'stored');
    await v.write('tokens', 'value');
    await v.clear('tokens');
    expect([for (final c in calls) c.method], ['vaultRead', 'vaultWrite', 'vaultClear']);
    expect(calls[0].arguments, {'slot': 'tokens'});
    expect(calls[1].arguments, {'slot': 'tokens', 'value': 'value'});
    expect(calls[2].arguments, {'slot': 'tokens'});
  });

  test('an unreadable vault is "signed out", never an error; a failed clear is harmless; a failed write is reported', () async {
    const v = PlatformTokenVault();
    answer = (c) => throw PlatformException(code: 'keystore');
    expect(await v.read('tokens'), isNull);
    await v.clear('tokens');
    await expectLater(v.write('tokens', 'x'), throwsA(isA<PlatformException>()), reason: 'a token that was not saved must not look saved');
  });

  test('the browser is asked to open https addresses only, with the argument named url', () async {
    const b = PlatformBrowser();
    answer = (c) => true;
    expect(await b.open(Uri.parse('https://example.test/authorize?x=1')), isTrue);
    expect(calls.single.method, 'open');
    expect(calls.single.arguments, {'url': 'https://example.test/authorize?x=1'});
    calls.clear();
    for (final bad in ['http://example.test/', 'app.nexus.mobile://oauth2redirect', 'file:///etc/passwd', 'javascript:alert(1)']) {
      expect(await b.open(Uri.parse(bad)), isFalse, reason: bad);
    }
    expect(calls, isEmpty, reason: 'nothing but https ever reaches the native side');
  });

  test('a redirect waiting from before the app ran comes through takeRedirect; a pushed one comes through "redirect"', () async {
    final r = PlatformRedirects();
    answer = (c) => c.method == 'takeRedirect' ? 'app.nexus.mobile://oauth2redirect?code=c&state=s' : null;
    expect((await r.takePending())!.scheme, 'app.nexus.mobile');
    answer = (c) => null;
    expect(await r.takePending(), isNull);
    final got = r.redirects.first;
    await TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.handlePlatformMessage(
      _channel.name,
      _channel.codec.encodeMethodCall(const MethodCall('redirect', 'app.nexus.mobile://oauth2redirect?code=c&state=s')),
      (_) {},
    );
    expect((await got).host, 'oauth2redirect');
  });

  test('the CSV picker uses pickCsv and expects {name, bytes}; "too_large" is the one code the user hears about', () async {
    const p = PlatformCsvPicker();
    answer = (c) => {
      'name': 'a.csv',
      'bytes': Uint8List.fromList([97, 44, 98]),
    };
    final f = (await p.pick())!;
    expect([f.name, f.bytes.length], ['a.csv', 3]);
    expect(calls.single.method, 'pickCsv');
    answer = (c) => throw PlatformException(code: 'too_large');
    await expectLater(p.pick(), throwsA(isA<PickFailure>().having((e) => e.message, 'message', contains('2 MB'))));
  });
}
