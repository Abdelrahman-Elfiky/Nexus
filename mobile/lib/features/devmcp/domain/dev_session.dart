/// DEVELOPMENT ONLY: types for the isolated development backend session (pairing code, consent, the MCP tools).
/// This is a stand-in for sign-in on a debug build; it is not an authentication design for release.
library;

enum ConnectionStatus { disconnected, connecting, connected, invalidCode, unreachable, expired, revoked }

enum ConsentStatus { unknown, required, granted }

enum RunStatus { idle, running, success, failure }

/// The only tools this build will ever run. Enforced again inside the HTTP client, so no screen can bypass it.
const approvedTools = <String>['nexus_status', 'destination_list'];

class McpToolInfo {
  const McpToolInfo({required this.name, required this.description});
  final String name;
  final String description;
  bool get approved => approvedTools.contains(name);
}

/// What one tool run is showing. [result] is the backend's actual answer, pretty-printed; [error] a message that is safe to show.
class ToolRun {
  const ToolRun({this.status = RunStatus.idle, this.result, this.error, this.finishedAt});
  final RunStatus status;
  final String? result;
  final String? error;
  final DateTime? finishedAt;
}

/// Short-lived development tokens, held in memory only. Never printed: [toString] hides them.
class DevCredentials {
  const DevCredentials({required this.mcpToken, required this.sessionToken, required this.expiresAt, this.viaOAuth = false});
  final String mcpToken;
  final String sessionToken;
  final DateTime expiresAt;

  /// True for a real sign-in: [sessionToken] is then the OAuth access token and the backend's mobile routes (/api/mobile/v1) are used.
  final bool viaOAuth;

  @override
  String toString() => 'DevCredentials(<hidden>)';
}

enum FailureKind { unreachable, wrongCode, codeExpired, locked, unauthorized, forbidden, consentRequired, notPermitted, server, malformed }

/// A failure with a message that is safe to show. Never carries a token, a code, or a response body.
class BackendFailure implements Exception {
  const BackendFailure(this.kind, this.message);
  final FailureKind kind;
  final String message;

  @override
  String toString() => 'BackendFailure(${kind.name})';
}

class ConsentView {
  const ConsentView({required this.active});
  final bool active;
}

abstract interface class DevBackend {
  /// The address of the backend, shown to the person.
  String get address;
  Future<DevCredentials> pair(String code);
  Future<List<McpToolInfo>> listTools(DevCredentials credentials);
  Future<ConsentView> consent(DevCredentials credentials);

  /// Only ever called from an explicit tap on "Grant consent".
  Future<void> grantConsent(DevCredentials credentials);

  /// Runs one tool through the backend's MCP endpoint and returns its actual answer as text.
  Future<String> callTool(DevCredentials credentials, String name);

  /// Ends every token the development server has issued.
  Future<void> revoke(DevCredentials credentials);
}

/// What consent covers: the four tools the backend offers to an outside client at this level. Shown to the person before and after they grant it.
/// One place, so a screen can never describe fewer (or more) permissions than the backend actually offers.
const consentTools = <(String, String)>[
  ('destination_list', 'list available destinations'),
  ('nexus_status', 'inspect connection status'),
  ('schema_get', 'retrieve the static dashboard document format'),
  ('propose_dashboard', 'submit a dashboard proposal for your review'),
];
const consentLimit = 'propose_dashboard can only submit a proposal. It cannot approve or save a dashboard: you must approve it in Nexus.';
String get consentList => [for (final (name, what) in consentTools) '• $name: $what'].join('\n');
final consentGrantedMessage = 'Consent granted for ${consentTools.length} tools. Proposals still need your approval in Nexus.';
final consentSummaryGranted = 'This development session may use:\n$consentList\n$consentLimit';
final consentSummaryNeeded = 'The backend refuses every tool until you grant consent. Granting it allows:\n$consentList\n$consentLimit';
final consentConfirmText = 'Allow this development session to use these tools on the development backend (synthetic data, nothing leaves the PC):\n$consentList\n\n$consentLimit';
