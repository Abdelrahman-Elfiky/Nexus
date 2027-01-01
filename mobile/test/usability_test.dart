import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/app/app.dart';
import 'package:nexus_mobile/design/theme.dart';
import 'package:nexus_mobile/features/activity/domain/activity.dart';
import 'package:nexus_mobile/nds/model/dashboard.dart';
import 'package:nexus_mobile/nds/render/dashboard_view.dart';
import 'package:nexus_mobile/nds/render/widgets/builtin.dart';
import 'package:nexus_mobile/nds/render/widgets/sideways_scroll.dart';

import 'support.dart';

Future<void> launch(WidgetTester tester, {Size size = const Size(360, 780)}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(NexusApp(dashboards: demoRepository(), activity: DemoActivityRepository()));
  await tester.pumpAndSettle();
}

Future<void> tab(WidgetTester tester, String label) async {
  await tester.tap(find.descendant(of: find.byType(NavigationBar), matching: find.text(label)));
  await tester.pumpAndSettle();
}

/// What Android's Back does: true when the app handled it.
Future<bool> back(WidgetTester tester) async {
  final handled = await tester.binding.handlePopRoute();
  await tester.pumpAndSettle();
  return handled;
}

int selected(WidgetTester tester) => tester.widget<NavigationBar>(find.byType(NavigationBar)).selectedIndex;

final search = find.byKey(const ValueKey('library-search'));
bool searchFocused(WidgetTester tester) => tester.widget<EditableText>(find.descendant(of: search, matching: find.byType(EditableText))).focusNode.hasFocus;

void main() {
  testWidgets('Back on any other tab goes to Home, and Back on Home leaves the app', (tester) async {
    var exits = 0;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'SystemNavigator.pop') exits++;
      return null;
    });
    addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));
    await launch(tester);
    for (final label in ['Library', 'Assistant', 'Activity', 'Account']) {
      await tab(tester, label);
      expect(await back(tester), isTrue, reason: label);
      expect(selected(tester), 0, reason: label);
    }
    expect(exits, 0);
    await back(tester);
    expect(exits, 1);
  });

  testWidgets('favorites, search and dashboard filters survive tabs, Back and reopening', (tester) async {
    await launch(tester);
    await tab(tester, 'Library');
    await tester.tap(find.byTooltip('Add favorite').first);
    await tester.enterText(search, 'sales');
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('dashboard-demo-sales')));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(DropdownButtonFormField<String>).first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Last 7 days').last);
    await tester.pumpAndSettle();

    expect(await back(tester), isTrue); // closes the dashboard, not the tab
    expect(selected(tester), 1);
    await back(tester);
    expect(selected(tester), 0);
    await tab(tester, 'Library');
    expect(find.text('sales'), findsOneWidget);
    expect(find.byTooltip('Remove favorite'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('dashboard-demo-sales')));
    await tester.pumpAndSettle();
    expect(find.text('Last 7 days'), findsOneWidget);
  });

  testWidgets('the search keyboard does not come back after leaving the Library', (tester) async {
    await launch(tester);
    await tab(tester, 'Library');
    await tester.showKeyboard(search);
    await tester.enterText(search, 'health');
    await tester.pumpAndSettle();
    expect(searchFocused(tester), isTrue);

    await tab(tester, 'Account');
    await tab(tester, 'Library');
    expect(searchFocused(tester), isFalse);
    expect(tester.testTextInput.isVisible, isFalse);

    await tester.showKeyboard(search);
    await tester.tap(find.byKey(const ValueKey('dashboard-demo-operations')));
    await tester.pumpAndSettle();
    await back(tester);
    expect(searchFocused(tester), isFalse);
    expect(tester.testTextInput.isVisible, isFalse);
    expect(find.text('health'), findsOneWidget);
    await tester.enterText(search, 'trends');
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('dashboard-demo-trends')), findsOneWidget);
  });

  for (final width in [320.0, 360.0]) {
    testWidgets('headline cards share the full width at ${width.round()} dp', (tester) async {
      await launch(tester, size: Size(width, 780));
      final a = tester.getRect(find.byKey(const ValueKey('headline-Monthly sales')));
      final b = tester.getRect(find.byKey(const ValueKey('headline-Service health')));
      expect((a.left, b.right), (16, width - 16));
      expect((a.top, a.size), (b.top, b.size));
      expect(tester.takeException(), isNull);
    });
  }

  Future<void> table(WidgetTester tester, List<String> columns) async {
    tester.view.physicalSize = const Size(360, 780);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final dashboard = reader().readDashboard(
      jsonEncode(
        document(
          data: {
            'q': {'source': 's', 'dataset': 'data', 'select': columns},
          },
          widgets: [
            {'id': 't', 'type': 'table', 'data': 'q', 'columns': columns},
          ],
        ),
      ),
    );
    final rows = [
      {for (final c in columns) c: 'value of $c'},
    ];
    await tester.pumpWidget(
      MaterialApp(
        theme: nexusTheme(Brightness.dark),
        home: Scaffold(
          body: DashboardView(
            dashboard: dashboard,
            data: DashboardData(
              controls: const {},
              results: {'q': QueryResult(rows: rows)},
              generatedAt: DateTime.utc(2026),
            ),
            registry: defaultRegistry(),
            onControl: (_, _) {},
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('a wide table says it scrolls and every column can be reached', (tester) async {
    await table(tester, ['alpha', 'bravo', 'charlie', 'delta']);
    expect(find.text('Swipe sideways to see all columns'), findsOneWidget);
    expect(find.byKey(const ValueKey('more-right')), findsOneWidget);
    expect(find.byKey(const ValueKey('more-left')), findsNothing);
    await tester.drag(find.byType(SidewaysScroll), const Offset(-2000, 0));
    await tester.pumpAndSettle();
    expect(tester.getRect(find.text('value of delta')).right, lessThanOrEqualTo(360 - 32));
    expect(find.byKey(const ValueKey('more-right')), findsNothing);
    expect(find.byKey(const ValueKey('more-left')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('a table that fits shows no scroll hint', (tester) async {
    await table(tester, ['a']);
    expect(find.text('Swipe sideways to see all columns'), findsNothing);
    expect(find.byKey(const ValueKey('more-right')), findsNothing);
  });
}
