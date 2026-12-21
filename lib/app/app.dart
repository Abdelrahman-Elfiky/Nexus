import 'package:material_ui/material_ui.dart';

import '../design/theme.dart';
import '../features/activity/domain/activity.dart';
import '../features/assistant/domain/assistant.dart';
import '../features/dashboards/application/library_controller.dart';
import '../features/dashboards/domain/dashboard_repository.dart';
import '../nds/render/widgets/builtin.dart';
import 'scope.dart';
import 'shell.dart';

class NexusApp extends StatefulWidget {
  const NexusApp({super.key, required this.dashboards, required this.activity, this.assistant = const DisabledAssistant()});
  final DashboardRepository dashboards;
  final ActivityRepository activity;
  final AssistantGateway assistant;

  @override
  State<NexusApp> createState() => _NexusAppState();
}

class _NexusAppState extends State<NexusApp> {
  late final _library = LibraryController(widget.dashboards)..load();
  final _themeMode = ValueNotifier(ThemeMode.system);
  final _registry = defaultRegistry();

  @override
  void dispose() {
    _library.dispose();
    _themeMode.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AppScope(
        dashboards: widget.dashboards,
        activity: widget.activity,
        assistant: widget.assistant,
        registry: _registry,
        library: _library,
        themeMode: _themeMode,
        child: ValueListenableBuilder(
          valueListenable: _themeMode,
          builder: (context, mode, _) => MaterialApp(
            title: 'Nexus',
            debugShowCheckedModeBanner: false,
            theme: nexusTheme(Brightness.light),
            darkTheme: nexusTheme(Brightness.dark),
            themeMode: mode,
            home: const AppShell(),
          ),
        ),
      );
}
