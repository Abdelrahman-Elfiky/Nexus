import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/features/auth/application/native_auth_controller.dart';
import 'package:nexus_mobile/features/auth/data/clerk_native_auth.dart';
import 'package:nexus_mobile/features/auth/domain/auth_ports.dart';
import 'package:nexus_mobile/features/auth/domain/native_auth.dart';
import 'package:nexus_mobile/features/auth/domain/token_set.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

import 'native_auth_fakes.dart';

void main() {
  persistorTests();
  late FakeService svc;
  late DevSessionController session;
  late List<String> backendSignOuts;
  Future<Identity> Function(String) who = (t) async => const Identity(userId: 'u', orgId: 'org_a', role: 'editor');

  NativeAuthController make() => NativeAuthController(service: svc, session: session, whoAmI: (t) => who(t), backendSignOut: (t) async => backendSignOuts.add(t));

  setUp(() {
    svc = FakeService();
    session = DevSessionController(_NoBackend());
    backendSignOuts = [];
    who = (t) async => const Identity(userId: 'u', orgId: 'org_a', role: 'editor');
  });

  test('sign-in: the backend decides who this is, then credentials are adopted as a real sign-in', () async {
    final c = make();
    await c.signIn('a@b.co', 'correct horse');
    expect(c.signedIn, isTrue);
    expect(c.identity!.orgId, 'org_a');
    expect(session.viaOAuth, isTrue);
    expect(c.error, isNull);
  });

  test('the password goes to the service only; nothing else holds it', () async {
    final c = make();
    await c.signIn('a@b.co', 'hunter2hunter2');
    expect(svc.passwordSeen, 'hunter2hunter2');
    expect(c.toString().contains('hunter2'), isFalse);
    expect(c.error, isNull);
  });

  test('a refusal from Clerk shows its message and signs nobody in', () async {
    svc.failNext = const NativeAuthException('Password is incorrect.');
    final c = make();
    await c.signIn('a@b.co', 'x');
    expect(c.signedIn, isFalse);
    expect(c.error, 'Password is incorrect.');
    expect(session.viaOAuth, isFalse);
  });

  test('sign-up needs an emailed code; the code completes it', () async {
    final c = make();
    await c.signUp('new@b.co', 'longenough1');
    expect(c.step, NativeStep.needsCode);
    expect(c.signedIn, isFalse);
    await c.submitCode('424242');
    expect(c.signedIn, isTrue);
  });

  test('a wrong code keeps the code step and shows the error', () async {
    final c = make();
    await c.signUp('new@b.co', 'longenough1');
    svc.failNext = const NativeAuthException('Incorrect code.');
    await c.submitCode('000000');
    expect(c.step, NativeStep.needsCode);
    expect(c.error, 'Incorrect code.');
  });

  test('password reset: request a code, then set a new password and be signed in', () async {
    final c = make();
    await c.startPasswordReset('a@b.co');
    expect(c.step, NativeStep.resetCode);
    await c.finishPasswordReset('123456', 'brandnewpass1');
    expect(c.signedIn, isTrue);
  });

  test('a Clerk account that Nexus rejects is signed out again and told why', () async {
    who = (t) async => throw const BackendFailure(FailureKind.forbidden, 'no');
    final c = make();
    await c.signIn('a@b.co', 'password1');
    expect(c.signedIn, isFalse);
    expect(c.error, contains('not a member'));
    expect(svc.calls, contains('signOut'));
    expect(session.viaOAuth, isFalse);
  });

  test('sign-out: backend session ended, Clerk session ended, credentials gone', () async {
    final c = make();
    await c.signIn('a@b.co', 'password1');
    await c.signOut();
    expect(backendSignOuts, ['tok-1']);
    expect(svc.calls, contains('signOut'));
    expect(c.signedIn, isFalse);
    expect(session.viaOAuth, isFalse);
  });

  test('refresh mints a new token and adopts it; a refusal by the backend refreshes once, then ends the sign-in', () async {
    final c = NativeAuthController(service: svc, session: session, whoAmI: (t) => who(t), backendSignOut: (t) async {}, refreshEvery: const Duration(milliseconds: 20));
    var n = 0;
    svc.token = () => 'tok-${++n}';
    await c.signIn('a@b.co', 'password1');
    await Future<void>.delayed(const Duration(milliseconds: 70));
    expect(n, greaterThan(1), reason: 'the timer asked Clerk for fresh tokens');
    expect(c.signedIn, isTrue);
    svc.token = () => null; // Clerk no longer has a session
    session.sessionRejected();
    await Future<void>.delayed(const Duration(milliseconds: 40));
    expect(c.signedIn, isFalse);
    expect(c.error, contains('Sign in again'));
    c.dispose();
  });

  test('restore at start confirms a remembered Clerk session with the backend before trusting it', () async {
    svc.startAs(NativeStep.signedIn);
    final c = make();
    await c.restore();
    expect(c.signedIn, isTrue);
    expect(session.viaOAuth, isTrue);
  });
}

class _NoBackend extends Fake implements DevBackend {}

class _StrictVault implements TokenVault {
  final data = <String, String>{};
  void _check(String s) {
    // Mirrors MainActivity.slot(): anything else is refused with "secure store not available".
    if (!RegExp(r'^[A-Za-z0-9._]{1,48}$').hasMatch(s)) throw StateError('bad slot $s');
  }

  @override
  Future<String?> read(String slot) async {
    _check(slot);
    return data[slot];
  }

  @override
  Future<void> write(String slot, String value) async {
    _check(slot);
    data[slot] = value;
  }

  @override
  Future<void> clear(String slot) async {
    _check(slot);
    data.remove(slot);
  }
}

void persistorTests() {
  test("Clerk's persisted keys map to vault-legal slots and values survive as the shapes Clerk reads back", () async {
    final p = VaultPersistor(_StrictVault());
    for (final k in [r'$client', r'$env', 'client', 'clientToken', 'sessionId']) {
      await p.write(k, k.startsWith(r'$') ? <String, dynamic>{'a': 1} : 'v-$k');
    }
    expect(await p.read<Map<String, dynamic>>(r'$client'), {'a': 1});
    expect(await p.read<String>('clientToken'), 'v-clientToken');
    expect(await p.read<String>('missing'), isNull);
    await p.delete('sessionId');
    expect(await p.read<String>('sessionId'), isNull);
  });
}
