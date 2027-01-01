/// Native sign-in: the app's own screens, Clerk behind [NativeAuthService]. The person's password goes only to Clerk. What Nexus receives is a
/// short-lived Clerk token minted for this app (own audience), checked server-side on every request; identity shown here is what the backend reports.
library;

import 'dart:async';

import 'package:flutter/foundation.dart';

import '../../devmcp/application/dev_session_controller.dart';
import '../../devmcp/domain/dev_session.dart';
import '../domain/native_auth.dart';
import '../domain/token_set.dart';
import 'auth_controller.dart' show BackendSignOut, WhoAmI;

class NativeAuthController extends ChangeNotifier {
  NativeAuthController({
    required this._service,
    required this._session,
    required this._whoAmI,
    required this._backendSignOut,
    DateTime Function()? now,
    this.refreshEvery = const Duration(minutes: 4),
    this.tokenLife = const Duration(minutes: 9),
  }) : _now = now ?? DateTime.now {
    final previous = _session.onOAuthRejected;
    _session.onOAuthRejected = () {
      if (identity != null) {
        unawaited(_backendRejected());
      } else {
        previous?.call();
      }
    };
  }

  final NativeAuthService _service;
  final DevSessionController _session;
  final WhoAmI _whoAmI;
  final BackendSignOut _backendSignOut;
  final DateTime Function() _now;
  final Duration refreshEvery;
  final Duration tokenLife;
  Timer? _timer;
  String? _token;

  bool busy = false;
  String? error;
  Identity? identity;

  NativeStep get step => _service.step;
  String? get pendingEmail => _service.pendingEmail;
  bool get signedIn => identity != null && _service.step == NativeStep.signedIn;

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  /// At app start: Clerk's remembered session (from the vault) is confirmed with the backend before it is trusted.
  Future<void> restore() async {
    try {
      await _service.initialize();
    } on NativeAuthException catch (e) {
      error = e.message;
    }
    if (_service.step == NativeStep.signedIn) await _finish();
    notifyListeners();
  }

  Future<void> _run(Future<void> Function() action) async {
    if (busy) return;
    busy = true;
    error = null;
    notifyListeners();
    try {
      await action();
      if (_service.step == NativeStep.signedIn && identity == null) await _finish();
    } on NativeAuthException catch (e) {
      error = e.message;
    } finally {
      busy = false;
      notifyListeners();
    }
  }

  Future<void> signIn(String email, String password) => _run(() => _service.signIn(email, password));
  Future<void> signUp(String email, String password) => _run(() => _service.signUp(email, password));
  Future<void> submitCode(String code) => _run(() => _service.submitCode(code));
  Future<void> resendCode() => _run(_service.resendCode);
  Future<void> startPasswordReset(String email) => _run(() => _service.startPasswordReset(email));
  Future<void> finishPasswordReset(String code, String password) => _run(() => _service.finishPasswordReset(code, password));
  Future<void> cancel() => _run(_service.cancel);

  /// Mint a token, let the backend decide who this is, and only then hand credentials to the rest of the app.
  Future<void> _finish() async {
    final token = await _service.accessToken();
    if (token == null) return;
    try {
      identity = await _whoAmI(token);
    } on BackendFailure catch (f) {
      identity = null;
      error = switch (f.kind) {
        FailureKind.forbidden => 'This account is not a member of a Nexus organization that can use the app.',
        FailureKind.unreachable => 'Signed in, but Nexus cannot be reached. Check your connection and try again.',
        _ => 'Nexus did not accept this sign-in.',
      };
      await _service.signOut();
      return;
    }
    _adopt(token);
  }

  void _adopt(String token) {
    _token = token;
    _session.adoptOAuth(DevCredentials(mcpToken: '', sessionToken: token, expiresAt: _now().add(tokenLife), viaOAuth: true));
    _timer?.cancel();
    _timer = Timer.periodic(refreshEvery, (_) => unawaited(_refresh()));
  }

  Future<bool> _refresh() async {
    try {
      final token = await _service.accessToken();
      if (token == null) return false;
      _adopt(token);
      return true;
    } on NativeAuthException {
      return false; // transient (offline): keep the current token until the backend refuses it
    }
  }

  Future<void> _backendRejected() async {
    if (await _refresh()) return;
    await _end('Your sign-in is no longer valid. Sign in again.');
  }

  Future<void> _end(String why) async {
    _timer?.cancel();
    identity = null;
    _token = null;
    _session.endOAuth();
    await _service.signOut();
    error = why;
    notifyListeners();
  }

  Future<void> signOut() async {
    if (busy) return;
    busy = true;
    notifyListeners();
    final t = _token;
    try {
      _timer?.cancel();
      identity = null;
      _token = null;
      _session.endOAuth();
      if (t != null) await _backendSignOut(t).timeout(const Duration(seconds: 6), onTimeout: () {}).catchError((Object _) {});
      await _service.signOut();
    } finally {
      busy = false;
      error = null;
      notifyListeners();
    }
  }
}
