import '../../devmcp/domain/dev_session.dart';

/// What the person must read and type before the backend will accept a deletion request. The backend checks the same values; these are not a secret.
const deletionAcknowledgement = 'delete-account-v1';
const deletionPhrase = 'DELETE';

enum DeletionPhase { none, pending, purging, awaitingIdentity, completed }

/// The backend's answer about this person's own deletion. Never carries an id, an email or a token.
class DeletionStatus {
  const DeletionStatus({required this.phase, this.purgeAfter, this.canCancel = false, this.dataRemoved = false, this.identityRemoved = false});
  final DeletionPhase phase;
  final DateTime? purgeAfter;
  final bool canCancel, dataRemoved, identityRemoved;

  static const none = DeletionStatus(phase: DeletionPhase.none);

  static DeletionStatus? parse(Map<String, dynamic>? json) {
    if (json == null) return null;
    final phase = switch (json['state']) {
      'none' => DeletionPhase.none,
      'pending' => DeletionPhase.pending,
      'purging' => DeletionPhase.purging,
      'awaiting_identity' => DeletionPhase.awaitingIdentity,
      'completed' => DeletionPhase.completed,
      _ => null,
    };
    if (phase == null) return null;
    final after = json['purgeAfter'];
    return DeletionStatus(
      phase: phase,
      purgeAfter: after is int ? DateTime.fromMillisecondsSinceEpoch(after, isUtc: true) : null,
      canCancel: json['canCancel'] == true,
      dataRemoved: json['dataRemoved'] == true,
      identityRemoved: json['identityRemoved'] == true,
    );
  }
}

/// What deleting would remove, counted by the backend for this person only.
class DeletionPreview {
  const DeletionPreview({
    required this.confirmationId,
    required this.dashboards,
    required this.sources,
    required this.rows,
    required this.pendingProposals,
    required this.conversations,
    required this.graceDays,
  });
  final String confirmationId;
  final int dashboards, sources, rows, pendingProposals, conversations, graceDays;

  static DeletionPreview? parse(Map<String, dynamic>? json) {
    final s = json?['summary'];
    final id = json?['confirmationId'];
    if (s is! Map || id is! String || id.isEmpty) return null;
    int n(String k) => s[k] is int ? s[k] as int : 0;
    return DeletionPreview(
      confirmationId: id,
      dashboards: n('dashboards'),
      sources: n('sources'),
      rows: n('rows'),
      pendingProposals: n('pendingProposals'),
      conversations: n('conversations'),
      graceDays: n('graceDays') == 0 ? 7 : n('graceDays'),
    );
  }
}

abstract class AccountDeletionBackend {
  Future<DeletionStatus> deletionStatus(DevCredentials c);
  Future<DeletionPreview> prepareDeletion(DevCredentials c);
  Future<DeletionStatus> requestDeletion(DevCredentials c, {required String confirmationId, required String phrase});
  Future<DeletionStatus> cancelDeletion(DevCredentials c);
}
