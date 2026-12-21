import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'app/app.dart';
import 'features/activity/domain/activity.dart';
import 'features/dashboards/data/demo_dashboard_repository.dart';

/// This milestone runs on synthetic demo repositories only.
void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(NexusApp(dashboards: DemoDashboardRepository(rootBundle), activity: DemoActivityRepository()));
}
