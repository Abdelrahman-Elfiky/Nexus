import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/features/auth/application/native_auth_controller.dart';
import 'package:nexus_mobile/features/auth/domain/native_auth.dart';
import 'package:nexus_mobile/features/auth/domain/token_set.dart';
import 'package:nexus_mobile/features/auth/presentation/native_sign_in_screen.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

import 'native_auth_fakes.dart';

class _NoBackend extends Fake implements DevBackend {}

void main() {
  late FakeService svc;
  late NativeAuthController c;

  Future<void> open(WidgetTester tester) async {
    svc = FakeService();
    c = NativeAuthController(
      service: svc,
      session: DevSessionController(_NoBackend()),
      whoAmI: (t) async => const Identity(userId: 'u', orgId: 'o', role: 'editor'),
      backendSignOut: (t) async {},
    );
    await tester.pumpWidget(
      MaterialApp(
        home: NativeSignInScreen(controller: c, onBrowserSignIn: () {}),
      ),
    );
  }

  testWidgets('sign-in form validates before anything is sent', (tester) async {
    await open(tester);
    await tester.tap(find.byKey(const Key('native-submit')));
    await tester.pump();
    expect(find.text('Enter a valid email address.'), findsOneWidget);
    expect(find.text('Enter your password.'), findsOneWidget);
    expect(svc.calls, isEmpty);
  });

  testWidgets('password field is hidden by default and can be shown', (tester) async {
    await open(tester);
    expect(tester.widget<EditableText>(find.descendant(of: find.byKey(const Key('native-password')), matching: find.byType(EditableText))).obscureText, isTrue);
    await tester.tap(find.byKey(const Key('native-toggle-password')));
    await tester.pump();
    expect(tester.widget<EditableText>(find.descendant(of: find.byKey(const Key('native-password')), matching: find.byType(EditableText))).obscureText, isFalse);
  });

  testWidgets('create account: short password refused, then the code screen, then verified', (tester) async {
    await open(tester);
    await tester.tap(find.byKey(const Key('native-switch')));
    await tester.pump();
    expect(find.text('Create your account'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('native-email')), 'new@example.com');
    await tester.enterText(find.byKey(const Key('native-password')), 'short');
    await tester.tap(find.byKey(const Key('native-submit')));
    await tester.pump();
    expect(find.text('Use at least 8 characters.'), findsOneWidget);
    expect(svc.calls, isEmpty);
    await tester.enterText(find.byKey(const Key('native-password')), 'long enough pass');
    await tester.tap(find.byKey(const Key('native-submit')));
    await tester.pumpAndSettle();
    expect(find.text('Check your email'), findsOneWidget);
    expect(find.textContaining('new@example.com'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('native-code')), '12');
    await tester.tap(find.byKey(const Key('native-submit')));
    await tester.pump();
    expect(find.text('Enter the 6-digit code.'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('native-code')), '424242');
    await tester.tap(find.byKey(const Key('native-submit')));
    await tester.pumpAndSettle();
    expect(svc.calls, contains('code:424242'));
    expect(c.signedIn, isTrue);
    await c.signOut();
    await tester.pumpAndSettle();
  });

  testWidgets('a Clerk error is shown on the form', (tester) async {
    await open(tester);
    svc.failNext = const NativeAuthException("Couldn't find your account.");
    await tester.enterText(find.byKey(const Key('native-email')), 'a@example.com');
    await tester.enterText(find.byKey(const Key('native-password')), 'whatever1');
    await tester.tap(find.byKey(const Key('native-submit')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('native-error')), findsOneWidget);
    expect(find.text("Couldn't find your account."), findsOneWidget);
  });

  testWidgets('forgot password: code and new password, then signed in', (tester) async {
    await open(tester);
    await tester.tap(find.byKey(const Key('native-forgot')));
    await tester.pump();
    await tester.enterText(find.byKey(const Key('native-email')), 'a@example.com');
    await tester.tap(find.byKey(const Key('native-submit')));
    await tester.pumpAndSettle();
    expect(find.text('Set a new password'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('native-code')), '123456');
    await tester.enterText(find.byKey(const Key('native-password')), 'a new strong pass');
    await tester.tap(find.byKey(const Key('native-submit')));
    await tester.pumpAndSettle();
    expect(svc.calls, containsAll(['reset', 'finishReset']));
    expect(c.signedIn, isTrue);
    await c.signOut();
    await tester.pumpAndSettle();
  });
  testWidgets('Continue with Google is offered, calls the browser sign-in, and no developer text is shown', (tester) async {
    svc = FakeService();
    c = NativeAuthController(
      service: svc,
      session: DevSessionController(_NoBackend()),
      whoAmI: (t) async => const Identity(userId: 'u', orgId: 'o', role: 'editor'),
      backendSignOut: (t) async {},
    );
    var opened = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: NativeSignInScreen(controller: c, onBrowserSignIn: () => opened++),
      ),
    );
    expect(find.text('Continue with Google'), findsOneWidget);
    expect(find.text('Create an account'), findsOneWidget);
    expect(find.text('Forgot password?'), findsOneWidget);
    for (final bad in ['rganization', 'org_', 'Clerk', 'Alice', 'test user']) {
      expect(find.textContaining(bad), findsNothing, reason: bad);
    }
    await tester.tap(find.byKey(const Key('native-google')));
    expect(opened, 1);
  });
}
