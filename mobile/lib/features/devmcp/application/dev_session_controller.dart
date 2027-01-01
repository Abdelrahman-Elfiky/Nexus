/// DEVELOPMENT ONLY: the state of one development-backend session. Credentials live in memory and are never persisted or printed.
library;

import 'package:flutter/foundation.dart';

import '../domain/dev_session.dart';

class DevSessionController extends ChangeNotifier {
  DevSessionController(this._backend, {DateTime Function()? now}) : _now = now ?? DateTime.now;
  final DevBackend _backend;
  final DateTime Function() _now;

  DevCredentials? _credentials;
  DateTime? _adoptedAt;
  ConnectionStatus status = ConnectionStatus.disconnected;
  String? message;
  List<McpToolInfo> tools = const [];
  ConsentStatus consent = ConsentStatus.unknown;
  bool busy = false;
  final Map<String, ToolRun> runs = {for (final t in approvedTools) t: const ToolRun()};

  String get address => _backend.address;
  DateTime? get expiresAt => _credentials?.expiresAt;
  bool get connected => status == ConnectionStatus.connected && _credentials != null;

  /// The live credentials for the chat, or null when there is no session or it has ended. Never stored, logged or shown by the caller.
  DevCredentials? get liveCredentials => _alive() ? _credentials : null;

  /// True while the credentials are a real sign-in (OAuth access token) rather than a development pairing.
  bool get viaOAuth => _credentials?.viaOAuth ?? false;

  /// Set by the sign-in controller: told when the backend refused the OAuth access token, so it can refresh or end the sign-in.
  VoidCallback? onOAuthRejected;

  /// The sign-in controller hands over a fresh access token (after sign-in and after every refresh).
  void adoptOAuth(DevCredentials c, {bool refreshed = false}) {
    if (kDebugMode) debugPrint('[nexus-session] adoptOAuth');
    _credentials = c;
    _adoptedAt = refreshed ? _now() : null;
    tools = const [];
    consent = ConsentStatus.unknown;
    _set(ConnectionStatus.connected, 'Signed in.');
  }

  /// The real sign-in ended (sign-out or expiry): the backend credentials go with it.
  void endOAuth() {
    if (!viaOAuth) return;
    _forget();
    _set(ConnectionStatus.disconnected, null);
  }

  /// A call with these credentials was refused as unauthorized: the session is over.
  void sessionRejected() {
    if (_credentials == null) return;
    if (viaOAuth) {
      // A token that was handed over moments ago and is refused again was not stale: refreshing it again only repeats the refusal (and burns a
      // refresh token each time). One route refusing it is that route's error to show, not the end of the sign-in and not a reason to rebuild every screen.
      final at = _adoptedAt;
      if (at != null && _now().difference(at) < const Duration(minutes: 2)) {
        if (kDebugMode) debugPrint('[nexus-session] a fresh token was refused again; not refreshing in a loop');
        return;
      }
      _forget();
      _set(ConnectionStatus.expired, 'Your sign-in needs to be renewed.');
      onOAuthRejected?.call();
      return;
    }
    _forget();
    _set(ConnectionStatus.expired, "The development session is no longer valid. Pair again with a new code.");
  }

  void _set(ConnectionStatus s, [String? m]) {
    status = s;
    message = m;
    notifyListeners();
  }

  void _forget() {
    if (kDebugMode) debugPrint('[nexus-session] credentials forgotten (viaOAuth=${_credentials?.viaOAuth})');
    _credentials = null;
    tools = const [];
    consent = ConsentStatus.unknown;
    for (final t in approvedTools) {
      runs[t] = const ToolRun();
    }
  }

  /// A session past its expiry is over; the backend would refuse it anyway.
  bool _alive() {
    final c = _credentials;
    if (c == null) return false;
    if (_now().isBefore(c.expiresAt)) return true;
    _forget();
    _set(ConnectionStatus.expired, 'The development session expired. Pair again with a new code.');
    return false;
  }

  Future<void> pair(String code) async {
    if (status == ConnectionStatus.connecting) return;
    _forget();
    _set(ConnectionStatus.connecting, 'Pairing…');
    try {
      final credentials = await _backend.pair(code);
      _credentials = credentials;
      tools = await _backend.listTools(credentials);
      consent = (await _backend.consent(credentials)).active ? ConsentStatus.granted : ConsentStatus.required;
      _set(ConnectionStatus.connected, 'Connected to the development backend.');
    } on BackendFailure catch (f) {
      _forget();
      _set(_statusFor(f, pairing: true), f.message);
    }
  }

  ConnectionStatus _statusFor(BackendFailure f, {bool pairing = false}) => switch (f.kind) {
    FailureKind.unreachable => ConnectionStatus.unreachable,
    FailureKind.wrongCode || FailureKind.codeExpired || FailureKind.locked => ConnectionStatus.invalidCode,
    FailureKind.unauthorized => pairing ? ConnectionStatus.invalidCode : ConnectionStatus.expired,
    _ => pairing ? ConnectionStatus.disconnected : ConnectionStatus.connected,
  };

  /// Re-reads the tool list and consent state, for example after the backend came back.
  Future<void> refresh() async {
    final c = _credentials;
    if (c == null || !_alive()) return;
    busy = true;
    notifyListeners();
    try {
      tools = await _backend.listTools(c);
      consent = (await _backend.consent(c)).active ? ConsentStatus.granted : ConsentStatus.required;
      busy = false;
      _set(ConnectionStatus.connected, 'Connected to the development backend.');
    } on BackendFailure catch (f) {
      busy = false;
      _fail(f);
    }
  }

  void _fail(BackendFailure f) {
    if (f.kind == FailureKind.unauthorized) _forget();
    _set(_statusFor(f), f.message);
  }

  /// Runs only from the explicit "Grant consent" tap, after the person confirmed it.
  Future<void> grantConsent() async {
    final c = _credentials;
    if (c == null || busy || !_alive()) return;
    busy = true;
    notifyListeners();
    try {
      await _backend.grantConsent(c);
      consent = (await _backend.consent(c)).active ? ConsentStatus.granted : ConsentStatus.required;
      busy = false;
      _set(ConnectionStatus.connected, consent == ConsentStatus.granted ? consentGrantedMessage : 'The backend did not record the consent.');
    } on BackendFailure catch (f) {
      busy = false;
      _fail(f);
    }
  }

  Future<void> run(String tool) async {
    final c = _credentials;
    if (!approvedTools.contains(tool) || c == null || !_alive()) return;
    if (runs[tool]?.status == RunStatus.running) return;
    runs[tool] = const ToolRun(status: RunStatus.running);
    notifyListeners();
    try {
      final text = await _backend.callTool(c, tool);
      runs[tool] = ToolRun(status: RunStatus.success, result: text, finishedAt: _now());
      consent = ConsentStatus.granted;
      _set(ConnectionStatus.connected, null);
    } on BackendFailure catch (f) {
      runs[tool] = ToolRun(status: RunStatus.failure, error: f.message, finishedAt: _now());
      if (f.kind == FailureKind.consentRequired) {
        consent = ConsentStatus.required;
        _set(ConnectionStatus.connected, f.message);
      } else {
        _fail(f);
      }
    }
  }

  /// Ends every token the development server issued, then forgets them here. Local forgetting happens even if the backend is unreachable.
  Future<void> revokeSession() async {
    final c = _credentials;
    if (c == null) return;
    busy = true;
    notifyListeners();
    String? note;
    try {
      await _backend.revoke(c);
    } on BackendFailure catch (f) {
      note = f.kind == FailureKind.unreachable ? 'Forgotten on this phone, but the backend was unreachable: type `revoke` in the PC console to end its tokens.' : f.message;
    }
    busy = false;
    _forget();
    _set(ConnectionStatus.revoked, note ?? 'Session revoked. Every token the development server issued is now invalid.');
  }

  /// Forgets the session on this phone only (the backend's tokens stay valid until they expire).
  void disconnect() {
    _forget();
    _set(ConnectionStatus.disconnected, null);
  }
}
