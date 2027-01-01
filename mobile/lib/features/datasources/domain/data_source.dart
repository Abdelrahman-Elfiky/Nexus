/// Data sources a person uploaded from this phone. The backend owns the file, its parsing, validation, storage and every query; this app only
/// sends the bytes the person picked (never stored here) and shows the metadata the backend sends back.
library;

import 'dart:typed_data';

import '../../devmcp/domain/dev_session.dart';

final sourceIdPattern = RegExp(r'^u_[0-9a-f]{16}$');

class SourceField {
  const SourceField(this.name, this.type);
  final String name;
  final String type;
  bool get numeric => type == 'integer' || type == 'number';
}

class DataSourceInfo {
  const DataSourceInfo({required this.id, required this.name, required this.rowCount, required this.fields});
  final String id;
  final String name;
  final int rowCount;
  final List<SourceField> fields;

  static DataSourceInfo? parse(Object? json) {
    if (json is! Map<String, dynamic>) return null;
    final id = json['id'], name = json['name'], rows = json['rowCount'], fields = json['fields'];
    if (id is! String || !sourceIdPattern.hasMatch(id) || name is! String || rows is! int || fields is! List) return null;
    final parsed = <SourceField>[];
    for (final f in fields) {
      if (f is Map<String, dynamic> && f['name'] is String && f['type'] is String) parsed.add(SourceField(f['name'] as String, f['type'] as String));
    }
    return DataSourceInfo(id: id, name: name, rowCount: rows, fields: parsed);
  }
}

/// The only things a person chooses when making a dashboard from a source: which of its own columns, and how. The backend writes the query.
class SourceMapping {
  const SourceMapping({required this.title, required this.dimension, this.measure, this.aggregate = 'sum', this.chart = 'bar'});
  final String title;
  final String dimension;
  final String? measure;
  final String aggregate;
  final String chart;

  Map<String, dynamic> toJson() => {'title': title, 'dimension': dimension, if (measure != null) 'measure': measure, 'aggregate': aggregate, 'chart': chart};
}

class PickedCsv {
  const PickedCsv(this.name, this.bytes);
  final String name;
  final Uint8List bytes;
}

/// The system file picker. Returns null when the person cancels.
abstract interface class CsvPicker {
  Future<PickedCsv?> pick();
}

class PickFailure implements Exception {
  const PickFailure(this.message);
  final String message;
}

abstract interface class DevSourceBackend {
  Future<List<DataSourceInfo>> listSources(DevCredentials c);

  /// Sends the file as it is; the backend decides whether it is acceptable and says why not.
  Future<DataSourceInfo> uploadSource(DevCredentials c, String name, Uint8List bytes);
  Future<void> deleteSource(DevCredentials c, String id);

  /// Returns the id of the dashboard the backend created.
  Future<String> createDashboard(DevCredentials c, String sourceId, SourceMapping mapping);
}

final sourceProposalIdPattern = RegExp(r'^sp_[a-z0-9]{8,40}$');
final _fingerprint = RegExp(r'^[0-9a-f]{64}$');

/// A CSV file an outside assistant (Claude) offered. It is NOT one of the person's sources until they approve it here.
class SourceProposal {
  const SourceProposal({required this.id, required this.name, required this.rowCount, required this.fields, required this.sha256, required this.expiresAt, this.preview = const []});
  final String id;
  final String name;
  final int rowCount;
  final List<SourceField> fields;
  final String sha256;
  final DateTime expiresAt;

  /// The first rows, only on the detail the person opens to review.
  final List<Map<String, Object?>> preview;

  static SourceProposal? parse(Object? json) {
    if (json is! Map<String, dynamic>) return null;
    final id = json['id'], name = json['name'], rows = json['rowCount'], fields = json['fields'], sha = json['sha256'], status = json['status'], expires = json['expiresAt'];
    if (id is! String || !sourceProposalIdPattern.hasMatch(id) || name is! String || rows is! int || fields is! List || sha is! String || !_fingerprint.hasMatch(sha)) return null;
    if (status != 'pending' || expires is! String) return null;
    final at = DateTime.tryParse(expires);
    if (at == null) return null;
    final parsed = <SourceField>[
      for (final f in fields)
        if (f is Map<String, dynamic> && f['name'] is String && f['type'] is String) SourceField(f['name'] as String, f['type'] as String),
    ];
    final rawPreview = json['preview'];
    final preview = <Map<String, Object?>>[
      if (rawPreview is List)
        for (final r in rawPreview)
          if (r is Map<String, dynamic>) Map<String, Object?>.from(r),
    ];
    return SourceProposal(id: id, name: name, rowCount: rows, fields: parsed, sha256: sha, expiresAt: at, preview: preview);
  }
}

/// Reviewing the files an assistant offered. The backend keeps them and decides; this app sends the person's answer with the fingerprint they were shown.
abstract interface class DevSourceProposalBackend {
  Future<List<Map<String, dynamic>>> listSourceProposals(DevCredentials c);
  Future<Map<String, dynamic>> sourceProposal(DevCredentials c, String id);
  Future<void> approveSourceProposal(DevCredentials c, String id, String sha256);
  Future<void> rejectSourceProposal(DevCredentials c, String id);
}
