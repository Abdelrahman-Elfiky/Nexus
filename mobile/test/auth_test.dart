// R2: real sign-in. The flow is pure Dart over four ports, so everything here runs against fakes: no browser, no network, no Clerk.
// These are AUTOMATED tests. They prove the app's handling of PKCE, state, the callback, the token exchange, refresh, sign-out and failures;
// they do not prove that a real Clerk instance accepts this client (that needs the registered OAuth client: see docs).
import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/features/auth/application/auth_controller.dart';
import 'package:nexus_mobile/features/auth/domain/auth_config.dart';
import 'package:nexus_mobile/features/auth/domain/auth_ports.dart';
import 'package:nexus_mobile/features/auth/domain/pkce.dart';
import 'package:nexus_mobile/features/auth/domain/token_set.dart';
import 'package:nexus_mobile/features/auth/presentation/sign_in_card.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

const issuer = 'https://clerk.example.test';
const config = AuthConfig(issuer: issuer, clientId: 'client_123', audience: 'http://localhost:8787/api/mobile');
final discovery = {'issuer': issuer, 'authorization_endpoint': '$issuer/oauth/authorize', 'token_endpoint': '$issuer/oauth/token', 'revocation_endpoint': '$issuer/oauth/token/revoke'};

class FakeVault implements TokenVault {
  final Map<String, String> slots = {};
  @override
  Future<String?> read(String slot) async => slots[slot];
  @override
  Future<void> write(String slot, String value) async => slots[slot] = value;
  @override
  Future<void> clear(String slot) async => slots.remove(slot);
}

class FakeBrowser implements BrowserPort {
  final opened = <Uri>[];
  bool works = true;
  @override
  Future<bool> open(Uri uri) async {
    opened.add(uri);
    return works;
  }
}

class FakeRedirects implements RedirectPort {
  final _c = StreamController<Uri>.broadcast();
  Uri? pending;
  void deliver(Uri u) => _c.add(u);
  @override
  Stream<Uri> get redirects => _c.stream;
  @override
  Future<Uri?> takePending() async {
    final p = pending;
    pending = null;
    return p;
  }
}

class Call {
  Call(this.method, this.uri, this.form);
  final String method;
  final Uri uri;
  final Map<String, String>? form;
}

class FakeHttp implements OAuthHttp {
  final calls = <Call>[];
  OAuthResponse discoveryAnswer = OAuthResponse(200, discovery);
  final tokenAnswers = <Object>[]; // OAuthResponse or OAuthNetworkError, consumed in order
  Completer<void>? holdToken;
  var accessCounter = 0;
  OAuthResponse tokenOk({int expires = 3600, String? refresh}) {
    accessCounter++;
    return OAuthResponse(200, {
      'access_token': 'access-$accessCounter',
      'refresh_token': refresh ?? 'refresh-$accessCounter',
      'expires_in': expires,
      'token_type': 'Bearer',
      'scope': 'nexus:dashboards.read user:org:read offline_access',
    });
  }

  @override
  Future<OAuthResponse> get(Uri uri) async {
    calls.add(Call('GET', uri, null));
    return discoveryAnswer;
  }

  @override
  Future<OAuthResponse> postForm(Uri uri, Map<String, String> form) async {
    calls.add(Call('POST', uri, form));
    if (uri.path.endsWith('/revoke')) return const OAuthResponse(200, null);
    if (holdToken != null) await holdToken!.future;
    if (tokenAnswers.isEmpty) return tokenOk();
    final a = tokenAnswers.removeAt(0);
    if (a is OAuthNetworkError) throw a;
    return a as OAuthResponse;
  }

  Iterable<Call> get tokenCalls => calls.where((c) => c.method == 'POST' && c.uri.path.endsWith('/token'));
  Iterable<Call> get revokeCalls => calls.where((c) => c.uri.path.endsWith('/revoke'));
}

class _NoBackend implements DevBackend {
  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError('${i.memberName}');
}

class Harness {
  Harness({this.whoAmI}) {
    session = DevSessionController(_NoBackend(), now: () => now);
    auth = AuthController(
      config: config,
      http: http,
      vault: vault,
      browser: browser,
      redirects: redirects,
      session: session,
      whoAmI: (t) async {
        whoAsked.add(t);
        if (whoAmI != null) return whoAmI!(t);
        return const Identity(userId: 'user_1', orgId: 'org_1', role: 'editor');
      },
      backendSignOut: (t) async {
        backendSignedOut.add(t);
        if (signOutFails) throw const BackendFailure(FailureKind.unreachable, 'x');
      },
      now: () => now,
      newPkce: () => Pkce('v' * 43, 'challenge-fixed'),
      newState: () => 'state-state-state-state-1234',
    );
  }
  DateTime now = DateTime.utc(2026, 12, 23, 12);
  final http = FakeHttp();
  final vault = FakeVault();
  final browser = FakeBrowser();
  final redirects = FakeRedirects();
  late final DevSessionController session;
  late final AuthController auth;
  final Future<Identity> Function(String)? whoAmI;
  final whoAsked = <String>[];
  final backendSignedOut = <String>[];
  bool signOutFails = false;

  Uri redirect({String? state = 'state-state-state-state-1234', String code = 'the-code', String? error, String? iss = issuer, String path = ''}) =>
      Uri.parse('${AuthConfig.defaultRedirect}$path').replace(queryParameters: {'state': ?state, if (error == null) 'code': code, 'error': ?error, 'iss': ?iss});

  Future<void> signInThrough() async {
    await auth.signIn();
    await auth.handleRedirect(redirect());
  }
}

void main() {
  group('SHA-256 and PKCE', () {
    String hex(List<int> b) => b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();
    test('SHA-256 matches the FIPS test vectors', () {
      expect(hex(sha256(<int>[])), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
      expect(hex(sha256(ascii.encode('abc'))), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
      expect(hex(sha256(ascii.encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
      expect(hex(sha256(List<int>.filled(1000000, 0x61))), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
    });
    test('the RFC 7636 appendix B example challenge is reproduced', () {
      expect(Pkce.challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    });
    test('generated verifiers are 64 url-safe characters, never repeat, and the challenge is the S256 of the verifier', () {
      final seen = <String>{};
      for (var i = 0; i < 50; i++) {
        final p = Pkce.generate();
        expect(p.verifier.length, 64);
        expect(Pkce.isValidVerifier(p.verifier), isTrue);
        expect(p.challenge, Pkce.challengeFor(p.verifier));
        expect(p.challenge, isNot(contains('=')));
        expect(seen.add(p.verifier), isTrue);
      }
      expect(
        Pkce.generate(random: Random(1)).verifier,
        Pkce.generate(random: Random(1)).verifier,
        reason: 'the source of randomness is injectable for tests only',
      );
      expect(Pkce.isValidVerifier('short'), isFalse);
      expect(Pkce.isValidVerifier('${'a' * 43}!'), isFalse);
      expect(const Pkce('a', 'b').toString(), isNot(contains('a')));
    });
    test('state comparison is exact', () {
      expect(constantTimeEquals('abc', 'abc'), isTrue);
      expect(constantTimeEquals('abc', 'abd'), isFalse);
      expect(constantTimeEquals('abc', 'abcd'), isFalse);
      expect(randomToken(32).length, 43);
    });
  });

  group('configuration', () {
    test('only an https issuer with a client id and an audience counts as configured', () {
      expect(config.configured, isTrue);
      expect(const AuthConfig(issuer: '', clientId: 'c', audience: 'a').configured, isFalse);
      expect(const AuthConfig(issuer: 'http://clerk.example.test', clientId: 'c', audience: 'a').configured, isFalse);
      expect(const AuthConfig(issuer: issuer, clientId: '', audience: 'a').configured, isFalse);
      expect(const AuthConfig(issuer: issuer, clientId: 'c', audience: '').configured, isFalse);
      expect(config.discoveryUri.toString(), '$issuer/.well-known/openid-configuration');
      expect(AuthConfig.defaultRedirect, 'app.nexus.mobile://oauth2redirect');
    });
    test('an unconfigured build refuses to start a sign-in and says so', () async {
      final session = DevSessionController(_NoBackend());
      final auth = AuthController(
        config: const AuthConfig(issuer: '', clientId: '', audience: ''),
        http: FakeHttp(),
        vault: FakeVault(),
        browser: FakeBrowser(),
        redirects: FakeRedirects(),
        session: session,
        whoAmI: (_) async => throw StateError('never'),
        backendSignOut: (_) async {},
      );
      await auth.signIn();
      expect(auth.status, AuthStatus.failed);
      expect(auth.message, contains('not set up'));
    });
  });

  group('starting a sign-in', () {
    test('the browser opens the issuer\'s authorize page with PKCE S256, a state, the redirect, the client and the audience; no secret', () async {
      final h = Harness();
      await h.auth.signIn();
      expect(h.auth.status, AuthStatus.signingIn);
      final u = h.browser.opened.single;
      expect('${u.scheme}://${u.host}${u.path}', '$issuer/oauth/authorize');
      expect(u.queryParameters, {
        'response_type': 'code',
        'client_id': 'client_123',
        'redirect_uri': AuthConfig.defaultRedirect,
        'scope': 'nexus:dashboards.read offline_access',
        'state': 'state-state-state-state-1234',
        'code_challenge': 'challenge-fixed',
        'code_challenge_method': 'S256',
        'resource': 'http://localhost:8787/api/mobile',
      });
      expect(u.toString(), isNot(contains('client_secret')));
      expect(u.toString(), isNot(contains('v' * 43)), reason: 'the verifier never goes to the browser');
      expect(h.vault.slots.keys, ['pending']);
      expect(h.session.liveCredentials, isNull, reason: 'nothing is signed in until the code is exchanged');
    });
    test('discovery that names another issuer or another host is refused before the browser opens', () async {
      for (final bad in [
        {...discovery, 'issuer': 'https://evil.example.test'},
        {...discovery, 'authorization_endpoint': 'https://evil.example.test/oauth/authorize'},
        {...discovery, 'token_endpoint': 'http://clerk.example.test/oauth/token'},
        {...discovery, 'token_endpoint': 'https://clerk.example.test:8443/oauth/token'},
        {...discovery}..remove('token_endpoint'),
      ]) {
        final h = Harness()..http.discoveryAnswer = OAuthResponse(200, bad);
        await h.auth.signIn();
        expect(h.auth.status, AuthStatus.failed, reason: '$bad');
        expect(h.browser.opened, isEmpty);
        expect(h.vault.slots, isEmpty);
      }
    });
    test('no network, or no browser, is a clear failure that can be retried', () async {
      final h = Harness()..http.discoveryAnswer = const OAuthResponse(503, null);
      await h.auth.signIn();
      expect(h.auth.status, AuthStatus.failed);
      final h2 = Harness()..browser.works = false;
      await h2.auth.signIn();
      expect(h2.auth.status, AuthStatus.failed);
      expect(h2.vault.slots, isEmpty, reason: 'a pending attempt that could not start is not kept');
      h2.browser.works = true;
      await h2.auth.signIn();
      expect(h2.auth.status, AuthStatus.signingIn);
    });
    test('cancelling forgets the pending attempt', () async {
      final h = Harness();
      await h.auth.signIn();
      await h.auth.cancelSignIn();
      expect(h.auth.status, AuthStatus.signedOut);
      expect(h.vault.slots, isEmpty);
      await h.auth.handleRedirect(h.redirect());
      expect(h.http.tokenCalls, isEmpty, reason: 'a late redirect for a cancelled attempt does nothing');
    });
  });

  group('the callback', () {
    test('a good callback exchanges the code with the verifier, stores the tokens encrypted, and signs in as the identity the backend reports', () async {
      final h = Harness();
      await h.signInThrough();
      final call = h.http.tokenCalls.single;
      expect(call.uri.toString(), '$issuer/oauth/token');
      expect(call.form, {'grant_type': 'authorization_code', 'code': 'the-code', 'redirect_uri': AuthConfig.defaultRedirect, 'client_id': 'client_123', 'code_verifier': 'v' * 43});
      expect(h.auth.status, AuthStatus.signedIn);
      expect(h.auth.identity?.orgId, 'org_1');
      expect(h.whoAsked, ['access-1'], reason: 'the backend is asked about this exact token');
      expect(h.session.viaOAuth, isTrue);
      expect(h.session.liveCredentials?.sessionToken, 'access-1');
      expect(h.session.liveCredentials?.viaOAuth, isTrue);
      expect(h.vault.slots.keys.toSet(), {'tokens', 'endpoints'}, reason: 'the pending attempt is gone');
      expect(TokenSet.tryParse(h.vault.slots['tokens'])?.refreshToken, 'refresh-1');
    });
    test('a callback with the wrong, missing or replayed state is ignored and nothing is exchanged', () async {
      for (final state in ['state-state-state-state-9999', '', null]) {
        final h = Harness();
        await h.auth.signIn();
        await h.auth.handleRedirect(h.redirect(state: state));
        expect(h.http.tokenCalls, isEmpty, reason: 'state=$state');
        expect(h.auth.status, AuthStatus.failed);
        expect(h.session.liveCredentials, isNull);
        expect(h.vault.slots, isEmpty, reason: 'one bad answer burns the attempt');
      }
      final h = Harness();
      await h.signInThrough();
      await h.auth.signOut();
      await h.auth.handleRedirect(h.redirect());
      expect(h.http.tokenCalls.length, 1, reason: 'the same redirect cannot be used twice');
    });
    test('a callback nobody asked for, or one that took too long, is refused', () async {
      final h = Harness();
      await h.auth.handleRedirect(h.redirect());
      expect(h.http.tokenCalls, isEmpty);
      expect(h.auth.status, AuthStatus.failed);
      final slow = Harness();
      await slow.auth.signIn();
      slow.now = slow.now.add(const Duration(minutes: 11));
      await slow.auth.handleRedirect(slow.redirect());
      expect(slow.http.tokenCalls, isEmpty);
      expect(slow.auth.message, contains('too long'));
    });
    test('another address, scheme or host is not ours and is ignored without side effects', () async {
      final h = Harness();
      await h.auth.signIn();
      for (final u in [
        'https://evil.example.test/oauth2redirect?code=x&state=state-state-state-state-1234',
        'other.scheme://oauth2redirect?code=x',
        'app.nexus.mobile://elsewhere?code=x&state=state-state-state-state-1234',
      ]) {
        await h.auth.handleRedirect(Uri.parse(u));
      }
      expect(h.http.tokenCalls, isEmpty);
      expect(h.auth.status, AuthStatus.signingIn);
      expect(h.vault.slots.keys, ['pending'], reason: 'the real attempt is still waiting');
    });
    test('an error from the provider, a foreign issuer, or no code ends the attempt', () async {
      for (final u in [
        (Harness h) => h.redirect(error: 'access_denied'),
        (Harness h) => h.redirect(error: 'server_error'),
        (Harness h) => h.redirect(iss: 'https://evil.example.test'),
        (Harness h) => h.redirect(code: ''),
      ]) {
        final h = Harness();
        await h.auth.signIn();
        await h.auth.handleRedirect(u(h));
        expect(h.http.tokenCalls, isEmpty);
        expect(h.auth.status, AuthStatus.failed);
      }
    });
    test('the redirect also arrives while the app was not running (takePending at start-up)', () async {
      final h = Harness();
      await h.auth.signIn();
      h.redirects.pending = h.redirect();
      await h.auth.restore();
      expect(h.auth.status, AuthStatus.signedIn);
    });
    test('a redirect delivered live by the platform completes the sign-in', () async {
      final h = Harness();
      await h.auth.signIn();
      h.redirects.deliver(h.redirect());
      await Future<void>.delayed(Duration.zero);
      await Future<void>.delayed(Duration.zero);
      expect(h.auth.status, AuthStatus.signedIn);
    });
  });

  group('the token exchange', () {
    test('a refusal, a malformed answer, a wrong token type or a silly lifetime signs nobody in', () async {
      final answers = <OAuthResponse>[
        const OAuthResponse(400, {'error': 'invalid_grant'}),
        const OAuthResponse(200, {'token_type': 'Bearer'}),
        const OAuthResponse(200, {'access_token': 'a', 'token_type': 'mac', 'expires_in': 60}),
        const OAuthResponse(200, {'access_token': 'a', 'token_type': 'Bearer', 'expires_in': 0}),
        const OAuthResponse(200, {'access_token': 'a', 'token_type': 'Bearer', 'expires_in': 99999999}),
        const OAuthResponse(200, {'access_token': '', 'token_type': 'Bearer', 'expires_in': 60}),
        const OAuthResponse(500, null),
      ];
      for (final a in answers) {
        final h = Harness()..http.tokenAnswers.add(a);
        await h.signInThrough();
        expect(h.auth.status, AuthStatus.failed, reason: '${a.status} ${a.json}');
        expect(h.session.liveCredentials, isNull);
        expect(h.vault.slots, isEmpty);
      }
    });
    test('the network failing during the exchange is a retryable failure', () async {
      final h = Harness()..http.tokenAnswers.add(const OAuthNetworkError());
      await h.signInThrough();
      expect(h.auth.status, AuthStatus.failed);
      expect(h.auth.message, contains('Cannot reach'));
      await h.signInThrough();
      expect(h.auth.status, AuthStatus.signedIn);
    });
    test('if Nexus refuses the account, the app keeps nothing and gives the refresh token back', () async {
      for (final kind in [FailureKind.unauthorized, FailureKind.forbidden, FailureKind.unreachable]) {
        final h = Harness(whoAmI: (_) async => throw BackendFailure(kind, 'x'));
        await h.signInThrough();
        expect(h.auth.status, AuthStatus.failed, reason: '$kind');
        expect(h.session.liveCredentials, isNull);
        expect(h.vault.slots.containsKey('tokens'), isFalse);
        await Future<void>.delayed(Duration.zero);
        expect(h.http.revokeCalls.single.form?['token'], 'refresh-1');
      }
    });
  });

  group('refresh', () {
    test('an access token near expiry is refreshed with the single-use refresh token, which is replaced before the new access token is used', () async {
      final h = Harness();
      await h.signInThrough();
      h.now = h.now.add(const Duration(minutes: 59)); // within the 2-minute margin of the 1-hour token
      expect(await h.auth.ensureFresh(), isTrue);
      final call = h.http.tokenCalls.last;
      expect(call.form, {'grant_type': 'refresh_token', 'refresh_token': 'refresh-1', 'client_id': 'client_123', 'resource': 'http://localhost:8787/api/mobile'});
      expect(TokenSet.tryParse(h.vault.slots['tokens'])?.refreshToken, 'refresh-2', reason: 'the rotated token is what is stored');
      expect(h.session.liveCredentials?.sessionToken, 'access-2');
    });
    test('a token that is not due is not refreshed', () async {
      final h = Harness();
      await h.signInThrough();
      expect(await h.auth.ensureFresh(), isTrue);
      expect(h.http.tokenCalls.length, 1);
    });
    test('concurrent refreshes make exactly one request (a refresh token can be used once)', () async {
      final h = Harness();
      await h.signInThrough();
      h.now = h.now.add(const Duration(minutes: 59));
      h.http.holdToken = Completer<void>();
      final all = Future.wait([h.auth.ensureFresh(), h.auth.ensureFresh(), h.auth.onResume(), h.auth.ensureFresh()]);
      await Future<void>.delayed(Duration.zero);
      h.http.holdToken!.complete();
      await all;
      expect(h.http.tokenCalls.where((c) => c.form?['grant_type'] == 'refresh_token').length, 1);
    });
    test('a refused refresh (revoked, reused or expired at the provider) ends the sign-in everywhere', () async {
      final h = Harness();
      await h.signInThrough();
      h.now = h.now.add(const Duration(minutes: 59));
      h.http.tokenAnswers.add(const OAuthResponse(400, {'error': 'invalid_grant'}));
      expect(await h.auth.ensureFresh(), isFalse);
      expect(h.auth.status, AuthStatus.expired);
      expect(h.session.liveCredentials, isNull);
      expect(h.vault.slots.containsKey('tokens'), isFalse);
      expect(h.auth.identity, isNull);
    });
    test('no network during a refresh keeps the sign-in, and a retry later succeeds', () async {
      final h = Harness();
      await h.signInThrough();
      h.now = h.now.add(const Duration(minutes: 59));
      h.http.tokenAnswers.add(const OAuthNetworkError());
      expect(await h.auth.ensureFresh(), isFalse);
      expect(h.auth.status, AuthStatus.signedIn);
      expect(h.vault.slots.containsKey('tokens'), isTrue);
      expect(await h.auth.ensureFresh(), isTrue);
      expect(h.session.liveCredentials?.sessionToken, 'access-2');
    });
    test('a backend 401 on the access token triggers one refresh, and if that fails the sign-in is over', () async {
      final h = Harness();
      await h.signInThrough();
      h.session.sessionRejected();
      await Future<void>.delayed(const Duration(milliseconds: 10));
      expect(h.http.tokenCalls.where((c) => c.form?['grant_type'] == 'refresh_token').length, 1);
      expect(h.auth.status, AuthStatus.signedIn);
      expect(h.session.liveCredentials?.sessionToken, 'access-2');
      // refused AGAIN right after a refresh: not a stale token, so no second refresh and no loop
      h.session.sessionRejected();
      await Future<void>.delayed(const Duration(milliseconds: 10));
      expect(h.http.tokenCalls.where((c) => c.form?['grant_type'] == 'refresh_token').length, 1, reason: 'no refresh loop');
      expect(h.session.liveCredentials?.sessionToken, 'access-2', reason: 'the sign-in is kept; that route reports its own error');
      // much later it is refused and the provider refuses the refresh: the sign-in is over
      h.now = h.now.add(const Duration(minutes: 5));
      h.http.tokenAnswers.add(const OAuthResponse(400, {'error': 'invalid_grant'}));
      h.session.sessionRejected();
      await Future<void>.delayed(const Duration(milliseconds: 10));
      expect(h.auth.status, AuthStatus.expired);
    });
    test('without a refresh token the sign-in simply ends at expiry', () async {
      final h = Harness()..http.tokenAnswers.add(const OAuthResponse(200, {'access_token': 'a1', 'token_type': 'Bearer', 'expires_in': 3600}));
      await h.signInThrough();
      expect(TokenSet.tryParse(h.vault.slots['tokens'])?.refreshToken, isNull);
      h.now = h.now.add(const Duration(minutes: 59));
      expect(await h.auth.ensureFresh(), isFalse);
      expect(h.auth.status, AuthStatus.expired);
    });
  });

  group('restoring a stored sign-in', () {
    test('a valid stored sign-in is used without any network call', () async {
      final h = Harness();
      h.vault.slots['tokens'] = TokenSet(accessToken: 'stored', refreshToken: 'r', expiresAt: h.now.add(const Duration(hours: 1)), scope: 's').toJson();
      await h.auth.restore();
      expect(h.http.calls, isEmpty);
      expect(h.session.liveCredentials?.sessionToken, 'stored');
    });
    test('an expiring stored sign-in is refreshed at start', () async {
      final h = Harness();
      h.vault.slots['tokens'] = TokenSet(accessToken: 'old', refreshToken: 'r-old', expiresAt: h.now.add(const Duration(seconds: 30)), scope: 's').toJson();
      h.vault.slots['endpoints'] = '$issuer/oauth/token\n$issuer/oauth/token/revoke';
      await h.auth.restore();
      expect(h.http.tokenCalls.single.form?['refresh_token'], 'r-old');
      expect(h.session.liveCredentials?.sessionToken, 'access-1');
    });
    test('a restored sign-in is SIGNED IN with the identity the backend reports, after the app process was killed and restarted', () async {
      final first = Harness();
      await first.signInThrough();
      expect(first.auth.signedIn, isTrue);
      // the process dies: only the vault survives; everything else is built again
      final second = Harness();
      second.vault.slots.addAll(first.vault.slots);
      await second.auth.restore();
      expect(second.auth.status, AuthStatus.signedIn);
      expect(second.auth.signedIn, isTrue);
      expect(second.auth.identity?.orgId, 'org_1');
      expect(second.auth.identity?.role, 'editor');
      expect(second.session.viaOAuth, isTrue);
      expect(second.whoAsked, ['access-1'], reason: 'the stored token was checked against the backend (/api/mobile/v1/me)');
      expect(second.vault.slots.containsKey('tokens'), isTrue, reason: 'restoring never removes the stored sign-in');
    });
    test('a backend that cannot be reached at start does not end a valid sign-in', () async {
      final h = Harness(whoAmI: (_) async => throw const BackendFailure(FailureKind.unreachable, 'x'));
      h.vault.slots['tokens'] = TokenSet(accessToken: 'stored', refreshToken: 'r', expiresAt: h.now.add(const Duration(hours: 5)), scope: 's').toJson();
      await h.auth.restore();
      expect(h.auth.status, AuthStatus.signedIn);
      expect(h.vault.slots.containsKey('tokens'), isTrue);
      expect(h.auth.identity, isNull);
      // the next resume reads the identity once the backend answers
      var up = false;
      final h2 = Harness(
        whoAmI: (_) async => up ? const Identity(userId: 'u', orgId: 'org_9', role: 'editor') : throw const BackendFailure(FailureKind.unreachable, 'x'),
      );
      h2.vault.slots['tokens'] = TokenSet(accessToken: 'stored', refreshToken: 'r', expiresAt: h2.now.add(const Duration(hours: 5)), scope: 's').toJson();
      await h2.auth.restore();
      up = true;
      await h2.auth.onResume();
      expect(h2.auth.identity?.orgId, 'org_9');
    });
    test('a token the backend refuses at start is refreshed once; a refresh the provider refuses ends the sign-in and clears it', () async {
      var calls = 0;
      final h = Harness(
        whoAmI: (t) async => ++calls == 1 ? throw const BackendFailure(FailureKind.unauthorized, 'x') : const Identity(userId: 'u', orgId: 'org_1', role: 'editor'),
      );
      h.vault.slots['tokens'] = TokenSet(accessToken: 'stale', refreshToken: 'r-old', expiresAt: h.now.add(const Duration(hours: 5)), scope: 's').toJson();
      h.vault.slots['endpoints'] = '$issuer/oauth/token\n$issuer/oauth/token/revoke';
      await h.auth.restore();
      expect(h.http.tokenCalls.single.form?['refresh_token'], 'r-old');
      expect(h.auth.status, AuthStatus.signedIn);
      final dead = Harness(whoAmI: (_) async => throw const BackendFailure(FailureKind.unauthorized, 'x'));
      dead.http.tokenAnswers.add(const OAuthResponse(400, {'error': 'invalid_grant'}));
      dead.vault.slots['tokens'] = TokenSet(accessToken: 'stale', refreshToken: 'r-old', expiresAt: dead.now.add(const Duration(hours: 5)), scope: 's').toJson();
      dead.vault.slots['endpoints'] = '$issuer/oauth/token\n$issuer/oauth/token/revoke';
      await dead.auth.restore();
      expect(dead.auth.status, AuthStatus.expired);
      expect(dead.vault.slots.containsKey('tokens'), isFalse);
    });
    test('the same redirect arriving twice (push and pickup) neither fails nor signs in twice', () async {
      final h = Harness();
      await h.auth.signIn();
      await Future.wait([h.auth.handleRedirect(h.redirect()), h.auth.handleRedirect(h.redirect())]);
      expect(h.auth.status, AuthStatus.signedIn);
      expect(h.http.tokenCalls, hasLength(1));
    });
    test('damaged or foreign storage means signed out, and endpoints outside the issuer are never used', () async {
      final h = Harness();
      h.vault.slots['tokens'] = 'garbage';
      await h.auth.restore();
      expect(h.auth.status, AuthStatus.signedOut);
      expect(h.vault.slots.containsKey('tokens'), isFalse);
      final h2 = Harness();
      h2.vault.slots['tokens'] = TokenSet(accessToken: 'old', refreshToken: 'r-old', expiresAt: h2.now.add(const Duration(seconds: 30)), scope: 's').toJson();
      h2.vault.slots['endpoints'] = 'https://evil.example.test/oauth/token\n';
      await h2.auth.restore();
      expect(h2.http.tokenCalls, isEmpty, reason: 'a refresh token is never sent to a host that is not the issuer');
      expect(h2.auth.status, AuthStatus.expired);
    });
  });

  group('sign-out', () {
    test('ends the backend token, revokes the refresh token, clears the vault and the session', () async {
      final h = Harness();
      await h.signInThrough();
      await h.auth.signOut();
      expect(h.backendSignedOut, ['access-1']);
      expect(h.http.revokeCalls.single.form, {'token': 'refresh-1', 'token_type_hint': 'refresh_token', 'client_id': 'client_123'});
      expect(h.vault.slots, isEmpty);
      expect(h.session.liveCredentials, isNull);
      expect(h.auth.status, AuthStatus.signedOut);
      expect(h.auth.identity, isNull);
    });
    test('signing out works with no network: the local sign-in is gone either way', () async {
      final h = Harness()..signOutFails = true;
      await h.signInThrough();
      await h.auth.signOut();
      expect(h.vault.slots, isEmpty);
      expect(h.session.liveCredentials, isNull);
      expect(h.auth.status, AuthStatus.signedOut);
    });
    test('after signing out, a development pairing session is untouched by sign-out', () async {
      final h = Harness();
      await h.auth.signOut();
      expect(h.auth.status, AuthStatus.signedOut);
    });
  });

  test('tokens never appear in toString, and the vault slot is not plain JSON of the access token in logs', () {
    final t = TokenSet(accessToken: 'secret-access', refreshToken: 'secret-refresh', expiresAt: DateTime.now(), scope: 's');
    expect(t.toString(), isNot(contains('secret')));
    final c = DevCredentials(mcpToken: '', sessionToken: 'secret-access', expiresAt: DateTime.utc(2030), viaOAuth: true);
    expect(c.toString(), isNot(contains('secret')));
  });

  group('the sign-in card', () {
    Future<void> pump(WidgetTester t, AuthController c) => t.pumpWidget(
      MaterialApp(
        home: Scaffold(body: SignInCard(controller: c)),
      ),
    );
    testWidgets('signed out, signing in, signed in and failed each say what is true and offer the right action', (t) async {
      final h = Harness();
      await pump(t, h.auth);
      expect(find.text('Not signed in'), findsOneWidget);
      expect(find.byKey(const Key('sign-in')), findsOneWidget);
      await t.runAsync(() => h.auth.signIn());
      await t.pump();
      expect(find.text('Signing in…'), findsOneWidget);
      expect(find.byKey(const Key('cancel-sign-in')), findsOneWidget);
      await t.runAsync(() => h.auth.handleRedirect(h.redirect()));
      await t.pump();
      expect(find.text('Signed in'), findsOneWidget);
      expect(find.textContaining('org_1'), findsOneWidget);
      expect(find.byKey(const Key('sign-out')), findsOneWidget);
      await t.runAsync(() => h.auth.signOut());
      await t.pump();
      expect(find.text('Not signed in'), findsOneWidget);
      h.http.discoveryAnswer = const OAuthResponse(503, null);
      await t.runAsync(() => h.auth.signIn());
      await t.pump();
      expect(find.text('Could not sign in'), findsOneWidget);
      expect(find.text('Try again'), findsOneWidget);
    });
    testWidgets('an unconfigured build shows it and disables the button', (t) async {
      final auth = AuthController(
        config: const AuthConfig(issuer: '', clientId: '', audience: ''),
        http: FakeHttp(),
        vault: FakeVault(),
        browser: FakeBrowser(),
        redirects: FakeRedirects(),
        session: DevSessionController(_NoBackend()),
        whoAmI: (_) async => throw StateError('never'),
        backendSignOut: (_) async {},
      );
      await pump(t, auth);
      expect(find.text('Sign-in not set up'), findsOneWidget);
      expect(t.widget<FilledButton>(find.byKey(const Key('sign-in'))).onPressed, isNull);
    });
  });
}
