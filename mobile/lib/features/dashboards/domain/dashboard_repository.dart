/// What the app needs from any dashboard backend. No provider-specific concept appears here.
library;

import '../../../nds/model/dashboard.dart';

class DashboardSummary {
  const DashboardSummary({
    required this.id,
    required this.title,
    this.description,
    required this.collection,
    required this.sources,
    required this.widgetCount,
    required this.updatedAt,
    required this.synthetic,
    this.live = false,
  });
  final String id;
  final String title;
  final String? description;
  final String collection;
  final Set<String> sources;
  final int widgetCount;
  final DateTime updatedAt;

  /// True for demo content; the UI must label it.
  final bool synthetic;

  /// True only when the dashboard was just read from the development backend; false for the bundled demo.
  final bool live;
}

/// The dashboard the person has chosen to talk about. UI state only; holds no dashboard content.
class DashboardContext {
  const DashboardContext({required this.id, required this.title, required this.live, required this.sources});
  final String id;
  final String title;
  final bool live;
  final Set<String> sources;
}

abstract interface class DashboardRepository {
  Future<List<DashboardSummary>> list();
  Future<NdsDashboard> definition(String id);

  /// The caller sends only control values, never a query.
  Future<DashboardData> data(String id, Map<String, String> controls);
}
