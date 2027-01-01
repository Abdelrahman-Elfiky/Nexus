/// A dashboard an outside assistant (for example Claude) proposed. It is NOT a dashboard: it is a request waiting for this person.
library;

import '../../datasources/domain/data_source.dart' show SourceField;

final _proposalId = RegExp(r'^p_[a-z0-9]{8,40}$');
final _fingerprint = RegExp(r'^[0-9a-f]{64}$');

bool isProposalId(String id) => _proposalId.hasMatch(id);

class ProposalSummary {
  const ProposalSummary({
    required this.id,
    required this.title,
    required this.status,
    required this.createdAt,
    required this.expiresAt,
    required this.sha256,
    required this.widgets,
    this.fileCount = 0,
  });
  final String id;
  final String title;

  /// `pending`, `approved`, `rejected` or `expired`, as the backend decided.
  final String status;
  final DateTime createdAt;
  final DateTime expiresAt;

  /// The fingerprint of the document this summary describes. Approving sends it back.
  final String sha256;
  final int widgets;

  /// How many data files travel with this proposal (0 for an ordinary dashboard proposal). They are approved together with it, in one decision.
  final int fileCount;

  bool get pending => status == 'pending';

  /// Null when the backend sent something this app does not understand (it is then not shown, never guessed at).
  static ProposalSummary? parse(Object? json) {
    if (json is! Map) return null;
    final id = json['id'], title = json['title'], status = json['status'], sha = json['sha256'], widgets = json['widgets'];
    final created = json['createdAt'] is String ? DateTime.tryParse(json['createdAt'] as String) : null;
    final expires = json['expiresAt'] is String ? DateTime.tryParse(json['expiresAt'] as String) : null;
    if (id is! String || !_proposalId.hasMatch(id) || title is! String || status is! String || sha is! String || !_fingerprint.hasMatch(sha) || widgets is! int || created == null || expires == null) {
      return null;
    }
    return ProposalSummary(
      id: id,
      title: title,
      status: status,
      createdAt: created,
      expiresAt: expires,
      sha256: sha,
      widgets: widgets,
      fileCount: json['files'] is int && (json['files'] as int) > 0 ? json['files'] as int : 0,
    );
  }
}

/// One data file offered together with a dashboard: what the person is shown before approving. The text of the file stays on the backend.
class ProposalFile {
  const ProposalFile({required this.ref, required this.name, required this.rowCount, required this.columnCount, required this.fields, required this.preview, this.existing = false});
  final String ref;
  final String name;
  final int rowCount;
  final int columnCount;
  final List<SourceField> fields;
  final List<Map<String, Object?>> preview;

  /// True when the backend found this exact file (same name and exactly the same data) already among the person's data sources: it is reused, not added again.
  final bool existing;

  /// Null when the backend sent something this app does not understand (the whole proposal is then not approvable, never guessed at).
  static ProposalFile? parse(Object? json) {
    if (json is! Map) return null;
    final ref = json['ref'], name = json['name'], rows = json['rowCount'], cols = json['columnCount'], fields = json['fields'];
    if (ref is! String || name is! String || rows is! int || cols is! int || fields is! List) return null;
    final parsed = <SourceField>[
      for (final f in fields)
        if (f is Map && f['name'] is String && f['type'] is String) SourceField(f['name'] as String, f['type'] as String),
    ];
    final raw = json['preview'];
    final preview = <Map<String, Object?>>[
      if (raw is List)
        for (final r in raw)
          if (r is Map) Map<String, Object?>.from(r),
    ];
    return ProposalFile(ref: ref, name: name, rowCount: rows, columnCount: cols, fields: parsed, preview: preview, existing: json['existing'] == true);
  }
}

/// One proposal opened for review: the document, and why it cannot be approved if it cannot.
class ProposalDetail {
  const ProposalDetail(this.summary, this.definition, this.problem, [this.files = const []]);
  final ProposalSummary summary;
  final Map<String, dynamic> definition;

  /// The data files that are approved together with this dashboard (empty for an ordinary proposal).
  final List<ProposalFile> files;

  /// Set when the backend found that the document refers to data it cannot resolve: it may be rejected but not approved.
  final String? problem;

  static ProposalDetail? parse(Map<String, dynamic> json) {
    final summary = ProposalSummary.parse(json);
    final definition = json['definition'];
    if (summary == null || definition is! Map<String, dynamic>) return null;
    final problem = json['problem'];
    final rawFiles = json['files'];
    final files = <ProposalFile>[];
    if (rawFiles is List) {
      for (final f in rawFiles) {
        final parsed = ProposalFile.parse(f);
        if (parsed == null) return null; // a bundle this app cannot show completely is never approved blind
        files.add(parsed);
      }
    }
    return ProposalDetail(summary, definition, problem is Map && problem['message'] is String ? problem['message'] as String : null, files);
  }
}
