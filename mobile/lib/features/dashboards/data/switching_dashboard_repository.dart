/// Chooses where dashboards come from, openly: the development backend while it is paired, the bundled demo otherwise. The demo is
/// never presented as live: every summary says which it is ([DashboardSummary.live]), and the screens label it.
library;

import '../../../nds/model/dashboard.dart';
import '../../devmcp/application/dev_session_controller.dart';
import '../domain/dashboard_repository.dart';
import 'backend_dashboard_repository.dart';

class SwitchingDashboardRepository implements DashboardRepository {
  SwitchingDashboardRepository({required this.session, required this.backend, required this.demo});
  final DevSessionController session;
  final BackendDashboardRepository backend;
  final DashboardRepository demo;

  /// Whether the next read goes to the backend.
  bool get live => session.connected;

  /// Dashboards the backend sent that this app could not read, from the last list (0 for the demo).
  int get skipped => live ? backend.skipped : 0;

  DashboardRepository get _now => live ? backend : demo;

  @override
  Future<List<DashboardSummary>> list() => _now.list();

  @override
  Future<NdsDashboard> definition(String id) => _now.definition(id);

  @override
  Future<DashboardData> data(String id, Map<String, String> controls) => _now.data(id, controls);
}
