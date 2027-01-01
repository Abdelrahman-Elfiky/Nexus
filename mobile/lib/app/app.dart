import 'package:material_ui/material_ui.dart';

import '../design/theme.dart';
import '../features/activity/domain/activity.dart';
import '../features/assistant/domain/assistant.dart';
import '../features/dashboards/application/library_controller.dart';
import '../features/dashboards/domain/dashboard_repository.dart';
import '../features/devmcp/application/dev_chat_controller.dart';
import '../features/devmcp/application/dev_session_controller.dart';
import '../features/preferences/domain/preferences_store.dart';
import '../features/auth/application/auth_controller.dart';
import '../features/auth/application/native_auth_controller.dart';
import '../features/datasources/application/data_sources_controller.dart';
import '../features/account/application/account_deletion_controller.dart';
import '../features/connections/application/connections_controller.dart';
import '../features/proposals/application/proposal_controller.dart';
import '../nds/render/widgets/builtin.dart';
import 'scope.dart';
import 'shell.dart';

class NexusApp extends StatefulWidget {
  const NexusApp({
    super.key,
    required this.dashboards,
    required this.activity,
    this.assistant = const DisabledAssistant(),
    this.preferences,
    this.restored = const Preferences(),
    this.devSession,
    this.devChat,
    this.proposals,
    this.connections,
    this.accountDeletion,
    this.auth,
    this.nativeAuth,
    this.dataSources,
  });
  final DashboardRepository dashboards;
  final ActivityRepository activity;
  final AssistantGateway assistant;

  /// Where the theme and favorites are saved; without one they last only while the app runs.
  final PreferencesStore? preferences;

  /// What [preferences] held at startup.
  final Preferences restored;

  /// Debug builds only; see [AppScope.devSession].
  final DevSessionController? devSession;
  final DevChatController? devChat;

  /// Debug builds only; see [AppScope.proposals].
  final ProposalController? proposals;

  /// Debug builds only; see [AppScope.connections].
  final ConnectionsController? connections;
  final AccountDeletionController? accountDeletion;

  /// Debug builds only for now; see [AppScope.auth].
  final AuthController? auth;
  final NativeAuthController? nativeAuth;

  /// Uploaded data sources; see [AppScope.dataSources].
  final DataSourcesController? dataSources;

  @override
  State<NexusApp> createState() => _NexusAppState();
}

class _NexusAppState extends State<NexusApp> with WidgetsBindingObserver {
  late final _library = LibraryController(
    widget.dashboards,
    favorites: widget.restored.favorites,
    // After a failed read, saving would replace the stored list with a partial one.
    onFavoritesChanged: widget.restored.favoritesRead ? (ids) => _save((store) => store.writeFavorites(ids)) : null,
  )..load();
  bool _wasLive = false;

  /// The dashboards come from a different place once the development backend is paired or lost: read the list again.
  void _sourceChanged() {
    final live = widget.devSession?.connected ?? false;
    if (live == _wasLive) return;
    _wasLive = live;
    _library.load();
    widget.proposals?.load();
    widget.dataSources?.loadWaiting();
  }

  /// Coming back to the app: something may have been proposed or saved while it was away. Read both again (only while paired).
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) return;
    // A redirect may be waiting, and an access token may have expired while the app slept: settle both before reading from the backend.
    final auth = widget.auth;
    if (auth != null) {
      auth.onResume().then((_) => _reloadIfLive());
    } else {
      _reloadIfLive();
    }
  }

  void _reloadIfLive() {
    if (!mounted || !(widget.devSession?.connected ?? false)) return;
    _library.load();
    widget.proposals?.load();
    widget.dataSources?.loadWaiting();
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    widget.devSession?.addListener(_sourceChanged);
    // A sign-in restored before the app started never changes "live" afterwards, so the listener alone would not read the proposals on a cold
    // start. Read them once now (the library reads itself) and record that the session is already live, so the listener does not read them again.
    _wasLive = widget.devSession?.connected ?? false;
    if (_wasLive) {
      widget.proposals?.load();
      widget.dataSources?.loadWaiting();
    }
    // An approval saves a dashboard on the backend; the library then reads it from there (nothing is added on the device).
    widget.proposals?.onApproved = () => _library.load();
    widget.dataSources?.onDashboardCreated = () => _library.load();
    // What the Assistant is told is the dashboard chosen here; it carries an id and a title, never dashboard content.
    widget.devChat?.contextProvider = () => _library.context;
  }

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
    WidgetsBinding.instance.removeObserver(this);
    widget.devSession?.removeListener(_sourceChanged);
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
    devSession: widget.devSession,
    devChat: widget.devChat,
    proposals: widget.proposals,
    connections: widget.connections,
    accountDeletion: widget.accountDeletion,
    auth: widget.auth,
    nativeAuth: widget.nativeAuth,
    dataSources: widget.dataSources,
    child: ValueListenableBuilder(
      valueListenable: _themeMode,
      builder: (context, mode, _) =>
          MaterialApp(title: 'Nexus', debugShowCheckedModeBanner: false, theme: nexusTheme(Brightness.light), darkTheme: nexusTheme(Brightness.dark), themeMode: mode, home: const AppShell()),
    ),
  );
}
