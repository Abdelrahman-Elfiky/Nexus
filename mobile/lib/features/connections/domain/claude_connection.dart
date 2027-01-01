/// Outside AI assistants (Claude) that have asked to reach this person's Nexus, and what they may do. The backend decides everything: this
/// only shows what it reports and sends the person's own choice. Nothing here is stored on the phone.
library;

import '../../devmcp/domain/dev_session.dart';

/// One outside assistant that has contacted the backend as this person. [tier] is null when nothing is allowed.
class ClaudeConnection {
  const ClaudeConnection({required this.clientId, required this.active, required this.tier, required this.revision, required this.expiresAt});
  final String clientId;
  final bool active;
  final String? tier; // 'T0' conversation text only, 'T1' also navigation and proposals, 'T2' also the names and columns of your uploaded files, 'T3' also sending data files for your approval
  /// An opaque version the backend hands out (a boot id, a dot and a counter) and expects back unchanged with a choice. It is NOT a number.
  final String revision;
  final DateTime? expiresAt;

  bool get files => active && tier == 'T3';
  bool get sources => active && (tier == 'T2' || tier == 'T3');
  bool get navigation => active && (tier == 'T1' || tier == 'T2' || tier == 'T3');
  bool get conversation => active && (tier == 'T0' || tier == 'T1' || tier == 'T2' || tier == 'T3');

  /// A short, safe name to show. A client id can be an address; only its host is shown.
  String get label {
    final uri = Uri.tryParse(clientId);
    final host = uri != null && uri.hasAuthority ? uri.host : '';
    if (host == 'claude.ai' || host.endsWith('.claude.ai') || host.endsWith('.anthropic.com')) return 'Claude';
    return host.isNotEmpty ? host : (clientId.length > 28 ? '${clientId.substring(0, 28)}…' : clientId);
  }

  static ClaudeConnection? parse(Object? json) {
    if (json is! Map<String, dynamic>) return null;
    final id = json['clientId'], rev = json['revision'];
    if (id is! String || id.isEmpty || (rev is! String && rev is! int)) return null;
    final exp = json['expiresAt'];
    return ClaudeConnection(
      clientId: id,
      active: json['active'] == true,
      tier: json['tier'] is String ? json['tier'] as String : null,
      revision: '$rev',
      expiresAt: exp is int ? DateTime.fromMillisecondsSinceEpoch(exp) : null,
    );
  }
}

/// What the backend says about sharing for this person.
class SharingState {
  const SharingState({required this.organizationEnabled, required this.connections});
  final bool organizationEnabled;
  final List<ClaudeConnection> connections;
}

/// The customer's own switch for letting Claude reach THIS workspace. Off until they turn it on; on until they turn it off (no expiry).
class WorkspaceSharing {
  const WorkspaceSharing({required this.enabled, required this.active, required this.available, required this.canChange});

  /// The workspace's own switch.
  final bool enabled;

  /// Whether Claude can reach the workspace right now (the switch is on and the service-wide switch is on).
  final bool active;

  /// The service-wide switch (operated by Nexus).
  final bool available;

  /// Only the workspace's owner can change it.
  final bool canChange;

  static const off = WorkspaceSharing(enabled: false, active: false, available: true, canChange: false);

  /// Null when the backend sent something this app does not understand: the screen then says it cannot tell, never guesses.
  static WorkspaceSharing? parse(Object? json) {
    if (json is! Map<String, dynamic>) return null;
    final e = json['enabled'], a = json['active'], v = json['available'], c = json['canChange'];
    if (e is! bool || a is! bool || v is! bool || c is! bool) return null;
    return WorkspaceSharing(enabled: e, active: a, available: v, canChange: c);
  }
}

/// What the person confirms before sharing with Claude is turned on. The backend refuses to turn it on without [sharingAcknowledgement].
const sharingAcknowledgement = 'claude-access-v1';
const sharingExplanation =
    'Turning this on lets Claude, once you also allow it below, connect to THIS workspace. What it can do is limited by the choices you make for each connection: '
    'see the names of your destinations and files, and send you dashboards and CSV files as PROPOSALS. It cannot save anything: only you can approve a proposal in this app. '
    'Nothing is shared until you allow a connection. It stays on until you turn it off here, and turning it off stops Claude immediately, including connections that are already open.';

abstract interface class ConnectionsBackend {
  Future<WorkspaceSharing> workspaceSharing(DevCredentials credentials);
  Future<WorkspaceSharing> setWorkspaceSharing(DevCredentials credentials, {required bool enabled});
  Future<SharingState> sharing(DevCredentials credentials);
  Future<SharingState> allow(DevCredentials credentials, ClaudeConnection connection, String tier);
  Future<SharingState> turnOff(DevCredentials credentials, ClaudeConnection connection);
}

/// The only wording for what each choice means, shown before and after the person decides. It mirrors the backend's rules.
const conversationChoice = ('Conversation text', 'Lets Claude exchange text with Nexus for you through this connection. Nothing about your data is included.');
const navigationChoice = (
  'Navigation and dashboard proposals',
  'Lets Claude see the names of your destinations and the dashboard format Nexus accepts, and send you a dashboard as a PROPOSAL. '
      'It never sees your data, and it cannot save anything: a proposal waits until you approve it in this app.',
);

const sourcesChoice = (
  'Names and columns of your uploaded files',
  'Lets Claude see the NAME of each file you uploaded and its column names and types, so it can design a dashboard from your real data and send it as a proposal. '
      'Column names can themselves be personal. It never receives the rows or values in your files, and it cannot save anything: you still approve every proposal in this app.',
);

const filesChoice = (
  'Sending data files for your approval',
  'Lets Claude send you a CSV file it was given, as a PROPOSAL. The file is not saved: it waits in this app until you look at its columns and first rows and approve it, and only you can. '
      'This is the one choice where information flows INTO Nexus, so allow it only for files you want here.',
);

/// Where the customer stands with Claude, in plain words, and the one thing to do next. Computed only from what the backend said about THIS person.
enum ClaudePhase { notConnected, waiting, needsAllow, connected, expired, paused }

class ClaudeStatus {
  const ClaudeStatus(this.phase, this.title, this.nextStep);
  final ClaudePhase phase;
  final String title, nextStep;
}

ClaudeStatus describeClaudeStatus(WorkspaceSharing? w, SharingState s, DateTime now) {
  if (w == null || !w.enabled) {
    return const ClaudeStatus(ClaudePhase.notConnected, 'Not connected', 'Turn on sharing below. Claude cannot reach your workspace until you do.');
  }
  if (!w.available) {
    return const ClaudeStatus(ClaudePhase.paused, 'Paused by Nexus', 'Claude connections are paused for everyone right now. Your choices are kept; nothing for you to do.');
  }
  if (s.connections.isEmpty) {
    return const ClaudeStatus(ClaudePhase.waiting, 'Waiting for Claude', 'In Claude, add Nexus as a connector and sign in with your Nexus account. It will appear here for you to allow.');
  }
  final live = s.connections.where((c) => c.active).toList();
  if (live.isEmpty) {
    return const ClaudeStatus(ClaudePhase.needsAllow, 'Allow Claude to continue', 'Claude has asked to connect, or you ended its permission. Choose what it may do below to connect or reconnect.');
  }
  final unexpired = live.where((c) => c.expiresAt == null || c.expiresAt!.isAfter(now)).toList();
  if (unexpired.isEmpty) {
    return const ClaudeStatus(ClaudePhase.expired, 'Permission expired', 'Allow it again below. If Claude still cannot connect, remove and re-add Nexus in Claude and sign in again.');
  }
  return const ClaudeStatus(ClaudePhase.connected, 'Connected', 'Claude can propose dashboards. Review and approve them in this app; Claude cannot approve for you.');
}
