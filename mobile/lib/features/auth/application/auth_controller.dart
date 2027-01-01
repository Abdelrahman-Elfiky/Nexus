/// Real sign-in: OAuth 2.0 Authorization Code with PKCE through the system browser, against the Clerk instance named in the build.
/// The app never sees a password. Tokens live in the encrypted vault and in memory; they are never printed. The backend, not this class,
/// decides who the person is: the app only presents the access token and shows the identity the backend reports.
library;

import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../../devmcp/application/dev_session_controller.dart';
import '../../devmcp/domain/dev_session.dart';
import '../domain/auth_config.dart';
import '../domain/auth_ports.dart';
import '../domain/pkce.dart';
import '../domain/token_set.dart';

enum AuthStatus {
  /// No sign-in. [AuthController.message] may say why (for example after signing out).
  signedOut,

  /// The browser is open, or the code is being exchanged.
  signingIn,
  signedIn,

  /// The sign-in ended (refresh refused, or the backend rejected the token). Signing in again is the only way forward.
  expired,

  /// This attempt failed; [AuthController.message] says how, and signing in again retries.
  failed,
}

/// Asks the backend who the access token belongs to. Throws [BackendFailure]: `unauthorized`/`forbidden` mean refused, `unreachable` means no answer.
typedef WhoAmI = Future<Identity> Function(String accessToken);

/// Ends this exact access token at the backend (best effort).
typedef BackendSignOut = Future<void> Function(String accessToken);

class AuthController extends ChangeNotifier {
  AuthController({
    required this.config,
    required this._http,
    required this._vault,
    required this._browser,
    required this._redirects,
    required this._session,
    required this._whoAmI,
    required this._backendSignOut,
    DateTime Function()? now,
    Pkce Function()? newPkce,
    String Function()? newState,
    this._pendingLifetime = const Duration(minutes: 10),
    this._refreshMargin = const Duration(minutes: 2),
  }) : _now = now ?? DateTime.now,
       _newPkce = newPkce ?? Pkce.generate,
       _newState = newState ?? (() => randomToken(32)) {
    _sub = _redirects.redirects.listen((u) => unawaited(handleRedirect(u)));
    _session.onOAuthRejected = _backendRejectedToken;
  }

  final AuthConfig config;
  final OAuthHttp _http;
  final TokenVault _vault;
  final BrowserPort _browser;
  final RedirectPort _redirects;
  final DevSessionController _session;
  final WhoAmI _whoAmI;
  final BackendSignOut _backendSignOut;
  final DateTime Function() _now;
  final Pkce Function() _newPkce;
  final String Function() _newState;
  final Duration _pendingLifetime;
  final Duration _refreshMargin;
  StreamSubscription<Uri>? _sub;
  Timer? _timer;

  static const _tokensSlot = 'tokens';
  static const _pendingSlot = 'pending';

  AuthStatus status = AuthStatus.signedOut;
  String? message;
  Identity? identity;
  bool busy = false;
  TokenSet? _tokens;
  Future<bool>? _refreshing;
  Uri? _tokenEndpoint, _revocationEndpoint;

  bool get configured => config.configured;
  bool get signedIn => status == AuthStatus.signedIn && _tokens != null;

  void _set(AuthStatus s, [String? m]) {
    status = s;
    message = m;
    notifyListeners();
  }

  @override
  void dispose() {
    _sub?.cancel();
    _timer?.cancel();
    super.dispose();
  }

  // ---------------------------------------------------------------- start up

  /// Called once at start: finishes a sign-in whose redirect arrived while the app was not running, or restores the stored sign-in.
  Future<void> restore() async {
    if (!configured) return;
    final pendingUri = await _redirects.takePending();
    _dbg('restore: pending redirect=${pendingUri != null}');
    if (pendingUri != null) {
      await handleRedirect(pendingUri);
      if (signedIn || status == AuthStatus.failed) return;
    }
    final raw = await _vault.read(_tokensSlot);
    final stored = TokenSet.tryParse(raw);
    _dbg('restore: stored sign-in present=${raw != null} parsed=${stored != null}');
    if (stored == null) {
      await _vault.clear(_tokensSlot);
      return;
    }
    _tokens = stored;
    _dbg('restore: refresh token present=${stored.refreshToken != null} expiresInMinutes=${stored.expiresAt.difference(_now()).inMinutes}');
    if (stored.expiresWithin(_refreshMargin, _now())) {
      if (stored.refreshToken == null) return _expire('Your sign-in ended. Sign in again.');
      if (!await _refresh()) {
        if (status == AuthStatus.expired) return;
        // Offline at start-up: keep the sign-in, try again later. Nothing is sent without a valid token.
        if (!_now().isBefore(stored.expiresAt)) return _fail('You are signed in, but Nexus cannot be reached. Check your connection and retry.', keep: true);
      }
    }
    await _adopt();
    await _restoreIdentity();
  }

  /// A restored sign-in is only "signed in" once the backend has said who it belongs to. A refused token is refreshed once, then ends the sign-in;
  /// an unreachable backend never ends it: the person stays signed in and the identity is read again on the next resume.
  Future<void> _restoreIdentity() async {
    final t = _tokens;
    if (t == null) return;
    try {
      identity = await _whoAmI(t.accessToken);
      _dbg('restore: backend confirmed');
      _set(AuthStatus.signedIn, null);
    } on BackendFailure catch (f) {
      _dbg('restore: backend answered ${f.kind.name}');
      switch (f.kind) {
        case FailureKind.unauthorized:
          if (await _refresh() && _tokens != null) {
            try {
              identity = await _whoAmI(_tokens!.accessToken);
              _set(AuthStatus.signedIn, null);
              return;
            } on BackendFailure {
              // fall through to the end of the sign-in
            }
          }
          if (status != AuthStatus.expired) await _expire('Your sign-in is no longer valid. Sign in again.');
        case FailureKind.forbidden:
          await _expire('This account is not a member of a Nexus organization that can use the app.');
        default:
          // Unreachable or an unexpected answer: nothing proves the sign-in is bad. Keep it.
          _set(AuthStatus.signedIn, null);
      }
    }
  }

  /// Coming back to the app: a redirect may be waiting (the browser handed it over while the process was suspended), and the token may be due.
  Future<void> onResume() async {
    if (!configured) return;
    final pending = await _redirects.takePending();
    if (pending != null) await handleRedirect(pending);
    if (signedIn) await ensureFresh();
    if (signedIn && identity == null && _tokens != null) await _restoreIdentity();
  }

  // ---------------------------------------------------------------- sign in

  Future<void> signIn() async {
    if (busy) return;
    if (!configured) return _fail('Sign-in is not set up in this build.');
    busy = true;
    _set(AuthStatus.signingIn, 'Opening the sign-in page…');
    try {
      final discovery = await _http.get(config.discoveryUri);
      final endpoints = _endpointsFrom(discovery);
      if (endpoints == null) return _fail('The sign-in service answered in an unexpected way.');
      final pkce = _newPkce();
      final state = _newState();
      await _vault.write(_pendingSlot, _encodePending(state: state, verifier: pkce.verifier, at: _now(), token: endpoints.token, revoke: endpoints.revoke));
      final url = endpoints.authorize.replace(
        queryParameters: {
          'response_type': 'code',
          'client_id': config.clientId,
          'redirect_uri': config.redirectUri,
          'scope': config.scopes.join(' '),
          'state': state,
          'code_challenge': pkce.challenge,
          'code_challenge_method': 'S256',
          'resource': config.audience,
        },
      );
      if (!await _browser.open(url)) {
        await _vault.clear(_pendingSlot);
        return _fail('No browser could be opened for signing in.');
      }
      _set(AuthStatus.signingIn, 'Finish signing in in your browser, then come back.');
    } on OAuthNetworkError {
      _fail('Cannot reach the sign-in service. Check your connection and try again.');
    } finally {
      busy = false;
    }
  }

  /// The person closed the browser without finishing.
  Future<void> cancelSignIn() async {
    if (status != AuthStatus.signingIn) return;
    await _vault.clear(_pendingSlot);
    _set(AuthStatus.signedOut, 'Sign-in cancelled.');
  }

  /// The redirect into the app: the only place an authorization code is accepted.
  bool _redirecting = false;

  Future<void> handleRedirect(Uri uri) async {
    final expected = Uri.parse(config.redirectUri);
    if (uri.scheme != expected.scheme || uri.host != expected.host || (uri.path.isNotEmpty && uri.path != '/' && uri.path != expected.path)) return; // not ours
    // The same redirect can reach the app twice (pushed by the activity and picked up at start). Only one runs: set before any await.
    if (_redirecting) return;
    _redirecting = true;
    try {
      await _handleRedirect(uri);
    } finally {
      _redirecting = false;
    }
  }

  Future<void> _handleRedirect(Uri uri) async {
    _dbg('redirect received (${uri.scheme}://${uri.host}) params=${uri.queryParameters.keys.toList()..sort()}');
    final pending = _decodePending(await _vault.read(_pendingSlot));
    _dbg('pending sign-in present=${pending != null}');
    // Single use: whatever happens next, this attempt can never be completed twice.
    await _vault.clear(_pendingSlot);
    if (pending == null) {
      if (busy || signedIn) return; // the same redirect arriving a second time (push and pickup): the first one is being or has been handled
      return _fail('This sign-in was not started here or has already been used. Try again.');
    }
    if (_now().difference(pending.at) > _pendingLifetime) return _fail('The sign-in took too long. Try again.');
    final q = uri.queryParameters;
    final returned = q['state'];
    if (returned == null || !constantTimeEquals(returned, pending.state)) return _fail('The sign-in response did not match this request, so it was ignored. Try again.');
    final iss = q['iss'];
    if (iss != null && iss != config.issuer && iss != config.issuerUri.toString()) return _fail('The sign-in response came from an unexpected service, so it was ignored.');
    final error = q['error'];
    if (error != null) {
      return _fail(error == 'access_denied' ? 'Sign-in was cancelled.' : 'Sign-in was refused by the sign-in service.');
    }
    final code = q['code'];
    if (code == null || code.isEmpty || code.length > 2048) return _fail('The sign-in response had no authorization code. Try again.');
    busy = true;
    _set(AuthStatus.signingIn, 'Completing sign-in…');
    try {
      final r = await _http.postForm(pending.token, {
        'grant_type': 'authorization_code',
        'code': code,
        'redirect_uri': config.redirectUri,
        'client_id': config.clientId,
        'code_verifier': pending.verifier,
      });
      _dbg('token endpoint HTTP ${r.status}');
      final tokens = _tokensFrom(r);
      if (tokens == null) return _fail(r.status == 400 || r.status == 401 ? 'The sign-in service refused the code. Try again.' : 'The sign-in service answered in an unexpected way.');
      _tokenEndpoint = pending.token;
      _revocationEndpoint = pending.revoke;
      await _vault.write('endpoints', '${pending.token}\n${pending.revoke ?? ''}');
      await _finishSignIn(tokens);
    } on OAuthNetworkError {
      _fail('Cannot reach the sign-in service. Check your connection and try again.');
    } finally {
      busy = false;
    }
  }

  Future<void> _finishSignIn(TokenSet tokens) async {
    _tokens = tokens;
    _dbgClaims(tokens.accessToken);
    final who = await _confirmWithBackend();
    _dbg('backend confirmed=${who != null}');
    if (who == null) {
      // Clerk accepted the person but Nexus did not (not a member, wrong audience, backend down): keep nothing.
      final t = _tokens;
      _tokens = null;
      if (t?.refreshToken != null) unawaited(_revoke(t!.refreshToken!));
      return;
    }
    await _vault.write(_tokensSlot, tokens.toJson());
    identity = who;
    await _adopt();
    _set(AuthStatus.signedIn, null);
  }

  /// Returns the identity the backend reports, or null after setting a failure message.
  Future<Identity?> _confirmWithBackend() async {
    final t = _tokens!;
    try {
      return await _whoAmI(t.accessToken);
    } on BackendFailure catch (f) {
      switch (f.kind) {
        case FailureKind.unauthorized:
          _fail('Nexus did not accept this sign-in. Make sure the sign-in is allowed for Nexus and try again.');
        case FailureKind.forbidden:
          _fail('This account is not a member of a Nexus organization that can use the app.');
        case FailureKind.unreachable:
          _fail('Signed in, but Nexus cannot be reached. Check your connection and sign in again.');
        default:
          _fail('Nexus answered in an unexpected way.');
      }
      return null;
    }
  }

  // ---------------------------------------------------------------- tokens in use

  Future<void> _adopt({bool refreshed = false}) async {
    final t = _tokens;
    if (t == null) return;
    _session.adoptOAuth(
      DevCredentials(mcpToken: '', sessionToken: t.accessToken, expiresAt: t.expiresAt, viaOAuth: true),
      refreshed: refreshed,
    );
    _schedule();
  }

  void _schedule() {
    _timer?.cancel();
    final t = _tokens;
    if (t == null || t.refreshToken == null) return;
    var wait = t.expiresAt.subtract(_refreshMargin).difference(_now());
    if (wait < const Duration(seconds: 5)) wait = const Duration(seconds: 5);
    if (wait > const Duration(hours: 6)) wait = const Duration(hours: 6);
    _timer = Timer(wait, () => unawaited(ensureFresh()));
  }

  /// Refreshes the access token when it is close to expiring. Safe to call often (on every resume): refreshes are serialized.
  Future<bool> ensureFresh() async {
    final t = _tokens;
    if (t == null) return false;
    if (!t.expiresWithin(_refreshMargin, _now())) return true;
    return _refresh();
  }

  /// One refresh at a time. The refresh token is single-use at the provider, so two concurrent refreshes would revoke the sign-in.
  Future<bool> _refresh() => _refreshing ??= _doRefresh().whenComplete(() => _refreshing = null);

  Future<bool> _doRefresh() async {
    final t = _tokens;
    final rt = t?.refreshToken;
    if (t == null) return false;
    if (rt == null) {
      await _expire('Your sign-in ended. Sign in again.');
      return false;
    }
    final endpoint = _tokenEndpoint ?? await _storedTokenEndpoint();
    if (endpoint == null) {
      await _expire('Your sign-in ended. Sign in again.');
      return false;
    }
    try {
      final r = await _http.postForm(endpoint, {'grant_type': 'refresh_token', 'refresh_token': rt, 'client_id': config.clientId, 'resource': config.audience});
      _dbg('refresh: token endpoint HTTP ${r.status}');
      if (r.status == 400 || r.status == 401) {
        // invalid_grant: revoked, reused or expired at the provider. There is nothing left to retry.
        await _expire('Your sign-in expired. Sign in again.');
        return false;
      }
      final next = _tokensFrom(r, previousRefresh: rt);
      if (next == null) return false;
      // Persist the rotated refresh token BEFORE using the new access token: a crash must never leave a dead refresh token stored.
      await _vault.write(_tokensSlot, next.toJson());
      _tokens = next;
      await _adopt(refreshed: true);
      if (status == AuthStatus.failed) _set(AuthStatus.signedIn, null);
      return true;
    } on OAuthNetworkError {
      _schedule();
      return false;
    }
  }

  Future<Uri?> _storedTokenEndpoint() async {
    final raw = await _vault.read('endpoints');
    if (raw == null) return null;
    final lines = raw.split('\n');
    final u = Uri.tryParse(lines.first);
    if (u == null || !_sameOrigin(u, config.issuerUri)) return null;
    _tokenEndpoint = u;
    final r = lines.length > 1 && lines[1].isNotEmpty ? Uri.tryParse(lines[1]) : null;
    _revocationEndpoint = r != null && _sameOrigin(r, config.issuerUri) ? r : null;
    return u;
  }

  /// The backend answered 401 to the access token: try one refresh, otherwise the sign-in is over.
  void _backendRejectedToken() {
    if (_tokens == null) return;
    unawaited(() async {
      final ok = await _refresh();
      if (!ok && status != AuthStatus.expired) {
        await _expire('Your sign-in is no longer valid. Sign in again.');
      }
    }());
  }

  Future<void> _expire(String why) async {
    _timer?.cancel();
    _tokens = null;
    identity = null;
    await _vault.clear(_tokensSlot);
    await _vault.clear('endpoints');
    _session.endOAuth();
    _set(AuthStatus.expired, why);
  }

  /// DEBUG BUILDS ONLY: a step marker in logcat, never a token, code, verifier or personal value.
  void _dbg(String m) {
    if (kDebugMode) debugPrint('[nexus-auth] $m');
  }

  /// DEBUG BUILDS ONLY: which claims an access token carries (names, audience, scope, client), so a refused sign-in can be explained.
  void _dbgClaims(String token) {
    if (!kDebugMode) return;
    try {
      final parts = token.split('.');
      if (parts.length != 3) return _dbg('access token is not a JWT (opaque)');
      final p = jsonDecode(utf8.decode(base64Url.decode(base64Url.normalize(parts[1])))) as Map<String, dynamic>;
      _dbg(
        'claims keys=${(p.keys.toList()..sort()).join(',')} aud=${p['aud']} scope=${p['scope']} client=${p['client_id'] ?? p['azp']} org_id_present=${p.containsKey('org_id')} ttl=${(p['exp'] is int && p['iat'] is int) ? (p['exp'] as int) - (p['iat'] as int) : '?'}',
      );
    } catch (_) {
      _dbg('claims unreadable');
    }
  }

  void _fail(String why, {bool keep = false}) {
    _dbg('FAIL: $why');
    if (!keep) _timer?.cancel();
    _set(AuthStatus.failed, why);
  }

  // ---------------------------------------------------------------- sign out

  /// Ends the sign-in everywhere this app can: the backend's token, the provider's refresh token, the vault and memory.
  Future<void> signOut() async {
    if (busy) return;
    busy = true;
    notifyListeners();
    final t = _tokens;
    try {
      _timer?.cancel();
      _tokens = null;
      identity = null;
      _session.endOAuth();
      await _vault.clear(_tokensSlot);
      await _vault.clear(_pendingSlot);
      if (t != null) {
        // Best effort and bounded: signing out must never hang or fail because the network is down. The local sign-in is already gone.
        await _backendSignOut(t.accessToken).timeout(const Duration(seconds: 6), onTimeout: () {}).catchError((Object _) {});
        if (t.refreshToken != null) await _revoke(t.refreshToken!);
      }
      await _vault.clear('endpoints');
    } finally {
      busy = false;
      _set(AuthStatus.signedOut, 'Signed out.');
    }
  }

  Future<void> _revoke(String refreshToken) async {
    final endpoint = _revocationEndpoint ?? (await _storedTokenEndpoint() != null ? _revocationEndpoint : null);
    if (endpoint == null) return;
    try {
      await _http.postForm(endpoint, {'token': refreshToken, 'token_type_hint': 'refresh_token', 'client_id': config.clientId}).timeout(const Duration(seconds: 6));
    } catch (_) {
      // Best effort; the grant also ends by itself when refresh tokens rotate or expire.
    }
  }

  // ---------------------------------------------------------------- parsing and validation

  ({Uri authorize, Uri token, Uri? revoke})? _endpointsFrom(OAuthResponse r) {
    final j = r.json;
    if (r.status != 200 || j == null) return null;
    if (j['issuer'] != config.issuer && j['issuer'] != config.issuerUri.toString()) return null;
    Uri? endpoint(Object? v) {
      if (v is! String) return null;
      final u = Uri.tryParse(v);
      // The endpoints must be on the configured issuer's own host over the same scheme: discovery can never redirect the flow elsewhere.
      return u != null && u.hasAuthority && !u.hasFragment && _sameOrigin(u, config.issuerUri) ? u : null;
    }

    final authorize = endpoint(j['authorization_endpoint']);
    final token = endpoint(j['token_endpoint']);
    if (authorize == null || token == null) return null;
    return (authorize: authorize, token: token, revoke: endpoint(j['revocation_endpoint']));
  }

  bool _sameOrigin(Uri a, Uri b) => a.scheme == b.scheme && a.host == b.host && a.port == b.port;

  TokenSet? _tokensFrom(OAuthResponse r, {String? previousRefresh}) {
    final j = r.json;
    if (r.status != 200 || j == null) return null;
    final access = j['access_token'];
    if (access is! String || access.isEmpty || access.length > 8192) return null;
    final type = j['token_type'];
    if (type is String && type.toLowerCase() != 'bearer') return null;
    final expires = j['expires_in'];
    if (expires is! int || expires <= 0 || expires > 7 * 24 * 3600) return null;
    final refresh = j['refresh_token'];
    if (refresh != null && (refresh is! String || refresh.isEmpty)) return null;
    final scope = j['scope'];
    return TokenSet(
      accessToken: access,
      refreshToken: (refresh as String?) ?? previousRefresh,
      expiresAt: _now().add(Duration(seconds: expires)),
      scope: scope is String ? scope : config.scopes.join(' '),
    );
  }

  String _encodePending({required String state, required String verifier, required DateTime at, required Uri token, required Uri? revoke}) =>
      [state, verifier, at.millisecondsSinceEpoch, token, revoke ?? ''].join('\n');

  ({String state, String verifier, DateTime at, Uri token, Uri? revoke})? _decodePending(String? raw) {
    if (raw == null) return null;
    final p = raw.split('\n');
    if (p.length != 5) return null;
    final at = int.tryParse(p[2]);
    final token = Uri.tryParse(p[3]);
    if (at == null || token == null || !Pkce.isValidVerifier(p[1]) || p[0].length < 16 || !_sameOrigin(token, config.issuerUri)) return null;
    final revoke = p[4].isEmpty ? null : Uri.tryParse(p[4]);
    return (state: p[0], verifier: p[1], at: DateTime.fromMillisecondsSinceEpoch(at), token: token, revoke: revoke != null && _sameOrigin(revoke, config.issuerUri) ? revoke : null);
  }
}
