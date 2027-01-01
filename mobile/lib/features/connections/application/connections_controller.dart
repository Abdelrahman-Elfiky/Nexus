import 'package:flutter/foundation.dart';

import '../../../core/failure_text.dart';
import '../../../core/load_state.dart';
import '../../devmcp/application/dev_session_controller.dart';
import '../../devmcp/domain/dev_session.dart';
import '../domain/claude_connection.dart';

/// The person's choices about outside assistants. Every change is made on the backend, which checks who is asking, their own workspace,
/// and that their organization may share at all. A restart of the backend ends every choice.
class ConnectionsController extends ChangeNotifier {
  ConnectionsController(this._session, this._backend);
  final DevSessionController _session;
  final ConnectionsBackend _backend;

  LoadStatus status = LoadStatus.empty;
  SharingState state = const SharingState(organizationEnabled: false, connections: []);

  /// The workspace's own switch; null until it has been read for the signed-in person (never carried over from another account).
  WorkspaceSharing? workspace;
  String? message;
  bool busy = false;
  int _loads = 0;

  Future<SharingState> _call(Future<SharingState> Function(DevCredentials c) body) async {
    final c = _session.liveCredentials;
    if (c == null) throw const RepositoryException('Sign in first.');
    try {
      return await body(c);
    } on BackendFailure catch (f) {
      if (f.kind == FailureKind.unreachable) throw OfflineException(f.message);
      if (f.kind == FailureKind.unauthorized) {
        _session.sessionRejected();
        throw const SessionExpiredException();
      }
      throw RepositoryException(f.message);
    }
  }

  Future<void> load() async {
    final n = ++_loads;
    if (_session.liveCredentials == null) {
      state = const SharingState(organizationEnabled: false, connections: []);
      workspace = null;
      status = LoadStatus.empty;
      message = null;
      notifyListeners();
      return;
    }
    status = LoadStatus.loading;
    notifyListeners();
    try {
      final w = await _callW(_backend.workspaceSharing);
      final s = await _call(_backend.sharing);
      if (n != _loads) return;
      workspace = w;
      state = s;
      status = LoadStatus.ready;
      message = null;
    } on OfflineException catch (e) {
      if (n != _loads) return;
      status = LoadStatus.error;
      message = e.message ?? offlineFallback;
    } on RepositoryException catch (e) {
      if (n != _loads) return;
      status = LoadStatus.error;
      message = e.message;
    }
    notifyListeners();
  }

  Future<WorkspaceSharing> _callW(Future<WorkspaceSharing> Function(DevCredentials c) body) async {
    final c = _session.liveCredentials;
    if (c == null) throw const RepositoryException('Sign in first.');
    try {
      return await body(c);
    } on BackendFailure catch (f) {
      if (f.kind == FailureKind.unreachable) throw OfflineException(f.message);
      if (f.kind == FailureKind.unauthorized) {
        _session.sessionRejected();
        throw const SessionExpiredException();
      }
      throw RepositoryException(f.message);
    }
  }

  /// Runs only after the person confirmed the explanation. The backend decides whether they may; this never assumes it worked.
  Future<void> setWorkspaceSharing({required bool enabled}) async {
    if (busy) return;
    busy = true;
    message = null;
    notifyListeners();
    try {
      workspace = await _callW((cred) => _backend.setWorkspaceSharing(cred, enabled: enabled));
      state = await _call(_backend.sharing);
    } on OfflineException catch (e) {
      message = e.message ?? offlineFallback;
    } on RepositoryException catch (e) {
      message = e.message;
    }
    busy = false;
    notifyListeners();
  }

  Future<void> _change(Future<SharingState> Function(DevCredentials c) body) async {
    if (busy) return;
    busy = true;
    message = null;
    notifyListeners();
    try {
      state = await _call(body);
    } on OfflineException catch (e) {
      message = e.message ?? offlineFallback;
    } on RepositoryException catch (e) {
      message = e.message;
    }
    busy = false;
    notifyListeners();
  }

  /// Runs only after the person confirmed. Conversation first; navigation is its own, later choice.
  Future<void> allow(ClaudeConnection c, String tier) => _change((cred) => _backend.allow(cred, c, tier));
  Future<void> turnOff(ClaudeConnection c) => _change((cred) => _backend.turnOff(cred, c));
}
