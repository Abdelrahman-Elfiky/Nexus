import 'package:material_ui/material_ui.dart';

import '../design/theme.dart';
import '../features/activity/domain/activity.dart';
import '../features/assistant/domain/assistant.dart';
import '../features/dashboards/application/library_controller.dart';
import '../features/dashboards/domain/dashboard_repository.dart';
import '../features/preferences/domain/preferences_store.dart';
import '../nds/render/widgets/builtin.dart';
import 'scope.dart';
import 'shell.dart';

class NexusApp extends StatefulWidget {
  const NexusApp({super.key, required this.dashboards, required this.activity, this.assistant = const DisabledAssistant(), this.preferences, this.restored = const Preferences()});
  final DashboardRepository dashboards;
  final ActivityRepository activity;
  final AssistantGateway assistant;

  /// Where the theme and favorites are saved; without one they last only while the app runs.
  final PreferencesStore? preferences;

  /// What [preferences] held at startup.
  final Preferences restored;

  @override
  State<NexusApp> createState() => _NexusAppState();
}

class _NexusAppState extends State<NexusApp> {
  late final _library = LibraryController(
    widget.dashboards,
    favorites: widget.restored.favorites,
    // After a failed read, saving would replace the stored list with a partial one.
    onFavoritesChanged: widget.restored.favoritesRead ? (ids) => _save((store) => store.writeFavorites(ids)) : null,
  )..load();
  late final _themeMode = ValueNotifier(widget.restored.theme)..addListener(_saveTheme);
  final _registry = defaultRegistry();

  void _saveTheme() => _save((store) => store.writeTheme(_themeMode.value));

  Future<void> _save(Future<void> Function(PreferencesStore store) write) async {
    final store = widget.preferences;
    if (store == null) return;
    try {
      await write(store);
    } catch (_) {
      // A preference that cannot be saved still applies until the app closes.
    }
  }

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
