/// Dashboards read from the development backend. The backend owns the dashboards and the data: this class asks for a list, for one
/// definition and for the computed result of each binding, validates what comes back, and keeps nothing on the device (memory only,
/// for the life of the pairing session). It never sends a query, a source or an organization: only control values.
library;

import 'dart:convert';

import 'package:flutter/services.dart';

import '../../../core/load_state.dart';
import '../../../nds/model/dashboard.dart';
import '../../../nds/validation/nds_reader.dart';
import '../../devmcp/application/dev_session_controller.dart';
import '../../devmcp/domain/dev_dashboards.dart';
import '../../devmcp/domain/dev_session.dart';
import '../domain/dashboard_repository.dart';

const backendCollection = 'Dev backend';

class BackendDashboardRepository implements DashboardRepository {
  BackendDashboardRepository(this._session, this._backend, this._bundle, {DateTime Function()? now}) : _now = now ?? DateTime.now;
  final DevSessionController _session;
  final DevDashboardBackend _backend;
  final AssetBundle _bundle;
  final DateTime Function() _now;

  NdsReader? _reader;
  final Map<String, NdsDashboard> _definitions = {};

  /// Definitions the backend sent that this app could not read (a newer format, or not valid), from the last list.
  int skipped = 0;

  Future<NdsReader> _readerFor() async => _reader ??= NdsReader([
    for (final name in const ['dashboard', 'workspace', 'query']) jsonDecode(await _bundle.loadString('assets/contracts/$name.schema.json')) as Map<String, dynamic>,
  ]);

  /// Runs one backend call with live credentials, turning every failure into what the screens already understand.
  Future<T> _call<T>(Future<T> Function(DevCredentials c) body) async {
    final c = _session.liveCredentials;
    if (c == null) throw const RepositoryException('Not connected to the development backend. Pair it under Account → Development backend.');
    try {
      return await body(c);
    } on BackendFailure catch (f) {
      switch (f.kind) {
        case FailureKind.unreachable:
          throw OfflineException(f.message); // keep WHY it was unreachable: the address is retired, the service is down, it timed out
        case FailureKind.unauthorized:
          _definitions.clear();
          _session.sessionRejected();
          throw const SessionExpiredException();
        default:
          throw RepositoryException(f.message);
      }
    }
  }

  DashboardSummary _summary(NdsDashboard d) => DashboardSummary(
    id: d.id,
    title: d.title,
    description: d.description,
    collection: backendCollection,
    sources: d.sources,
    widgetCount: d.widgets.length,
    updatedAt: _now(),
    synthetic: true,
    live: true,
  );

  @override
  Future<List<DashboardSummary>> list() async {
    final reader = await _readerFor();
    final raw = await _call((c) => _backend.listDashboards(c));
    _definitions.clear();
    skipped = 0;
    for (final json in raw) {
      try {
        final d = reader.readDashboard(jsonEncode(json));
        _definitions[d.id] = d;
      } on NdsException {
        skipped++;
      }
    }
    return [for (final d in _definitions.values) _summary(d)];
  }

  @override
  Future<NdsDashboard> definition(String id) async {
    final known = _definitions[id];
    if (known != null) return known;
    final reader = await _readerFor();
    final json = await _call((c) => _backend.dashboardDefinition(c, id));
    try {
      return _definitions[id] = reader.readDashboard(jsonEncode(json));
    } on NdsException {
      throw const RepositoryException('This dashboard is not in a format this app can show.');
    }
  }

  @override
  Future<DashboardData> data(String id, Map<String, String> controls) async {
    final json = await _call((c) => _backend.dashboardData(c, id, controls));
    try {
      return DashboardData.fromJson(json, _now());
    } catch (_) {
      throw const RepositoryException('The backend sent data this app cannot read.');
    }
  }
}
