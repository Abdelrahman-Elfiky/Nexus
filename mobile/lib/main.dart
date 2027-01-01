import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'app/app.dart';
import 'features/activity/domain/activity.dart';
import 'features/dashboards/data/demo_dashboard_repository.dart';
import 'features/preferences/data/local_preferences_store.dart';
import 'features/preferences/domain/preferences_store.dart';

/// This milestone runs on synthetic demo repositories only.
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Read before the first frame, so the theme does not flash and favorites are right at once.
  final preferences = LocalPreferencesStore();
  final restored = await loadPreferences(preferences);
  runApp(NexusApp(dashboards: DemoDashboardRepository(rootBundle), activity: DemoActivityRepository(), preferences: preferences, restored: restored));
}
