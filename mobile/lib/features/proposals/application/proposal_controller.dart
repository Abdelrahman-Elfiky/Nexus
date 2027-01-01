/// The proposals waiting for this person, and their decisions. Memory only: nothing about a proposal is saved on the device, and a
/// decision is made on the backend, which re-checks who is asking and that the person approved exactly the document they were shown.
library;

import 'package:flutter/foundation.dart';

import '../../../core/failure_text.dart';
import '../../../core/load_state.dart';
import '../../devmcp/application/dev_session_controller.dart';
import '../../devmcp/domain/dev_proposals.dart';
import '../../devmcp/domain/dev_session.dart';
import '../domain/proposal.dart';

class ProposalController extends ChangeNotifier {
  ProposalController(this._session, this._backend);
  final DevSessionController _session;
  final DevProposalBackend _backend;

  /// Called after an approval, so the library reads the dashboard the backend has just created.
  VoidCallback? onApproved;

  LoadStatus status = LoadStatus.empty;
  List<ProposalSummary> pending = const [];
  String? message;

  /// The last load failed because the sign-in itself was rejected (not because the backend is down).
  bool needsSignIn = false;

  /// The proposal a decision is being sent for; a second tap is ignored meanwhile.
  String? busyId;
  int _loads = 0;

  int get count => pending.length;

  /// Runs one backend call with live credentials and turns every failure into what the screens understand.
  Future<T> _call<T>(Future<T> Function(DevCredentials c) body) async {
    final c = _session.liveCredentials;
    if (c == null) throw const RepositoryException('Not connected to the development backend. Pair it under Account → Development backend.');
    try {
      return await body(c);
    } on BackendFailure catch (f) {
      switch (f.kind) {
        case FailureKind.unreachable:
          throw OfflineException(f.message);
        case FailureKind.unauthorized:
          _session.sessionRejected();
          throw const SessionExpiredException();
        default:
          throw RepositoryException(f.message);
      }
    }
  }

  Future<void> load() async {
    if (_session.liveCredentials == null) {
      _loads++;
      pending = const [];
      status = LoadStatus.empty;
      message = null;
      notifyListeners();
      return;
    }
    final n = ++_loads;
    if (pending.isEmpty) {
      status = LoadStatus.loading;
      notifyListeners();
    }
    try {
      final raw = await _call((c) => _backend.listProposals(c));
      if (n != _loads) return;
      pending = [
        for (final j in raw) ...[if (ProposalSummary.parse(j) case final p? when p.pending) p],
      ]..sort((a, b) => b.createdAt.compareTo(a.createdAt));
      status = pending.isEmpty ? LoadStatus.empty : LoadStatus.ready;
      message = null;
      needsSignIn = false;
    } on OfflineException catch (e) {
      if (n != _loads) return;
      status = LoadStatus.offline;
      message = e.message ?? offlineFallback;
      needsSignIn = false;
    } on RepositoryException catch (e) {
      if (n != _loads) return;
      pending = const [];
      status = LoadStatus.error;
      message = e.message;
      needsSignIn = e is SessionExpiredException;
    }
    notifyListeners();
  }

  Future<ProposalDetail> detail(String id) async {
    if (!isProposalId(id)) throw const RepositoryException('This proposal is not valid.');
    final json = await _call((c) => _backend.proposal(c, id));
    final d = ProposalDetail.parse(json);
    if (d == null) throw const RepositoryException('The backend sent a proposal this app cannot read.');
    return d;
  }

  Future<Map<String, dynamic>> data(String id, Map<String, String> controls) => _call((c) => _backend.proposalData(c, id, controls));

  /// Approves the document the person is looking at. Returns null when it was saved, otherwise a message to show.
  Future<String?> approve(ProposalDetail shown) async {
    if (busyId != null) return 'Another decision is being sent.';
    if (shown.problem != null) return 'This proposal cannot be approved.';
    busyId = shown.summary.id;
    notifyListeners();
    try {
      await _call((c) => _backend.approveProposal(c, shown.summary.id, shown.summary.sha256));
      onApproved?.call();
      return null;
    } on OfflineException {
      return 'Cannot reach the backend. Nothing was saved.';
    } on RepositoryException catch (e) {
      return e.message;
    } finally {
      busyId = null;
      await load();
    }
  }

  Future<String?> reject(ProposalSummary p) async {
    if (busyId != null) return 'Another decision is being sent.';
    busyId = p.id;
    notifyListeners();
    try {
      await _call((c) => _backend.rejectProposal(c, p.id));
      return null;
    } on OfflineException {
      return 'Cannot reach the backend. Nothing was changed.';
    } on RepositoryException catch (e) {
      return e.message;
    } finally {
      busyId = null;
      await load();
    }
  }
}
