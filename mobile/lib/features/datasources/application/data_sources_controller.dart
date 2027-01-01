/// The person's uploaded data sources. Memory only: the file bytes exist just long enough to be sent, and nothing about a source is saved here.
library;

import 'dart:async';

import 'package:flutter/foundation.dart';

import '../../devmcp/application/dev_session_controller.dart';
import '../../devmcp/domain/dev_session.dart';
import '../domain/data_source.dart';

enum SourcesStatus { idle, loading, ready, offline, error }

class DataSourcesController extends ChangeNotifier {
  DataSourcesController(this._session, this._backend, this._picker, [this._proposals]);
  final DevSourceProposalBackend? _proposals;
  final DevSessionController _session;
  final DevSourceBackend _backend;
  final CsvPicker _picker;

  /// Called after the backend created a dashboard, so the library reads it.
  VoidCallback? onDashboardCreated;

  /// Files an assistant offered that are waiting for this person's decision. Memory only.
  List<SourceProposal> waiting = const [];
  String? waitingMessage;
  String? busyFileId;
  SourcesStatus status = SourcesStatus.idle;
  List<DataSourceInfo> sources = const [];
  String? message;
  bool busy = false;
  int _loads = 0;

  /// True only for a real signed-in session: development pairing has no uploaded data.
  bool get available => _session.viaOAuth && _session.liveCredentials != null;

  Future<T> _call<T>(Future<T> Function(DevCredentials c) body) async {
    final c = _session.liveCredentials;
    if (c == null || !c.viaOAuth) throw const BackendFailure(FailureKind.unauthorized, 'Sign in to use your data sources.');
    try {
      return await body(c);
    } on BackendFailure catch (f) {
      if (f.kind == FailureKind.unauthorized) _session.sessionRejected();
      rethrow;
    }
  }

  void _fail(Object e) {
    if (e is BackendFailure) {
      status = e.kind == FailureKind.unreachable ? SourcesStatus.offline : SourcesStatus.error;
      message = e.message; // why: the address is retired, the service is down, it timed out, the sign-in was rejected
    } else if (e is PickFailure) {
      message = e.message;
      status = sources.isEmpty ? SourcesStatus.error : SourcesStatus.ready;
    } else {
      status = SourcesStatus.error;
      message = 'Something went wrong. Try again.';
    }
  }

  /// Reads the files waiting for approval. A failure here never hides the person's sources.
  Future<void> loadWaiting() async {
    final p = _proposals;
    if (p == null || !available) {
      if (waiting.isNotEmpty) {
        waiting = const [];
        notifyListeners();
      }
      return;
    }
    try {
      final raw = await _call((c) => p.listSourceProposals(c));
      waiting = [for (final j in raw) ?SourceProposal.parse(j)]..sort((a, b) => b.expiresAt.compareTo(a.expiresAt));
      waitingMessage = null;
    } catch (_) {
      // keep what was shown; the next read corrects it
    }
    notifyListeners();
  }

  /// The file with its first rows, for the person to look at before deciding.
  Future<SourceProposal> reviewFile(String id) async {
    final p = _proposals;
    if (p == null) throw const BackendFailure(FailureKind.malformed, 'Not available.');
    final x = SourceProposal.parse(await _call((c) => p.sourceProposal(c, id)));
    if (x == null) throw const BackendFailure(FailureKind.malformed, 'The backend sent a file this app cannot read.');
    return x;
  }

  /// Approves exactly the file whose fingerprint the person saw. Returns null when saved, otherwise the message to show.
  Future<String?> approveFile(SourceProposal shown) => _decide(shown.id, (p, c) => p.approveSourceProposal(c, shown.id, shown.sha256), approved: true);
  Future<String?> rejectFile(SourceProposal shown) => _decide(shown.id, (p, c) => p.rejectSourceProposal(c, shown.id), approved: false);

  Future<String?> _decide(String id, Future<void> Function(DevSourceProposalBackend, DevCredentials) send, {required bool approved}) async {
    final p = _proposals;
    if (p == null || busyFileId != null || !available) return 'Another decision is being sent.';
    busyFileId = id;
    notifyListeners();
    try {
      await _call((c) => send(p, c));
      return null;
    } on BackendFailure catch (f) {
      return f.kind == FailureKind.unreachable ? 'Cannot reach the backend. Nothing was changed.' : f.message;
    } finally {
      busyFileId = null;
      await loadWaiting();
      if (approved) await load();
    }
  }

  Future<void> load() async {
    unawaited(loadWaiting());
    if (!available) {
      _loads++;
      sources = const [];
      status = SourcesStatus.idle;
      message = null;
      notifyListeners();
      return;
    }
    final n = ++_loads;
    if (sources.isEmpty) {
      status = SourcesStatus.loading;
      notifyListeners();
    }
    try {
      final list = await _call((c) => _backend.listSources(c));
      if (n != _loads) return;
      sources = list;
      status = SourcesStatus.ready;
      message = null;
    } catch (e) {
      if (n != _loads) return;
      _fail(e);
    }
    notifyListeners();
  }

  /// Picks a file and sends it. Returns true when the backend accepted it. A refusal's reason is shown in [message].
  Future<bool> upload() async {
    if (busy || !available) return false;
    busy = true;
    message = null;
    notifyListeners();
    try {
      final picked = await _picker.pick();
      if (picked == null) return false;
      final info = await _call((c) => _backend.uploadSource(c, nameFor(picked.name), picked.bytes));
      sources = [info, ...sources.where((s) => s.id != info.id)];
      status = SourcesStatus.ready;
      return true;
    } catch (e) {
      _fail(e);
      return false;
    } finally {
      busy = false;
      notifyListeners();
    }
  }

  Future<bool> remove(String id) async {
    if (busy || !sourceIdPattern.hasMatch(id)) return false;
    busy = true;
    message = null;
    notifyListeners();
    try {
      await _call((c) => _backend.deleteSource(c, id));
      sources = [
        for (final s in sources)
          if (s.id != id) s,
      ];
      return true;
    } catch (e) {
      _fail(e);
      return false;
    } finally {
      busy = false;
      notifyListeners();
    }
  }

  Future<bool> createDashboard(String sourceId, SourceMapping mapping) async {
    if (busy || !sourceIdPattern.hasMatch(sourceId)) return false;
    busy = true;
    message = null;
    notifyListeners();
    try {
      await _call((c) => _backend.createDashboard(c, sourceId, mapping));
      onDashboardCreated?.call();
      return true;
    } catch (e) {
      _fail(e);
      return false;
    } finally {
      busy = false;
      notifyListeners();
    }
  }

  /// A source is named after its file, without the extension, at most 60 characters.
  @visibleForTesting
  static String nameFor(String file) {
    var n = file.trim().replaceAll(RegExp(r'\.(csv|txt)$', caseSensitive: false), '').replaceAll(RegExp(r'[\u0000-\u001f\u007f]'), ' ').trim();
    if (n.isEmpty) n = 'Uploaded data';
    return n.length > 60 ? n.substring(0, 60).trim() : n;
  }
}
