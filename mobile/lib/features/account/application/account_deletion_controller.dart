import 'package:flutter/foundation.dart';

import '../../../core/failure_text.dart';
import '../../../core/load_state.dart';
import '../../devmcp/application/dev_session_controller.dart';
import '../../devmcp/domain/dev_session.dart';
import '../domain/account_deletion.dart';

/// Deleting the signed-in person's own account. Every decision is the backend's: who is asking, which account (always their own), whether the
/// confirmation is valid. This only asks, shows the answer, and ends the local sign-in as soon as the backend says access is closed.
class AccountDeletionController extends ChangeNotifier {
  AccountDeletionController(this._session, this._backend, {required this.clearLocalSignIn});
  final DevSessionController _session;
  final AccountDeletionBackend _backend;

  /// Forgets everything this phone holds for the account (tokens, vault entries, backend session). Called when the backend closed the account.
  final Future<void> Function() clearLocalSignIn;

  LoadStatus status = LoadStatus.empty;
  DeletionStatus deletion = DeletionStatus.none;
  DeletionPreview? preview;
  String? message;
  bool busy = false;

  /// True once a request was accepted on this phone: the sign-in was ended and the person is told how to cancel.
  bool requestedHere = false;
  int _loads = 0;

  Future<T> _call<T>(Future<T> Function(DevCredentials c) body) async {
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

  void reset() {
    _loads++;
    deletion = DeletionStatus.none;
    preview = null;
    message = null;
    busy = false;
    status = LoadStatus.empty;
    notifyListeners();
  }

  Future<void> load() async {
    final n = ++_loads;
    if (_session.liveCredentials == null) return reset();
    status = LoadStatus.loading;
    notifyListeners();
    try {
      final d = await _call(_backend.deletionStatus);
      if (n != _loads) return;
      deletion = d;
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

  /// Step 1: ask what would be deleted. Nothing is requested yet.
  Future<bool> prepare() async {
    if (busy) return false;
    busy = true;
    message = null;
    notifyListeners();
    try {
      preview = await _call(_backend.prepareDeletion);
      return true;
    } on OfflineException catch (e) {
      message = '${e.message ?? offlineFallback} Nothing was deleted.';
    } on RepositoryException catch (e) {
      message = e.message;
    } finally {
      busy = false;
      notifyListeners();
    }
    return false;
  }

  /// Step 2: only after the person typed the phrase. On success the backend has already closed every session, so the local sign-in ends too.
  Future<bool> confirm(String typed) async {
    final p = preview;
    if (busy || p == null) return false;
    if (typed.trim() != deletionPhrase) {
      message = 'Type $deletionPhrase exactly to confirm.';
      notifyListeners();
      return false;
    }
    busy = true;
    message = null;
    notifyListeners();
    try {
      deletion = await _call((c) => _backend.requestDeletion(c, confirmationId: p.confirmationId, phrase: deletionPhrase));
      requestedHere = true;
      preview = null;
      busy = false;
      notifyListeners();
      await clearLocalSignIn();
      return true;
    } on OfflineException catch (e) {
      message = '${e.message ?? offlineFallback} Nothing was deleted.';
    } on RepositoryException catch (e) {
      message = e.message;
    }
    busy = false;
    notifyListeners();
    return false;
  }

  Future<bool> cancel() async {
    if (busy) return false;
    busy = true;
    message = null;
    notifyListeners();
    try {
      deletion = await _call(_backend.cancelDeletion);
      requestedHere = false;
      return true;
    } on OfflineException catch (e) {
      message = '${e.message ?? offlineFallback} Your account is still scheduled for deletion.';
    } on RepositoryException catch (e) {
      message = e.message;
    } finally {
      busy = false;
      notifyListeners();
    }
    return false;
  }
}
