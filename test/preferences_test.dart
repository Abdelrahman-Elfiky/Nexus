import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/app/app.dart';
import 'package:nexus_mobile/features/activity/domain/activity.dart';
import 'package:nexus_mobile/features/dashboards/domain/dashboard_repository.dart';
import 'package:nexus_mobile/features/preferences/data/local_preferences_store.dart';
import 'package:nexus_mobile/features/preferences/domain/preferences_store.dart';
import 'package:nexus_mobile/nds/model/dashboard.dart';
import 'package:shared_preferences/shared_preferences.dart';
// The in-memory platform that ships with shared_preferences, to read back exactly what was written.
// ignore: depend_on_referenced_packages
import 'package:shared_preferences_platform_interface/in_memory_shared_preferences_async.dart';
// ignore: depend_on_referenced_packages
import 'package:shared_preferences_platform_interface/shared_preferences_async_platform_interface.dart';

import 'support.dart';

Future<Map<String, Object?>> stored() => SharedPreferencesAsync().getAll();

/// A cold start the way main() does it: a new store, restore, then a new app.
Future<void> start(WidgetTester tester, {DashboardRepository? repository, String scope = demoScope}) async {
  tester.view.physicalSize = const Size(390, 1600);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(const SizedBox());
  final store = LocalPreferencesStore(scope: scope);
  final restored = await loadPreferences(store);
  await tester.pumpWidget(NexusApp(dashboards: repository ?? demoRepository(), activity: DemoActivityRepository(), preferences: store, restored: restored));
  await tester.pumpAndSettle();
}

Future<void> tab(WidgetTester tester, String label) async {
  await tester.tap(find.descendant(of: find.byType(NavigationBar), matching: find.text(label)));
  await tester.pumpAndSettle();
}

ThemeMode? themeOf(WidgetTester tester) => tester.widget<MaterialApp>(find.byType(MaterialApp)).themeMode;

Future<void> choose(WidgetTester tester, Finder dropdown, String option) async {
  await tester.tap(dropdown);
  await tester.pumpAndSettle();
  await tester.tap(find.text(option).last);
  await tester.pumpAndSettle();
}

/// A dashboard whose filter values and rows stand for private business data.
/// The row's name is a listed option, so tapping it sets the filter.
FakeRepository privateRepository() {
  final dashboard = reader().readDashboard(
    jsonEncode(
      document(
        controls: [
          {
            'id': 'customer',
            'type': 'select',
            'label': 'Customer',
            'options': ['Northwind Ltd', 'Contoso Ltd'],
          },
          {'id': 'period', 'type': 'dateRange', 'label': 'Period', 'default': '90d'},
        ],
        data: {
          'q': {
            'source': 'crm',
            'dataset': 'data',
            'select': ['name', 'revenue'],
          },
        },
        widgets: [
          {'id': 'f', 'type': 'filter', 'control': 'customer'},
          {'id': 'd', 'type': 'dateRange', 'control': 'period'},
          {
            'id': 't',
            'type': 'table',
            'data': 'q',
            'columns': ['name', 'revenue'],
            'onSelect': {'setControl': 'customer'},
          },
        ],
      ),
    ),
  );
  return FakeRepository(
    dashboard: dashboard,
    summaries: [
      DashboardSummary(id: 'd1', title: 'Secret renewals', collection: 'Board only', sources: const {'crm'}, widgetCount: 3, updatedAt: DateTime.utc(2026), synthetic: true),
    ],
    results: {
      'q': const QueryResult(
        rows: [
          {'name': 'Northwind Ltd', 'revenue': 987654},
        ],
      ),
    },
  );
}

base class FailingPlatform extends InMemorySharedPreferencesAsync {
  FailingPlatform() : super.empty();
  bool failing = true;
  bool slow = false;
  @override
  Future<String?> getString(String key, SharedPreferencesOptions options) => failing ? throw StateError('read') : super.getString(key, options);
  @override
  Future<List<String>?> getStringList(String key, SharedPreferencesOptions options) async {
    if (slow) await Future<void>.delayed(const Duration(seconds: 5));
    return failing ? throw StateError('read') : super.getStringList(key, options);
  }

  @override
  Future<bool> setString(String key, String value, SharedPreferencesOptions options) => failing ? throw StateError('write') : super.setString(key, value, options);
  @override
  Future<bool> setStringList(String key, List<String> value, SharedPreferencesOptions options) => failing ? throw StateError('write') : super.setStringList(key, value, options);
}

class ThrowingStore implements PreferencesStore {
  @override
  Future<ThemeMode> readTheme() => throw StateError('read');
  @override
  Future<Set<String>> readFavorites() => Future.error(StateError('read'));
  @override
  Future<void> writeTheme(ThemeMode theme) => throw StateError('write');
  @override
  Future<void> writeFavorites(Set<String> ids) => Future.error(StateError('write'));
}

void main() {
  setUp(() => SharedPreferencesAsyncPlatform.instance = InMemorySharedPreferencesAsync.empty());

  testWidgets('favorites survive a restart, including removing one', (tester) async {
    await start(tester);
    await tab(tester, 'Library');
    await tester.tap(find.byTooltip('Add favorite').first);
    await tester.pumpAndSettle();

    await start(tester);
    expect(find.text('Favorites'), findsOneWidget); // on the first screen
    await tab(tester, 'Library');
    await tester.tap(find.byTooltip('Remove favorite'));
    await tester.pumpAndSettle();

    await start(tester);
    expect(find.text('Favorites'), findsNothing);
  });

  testWidgets('the theme survives a restart and is right in the first frame', (tester) async {
    await start(tester);
    expect(themeOf(tester), ThemeMode.system);
    await tab(tester, 'Account');
    await tester.tap(find.text('Dark'));
    await tester.pumpAndSettle();

    await tester.pumpWidget(const SizedBox());
    final store = LocalPreferencesStore();
    final restored = await loadPreferences(store);
    await tester.pumpWidget(NexusApp(dashboards: demoRepository(), activity: DemoActivityRepository(), preferences: store, restored: restored));
    expect(themeOf(tester), ThemeMode.dark); // one frame, nothing awaited after it
    await tester.pumpAndSettle();
  });

  testWidgets('filters, tapped rows and dashboard content are never written, and filters reset', (tester) async {
    final first = privateRepository();
    await start(tester, repository: first);
    await tab(tester, 'Account');
    await tester.tap(find.text('Light'));
    await tester.pumpAndSettle();
    await tab(tester, 'Library');
    await tester.tap(find.byTooltip('Add favorite'));
    await tester.tap(find.byKey(const ValueKey('dashboard-d1')));
    await tester.pumpAndSettle();
    final customer = find.byType(DropdownButtonFormField<String>).first;
    await choose(tester, customer, 'Contoso Ltd');
    await choose(tester, find.byType(DropdownButtonFormField<String>).last, 'Last 7 days');
    await tester.tap(find.descendant(of: find.byType(DataTable), matching: find.text('Northwind Ltd')));
    await tester.pumpAndSettle();

    expect(first.requests.last, {'customer': 'Northwind Ltd', 'period': '7d'}); // the tap really set it
    final all = await stored();
    expect(all, {
      'nexus.v1.theme': 'light',
      'nexus.v1.favorites.demo': ['d1'],
    });
    final text = '$all';
    for (final private in ['Contoso', 'Northwind', '987654', '7d', '90d', 'customer', 'period', 'crm', 'Secret renewals', 'Board only', 'Test board']) {
      expect(text, isNot(contains(private)), reason: private);
    }

    final second = privateRepository();
    await start(tester, repository: second);
    await tab(tester, 'Library');
    await tester.tap(find.byKey(const ValueKey('dashboard-d1')));
    await tester.pumpAndSettle();
    expect(second.requests, [<String, String>{}]);
  });

  testWidgets('a favorite for a missing dashboard is kept but does not empty Home', (tester) async {
    await LocalPreferencesStore().writeFavorites({'deleted-board'});
    await start(tester);
    expect(find.text('Favorites'), findsNothing);
    expect(find.byKey(const ValueKey('dashboard-demo-sales')), findsOneWidget);
    await tab(tester, 'Library');
    await tester.tap(find.byTooltip('Add favorite').first);
    await tester.pumpAndSettle();
    expect((await stored())['nexus.v1.favorites.demo'], contains('deleted-board'));
  });

  test('each scope has its own favorites; the theme belongs to the device', () async {
    final one = LocalPreferencesStore(scope: 'u1.w1'), two = LocalPreferencesStore(scope: 'u2.w1');
    await one.writeFavorites({'a'});
    await one.writeTheme(ThemeMode.dark);
    expect(await two.readFavorites(), isEmpty);
    expect(await LocalPreferencesStore().readFavorites(), isEmpty);
    await two.writeFavorites({'b'});
    expect(await one.readFavorites(), {'a'});
    expect(await two.readTheme(), ThemeMode.dark);
    expect(() => LocalPreferencesStore(scope: ''), throwsArgumentError);
    expect(() => LocalPreferencesStore(scope: 'Acme Ltd'), throwsArgumentError);
  });

  test('malformed stored values become defaults or are dropped', () async {
    final prefs = SharedPreferencesAsync();
    final store = LocalPreferencesStore();
    await prefs.setString('nexus.v1.theme', 'purple');
    await prefs.setStringList('nexus.v1.favorites.demo', ['ok-1', 'Acme Ltd', '', '-x', 'a' * 65, 'ok_2']);
    expect(await store.readTheme(), ThemeMode.system);
    expect(await store.readFavorites(), {'ok-1', 'ok_2'});

    // Values of the wrong type.
    await prefs.setInt('nexus.v1.theme', 7);
    await prefs.setString('nexus.v1.favorites.demo', 'not a list');
    expect(await store.readTheme(), ThemeMode.system);
    expect(await store.readFavorites(), isEmpty);
  });

  test('invalid favorite IDs are not written and there is a size limit', () async {
    final store = LocalPreferencesStore();
    await store.writeFavorites({'Acme Ltd', 'fine', 'x' * 64, 'y' * 65});
    expect((await stored())['nexus.v1.favorites.demo'], ['fine', 'x' * 64]);

    final many = {for (var i = 0; i < maxFavorites + 50; i++) 'd$i'};
    await store.writeFavorites(many);
    expect((await stored())['nexus.v1.favorites.demo'], hasLength(maxFavorites));
    await SharedPreferencesAsync().setStringList('nexus.v1.favorites.demo', many.toList());
    expect(await store.readFavorites(), hasLength(maxFavorites));
  });

  testWidgets('a failing storage leaves a working app on defaults', (tester) async {
    SharedPreferencesAsyncPlatform.instance = FailingPlatform();
    await start(tester);
    expect(themeOf(tester), ThemeMode.system);
    await tab(tester, 'Library');
    await tester.tap(find.byTooltip('Add favorite').first);
    await tester.pumpAndSettle();
    expect(find.byTooltip('Remove favorite'), findsOneWidget);
    await tab(tester, 'Account');
    await tester.tap(find.text('Dark'));
    await tester.pumpAndSettle();
    expect(themeOf(tester), ThemeMode.dark);
    expect(tester.takeException(), isNull);
  });

  testWidgets('favorites that could not be read are not overwritten', (tester) async {
    final platform = FailingPlatform()..failing = false;
    SharedPreferencesAsyncPlatform.instance = platform;
    await LocalPreferencesStore().writeFavorites({'demo-sales', 'demo-trends'});

    platform.failing = true;
    await start(tester);
    platform.failing = false; // storage works again while the app is still open
    await tab(tester, 'Library');
    await tester.tap(find.byTooltip('Add favorite').first);
    await tester.pumpAndSettle();
    expect(find.byTooltip('Remove favorite'), findsOneWidget); // still works for this session
    expect(await LocalPreferencesStore().readFavorites(), {'demo-sales', 'demo-trends'});

    await start(tester);
    await tab(tester, 'Library');
    expect(find.byTooltip('Remove favorite'), findsNWidgets(2));
  });

  testWidgets('a read that is too slow counts as failed, not as empty', (tester) async {
    final platform = FailingPlatform()
      ..failing = false
      ..slow = true;
    SharedPreferencesAsyncPlatform.instance = platform;
    final pending = loadPreferences(LocalPreferencesStore());
    await tester.pump(const Duration(seconds: 6));
    expect((await pending).favoritesRead, isFalse);
  });

  testWidgets('a store that throws does not break the app either', (tester) async {
    tester.view.physicalSize = const Size(390, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final store = ThrowingStore();
    final restored = await loadPreferences(store);
    expect(restored.theme, ThemeMode.system);
    expect(restored.favorites, isEmpty);
    await tester.pumpWidget(NexusApp(dashboards: demoRepository(), activity: DemoActivityRepository(), preferences: store, restored: restored));
    await tester.pumpAndSettle();
    await tab(tester, 'Library');
    await tester.tap(find.byTooltip('Add favorite').first);
    await tester.pumpAndSettle();
    expect(find.byTooltip('Remove favorite'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
