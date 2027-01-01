import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'app/app.dart';
import 'app/backend_config.dart';
import 'app/config_error_app.dart';
import 'features/activity/domain/activity.dart';
import 'features/account/application/account_deletion_controller.dart';
import 'features/connections/application/connections_controller.dart';
import 'features/dashboards/data/backend_dashboard_repository.dart';
import 'features/dashboards/data/demo_dashboard_repository.dart';
import 'features/dashboards/data/switching_dashboard_repository.dart';
import 'features/auth/application/auth_controller.dart';
import 'features/auth/application/native_auth_controller.dart';
import 'features/auth/data/clerk_native_auth.dart';
import 'features/datasources/application/data_sources_controller.dart';
import 'features/auth/data/oauth_http.dart';
import 'features/auth/data/platform_ports.dart';
import 'features/auth/domain/auth_config.dart';
import 'features/devmcp/application/dev_chat_controller.dart';
import 'features/devmcp/application/dev_session_controller.dart';
import 'features/devmcp/data/http_dev_backend.dart';
import 'features/preferences/data/local_preferences_store.dart';
import 'features/preferences/domain/preferences_store.dart';
import 'features/proposals/application/proposal_controller.dart';

/// This milestone runs on synthetic demo repositories only.
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // The backend address is a build-time value. A release build without a valid one stops here with a clear error and never substitutes demo data.
  const apiOrigin = String.fromEnvironment('NEXUS_API_ORIGIN');
  final backend = BackendConfig.resolve(debug: kDebugMode, origin: apiOrigin);
  if (!backend.ok) {
    runApp(ConfigErrorApp(message: backend.error!));
    return;
  }
  // Read before the first frame, so the theme does not flash and favorites are right at once.
  final preferences = LocalPreferencesStore();
  final restored = await loadPreferences(preferences);
  final dev = HttpDevBackend(origin: backend.origin!);
  final session = DevSessionController(dev);
  // Real sign-in (OAuth + PKCE). Configured only by build-time public values; without them the card says so and nothing is attempted.
  final authConfig = AuthConfig.fromEnvironment();
  final auth = AuthController(
    config: authConfig,
    http: const DartIoOAuthHttp(),
    vault: const PlatformTokenVault(),
    browser: const PlatformBrowser(),
    redirects: PlatformRedirects(),
    session: session,
    whoAmI: dev.whoAmI,
    backendSignOut: dev.signOutToken,
  );
  await auth.restore();
  // Native sign-in (Clerk's Dart SDK behind NativeAuthService). Off unless the build supplies Clerk's public publishable key.
  const clerkKey = String.fromEnvironment('NEXUS_CLERK_PUBLISHABLE_KEY');
  final nativeAuth = clerkKey.isEmpty
      ? null
      : NativeAuthController(
          service: ClerkNativeAuth(publishableKey: clerkKey, vault: const PlatformTokenVault()),
          session: session,
          whoAmI: dev.whoAmI,
          backendSignOut: dev.signOutToken,
        );
  await nativeAuth?.restore();
  final demo = DemoDashboardRepository(rootBundle);
  // Dashboards come from the configured backend while signed in; the bundled demo is shown, labelled, only while nobody is signed in.
  final dashboards = SwitchingDashboardRepository(session: session, backend: BackendDashboardRepository(session, dev, rootBundle), demo: demo);
  runApp(
    NexusApp(
      dashboards: dashboards,
      activity: DemoActivityRepository(),
      preferences: preferences,
      restored: restored,
      // The backend session (debug: the isolated development backend; release: the configured production origin).
      devSession: session,
      // The scripted TEST provider chat is a debug-build tool only.
      devChat: !kDebugMode ? null : DevChatController(session, dev),
      proposals: ProposalController(session, dev),
      connections: ConnectionsController(session, dev),
      accountDeletion: AccountDeletionController(
        session,
        dev,
        // The backend already closed every session; this phone forgets its own copies too (real sign-in tokens, native sign-in, backend session).
        clearLocalSignIn: () async {
          await auth.signOut();
          await nativeAuth?.signOut();
          session.endOAuth();
        },
      ),
      auth: auth,
      nativeAuth: nativeAuth,
      dataSources: DataSourcesController(session, dev, const PlatformCsvPicker(), dev),
    ),
  );
}
