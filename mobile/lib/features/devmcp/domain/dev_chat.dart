/// DEVELOPMENT ONLY: the chat model for the milestone-A1 loop against the isolated development backend and its scripted TEST provider.
library;

import 'dart:convert';

import 'dev_session.dart';

/// One row of a conversation, as the backend stores it. Tool rows carry the tool NAME and a short outcome, never arguments or data.
class ChatMessage {
  const ChatMessage({required this.id, required this.role, required this.text, required this.status, this.provider, this.approvalId});

  final String id;

  /// `user`, `assistant`, `tool` or `system`.
  final String role;
  final String text;

  /// user: saved | not_processed. assistant: streaming | complete | interrupted | cancelled | error. tool: running | ok | error | unconfirmed.
  final String status;

  /// The label the backend put on an assistant reply (for the test provider: "TEST PROVIDER — NOT CLAUDE").
  final String? provider;

  /// Set on a tool row that is waiting for the person to approve or decline it.
  final String? approvalId;

  bool get awaitingApproval => role == 'tool' && status == 'running' && approvalId != null;

  static ChatMessage? parse(Object? raw) {
    if (raw is! Map) return null;
    final id = raw['id'], role = raw['role'];
    if (id is! String || role is! String) return null;
    String? approval;
    final detail = raw['detail'];
    if (detail is String && detail.contains('approvalId')) {
      try {
        final d = jsonDecode(detail);
        if (d is Map && d['approvalId'] is String) approval = d['approvalId'] as String;
      } catch (_) {}
    }
    return ChatMessage(
      id: id,
      role: role,
      text: raw['text'] is String ? raw['text'] as String : '',
      status: raw['status'] is String ? raw['status'] as String : '',
      provider: raw['provider'] is String ? raw['provider'] as String : null,
      approvalId: approval,
    );
  }
}

/// What the backend sends on the live stream (newline-delimited JSON).
sealed class ChatEvent {
  const ChatEvent();
}

class SnapshotEvent extends ChatEvent {
  const SnapshotEvent(this.messages, this.turnActive, this.providerLabel);
  final List<ChatMessage> messages;
  final bool turnActive;
  final String? providerLabel;
}

class MessageEvent extends ChatEvent {
  const MessageEvent(this.message);
  final ChatMessage message;
}

class TurnEvent extends ChatEvent {
  const TurnEvent(this.active);
  final bool active;
}

class ClosedEvent extends ChatEvent {
  /// `renew` (reconnect), `not_authorized` or `deleted`.
  const ClosedEvent(this.reason);
  final String reason;
}

class PingEvent extends ChatEvent {
  const PingEvent();
}

/// What sending a message did. [processed] false means the backend kept the text but sent it nowhere and ran no tool.
class SendOutcome {
  const SendOutcome({required this.processed, this.code, this.message});
  final bool processed;
  final String? code;
  final String? message;
}

class ConversationState {
  const ConversationState(this.messages, this.turnActive, this.providerLabel, this.providerIsTest);
  final List<ChatMessage> messages;
  final bool turnActive;
  final String? providerLabel;
  final bool providerIsTest;
}

/// The backend side of the chat. Every method needs live credentials from the pairing; none is stored here.
abstract interface class DevChatBackend {
  /// True when the person has granted chat sharing; false when not; null when the backend has no provider at all.
  Future<bool?> chatConsent(DevCredentials c);
  Future<void> grantChatConsent(DevCredentials c);
  Future<String> createConversation(DevCredentials c);
  Future<ConversationState> read(DevCredentials c, String id);
  Future<SendOutcome> send(DevCredentials c, String id, String text);
  Stream<ChatEvent> events(DevCredentials c, String id);
  Future<bool> cancel(DevCredentials c, String id);

  /// False when the backend says nothing is pending for that id (already answered, or the reply ended).
  Future<bool> answerApproval(DevCredentials c, String id, String approvalId, {required bool approve});
}
