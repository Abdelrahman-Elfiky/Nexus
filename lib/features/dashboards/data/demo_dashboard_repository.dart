/// Replays the SYNTHETIC snapshots in assets/demo/ (made by tools/generate_fixtures.mjs).
/// It is not a backend and connects to nothing.
library;

import 'dart:convert';

import 'package:flutter/services.dart';

import '../../../core/load_state.dart';
import '../../../nds/model/dashboard.dart';
import '../../../nds/validation/nds_reader.dart';
import '../domain/dashboard_repository.dart';

const _schemas = ['dashboard', 'workspace', 'query'];

/// The same key the generator writes: every control id with its value, sorted.
String snapshotKey(Iterable<NdsControl> controls, Map<String, String> chosen) {
  final values = {
    for (final c in controls) c.id: chosen[c.id] ?? c.defaultValue ?? (c.type == ControlType.dateRange ? 'all' : ''),
  };
  return (values.keys.toList()..sort()).map((k) => '$k=${values[k]}').join('&');
}

class _Entry {
  _Entry(this.summary, this.dashboard, this.snapshots);
  final DashboardSummary summary;
  final NdsDashboard dashboard;
  final Map<String, dynamic> snapshots;
}

class DemoDashboardRepository implements DashboardRepository {
  DemoDashboardRepository(this.bundle);
  final AssetBundle bundle;
  Future<Map<String, _Entry>>? _loading;

  Future<Map<String, _Entry>> _load() => _loading ??= () async {
        final reader = NdsReader([
          for (final name in _schemas) jsonDecode(await bundle.loadString('assets/contracts/$name.schema.json')) as Map<String, dynamic>,
        ]);
        final index = jsonDecode(await bundle.loadString('assets/demo/index.json')) as Map<String, dynamic>;
        final entries = <String, _Entry>{};
        for (final file in (index['files'] as List).cast<String>()) {
          final json = jsonDecode(await bundle.loadString('assets/demo/$file')) as Map<String, dynamic>;
          if (json['synthetic'] != true) throw const RepositoryException('A demo file is not marked as synthetic.');
          final dashboard = reader.readDashboard(jsonEncode(json['definition']));
          entries[dashboard.id] = _Entry(
            DashboardSummary(
              id: dashboard.id,
              title: dashboard.title,
              description: dashboard.description,
              collection: json['collection'] as String,
              sources: dashboard.sources,
              widgetCount: dashboard.widgets.length,
              updatedAt: DateTime.parse(json['generatedAt'] as String),
              synthetic: true,
            ),
            dashboard,
            json['snapshots'] as Map<String, dynamic>,
          );
        }
        return entries;
      }();

  Future<_Entry> _entry(String id) async => (await _load())[id] ?? (throw const RepositoryException('This dashboard does not exist.'));

  @override
  Future<List<DashboardSummary>> list() async => [for (final e in (await _load()).values) e.summary];

  @override
  Future<NdsDashboard> definition(String id) async => (await _entry(id)).dashboard;

  @override
  Future<DashboardData> data(String id, Map<String, String> controls) async {
    final entry = await _entry(id);
    final snapshot = entry.snapshots[snapshotKey(entry.dashboard.controls, controls)];
    if (snapshot == null) throw const RepositoryException('The demo has no data for this selection.');
    return DashboardData.fromJson(snapshot as Map<String, dynamic>, entry.summary.updatedAt);
  }
}
