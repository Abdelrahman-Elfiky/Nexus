/// DEVELOPMENT ONLY: reading dashboards from the isolated development backend. The backend owns the dashboards and runs every query;
/// the phone gets the definition and the bounded, already-computed result of each binding, and keeps neither beyond the screen's life.
library;

import 'dev_session.dart';

abstract interface class DevDashboardBackend {
  /// The dashboard definitions this person may read, as the backend sent them.
  Future<List<Map<String, dynamic>>> listDashboards(DevCredentials c);
  Future<Map<String, dynamic>> dashboardDefinition(DevCredentials c, String id);

  /// The backend's answer for these control values: `{controls, data: {binding: result}}`. The caller sends control values only.
  Future<Map<String, dynamic>> dashboardData(DevCredentials c, String id, Map<String, String> controls);
}
