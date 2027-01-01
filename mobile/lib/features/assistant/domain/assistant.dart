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
  String get unavailableReason => 'The assistant is not connected. Nothing you see here is sent to Claude or any other service.';
}
