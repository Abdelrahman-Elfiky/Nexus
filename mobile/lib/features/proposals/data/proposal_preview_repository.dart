/// Shows a proposal with the same renderer as a saved dashboard. The document and its preview data come from the backend for this one
/// proposal; nothing is kept after the screen closes, and nothing here can save anything.
library;

import 'dart:convert';

import 'package:flutter/services.dart';

import '../../../core/load_state.dart';
import '../../../nds/model/dashboard.dart';
import '../../../nds/validation/nds_reader.dart';
import '../../dashboards/domain/dashboard_repository.dart';
import '../application/proposal_controller.dart';
import '../domain/proposal.dart';

class ProposalPreviewRepository implements DashboardRepository {
  ProposalPreviewRepository(this._controller, this._detail, this._bundle, {DateTime Function()? now}) : _now = now ?? DateTime.now;
  final ProposalController _controller;
  final ProposalDetail _detail;
  final AssetBundle _bundle;
  final DateTime Function() _now;
  NdsDashboard? _definition;

  @override
  Future<List<DashboardSummary>> list() async => const [];

  @override
  Future<NdsDashboard> definition(String id) async {
    final known = _definition;
    if (known != null) return known;
    final reader = NdsReader([
      for (final name in const ['dashboard', 'workspace', 'query']) jsonDecode(await _bundle.loadString('assets/contracts/$name.schema.json')) as Map<String, dynamic>,
    ]);
    try {
      return _definition = reader.readDashboard(jsonEncode(_detail.definition));
    } on NdsException {
      throw const RepositoryException('This proposal is not in a format this app can show.');
    }
  }

  @override
  Future<DashboardData> data(String id, Map<String, String> controls) async {
    final json = await _controller.data(_detail.summary.id, controls);
    try {
      return DashboardData.fromJson(json, _now());
    } catch (_) {
      throw const RepositoryException('The backend sent data this app cannot read.');
    }
  }
}
