/// DEVELOPMENT ONLY: drives one conversation with the scripted TEST provider on the isolated development backend. Holds no credentials of
/// its own: it asks the pairing session for them on every call. Replies and tool results come only from the backend.
library;

import 'dart:async';

import 'package:flutter/foundation.dart';

import '../../dashboards/domain/dashboard_repository.dart';
import '../domain/dev_chat.dart';
import '../domain/dev_session.dart';
import 'dev_session_controller.dart';

const testProviderBanner = 'TEST PROVIDER — NOT CLAUDE';

class DevChatController extends ChangeNotifier {
  DevChatController(this._session, this._backend) {
    _session.addListener(_onSession);
  }

  final DevSessionController _session;
  final DevChatBackend _backend;

  final List<ChatMessage> messages = [];

  /// null = not asked yet, false = the person has not granted chat sharing, true = granted.
  bool? consentActive;
  bool noAssistant = false;
  bool turnActive = false;
  bool busy = false;
  bool connectionLost = false;
  String? error;
  String? providerLabel;

  String? _conversationId;
  int _generation = 0;
  StreamSubscription<ChatEvent>? _sub;
  bool _disposed = false;

  /// Set by the app: which dashboard the person has selected. In A2 this is only shown beside the chat; nothing is sent to the backend
  /// with a message (what may leave the device for an assistant is a later, separate decision).
  DashboardContext? Function()? contextProvider;
  DashboardContext? get context => contextProvider?.call();

  bool get hasConversation => _conversationId != null;
  bool get ready => _session.connected && consentActive == true;
  ChatMessage? get pendingApproval => messages.where((m) => m.awaitingApproval).firstOrNull;

  void _changed() {
    if (!_disposed) notifyListeners();
  }

  /// The pairing session ended (revoked, expired, forgotten): nothing of the conversation stays on screen.
  void _onSession() {
    if (!_session.connected && (_conversationId != null || consentActive != null || messages.isNotEmpty)) reset();
    // A session that has just connected: find out whether the person has already granted chat sharing (this only reads).
    // The assistant chat is a development-backend feature that uses the browser-style /api/consent. A real (OAuth) sign-in has no such route: asking
    // sent that call with a token the route cannot verify, was refused, and the refusal made the session refresh and ask again (the flicker loop).
    if (_session.connected && !_session.viaOAuth && consentActive == null && !_asking && !_disposed) {
      _asking = true;
      refreshConsent().whenComplete(() => _asking = false);
    }
  }

  bool _asking = false;

  void reset() {
    _generation++;
    _sub?.cancel();
    _sub = null;
    _conversationId = null;
    messages.clear();
    consentActive = null;
    noAssistant = false;
    turnActive = false;
    busy = false;
    connectionLost = false;
    error = null;
    providerLabel = null;
    _changed();
  }

  /// A backend call with live credentials; an `unauthorized` answer ends the pairing session.
  Future<T?> _call<T>(Future<T> Function(DevCredentials c) body) async {
    final c = _session.liveCredentials;
    if (c == null) {
      error = 'Connect to the development backend first (Account → Development backend).';
      _changed();
      return null;
    }
    try {
      return await body(c);
    } on BackendFailure catch (f) {
      if (f.kind == FailureKind.unauthorized) {
        _session.sessionRejected();
      } else {
        error = f.message;
        if (f.kind == FailureKind.unreachable) connectionLost = true;
      }
      _changed();
      return null;
    }
  }

  Future<void> refreshConsent() async {
    if (_session.viaOAuth) return; // no browser-style /api/consent for a real sign-in (see _onSession)
    error = null;
    final c = await _call((c) => _backend.chatConsent(c));
    if (!_session.connected) return;
    // _call returns null both for "no assistant" and for a failure; tell them apart by the error it left.
    if (error == null) {
      noAssistant = c == null;
      consentActive = c ?? false;
    }
    _changed();
  }

  /// The person pressed the explicit grant button (and confirmed it). Never called automatically.
  Future<void> grantConsent() async {
    if (busy) return;
    busy = true;
    error = null;
    _changed();
    await _call((c) => _backend.grantChatConsent(c));
    busy = false;
    if (error == null) await refreshConsent();
    _changed();
  }

  Future<ConversationState?> _snapshot(String id) => _call((c) => _backend.read(c, id));

  /// Sends one message and follows the reply to its end. Returns once the reply is finished or the connection was lost.
  Future<void> send(String raw) async {
    final text = raw.trim();
    if (text.isEmpty || text.length > 8000 || turnActive || busy || !ready) return;
    busy = true;
    error = null;
    connectionLost = false;
    _changed();
    final gen = _generation;
    try {
      var id = _conversationId;
      id ??= await _call((c) => _backend.createConversation(c));
      if (id == null || gen != _generation) return;
      _conversationId = id;
      final outcome = await _call((c) => _backend.send(c, id!, text));
      if (outcome == null || gen != _generation) return;
      if (!outcome.processed) {
        if (outcome.code == 'consent_required') consentActive = false;
        error = outcome.message ?? 'The message was not processed. Nothing was sent to the assistant and no tool ran.';
        await _refreshMessages(id);
        return;
      }
      turnActive = true;
      busy = false;
      _changed();
      await _follow(id, gen);
    } finally {
      busy = false;
      _changed();
    }
  }

  Future<void> _refreshMessages(String id) async {
    final s = await _snapshot(id);
    if (s == null) return;
    _replace(s.messages);
    providerLabel = s.providerLabel;
    turnActive = s.turnActive;
    _changed();
  }

  void _replace(List<ChatMessage> all) {
    messages
      ..clear()
      ..addAll(all);
  }

  void _upsert(ChatMessage m) {
    final i = messages.indexWhere((x) => x.id == m.id);
    if (i >= 0) {
      messages[i] = m;
    } else {
      messages.add(m);
    }
  }

  /// Reads the live stream until the reply ends. A stream that ends because it is time to renew its token is reopened; a lost connection
  /// stops here with [connectionLost] set, and [reconnect] picks it up again.
  Future<void> _follow(String id, int gen) async {
    for (var attempt = 0; attempt < 40 && gen == _generation; attempt++) {
      final c = _session.liveCredentials;
      if (c == null) return;
      final end = Completer<String>();
      void finish(String how) {
        if (!end.isCompleted) end.complete(how);
      }

      _sub = _backend
          .events(c, id)
          .listen(
            (e) {
              if (gen != _generation) return;
              switch (e) {
                case SnapshotEvent():
                  _replace(e.messages);
                  providerLabel = e.providerLabel ?? providerLabel;
                  turnActive = e.turnActive;
                  if (!e.turnActive) finish('done');
                case MessageEvent():
                  _upsert(e.message);
                case TurnEvent():
                  turnActive = e.active;
                  if (!e.active) finish('done');
                case ClosedEvent():
                  finish(e.reason);
                case PingEvent():
                  break;
              }
              _changed();
            },
            onError: (Object err) {
              if (err is BackendFailure && err.kind == FailureKind.unauthorized) {
                _session.sessionRejected();
                finish('unauthorized');
              } else {
                error = err is BackendFailure ? err.message : 'The live connection failed.';
                finish('lost');
              }
            },
            onDone: () => finish('ended'),
            cancelOnError: true,
          );
      final how = await end.future;
      await _sub?.cancel();
      _sub = null;
      if (gen != _generation) return;
      if (how == 'done') {
        await _refreshMessages(id);
        return;
      }
      if (how == 'lost') {
        connectionLost = true;
        _changed();
        return;
      }
      if (how == 'not_authorized' || how == 'deleted' || how == 'unauthorized') {
        turnActive = false;
        error = 'The conversation is no longer available.';
        _changed();
        return;
      }
      // renew / ended: open the stream again; its first event is a fresh snapshot.
    }
  }

  /// After a lost connection: look at where the reply got to, and keep following it if it is still running.
  Future<void> reconnect() async {
    final id = _conversationId;
    if (id == null) return;
    error = null;
    connectionLost = false;
    _changed();
    final gen = _generation;
    final s = await _snapshot(id);
    if (s == null || gen != _generation) return;
    _replace(s.messages);
    turnActive = s.turnActive;
    _changed();
    if (s.turnActive) await _follow(id, gen);
  }

  /// Stop the reply being written. The backend aborts the provider and any pending tool.
  Future<void> stop() async {
    final id = _conversationId;
    if (id == null || !turnActive) return;
    await _call((c) => _backend.cancel(c, id));
  }

  /// The person's answer to an approval card. Only this call can approve; nothing the assistant does can.
  Future<void> answer(String approvalId, {required bool approve}) async {
    final id = _conversationId;
    if (id == null) return;
    final ok = await _call((c) => _backend.answerApproval(c, id, approvalId, approve: approve));
    if (ok == false) {
      error = 'That request is no longer waiting for an answer.';
      _changed();
    }
  }

  void newChat() {
    final id = _conversationId;
    final consent = consentActive;
    _generation++;
    _sub?.cancel();
    _sub = null;
    // A reply still running in the old conversation is stopped, not left to run in the background.
    if (id != null && turnActive) unawaited(_call((c) => _backend.cancel(c, id)));
    _conversationId = null;
    messages.clear();
    turnActive = false;
    busy = false;
    connectionLost = false;
    error = null;
    consentActive = consent;
    _changed();
  }

  @override
  void dispose() {
    _disposed = true;
    _generation++;
    _sub?.cancel();
    _session.removeListener(_onSession);
    super.dispose();
  }
}
