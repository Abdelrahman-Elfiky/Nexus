/// DEVELOPMENT ONLY: talks to the development backend using only `dart:io`: https to `NEXUS_API_ORIGIN` when given, otherwise plain HTTP to localhost (a localhost development backend).
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart' show debugPrint, kDebugMode;

import 'dart:typed_data';

import '../../auth/domain/token_set.dart';
import '../../datasources/domain/data_source.dart';
import '../domain/dev_chat.dart';
import '../domain/dev_dashboards.dart';
import '../domain/dev_proposals.dart';
import '../../connections/domain/claude_connection.dart';
import '../../account/domain/account_deletion.dart';
import '../domain/dev_session.dart';

class HttpDevBackend implements DevBackend, DevChatBackend, DevDashboardBackend, DevProposalBackend, DevSourceBackend, DevSourceProposalBackend, ConnectionsBackend, AccountDeletionBackend {
  /// [origin] (build define `NEXUS_API_ORIGIN`) is the backend's address (an https origin: host and optional port); plain `http://` is accepted only for a loopback host.
  /// Left empty, the backend is `host:port` on this machine (loopback development default; no USB tunnel is assumed).
  HttpDevBackend({String host = 'localhost', int port = 8787, this.clientId = 'nexus-mobile-dev', String origin = const String.fromEnvironment('NEXUS_API_ORIGIN')})
    : _secure = origin.isNotEmpty && parseOrigin(origin).scheme == 'https',
      host = origin.isNotEmpty ? parseOrigin(origin).host : host,
      port = origin.isNotEmpty ? parseOrigin(origin).port : port;

  /// The only origins this client will talk to: https anywhere, http only to a loopback name. Throws [ArgumentError] otherwise.
  static Uri parseOrigin(String origin) {
    final u = Uri.tryParse(origin);
    final loopback = u != null && (u.host == 'localhost' || u.host == '127.0.0.1' || u.host == '::1');
    final ok =
        u != null &&
        u.hasAuthority &&
        u.host.isNotEmpty &&
        u.userInfo.isEmpty &&
        (u.path.isEmpty || u.path == '/') &&
        !u.hasQuery &&
        !u.hasFragment &&
        (u.scheme == 'https' || (u.scheme == 'http' && loopback));
    if (!ok) throw ArgumentError('NEXUS_API_ORIGIN must be an https origin (http is allowed only for localhost).');
    return u.hasPort ? u : u.replace(port: u.scheme == 'https' ? 443 : 80);
  }

  final bool _secure;

  /// The same calls, as the signed-in person's own phone: /api/mobile/v1/* with the OAuth access token and no Origin header.
  static String _route(DevCredentials c, String path) => c.viaOAuth && path.startsWith('/api/') ? '/api/mobile/v1/${path.substring(5)}' : path;
  final String host;
  final int port;

  /// The client id the development server puts in the MCP token; consent is granted to this recipient.
  final String clientId;

  String get _origin => '${_secure ? 'https' : 'http'}://$host${_secure && port == 443 ? '' : ':$port'}';
  @override
  String get address => _secure && port == 443 ? host : '$host:$port';

  int _id = 0;

  /// One request. Returns the status and the body text; maps every network failure to [FailureKind.unreachable].
  ///
  /// A GET (which changes nothing) that fails at the network level is tried once more after a short pause, then reported: never an endless loop.
  Future<(int, String)> _send(String method, String path, {Object? body, List<int>? bytes, String? contentType, Map<String, String> headers = const {}}) async {
    try {
      return await _sendOnce(method, path, body: body, bytes: bytes, contentType: contentType, headers: headers);
    } on BackendFailure catch (f) {
      if (method != 'GET' || f.kind != FailureKind.unreachable || f.message.contains('cannot be found')) rethrow;
      await Future<void>.delayed(retryPause);
      return _sendOnce(method, path, body: body, bytes: bytes, contentType: contentType, headers: headers);
    }
  }

  /// Pause before the single retry of a failed GET.
  static Duration retryPause = const Duration(milliseconds: 800);

  Future<(int, String)> _sendOnce(String method, String path, {Object? body, List<int>? bytes, String? contentType, Map<String, String> headers = const {}}) async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 5);
    try {
      final request = await client.openUrl(method, Uri.parse('$_origin$path')).timeout(const Duration(seconds: 6));
      headers.forEach(request.headers.set);
      if (body != null) {
        request.headers.set('content-type', 'application/json');
        request.write(jsonEncode(body));
      } else if (bytes != null) {
        request.headers.set('content-type', contentType ?? 'application/octet-stream');
        request.contentLength = bytes.length;
        request.add(bytes);
      }
      final response = await request.close().timeout(const Duration(seconds: 10));
      final text = await response.transform(utf8.decoder).join().timeout(const Duration(seconds: 10));
      if (kDebugMode && response.statusCode >= 400) debugPrint('[nexus-http] $method $path -> HTTP ${response.statusCode}');
      return (response.statusCode, text);
    } on SocketException catch (e) {
      // The host name itself does not resolve: the address built into this app no longer exists (for example a temporary tunnel that was closed).
      if (e.message.contains('Failed host lookup') || (e.osError?.message ?? '').contains('No address associated')) {
        throw BackendFailure(FailureKind.unreachable, 'The Nexus address $host cannot be found. This build may point at a retired address; install an updated build.');
      }
      throw BackendFailure(FailureKind.unreachable, 'Cannot reach the Nexus service at $host. Check your connection and try again.');
    } on TimeoutException {
      throw BackendFailure(FailureKind.unreachable, 'The Nexus service at $host did not answer in time. Try again.');
    } on TlsException {
      // The certificate was not accepted or the secure handshake failed. Not retried (it would fail the same way) and no certificate details are shown.
      throw BackendFailure(FailureKind.server, 'A secure connection to the Nexus service at $host could not be made, so the connection was not trusted. Try again later.');
    } on IOException {
      throw const BackendFailure(FailureKind.unreachable, 'The connection to the Nexus service was interrupted. Try again.');
    } finally {
      client.close(force: true);
    }
  }

  static Map<String, dynamic>? _json(String text) {
    try {
      final v = jsonDecode(text);
      return v is Map<String, dynamic> ? v : null;
    } catch (_) {
      return null;
    }
  }

  /// The browser-style calls (consent) need the session token and this origin, exactly as the web app sends them.
  /// `x-nexus-features`: this app shows the data files that come with a dashboard proposal, so the backend may offer it those (an older app is never shown them).
  Map<String, String> _sessionHeaders(DevCredentials c) => {'authorization': 'Bearer ${c.sessionToken}', if (!c.viaOAuth) 'origin': _origin, 'x-nexus-features': 'bundle-review'};

  @override
  Future<DevCredentials> pair(String code) async {
    final (status, text) = await _send('POST', '/dev/pair', body: {'code': code.trim().toUpperCase()}, headers: const {});
    final json = _json(text);
    if (status == 200) {
      final mcp = json?['mcpToken'], session = json?['sessionToken'], exp = json?['expiresAt'];
      if (mcp is String && session is String && exp is int) {
        return DevCredentials(mcpToken: mcp, sessionToken: session, expiresAt: DateTime.fromMillisecondsSinceEpoch(exp * 1000));
      }
      throw const BackendFailure(FailureKind.malformed, 'The backend answered in an unexpected way.');
    }
    switch (json?['error']) {
      case 'wrong_code':
        throw const BackendFailure(FailureKind.wrongCode, 'That pairing code is not correct.');
      case 'code_expired':
        throw const BackendFailure(FailureKind.codeExpired, 'The pairing code has expired or was already used. Type `code` in the PC console for a new one.');
      case 'locked':
        throw const BackendFailure(FailureKind.locked, 'Too many wrong codes. Type `code` in the PC console for a new one.');
    }
    throw BackendFailure(FailureKind.server, 'The backend refused pairing (HTTP $status).');
  }

  /// A JSON-RPC call to the real /mcp endpoint. The reply is plain JSON or one server-sent event.
  Future<Map<String, dynamic>> _rpc(DevCredentials c, String method, [Map<String, dynamic> params = const {}]) async {
    final (status, text) = await _send(
      'POST',
      '/mcp',
      body: {'jsonrpc': '2.0', 'id': ++_id, 'method': method, 'params': params},
      headers: {'authorization': 'Bearer ${c.mcpToken}', 'accept': 'application/json, text/event-stream'},
    );
    if (status == 401) throw const BackendFailure(FailureKind.unauthorized, 'The development session is no longer valid.');
    if (status == 403) throw const BackendFailure(FailureKind.forbidden, 'The backend refused this request.');
    if (status != 200) throw BackendFailure(FailureKind.server, 'The MCP endpoint answered HTTP $status.');
    var json = _json(text);
    if (json == null) {
      final line = text.split('\n').firstWhere((l) => l.startsWith('data:'), orElse: () => '');
      json = _json(line.substring(line.isEmpty ? 0 : 5).trim());
    }
    if (json == null) throw const BackendFailure(FailureKind.malformed, 'The MCP answer could not be read.');
    return json;
  }

  @override
  Future<List<McpToolInfo>> listTools(DevCredentials c) async {
    final r = await _rpc(c, 'tools/list');
    final tools = (r['result'] as Map<String, dynamic>?)?['tools'];
    if (tools is! List) throw const BackendFailure(FailureKind.malformed, 'The tool list could not be read.');
    return [
      for (final t in tools.whereType<Map<String, dynamic>>())
        if (t['name'] is String) McpToolInfo(name: t['name'] as String, description: (t['description'] as String?) ?? ''),
    ];
  }

  // Outside assistants. The person's own choice, over their own signed-in session (/api/mobile/v1/consent): never anyone else's.
  SharingState _sharing(int status, String text) => parseSharing(status, text);

  /// How a consent answer becomes the state the screen shows (exposed so tests can feed it the real backend shape).
  static SharingState parseSharing(int status, String text) {
    final json = _json(text);
    if (status == 401) throw const BackendFailure(FailureKind.unauthorized, 'You are signed out. Sign in again.');
    final mcp = json?['mcp'];
    if (kDebugMode) debugPrint('[nexus-consent] GET state -> HTTP $status mcpEntries=${mcp is List ? mcp.length : -1} orgEnabled=${json?['organizationEnabled']}');
    if (status == 200 && mcp is List) {
      return SharingState(organizationEnabled: json?['organizationEnabled'] == true, connections: [for (final m in mcp) ?ClaudeConnection.parse(m)]);
    }
    final code = json?['error'];
    throw BackendFailure(FailureKind.server, switch (code) {
      'organization_off' => 'Sharing is not enabled for your workspace by the Nexus operator.',
      'stale' => 'This changed meanwhile. Pull to refresh and try again.',
      'disconnected' => 'This connection was disconnected.',
      't0_required' => 'Allow conversation text first.',
      't1_required' => 'Allow navigation and dashboard proposals first.',
      't2_required' => 'Allow names and columns of your uploaded files first.',
      _ => 'The backend refused this (HTTP $status).',
    });
  }

  @override
  Future<DeletionStatus> deletionStatus(DevCredentials c) async {
    final (status, text) = await _send('GET', _route(c, '/api/account/deletion'), headers: _sessionHeaders(c));
    return _parseDeletion(status, text);
  }

  @override
  Future<DeletionPreview> prepareDeletion(DevCredentials c) async {
    final (status, text) = await _send('POST', _route(c, '/api/account/deletion/prepare'), body: <String, Object?>{}, headers: _sessionHeaders(c));
    if (status == 401) throw const BackendFailure(FailureKind.unauthorized, 'You are signed out. Sign in again.');
    final parsed = status == 200 ? DeletionPreview.parse(_json(text)) : null;
    if (parsed != null) return parsed;
    throw BackendFailure(FailureKind.server, status == 403 ? 'Only the owner of this workspace can delete the account.' : 'Nexus could not start the deletion. Nothing was deleted.');
  }

  @override
  Future<DeletionStatus> requestDeletion(DevCredentials c, {required String confirmationId, required String phrase}) async {
    final (status, text) = await _send(
      'POST',
      _route(c, '/api/account/deletion'),
      body: {'confirmationId': confirmationId, 'phrase': phrase, 'acknowledge': deletionAcknowledgement},
      headers: _sessionHeaders(c),
    );
    return _parseDeletion(status, text);
  }

  @override
  Future<DeletionStatus> cancelDeletion(DevCredentials c) async {
    final (status, text) = await _send('POST', _route(c, '/api/account/deletion/cancel'), body: <String, Object?>{}, headers: _sessionHeaders(c));
    return _parseDeletion(status, text);
  }

  /// How a deletion answer becomes the state the screen shows (exposed so tests can feed it the real backend shape).
  static DeletionStatus parseDeletion(int status, String text) => _parseDeletion(status, text);

  static DeletionStatus _parseDeletion(int status, String text) {
    if (status == 401) throw const BackendFailure(FailureKind.unauthorized, 'You are signed out. Sign in again.');
    final parsed = status == 200 || status == 409 ? DeletionStatus.parse(_json(text)) : null;
    if (parsed != null) return parsed;
    throw BackendFailure(FailureKind.server, switch (status) {
      403 => 'Only the owner of this workspace can do this.',
      404 => 'There is no deletion to cancel.',
      400 => 'That confirmation was not accepted or has expired. Start again.',
      503 => 'Nexus could not record that. Nothing was changed.',
      _ => 'The backend refused this (HTTP $status).',
    });
  }

  @override
  Future<WorkspaceSharing> workspaceSharing(DevCredentials c) async {
    final (status, text) = await _send('GET', _route(c, '/api/sharing'), headers: _sessionHeaders(c));
    return parseWorkspaceSharing(status, text);
  }

  @override
  Future<WorkspaceSharing> setWorkspaceSharing(DevCredentials c, {required bool enabled}) async {
    final (status, text) = await _send(
      'POST',
      _route(c, enabled ? '/api/sharing/enable' : '/api/sharing/disable'),
      body: enabled ? {'acknowledge': sharingAcknowledgement} : <String, Object?>{},
      headers: _sessionHeaders(c),
    );
    return parseWorkspaceSharing(status, text);
  }

  /// How a sharing answer becomes the state the screen shows (exposed so tests can feed it the real backend shape).
  static WorkspaceSharing parseWorkspaceSharing(int status, String text) {
    final json = _json(text);
    if (status == 401) throw const BackendFailure(FailureKind.unauthorized, 'You are signed out. Sign in again.');
    final parsed = status == 200 ? WorkspaceSharing.parse(json) : null;
    if (parsed != null) return parsed;
    throw BackendFailure(FailureKind.server, switch (status) {
      403 => 'Only the owner of this workspace can change this.',
      503 => 'Nexus could not save that change. Nothing was turned on.',
      _ => 'The backend refused this (HTTP $status).',
    });
  }

  @override
  Future<SharingState> sharing(DevCredentials c) async {
    final (status, text) = await _send('GET', _route(c, '/api/consent'), headers: _sessionHeaders(c));
    return _sharing(status, text);
  }

  @override
  Future<SharingState> allow(DevCredentials c, ClaudeConnection connection, String tier) async {
    if (tier != 'T0' && tier != 'T1' && tier != 'T2' && tier != 'T3') throw const BackendFailure(FailureKind.notPermitted, 'Unknown choice.');
    final fresh = (await sharing(c)).connections.where((x) => x.clientId == connection.clientId).firstOrNull;
    if (fresh == null) throw const BackendFailure(FailureKind.server, 'This connection is no longer known to the backend.');
    final (status, text) = await _send('POST', _route(c, '/api/consent'), body: {'kind': 'mcp', 'clientId': fresh.clientId, 'tier': tier, 'revision': fresh.revision}, headers: _sessionHeaders(c));
    return _sharing(status, text);
  }

  @override
  Future<SharingState> turnOff(DevCredentials c, ClaudeConnection connection) async {
    final (status, text) = await _send('POST', _route(c, '/api/consent/revoke'), body: {'kind': 'mcp', 'clientId': connection.clientId}, headers: _sessionHeaders(c));
    return _sharing(status, text);
  }

  @override
  Future<ConsentView> consent(DevCredentials c) async {
    final (status, text) = await _send('GET', '/api/consent', headers: _sessionHeaders(c));
    if (status == 401) throw const BackendFailure(FailureKind.unauthorized, 'The development session is no longer valid.');
    final mcp = _json(text)?['mcp'];
    if (status != 200 || mcp is! List) throw BackendFailure(FailureKind.server, 'The consent state could not be read (HTTP $status).');
    for (final m in mcp.whereType<Map<String, dynamic>>()) {
      if (m['clientId'] == clientId) return ConsentView(active: m['active'] == true && m['tier'] == 'T1');
    }
    return const ConsentView(active: false);
  }

  @override
  Future<void> grantConsent(DevCredentials c) async {
    // The backend only knows this client after it has called /mcp once (listTools did); T0 first, then T1, as its rules require.
    for (final tier in const ['T0', 'T1']) {
      final (status, text) = await _send('GET', '/api/consent', headers: _sessionHeaders(c));
      if (status == 401) throw const BackendFailure(FailureKind.unauthorized, 'The development session is no longer valid.');
      final mcp = _json(text)?['mcp'];
      final entry = mcp is List ? mcp.whereType<Map<String, dynamic>>().where((m) => m['clientId'] == clientId).firstOrNull : null;
      if (entry == null) throw const BackendFailure(FailureKind.server, 'The backend does not know this client yet. Reconnect and try again.');
      final (s2, t2) = await _send('POST', '/api/consent', body: {'kind': 'mcp', 'clientId': clientId, 'tier': tier, 'revision': entry['revision']}, headers: _sessionHeaders(c));
      if (s2 == 401) throw const BackendFailure(FailureKind.unauthorized, 'The development session is no longer valid.');
      if (s2 != 200) throw BackendFailure(FailureKind.server, 'Consent was refused (${_json(t2)?['error'] ?? 'HTTP $s2'}).');
    }
  }

  @override
  Future<String> callTool(DevCredentials c, String name) async {
    if (!approvedTools.contains(name)) throw const BackendFailure(FailureKind.notPermitted, 'This screen can only run nexus_status and destination_list.');
    final r = await _rpc(c, 'tools/call', {'name': name, 'arguments': <String, dynamic>{}});
    final error = r['error'];
    if (error != null) throw const BackendFailure(FailureKind.server, 'The MCP endpoint reported an error.');
    final result = r['result'] as Map<String, dynamic>?;
    final content = result?['content'];
    final text = content is List && content.isNotEmpty && content.first is Map ? (content.first as Map)['text'] : null;
    if (text is! String) throw const BackendFailure(FailureKind.malformed, 'The tool answer could not be read.');
    if (result?['isError'] == true) {
      if (text.contains('consent_required')) throw const BackendFailure(FailureKind.consentRequired, 'Consent is required before this tool can run. Grant consent first.');
      final code = _json(text)?['error'];
      throw BackendFailure(FailureKind.server, 'The tool refused: ${code is String && RegExp(r'^[a-z_]{1,40}$').hasMatch(code) ? code : 'error'}.');
    }
    try {
      return const JsonEncoder.withIndent('  ').convert(jsonDecode(text));
    } catch (_) {
      return text;
    }
  }

  @override
  Future<void> revoke(DevCredentials c) async {
    final (status, _) = await _send('POST', '/dev/revoke', body: <String, dynamic>{}, headers: {'authorization': 'Bearer ${c.sessionToken}'});
    if (status != 200 && status != 401) throw BackendFailure(FailureKind.server, 'Revoke was refused (HTTP $status).');
  }

  // ---- The chat (milestone A1). Same session token and origin as the consent calls; the backend decides everything. ----

  /// What a non-success answer means to a person, without the response body: a permission problem, a server problem, or anything else.
  BackendFailure _refused(int status, String what) {
    if (status == 401) return _unauthorized();
    if (status == 403) return BackendFailure(FailureKind.forbidden, 'Your account does not have permission to see $what. Check your Nexus access.');
    if (status >= 500) return BackendFailure(FailureKind.server, 'The Nexus service reported a server error (HTTP $status). Try again later.');
    return BackendFailure(FailureKind.server, 'The Nexus service refused the request for $what (HTTP $status).');
  }

  BackendFailure _unauthorized() => const BackendFailure(FailureKind.unauthorized, 'The development session is no longer valid.');

  List<ChatMessage> _messages(Object? raw) => raw is List ? [for (final m in raw) ?ChatMessage.parse(m)] : const [];

  @override
  Future<bool?> chatConsent(DevCredentials c) async {
    final (status, text) = await _send('GET', '/api/consent', headers: _sessionHeaders(c));
    if (status == 401) throw _unauthorized();
    final json = _json(text);
    if (json == null || json['provider'] == null) return null;
    final chat = json['chat'];
    return chat is Map && chat['active'] == true;
  }

  @override
  Future<void> grantChatConsent(DevCredentials c) async {
    for (final tier in const ['T0', 'T1']) {
      final (status, text) = await _send('GET', '/api/consent', headers: _sessionHeaders(c));
      if (status == 401) throw _unauthorized();
      final chat = _json(text)?['chat'];
      if (chat is! Map) throw const BackendFailure(FailureKind.server, 'The backend has no assistant to share with.');
      final (s2, t2) = await _send('POST', '/api/consent', body: {'kind': 'chat', 'tier': tier, 'revision': chat['revision']}, headers: _sessionHeaders(c));
      if (s2 == 401) throw _unauthorized();
      if (s2 != 200) throw BackendFailure(FailureKind.server, 'Chat consent was refused (${_json(t2)?['error'] ?? 'HTTP $s2'}).');
    }
  }

  @override
  Future<String> createConversation(DevCredentials c) async {
    final (status, text) = await _send('POST', '/api/conversations', body: <String, dynamic>{}, headers: _sessionHeaders(c));
    if (status == 401) throw _unauthorized();
    final id = _json(text)?['id'];
    if (status != 201 || id is! String) throw BackendFailure(FailureKind.server, 'Could not start a conversation (${_json(text)?['error'] ?? 'HTTP $status'}).');
    return id;
  }

  ConversationState _state(Map<String, dynamic> json) {
    final turn = json['turn'], provider = json['provider'];
    return ConversationState(
      _messages(json['messages']),
      turn is Map && turn['active'] == true,
      provider is Map && provider['name'] is String ? provider['name'] as String : null,
      provider is Map && provider['test'] == true,
    );
  }

  @override
  Future<ConversationState> read(DevCredentials c, String id) async {
    final (status, text) = await _send('GET', '/api/conversations/$id', headers: _sessionHeaders(c));
    if (status == 401) throw _unauthorized();
    final json = _json(text);
    if (status != 200 || json == null) throw BackendFailure(FailureKind.server, 'Could not read the conversation (HTTP $status).');
    return _state(json);
  }

  @override
  Future<SendOutcome> send(DevCredentials c, String id, String text) async {
    final (status, body) = await _send('POST', '/api/conversations/$id/messages', body: {'text': text}, headers: _sessionHeaders(c));
    if (status == 401) throw _unauthorized();
    final json = _json(body);
    if (status == 202) return const SendOutcome(processed: true);
    if (status == 201) return SendOutcome(processed: false, code: json?['code'] as String?, message: json?['message'] as String?);
    final error = json?['error'];
    final why = switch (error) {
      'busy' => 'The assistant is still answering. Wait or press Stop.',
      'rate_limited' => 'Too many messages. Wait a moment.',
      'limit' => 'This conversation is full. Start a new chat.',
      'empty' => 'Write a message first.',
      _ => 'The backend refused the message (HTTP $status).',
    };
    throw BackendFailure(FailureKind.server, why);
  }

  @override
  Stream<ChatEvent> events(DevCredentials c, String id) async* {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 5);
    try {
      final HttpClientResponse response;
      try {
        final request = await client.openUrl('GET', Uri.parse('$_origin/api/conversations/$id/events')).timeout(const Duration(seconds: 6));
        _sessionHeaders(c).forEach(request.headers.set);
        response = await request.close().timeout(const Duration(seconds: 10));
      } on SocketException {
        throw const BackendFailure(FailureKind.unreachable, 'Cannot reach the development backend.');
      } on TimeoutException {
        throw const BackendFailure(FailureKind.unreachable, 'The development backend did not answer in time.');
      }
      if (response.statusCode == 401) throw _unauthorized();
      if (response.statusCode != 200) throw BackendFailure(FailureKind.server, 'The live stream was refused (HTTP ${response.statusCode}).');
      try {
        await for (final line in response.transform(utf8.decoder).transform(const LineSplitter()).timeout(const Duration(seconds: 45))) {
          if (line.isEmpty) continue;
          final e = _json(line);
          final event = e == null ? null : _event(e);
          if (event != null) yield event;
        }
      } on SocketException {
        throw const BackendFailure(FailureKind.unreachable, 'The connection to the development backend was lost.');
      } on HttpException {
        throw const BackendFailure(FailureKind.unreachable, 'The connection to the development backend was lost.');
      } on TimeoutException {
        throw const BackendFailure(FailureKind.unreachable, 'The live stream went silent.');
      }
    } finally {
      client.close(force: true);
    }
  }

  ChatEvent? _event(Map<String, dynamic> e) {
    switch (e['type']) {
      case 'snapshot':
        final conversation = e['conversation'];
        if (conversation is! Map<String, dynamic>) return null;
        final s = _state(conversation);
        return SnapshotEvent(s.messages, s.turnActive, s.providerLabel);
      case 'message':
        final m = ChatMessage.parse(e['message']);
        return m == null ? null : MessageEvent(m);
      case 'turn':
        return TurnEvent(e['active'] == true);
      case 'closed':
        return ClosedEvent(e['reason'] is String ? e['reason'] as String : 'renew');
      case 'ping':
        return const PingEvent();
    }
    return null;
  }

  @override
  Future<bool> cancel(DevCredentials c, String id) async {
    final (status, text) = await _send('POST', '/api/conversations/$id/cancel', body: <String, dynamic>{}, headers: _sessionHeaders(c));
    if (status == 401) throw _unauthorized();
    return status == 200 && _json(text)?['cancelled'] == true;
  }

  @override
  Future<bool> answerApproval(DevCredentials c, String id, String approvalId, {required bool approve}) async {
    final (status, _) = await _send('POST', '/api/conversations/$id/approvals', body: {'approvalId': approvalId, 'decision': approve ? 'approve' : 'decline'}, headers: _sessionHeaders(c));
    if (status == 401) throw _unauthorized();
    return status == 200;
  }

  // ---- Dashboards (milestone A2). Read-only GETs with the session token; the backend decides what this person may see. ----

  /// Nothing the phone shows needs more than this; a bigger answer is refused instead of held in memory.
  static const maxBodyChars = 1024 * 1024;
  static final _dashboardId = RegExp(r'^[A-Za-z0-9_-]{1,64}$');

  Future<Map<String, dynamic>?> _dashboardGet(DevCredentials c, String path) async {
    final (status, text) = await _send('GET', _route(c, path), headers: _sessionHeaders(c));
    if (status == 401) throw _unauthorized();
    if (status == 403) throw const BackendFailure(FailureKind.forbidden, 'You are not allowed to read this dashboard.');
    if (status == 404) throw const BackendFailure(FailureKind.server, 'This dashboard does not exist, or it is not yours.');
    if (status != 200) throw BackendFailure(FailureKind.server, 'The backend refused the request (HTTP $status).');
    if (text.length > maxBodyChars) throw const BackendFailure(FailureKind.malformed, 'The backend answer was larger than this app accepts.');
    return _json(text);
  }

  @override
  Future<List<Map<String, dynamic>>> listDashboards(DevCredentials c) async {
    final (status, text) = await _send('GET', _route(c, '/api/dashboards'), headers: _sessionHeaders(c));
    if (status == 401) throw _unauthorized();
    if (status != 200) throw _refused(status, 'dashboards');
    if (text.length > maxBodyChars) throw const BackendFailure(FailureKind.malformed, 'The backend answer was larger than this app accepts.');
    try {
      final v = jsonDecode(text);
      if (v is List) {
        return [
          for (final d in v)
            if (d is Map<String, dynamic>) d,
        ];
      }
    } catch (_) {}
    throw const BackendFailure(FailureKind.malformed, 'The backend answered in an unexpected way.');
  }

  @override
  Future<Map<String, dynamic>> dashboardDefinition(DevCredentials c, String id) async {
    if (!_dashboardId.hasMatch(id)) throw const BackendFailure(FailureKind.notPermitted, 'That is not a dashboard id.');
    return await _dashboardGet(c, '/api/dashboards/$id') ?? (throw const BackendFailure(FailureKind.malformed, 'The backend answered in an unexpected way.'));
  }

  @override
  Future<Map<String, dynamic>> dashboardData(DevCredentials c, String id, Map<String, String> controls) async {
    if (!_dashboardId.hasMatch(id)) throw const BackendFailure(FailureKind.notPermitted, 'That is not a dashboard id.');
    final query = Uri(queryParameters: controls.isEmpty ? null : controls).query;
    return await _dashboardGet(c, '/api/dashboards/$id/data${query.isEmpty ? '' : '?$query'}') ?? (throw const BackendFailure(FailureKind.malformed, 'The backend answered in an unexpected way.'));
  }

  // ---- Proposals (milestone R1). The person's own session decides; the backend re-checks who they are and what they were shown. ----

  static final _proposalId = RegExp(r'^p_[a-z0-9]{8,40}$');
  static final _fingerprint = RegExp(r'^[0-9a-f]{64}$');

  String _safeProposal(String id) {
    if (!_proposalId.hasMatch(id)) throw const BackendFailure(FailureKind.malformed, 'This proposal is not valid.');
    return id;
  }

  Future<Map<String, dynamic>?> _proposalGet(DevCredentials c, String path) async {
    final (status, text) = await _send('GET', _route(c, path), headers: _sessionHeaders(c));
    if (status == 401) throw _unauthorized();
    if (status == 403) throw const BackendFailure(FailureKind.forbidden, 'You are not allowed to review proposals.');
    if (status == 404) throw const BackendFailure(FailureKind.server, 'This proposal does not exist, or it is not yours.');
    if (status != 200) throw BackendFailure(FailureKind.server, 'The backend refused the request (HTTP $status).');
    if (text.length > maxBodyChars) throw const BackendFailure(FailureKind.malformed, 'The backend answer was larger than this app accepts.');
    try {
      final v = jsonDecode(text);
      return v is Map<String, dynamic> ? v : <String, dynamic>{'list': v};
    } catch (_) {
      return null;
    }
  }

  @override
  Future<List<Map<String, dynamic>>> listProposals(DevCredentials c) async {
    final json = await _proposalGet(c, '/api/proposals');
    final list = json?['list'];
    if (list is! List) throw const BackendFailure(FailureKind.malformed, 'The proposal list could not be read.');
    return [
      for (final x in list)
        if (x is Map<String, dynamic>) x,
    ];
  }

  @override
  Future<Map<String, dynamic>> proposal(DevCredentials c, String id) async {
    final json = await _proposalGet(c, '/api/proposals/${_safeProposal(id)}');
    if (json == null || json.containsKey('list')) throw const BackendFailure(FailureKind.malformed, 'The proposal could not be read.');
    return json;
  }

  @override
  Future<Map<String, dynamic>> proposalData(DevCredentials c, String id, Map<String, String> controls) async {
    final path = Uri(path: '/api/proposals/${_safeProposal(id)}/data', queryParameters: controls.isEmpty ? null : controls).toString();
    final json = await _proposalGet(c, path);
    if (json == null || json.containsKey('list')) throw const BackendFailure(FailureKind.malformed, 'The preview could not be read.');
    return json;
  }

  BackendFailure _decisionFailed(int status, Map<String, dynamic>? json) {
    final error = json?['error'];
    final why = switch (error) {
      'hash_mismatch' => 'This proposal changed since you opened it. Open it again and review it.',
      'conflict' => 'This proposal was already decided.',
      'expired' => 'This proposal expired. Ask for it again.',
      'invalid_binding' => 'This proposal refers to data Nexus cannot find, so it cannot be approved.',
      'invalid_dashboard' => 'This proposal is not a valid dashboard.',
      'forbidden' => 'You are not allowed to approve proposals.',
      'not_found' => 'This proposal does not exist, or it is not yours.',
      _ => 'The backend refused the decision (HTTP $status).',
    };
    return BackendFailure(FailureKind.server, why);
  }

  @override
  Future<String> approveProposal(DevCredentials c, String id, String sha256) async {
    if (!_fingerprint.hasMatch(sha256)) throw const BackendFailure(FailureKind.malformed, 'The fingerprint is not valid.');
    final (status, text) = await _send('POST', _route(c, '/api/proposals/${_safeProposal(id)}/approve'), body: {'sha256': sha256}, headers: _sessionHeaders(c));
    if (status == 401) throw _unauthorized();
    final json = _json(text);
    final dashboardId = json?['dashboardId'];
    if (status == 200 && dashboardId is String && _dashboardId.hasMatch(dashboardId)) return dashboardId;
    throw _decisionFailed(status, json);
  }

  @override
  Future<void> rejectProposal(DevCredentials c, String id) async {
    final (status, text) = await _send('POST', _route(c, '/api/proposals/${_safeProposal(id)}/reject'), body: <String, dynamic>{}, headers: _sessionHeaders(c));
    if (status == 401) throw _unauthorized();
    if (status != 200) throw _decisionFailed(status, _json(text));
  }

  // ---- Real sign-in (milestone R2). The OAuth access token is the only credential; the backend verifies everything and says who this is. ----

  // ---- Uploaded data sources. The backend validates, stores and queries; these calls only carry the bytes and read the answer. ----

  Never _sourceRefused(int status, String text) {
    if (status == 401) throw _unauthorized();
    final json = _json(text);
    final message = json?['message'];
    final shown = message is String && message.length <= 300 ? message : null;
    switch (status) {
      case 403:
        throw BackendFailure(FailureKind.forbidden, shown ?? 'You are not allowed to do that with data sources.');
      case 404:
        throw const BackendFailure(FailureKind.server, 'That data source does not exist, or it is not yours.');
      case 413:
        throw const BackendFailure(FailureKind.server, 'That file is too large. The limit is 2 MB.');
      case 415:
        throw const BackendFailure(FailureKind.server, 'The backend only accepts CSV files.');
      default:
        throw BackendFailure(FailureKind.server, shown ?? 'The backend refused the request (HTTP $status).');
    }
  }

  @override
  Future<List<DataSourceInfo>> listSources(DevCredentials c) async {
    final (status, text) = await _send('GET', _route(c, '/api/datasets'), headers: _sessionHeaders(c));
    if (status != 200) _sourceRefused(status, text);
    final list = _json(text)?['sources'];
    if (list is! List) throw const BackendFailure(FailureKind.malformed, 'The data source list could not be read.');
    return [for (final x in list) ?DataSourceInfo.parse(x)];
  }

  @override
  Future<DataSourceInfo> uploadSource(DevCredentials c, String name, Uint8List bytes) async {
    final path = '/api/datasets?name=${Uri.encodeQueryComponent(name)}';
    final (status, text) = await _send('POST', _route(c, path), bytes: bytes, contentType: 'text/csv', headers: _sessionHeaders(c));
    if (status != 201) _sourceRefused(status, text);
    final info = DataSourceInfo.parse(_json(text));
    if (info == null) throw const BackendFailure(FailureKind.malformed, 'The backend answer could not be read.');
    return info;
  }

  @override
  Future<void> deleteSource(DevCredentials c, String id) async {
    if (!sourceIdPattern.hasMatch(id)) throw const BackendFailure(FailureKind.malformed, 'That data source is not valid.');
    final (status, text) = await _send('DELETE', _route(c, '/api/datasets/$id'), headers: _sessionHeaders(c));
    if (status != 200) _sourceRefused(status, text);
  }

  @override
  Future<List<Map<String, dynamic>>> listSourceProposals(DevCredentials c) async {
    final json = await _proposalGet(c, '/api/source-proposals');
    final list = json?['list'];
    if (list is! List) throw const BackendFailure(FailureKind.malformed, 'The list of waiting files could not be read.');
    return [
      for (final x in list)
        if (x is Map<String, dynamic>) x,
    ];
  }

  @override
  Future<Map<String, dynamic>> sourceProposal(DevCredentials c, String id) async {
    if (!sourceProposalIdPattern.hasMatch(id)) throw const BackendFailure(FailureKind.malformed, 'That file is not valid.');
    final json = await _proposalGet(c, '/api/source-proposals/$id');
    if (json == null) throw const BackendFailure(FailureKind.malformed, 'The file could not be read.');
    return json;
  }

  @override
  Future<void> approveSourceProposal(DevCredentials c, String id, String sha256) async {
    if (!sourceProposalIdPattern.hasMatch(id) || !_fingerprint.hasMatch(sha256)) throw const BackendFailure(FailureKind.malformed, 'The fingerprint is not valid.');
    final (status, text) = await _send('POST', _route(c, '/api/source-proposals/$id/approve'), body: {'sha256': sha256}, headers: _sessionHeaders(c));
    if (status != 200) _sourceRefused(status, text);
  }

  @override
  Future<void> rejectSourceProposal(DevCredentials c, String id) async {
    if (!sourceProposalIdPattern.hasMatch(id)) throw const BackendFailure(FailureKind.malformed, 'That file is not valid.');
    final (status, text) = await _send('POST', _route(c, '/api/source-proposals/$id/reject'), body: <String, dynamic>{}, headers: _sessionHeaders(c));
    if (status != 200) _sourceRefused(status, text);
  }

  @override
  Future<String> createDashboard(DevCredentials c, String sourceId, SourceMapping mapping) async {
    if (!sourceIdPattern.hasMatch(sourceId)) throw const BackendFailure(FailureKind.malformed, 'That data source is not valid.');
    final (status, text) = await _send('POST', _route(c, '/api/datasets/$sourceId/dashboard'), body: mapping.toJson(), headers: _sessionHeaders(c));
    if (status != 201) _sourceRefused(status, text);
    final id = _json(text)?['id'];
    if (id is! String) throw const BackendFailure(FailureKind.malformed, 'The backend answer could not be read.');
    return id;
  }

  /// Asks the backend who the access token belongs to. The identity shown in the app is what the backend answers, never what the token claims.
  Future<Identity> whoAmI(String accessToken) async {
    final c = DevCredentials(mcpToken: '', sessionToken: accessToken, expiresAt: DateTime.now(), viaOAuth: true);
    final (status, text) = await _send('GET', '/api/mobile/v1/me', headers: _sessionHeaders(c));
    if (kDebugMode) debugPrint('[nexus-auth] GET /api/mobile/v1/me -> HTTP $status ${status == 200 ? '' : (_json(text)?['error'] ?? '')}');
    if (status == 401) throw _unauthorized();
    if (status == 403) throw const BackendFailure(FailureKind.forbidden, 'This account is not allowed.');
    final j = _json(text);
    final user = j?['userId'], org = j?['orgId'], role = j?['role'];
    if (status != 200 || user is! String || org is! String || role is! String) throw const BackendFailure(FailureKind.server, 'Nexus answered in an unexpected way.');
    return Identity(userId: user, orgId: org, role: role);
  }

  /// Ends exactly this access token at the backend.
  Future<void> signOutToken(String accessToken) async {
    final c = DevCredentials(mcpToken: '', sessionToken: accessToken, expiresAt: DateTime.now(), viaOAuth: true);
    await _send('POST', '/api/mobile/v1/logout', body: <String, dynamic>{}, headers: _sessionHeaders(c));
  }
}
