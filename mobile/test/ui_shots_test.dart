// Renders every major screen, in both themes, to PNG files with the real Roboto and Material icon fonts, and checks that each render has no
// layout exception and produces an image. It runs in the normal suite. Set NEXUS_SHOTS_DIR to keep the images somewhere you can open them
// (otherwise they go to the system temp folder). It is a headless render, NOT a device or emulator check.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/app/app.dart';
import 'package:nexus_mobile/core/load_state.dart';
import 'package:nexus_mobile/design/theme.dart';
import 'package:nexus_mobile/features/activity/domain/activity.dart';
import 'package:nexus_mobile/features/auth/application/native_auth_controller.dart';
import 'package:nexus_mobile/features/auth/domain/token_set.dart';
import 'package:nexus_mobile/features/auth/presentation/native_sign_in_screen.dart';
import 'package:nexus_mobile/features/connections/application/connections_controller.dart';
import 'package:nexus_mobile/features/dashboards/data/backend_dashboard_repository.dart';
import 'package:nexus_mobile/features/dashboards/data/switching_dashboard_repository.dart';
import 'package:nexus_mobile/features/dashboards/domain/dashboard_repository.dart';
import 'package:nexus_mobile/features/datasources/application/data_sources_controller.dart';
import 'package:nexus_mobile/features/datasources/domain/data_source.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_chat_controller.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';
import 'package:nexus_mobile/features/preferences/domain/preferences_store.dart';
import 'package:nexus_mobile/features/proposals/application/proposal_controller.dart';

import 'backend_dashboards_test.dart' show FakeDashboards;
import 'connections_test.dart' show FakeConnections;
import 'data_sources_fakes.dart';
import 'devchat_test.dart' show FakeChat;
import 'devmcp_test.dart' show FakeBackend;
import 'native_auth_fakes.dart';
import 'proposals_test.dart' show FakeProposals;
import 'source_proposals_test.dart' show FakeFiles;
import 'support.dart';

final _dir = Directory(Platform.environment['NEXUS_SHOTS_DIR'] ?? '${Directory.systemTemp.path}/nexus_shots');
final _boundary = GlobalKey();
var _fontsLoaded = false;

Future<void> _fonts() async {
  if (_fontsLoaded) return;
  _fontsLoaded = true;
  final root = Platform.environment['FLUTTER_ROOT'] ?? 'C:/src/flutter';
  final dir = Directory('$root/bin/cache/artifacts/material_fonts');
  if (!dir.existsSync()) return; // images still render, with the fallback font
  Future<ByteData> bytes(String f) async => ByteData.sublistView(File('${dir.path}/$f').readAsBytesSync());
  final roboto = FontLoader('Roboto');
  for (final f in ['roboto-regular.ttf', 'roboto-medium.ttf', 'roboto-bold.ttf', 'roboto-black.ttf', 'roboto-light.ttf']) {
    roboto.addFont(bytes(f));
  }
  await roboto.load();
  await (FontLoader('MaterialIcons')..addFont(bytes('materialicons-regular.otf'))).load();
}

/// A few fixed frames instead of pumpAndSettle: the live screens hold a spinner (the chat asks the backend about its consent) that never settles.
Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 6; i++) {
    await tester.pump(const Duration(milliseconds: 250));
  }
}

void _size(WidgetTester tester, double w, double h) {
  tester.view.physicalSize = Size(w, h);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
}

Future<void> _shot(WidgetTester tester, String name) async {
  await tester.pump(const Duration(milliseconds: 700));
  expect(tester.takeException(), isNull, reason: 'no layout exception while rendering $name');
  await tester.runAsync(() async {
    final b = _boundary.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    final image = await b.toImage(pixelRatio: 2);
    final data = await image.toByteData(format: ui.ImageByteFormat.png);
    _dir.createSync(recursive: true);
    final file = File('${_dir.path}/$name.png')..writeAsBytesSync(data!.buffer.asUint8List());
    expect(file.lengthSync(), greaterThan(2000), reason: '$name is a real image');
  });
}

Future<void> _tab(WidgetTester tester, String label) async {
  await tester.tap(find.descendant(of: find.byType(NavigationBar), matching: find.text(label)));
  await _settle(tester);
}

Future<void> _back(WidgetTester tester) async {
  tester.state<NavigatorState>(find.byType(Navigator).first).pop();
  await _settle(tester);
}

Future<void> _app(WidgetTester tester, ThemeMode mode, DashboardRepository repo, {double h = 1500}) async {
  await _fonts();
  _size(tester, 390, h);
  await tester.pumpWidget(
    RepaintBoundary(
      key: _boundary,
      child: NexusApp(
        dashboards: repo,
        activity: DemoActivityRepository(),
        restored: Preferences(theme: mode),
      ),
    ),
  );
  await _settle(tester);
}

Future<void> _live(WidgetTester tester, ThemeMode mode, {double h = 1500}) async {
  await _fonts();
  _size(tester, 390, h);
  final session = DevSessionController(FakeBackend());
  session.adoptOAuth(DevCredentials(mcpToken: '', sessionToken: 'T', expiresAt: DateTime.now().add(const Duration(hours: 1)), viaOAuth: true));
  final files = FakeFiles()..list = [DataSourceInfo.parse(meta('Sales by region'))!];
  final sources = DataSourcesController(session, files, FakePicker(), files);
  await sources.loadWaiting();
  final repo = SwitchingDashboardRepository(session: session, backend: BackendDashboardRepository(session, FakeDashboards(), FileBundle()), demo: demoRepository());
  await tester.pumpWidget(
    DefaultAssetBundle(
      bundle: FileBundle(),
      child: RepaintBoundary(
        key: _boundary,
        child: NexusApp(
          dashboards: repo,
          activity: DemoActivityRepository(),
          devSession: session,
          devChat: DevChatController(session, FakeChat()),
          proposals: ProposalController(session, FakeProposals()),
          dataSources: sources,
          connections: ConnectionsController(session, FakeConnections()),
          restored: Preferences(theme: mode),
        ),
      ),
    ),
  );
  await _settle(tester);
}

void main() {
  for (final (mode, tag) in [(ThemeMode.light, 'light'), (ThemeMode.dark, 'dark')]) {
    group('screens ($tag)', () {
      testWidgets('demo: home, library, viewer', (tester) async {
        await _app(tester, mode, demoRepository());
        await _shot(tester, '$tag-01-home');
        await _tab(tester, 'Library');
        await _shot(tester, '$tag-02-library');
        // The earlier failure was here: the finder looked for a capital-S "Sales", which no screen contains. The title is "Monthly sales".
        await tester.tap(find.text('Monthly sales').first);
        await _settle(tester);
        _size(tester, 390, 2600);
        await _settle(tester);
        await _shot(tester, '$tag-03-viewer');
      });

      testWidgets('demo: account, integrations, assistant, activity', (tester) async {
        await _app(tester, mode, demoRepository(), h: 1100);
        await _tab(tester, 'Account');
        await _shot(tester, '$tag-04-account');
        await tester.tap(find.text('Integrations'));
        await _settle(tester);
        await _shot(tester, '$tag-05-integrations');
        await _back(tester);
        await _tab(tester, 'Assistant');
        await _shot(tester, '$tag-06-assistant');
        await _tab(tester, 'Activity');
        await _shot(tester, '$tag-07-activity');
      });

      testWidgets('states: library empty, offline and error', (tester) async {
        for (final (name, repo) in [
          ('empty', FakeRepository()),
          ('offline', FakeRepository()..failure = const OfflineException()),
          ('error', FakeRepository()..failure = const RepositoryException('The server answered with something this app cannot read.')),
        ]) {
          await _app(tester, mode, repo, h: 700);
          await _tab(tester, 'Library');
          await _shot(tester, '$tag-08-library-$name');
          await tester.pumpWidget(const SizedBox.shrink());
        }
      });

      testWidgets('backend session: home, account, data files dialogs, proposals', (tester) async {
        await _live(tester, mode);
        await _shot(tester, '$tag-10-home-live');
        await _tab(tester, 'Account');
        await _shot(tester, '$tag-11-account-live');
        await tester.ensureVisible(find.byKey(Key('make-$id1')));
        await tester.tap(find.byKey(Key('make-$id1')));
        await _settle(tester);
        await _shot(tester, '$tag-12-create-dashboard-dialog');
        await tester.tap(find.text('Cancel'));
        await _settle(tester);
        await tester.tap(find.byKey(Key('delete-$id1')));
        await _settle(tester);
        await _shot(tester, '$tag-13-delete-confirm');
        await tester.tap(find.text('Cancel'));
        await _settle(tester);
        await _tab(tester, 'Home');
        await tester.tap(find.byKey(const ValueKey('proposals-card')));
        await _settle(tester);
        await _shot(tester, '$tag-14-proposals');
        await tester.tap(find.byKey(const ValueKey('proposal-p_aaaaaaaaaaaaaaaaaaaaaaaa')));
        await _settle(tester);
        _size(tester, 390, 2600);
        await _settle(tester);
        await _shot(tester, '$tag-15-proposal-review');
      });

      testWidgets('backend session: data file review', (tester) async {
        await _live(tester, mode, h: 1100);
        await tester.tap(find.byKey(const ValueKey('source-proposals-card')));
        await _settle(tester);
        await _shot(tester, '$tag-16-source-proposals');
        await tester.tap(find.byKey(const ValueKey('source-proposal-sp_0123456789abcdef01234567')));
        await _settle(tester);
        await _shot(tester, '$tag-17-source-review');
      });

      testWidgets('backend session: claude connection, development backend, chat', (tester) async {
        await _live(tester, mode, h: 1100);
        await _tab(tester, 'Account');
        await tester.ensureVisible(find.byKey(const Key('claude-connection')));
        await tester.tap(find.byKey(const Key('claude-connection')));
        await _settle(tester);
        await _shot(tester, '$tag-18-consent');
        await _back(tester);
        await tester.ensureVisible(find.byKey(const Key('dev-backend')));
        await tester.tap(find.byKey(const Key('dev-backend')));
        await _settle(tester);
        await _shot(tester, '$tag-19-dev-backend');
        await _back(tester);
        await _tab(tester, 'Assistant');
        await _shot(tester, '$tag-20-assistant-chat');
      });

      testWidgets('native sign-in: form, validation, create account', (tester) async {
        await _fonts();
        _size(tester, 390, 900);
        final c = NativeAuthController(
          service: FakeService(),
          session: DevSessionController(NoBackend()),
          whoAmI: (t) async => const Identity(userId: 'u', orgId: 'o', role: 'editor'),
          backendSignOut: (t) async {},
        );
        await tester.pumpWidget(
          RepaintBoundary(
            key: _boundary,
            child: MaterialApp(
              debugShowCheckedModeBanner: false,
              theme: nexusTheme(Brightness.light),
              darkTheme: nexusTheme(Brightness.dark),
              themeMode: mode,
              home: NativeSignInScreen(controller: c, onBrowserSignIn: () {}),
            ),
          ),
        );
        await _settle(tester);
        await _shot(tester, '$tag-21-native-sign-in');
        await tester.tap(find.byKey(const Key('native-submit')));
        await _settle(tester);
        await _shot(tester, '$tag-22-native-validation');
        await tester.tap(find.byKey(const Key('native-switch')));
        await _settle(tester);
        await _shot(tester, '$tag-23-native-create');
      });
    });
  }
}
