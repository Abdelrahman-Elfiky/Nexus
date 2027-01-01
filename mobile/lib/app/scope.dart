import 'package:material_ui/material_ui.dart';

import '../features/activity/domain/activity.dart';
import '../features/assistant/domain/assistant.dart';
import '../features/dashboards/application/library_controller.dart';
import '../features/dashboards/domain/dashboard_repository.dart';
import '../nds/render/registry.dart';

/// The app's services, chosen in one place so tests and a later backend can swap them.
class AppScope extends InheritedWidget {
  const AppScope({super.key, required this.dashboards, required this.activity, required this.assistant, required this.registry, required this.library, required this.themeMode, required super.child});
  final DashboardRepository dashboards;
  final ActivityRepository activity;
  final AssistantGateway assistant;
  final WidgetRegistry registry;
  final LibraryController library;
  final ValueNotifier<ThemeMode> themeMode;

  static AppScope of(BuildContext context) => context.dependOnInheritedWidgetOfExactType<AppScope>()!;

  @override
  bool updateShouldNotify(AppScope old) => old.dashboards != dashboards;
}
