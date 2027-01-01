// Milestone A2: dashboards read from the (development) backend. The backend is a TEST DOUBLE built from the bundled synthetic fixtures; the real
// routes are exercised by the backend's own tests, by backend_dashboards_live_test.dart, and on the phone. Nothing in lib/ holds canned dashboards.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/app/app.dart';
import 'package:nexus_mobile/core/load_state.dart';
import 'package:nexus_mobile/features/activity/domain/activity.dart';
import 'package:nexus_mobile/features/dashboards/application/library_controller.dart';
import 'package:nexus_mobile/features/dashboards/data/backend_dashboard_repository.dart';
import 'package:nexus_mobile/features/dashboards/data/demo_dashboard_repository.dart';
import 'package:nexus_mobile/features/dashboards/data/switching_dashboard_repository.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_chat_controller.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_dashboards.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

import 'devchat_test.dart' show FakeChat;
import 'devmcp_test.dart' show FakeBackend;
import 'support.dart';

Map<String, dynamic> _fixture(String file) => jsonDecode(File('assets/demo/$file.json').readAsStringSync()) as Map<String, dynamic>;

/// Backend-shaped dashboards: the demo fixtures under other ids and titles, so nothing can pass for the bundled demo by accident.
class FakeDashboards implements DevDashboardBackend {
  FakeDashboards({List<String>? files}) {
    for (final (i, f) in (files ?? const ['demo-sales', 'demo-trends', 'demo-operations']).indexed) {
      final j = _fixture(f);
      final def = Map<String, dynamic>.from(j['definition'] as Map)
        ..['id'] = 'd_backend$i'
        ..['title'] = 'Backend board $i';
      defs.add(def);
      snapshots['d_backend$i'] = j['snapshots'] as Map<String, dynamic>;
    }
  }
  final defs = <Map<String, dynamic>>[];
  final snapshots = <String, Map<String, dynamic>>{};
  final calls = <String>[];
  BackendFailure? failure;

  Future<T> _run<T>(String call, T Function() body) async {
    calls.add(call);
    if (failure != null) throw failure!;
    return body();
  }

  @override
  Future<List<Map<String, dynamic>>> listDashboards(DevCredentials c) => _run('list', () => [for (final d in defs) Map<String, dynamic>.from(d)]);

  @override
  Future<Map<String, dynamic>> dashboardDefinition(DevCredentials c, String id) =>
      _run('def:$id', () => defs.firstWhere((d) => d['id'] == id, orElse: () => throw const BackendFailure(FailureKind.server, 'This dashboard does not exist, or it is not yours.')));

  @override
  Future<Map<String, dynamic>> dashboardData(DevCredentials c, String id, Map<String, String> controls) => _run('data:$id:${controls.entries.map((e) => '${e.key}=${e.value}').join('&')}', () {
    final def = defs.firstWhere((d) => d['id'] == id);
    final dash = reader().readDashboard(jsonEncode(def));
    return Map<String, dynamic>.from(snapshots[id]![snapshotKey(dash.controls, controls)] as Map);
  });
}

({DevSessionController session, FakeDashboards backend, BackendDashboardRepository repo}) make({FakeDashboards? dashboards}) {
  final session = DevSessionController(FakeBackend());
  final backend = dashboards ?? FakeDashboards();
  return (session: session, backend: backend, repo: BackendDashboardRepository(session, backend, FileBundle()));
}

void main() {
  test('several dashboards are listed from the backend, each labelled live, with ids and titles the app never contained', () async {
    final x = make();
    await x.session.pair('ABCD2345');
    final list = await x.repo.list();
    expect(list.map((d) => d.id), ['d_backend0', 'd_backend1', 'd_backend2']);
    expect(list.map((d) => d.title), ['Backend board 0', 'Backend board 1', 'Backend board 2']);
    expect(list.every((d) => d.live && d.synthetic && d.collection == backendCollection), isTrue);
    expect(list.first.widgetCount, greaterThan(1));
    expect(list.first.sources, isNotEmpty);
  });

  test('opening reuses the listed definition, asks the backend only for control values, and returns the backend result', () async {
    final x = make();
    await x.session.pair('ABCD2345');
    await x.repo.list();
    final d = await x.repo.definition('d_backend0');
    expect(x.backend.calls.where((c) => c.startsWith('def:')), isEmpty, reason: 'already read with the list');
    final data = await x.repo.data('d_backend0', {'region': 'North'});
    expect(x.backend.calls.last, 'data:d_backend0:region=North');
    expect(data.results, isNotEmpty);
    expect(d.id, 'd_backend0');
    // A dashboard that was not in the list is read by id, and a missing one fails with a safe message.
    x.backend.defs.add({...x.backend.defs.first, 'id': 'd_late', 'title': 'Late'});
    expect((await x.repo.definition('d_late')).title, 'Late');
    await expectLater(x.repo.definition('d_nope'), throwsA(isA<RepositoryException>()));
  });

  test('a definition the app cannot read is skipped and counted, not shown and not fatal', () async {
    final x = make();
    await x.session.pair('ABCD2345');
    x.backend.defs.add({'nds': 99, 'id': 'd_future', 'title': 'From the future'});
    final list = await x.repo.list();
    expect(list.length, 3);
    expect(x.repo.skipped, 1);
  });

  test('not paired, unreachable and expired sessions are three different, honest failures', () async {
    final x = make();
    await expectLater(x.repo.list(), throwsA(isA<RepositoryException>().having((e) => e.message, 'message', contains('Not connected'))));
    await x.session.pair('ABCD2345');
    x.backend.failure = const BackendFailure(FailureKind.unreachable, 'x');
    await expectLater(x.repo.list(), throwsA(isA<OfflineException>()));
    expect(x.session.connected, isTrue, reason: 'unreachable does not end the session');
    x.backend.failure = const BackendFailure(FailureKind.unauthorized, 'x');
    await expectLater(x.repo.list(), throwsA(isA<RepositoryException>().having((e) => e.message, 'message', contains('expired'))));
    expect(x.session.status, ConnectionStatus.expired);
    expect(x.session.liveCredentials, isNull);
  });

  test('the switching repository reads the backend only while paired; the demo is never labelled live', () async {
    final x = make();
    final s = SwitchingDashboardRepository(session: x.session, backend: x.repo, demo: demoRepository());
    expect(s.live, isFalse);
    var list = await s.list();
    expect(list.every((d) => !d.live && d.id.startsWith('demo-')), isTrue);
    expect(x.backend.calls, isEmpty);
    await x.session.pair('ABCD2345');
    expect(s.live, isTrue);
    list = await s.list();
    expect(list.every((d) => d.live), isTrue);
    await x.session.revokeSession();
    expect(s.live, isFalse);
    expect((await s.list()).every((d) => !d.live), isTrue);
  });

  test('library: empty, error then retry, selection becomes context and is dropped when the dashboard disappears', () async {
    final x = make(dashboards: FakeDashboards(files: const []));
    await x.session.pair('ABCD2345');
    final library = LibraryController(x.repo);
    await library.load();
    expect(library.status, LoadStatus.empty);
    x.backend.failure = const BackendFailure(FailureKind.server, 'The backend refused the dashboard list (HTTP 500).');
    await library.load();
    expect(library.status, LoadStatus.error);
    expect(library.message, contains('HTTP 500'));
    x.backend.failure = null;
    x.backend.defs.addAll(FakeDashboards().defs);
    await library.load();
    expect(library.status, LoadStatus.ready);
    expect(library.all.length, 3);
    expect(library.context, isNull);
    library.select('d_backend1');
    expect(library.context?.title, 'Backend board 1');
    expect(library.context?.live, isTrue);
    expect(library.context?.sources, isNotEmpty);
    x.backend.defs.removeWhere((d) => d['id'] == 'd_backend1');
    final before = library.generation;
    await library.load();
    expect(library.selectedId, isNull, reason: 'a dashboard that is gone cannot stay selected');
    expect(library.generation, greaterThan(before));
  });

  test('favorites stay local and separate from backend content: they are ids only', () async {
    final x = make();
    await x.session.pair('ABCD2345');
    Set<String>? saved;
    final library = LibraryController(x.repo, onFavoritesChanged: (ids) => saved = ids);
    await library.load();
    library.toggleFavorite('d_backend2');
    expect(saved, {'d_backend2'});
  });

  testWidgets('the app: demo labelled before pairing, backend dashboards after, open one, it becomes the Assistant context, expiry returns to the demo', (tester) async {
    tester.view.physicalSize = const Size(390, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final x = make();
    final chat = DevChatController(x.session, FakeChat());
    final repo = SwitchingDashboardRepository(session: x.session, backend: x.repo, demo: demoRepository());
    await tester.pumpWidget(NexusApp(dashboards: repo, activity: DemoActivityRepository(), devSession: x.session, devChat: chat));
    await tester.pumpAndSettle();
    Future<void> tab(String l) async {
      await tester.tap(find.descendant(of: find.byType(NavigationBar), matching: find.text(l)));
      await tester.pumpAndSettle();
    }

    await tab('Library');
    expect(find.byKey(const ValueKey('source-demo')), findsOneWidget);
    expect(find.textContaining('DEV BACKEND'), findsNothing);
    expect(find.byKey(const ValueKey('dashboard-demo-sales')), findsOneWidget);

    await x.session.pair('ABCD2345');
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('source-live')), findsOneWidget);
    expect(find.byKey(const ValueKey('dashboard-demo-sales')), findsNothing, reason: 'the demo is gone once the backend is live');
    for (final i in [0, 1, 2]) {
      expect(find.byKey(ValueKey('dashboard-d_backend$i')), findsOneWidget);
    }
    expect(find.text('LIVE'), findsWidgets, reason: 'real customer data is labelled live, never synthetic');
    expect(find.textContaining('SYNTHETIC'), findsNothing);

    await tester.tap(find.byKey(const ValueKey('dashboard-d_backend1')));
    await tester.pumpAndSettle();
    expect(find.text('Backend board 1'), findsWidgets);
    expect(find.byType(ErrorWidget), findsNothing);
    expect(x.backend.calls.any((c) => c.startsWith('data:d_backend1')), isTrue);
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('selected-d_backend1')), findsOneWidget);
    expect(chat.context?.id, 'd_backend1', reason: 'opening selected it as the Assistant context');
    expect(chat.context?.live, isTrue);

    await tab('Assistant');
    expect(find.byKey(const ValueKey('chat-context')), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const ValueKey('chat-context'))).data, contains('Backend board 1'));
    await tester.tap(find.byKey(const ValueKey('chat-context-change')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('pick-d_backend2')));
    await tester.pumpAndSettle();
    expect(chat.context?.id, 'd_backend2');
    expect(tester.widget<Text>(find.byKey(const ValueKey('chat-context'))).data, contains('Backend board 2'));

    // The session ends: the list falls back to the labelled demo and the context follows (that dashboard is gone).
    x.backend.failure = const BackendFailure(FailureKind.unauthorized, 'x');
    await x.repo.list().then((_) {}, onError: (_) {});
    await tester.pumpAndSettle();
    expect(x.session.status, ConnectionStatus.expired);
    await tab('Library');
    expect(find.byKey(const ValueKey('source-demo')), findsOneWidget);
    expect(find.byKey(const ValueKey('dashboard-d_backend0')), findsNothing);
    expect(chat.context, isNull);
  });
}
