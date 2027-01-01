import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:nexus_mobile/core/load_state.dart';
import 'package:nexus_mobile/features/dashboards/data/demo_dashboard_repository.dart';
import 'package:nexus_mobile/features/dashboards/domain/dashboard_repository.dart';
import 'package:nexus_mobile/nds/model/dashboard.dart';
import 'package:nexus_mobile/nds/validation/nds_reader.dart';

/// Reads assets straight from disk: widget tests cannot wait for background decoding.
class FileBundle extends CachingAssetBundle {
  @override
  Future<ByteData> load(String key) async => ByteData.sublistView(File(key).readAsBytesSync());

  @override
  Future<String> loadString(String key, {bool cache = true}) async => File(key).readAsStringSync();
}

DemoDashboardRepository demoRepository() => DemoDashboardRepository(FileBundle());

NdsReader reader() => NdsReader([
  for (final n in ['dashboard', 'workspace', 'query']) jsonDecode(File('assets/contracts/$n.schema.json').readAsStringSync()) as Map<String, dynamic>,
]);

/// A minimal valid NDS 2 document for tests.
Map<String, dynamic> document({List<Map<String, dynamic>>? widgets, List<Map<String, dynamic>> controls = const [], Map<String, dynamic>? data, int nds = 2}) {
  final list =
      widgets ??
      [
        {'id': 'note', 'type': 'text', 'markdown': 'Hello'},
      ];
  final rows = [
    for (final w in list) [w['id']],
  ];
  return {
    'nds': nds,
    'id': 'd1',
    'revision': 1,
    'title': 'Test board',
    'data': data ?? {},
    'controls': controls,
    'widgets': list,
    'layout': {'wide': rows, 'compact': rows},
  };
}

/// A repository whose behaviour a test sets.
class FakeRepository implements DashboardRepository {
  FakeRepository({this.summaries = const [], this.dashboard, this.results = const {}});
  List<DashboardSummary> summaries;
  final NdsDashboard? dashboard;
  Map<String, QueryResult> results;
  Object? failure;
  final List<Map<String, String>> requests = [];

  @override
  Future<List<DashboardSummary>> list() async {
    if (failure != null) throw failure!;
    return summaries;
  }

  @override
  Future<NdsDashboard> definition(String id) async {
    if (failure != null) throw failure!;
    return dashboard ?? (throw const RepositoryException('This dashboard does not exist.'));
  }

  @override
  Future<DashboardData> data(String id, Map<String, String> controls) async {
    requests.add(controls);
    if (failure != null) throw failure!;
    return DashboardData(controls: controls, results: results, generatedAt: DateTime.utc(2026, 11, 21));
  }
}
