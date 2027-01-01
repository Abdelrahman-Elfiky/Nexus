import 'package:material_ui/material_ui.dart';

import '../features/activity/domain/activity.dart';
import '../features/assistant/domain/assistant.dart';
import '../features/account/application/account_deletion_controller.dart';
import '../features/connections/application/connections_controller.dart';
import '../features/dashboards/application/library_controller.dart';
import '../features/datasources/application/data_sources_controller.dart';
import '../features/dashboards/domain/dashboard_repository.dart';
import '../features/auth/application/auth_controller.dart';
import '../features/auth/application/native_auth_controller.dart';
import '../features/devmcp/application/dev_chat_controller.dart';
import '../features/devmcp/application/dev_session_controller.dart';
import '../features/proposals/application/proposal_controller.dart';
import '../nds/render/registry.dart';

/// The app's services, chosen in one place so tests and a later backend can swap them.
class AppScope extends InheritedWidget {
  const AppScope({
    super.key,
    required this.dashboards,
    required this.activity,
    required this.assistant,
    required this.registry,
    required this.library,
    required this.themeMode,
    this.devSession,
    this.devChat,
    this.proposals,
    this.connections,
    this.accountDeletion,
    this.auth,
    this.nativeAuth,
    this.dataSources,
    required super.child,
  });
  final DashboardRepository dashboards;
  final ActivityRepository activity;
  final AssistantGateway assistant;
  final WidgetRegistry registry;
  final LibraryController library;
  final ValueNotifier<ThemeMode> themeMode;

  /// Debug builds only: the development-backend session. Null in release builds and in tests that do not need it.
  final DevSessionController? devSession;

  /// Debug builds only: the chat with the scripted TEST provider on the development backend.
  final DevChatController? devChat;

  /// Debug builds only: dashboards an outside assistant proposed, waiting for this person. Null when there is no backend to ask.
  final ProposalController? proposals;

  /// The person's choices about outside assistants such as Claude. Null in tests and in builds without a backend.
  final ConnectionsController? connections;

  /// Deleting the signed-in person's own account. Null in tests and in builds without a backend.
  final AccountDeletionController? accountDeletion;

  /// Real sign-in (OAuth + PKCE). Null in tests and in builds without it.
  final AuthController? auth;
  final NativeAuthController? nativeAuth;

  /// Uploaded data sources (CSV files the backend owns). Null in tests and in builds without a backend.
  final DataSourcesController? dataSources;

  static AppScope of(BuildContext context) => context.dependOnInheritedWidgetOfExactType<AppScope>()!;

  @override
  bool updateShouldNotify(AppScope old) => old.dashboards != dashboards;
}
