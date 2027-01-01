/// The seam for the Claude assistant. The app talks only to the Nexus backend, never to a provider.
library;

abstract interface class AssistantGateway {
  bool get available;

  /// Shown when [available] is false.
  String get unavailableReason;
}

/// The only implementation in this milestone: it sends nothing and invents no replies.
class DisabledAssistant implements AssistantGateway {
  const DisabledAssistant();

  @override
  bool get available => false;

  @override
  String get unavailableReason =>
      'There is no chat in this app. You ask Claude (in Claude Desktop, connected under Account > Claude connection) to propose dashboards, and they appear here for your approval. Nothing you see in this app is sent to Claude.';
}
