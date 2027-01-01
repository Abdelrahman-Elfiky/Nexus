import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/design/theme.dart';
import 'package:nexus_mobile/nds/model/dashboard.dart';
import 'package:nexus_mobile/nds/render/dashboard_view.dart';
import 'package:nexus_mobile/nds/render/registry.dart';
import 'package:nexus_mobile/nds/render/widgets/builtin.dart';

import 'support.dart';

Future<void> show(
  WidgetTester tester,
  NdsDashboard dashboard,
  DashboardData data, {
  Size size = const Size(390, 6000),
  WidgetRegistry? registry,
  void Function(String, String?)? onControl,
  Brightness brightness = Brightness.light,
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    MaterialApp(
      theme: nexusTheme(brightness),
      home: Scaffold(
        body: DashboardView(dashboard: dashboard, data: data, registry: registry ?? defaultRegistry(), onControl: onControl ?? (_, _) {}),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

DashboardData results(Map<String, QueryResult> r, [Map<String, String> controls = const {}]) => DashboardData(controls: controls, results: r, generatedAt: DateTime.utc(2026));

void main() {
  test('the registry has a builder for every NDS 2 type', () {
    expect(defaultRegistry().types, {'metric', 'chart', 'table', 'list', 'status', 'progress', 'timeline', 'eventFeed', 'text', 'filter', 'dateRange', 'action'});
  });

  for (final (name, size) in [('phone', const Size(360, 8000)), ('tablet', const Size(800, 6000)), ('wide', const Size(1200, 5000))]) {
    for (final brightness in Brightness.values) {
      testWidgets('all demo dashboards render without overflow: $name, ${brightness.name}', (tester) async {
        final repository = demoRepository();
        for (final s in await repository.list()) {
          final d = await repository.definition(s.id);
          await show(tester, d, await repository.data(s.id, {}), size: size, brightness: brightness);
          expect(tester.takeException(), isNull, reason: s.id);
          for (final w in d.widgets) {
            expect(find.byKey(ValueKey('widget-${w.id}')), findsOneWidget, reason: '${s.id}/${w.id}');
          }
        }
      });
    }
  }

  testWidgets('metric, progress, status and action show their values', (tester) async {
    final d = reader().readDashboard(
      jsonEncode(
        document(
          data: {
            'q': {
              'source': 's',
              'dataset': 'data',
              'select': ['n', 'name', 'state'],
            },
          },
          widgets: [
            {
              'id': 'm',
              'type': 'metric',
              'data': 'q',
              'value': {'field': 'n'},
              'format': 'integer',
            },
            {
              'id': 'p',
              'type': 'progress',
              'data': 'q',
              'value': {'field': 'n'},
              'max': 5000,
            },
            {
              'id': 's',
              'type': 'status',
              'data': 'q',
              'field': 'state',
              'okValues': ['ok'],
            },
            {
              'id': 'a',
              'type': 'action',
              'label': 'Restart',
              'action': {'source': 's', 'id': 'restart'},
            },
          ],
        ),
      ),
    );
    await show(
      tester,
      d,
      results({
        'q': const QueryResult(
          rows: [
            {'n': 1234, 'name': 'api', 'state': 'down'},
          ],
        ),
      }),
    );
    expect(find.text('1,234'), findsOneWidget);
    expect(find.text('1,234 of 5,000'), findsOneWidget);
    expect(find.text('api down'), findsOneWidget);
    expect(find.byIcon(Icons.warning_rounded), findsOneWidget);
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Restart')).onPressed, isNull);
  });

  testWidgets('empty, failed, missing, truncated and unsupported components say so', (tester) async {
    Map<String, dynamic> metric(String id, String data) => {
      'id': id,
      'type': 'metric',
      'data': data,
      'value': {'field': 'n'},
    };
    const binding = {
      'source': 's',
      'dataset': 'data',
      'select': ['n'],
    };
    final d = reader().readDashboard(
      jsonEncode(
        document(
          data: {'empty': binding, 'failed': binding, 'gone': binding, 'cut': binding},
          widgets: [
            metric('a', 'empty'),
            metric('b', 'failed'),
            metric('c', 'gone'),
            metric('d', 'cut'),
            {'id': 'e', 'type': 'hologram'},
          ],
        ),
      ),
    );
    await show(
      tester,
      d,
      results({
        'empty': const QueryResult(),
        'failed': const QueryResult(error: 'unknown_source'),
        'cut': const QueryResult(
          rows: [
            {'n': 1},
          ],
          truncated: true,
        ),
      }),
    );
    expect(find.text('No data'), findsOneWidget);
    expect(find.text('Data unavailable (unknown_source)'), findsOneWidget);
    expect(find.text('Data unavailable (missing)'), findsOneWidget);
    expect(find.text('Only the first rows are shown.'), findsOneWidget);
    expect(find.textContaining('cannot show “hologram”'), findsOneWidget);
  });

  testWidgets('controls report choices, and tapping a row cross-filters only to a real option', (tester) async {
    final d = reader().readDashboard(
      jsonEncode(
        document(
          controls: [
            {
              'id': 'region',
              'type': 'select',
              'label': 'Region',
              'options': ['North', 'South'],
            },
          ],
          data: {
            'q': {
              'source': 's',
              'dataset': 'data',
              'select': ['region'],
            },
          },
          widgets: [
            {'id': 'f', 'type': 'filter', 'control': 'region'},
            {
              'id': 'l',
              'type': 'list',
              'data': 'q',
              'primary': 'region',
              'onSelect': {'setControl': 'region'},
            },
          ],
        ),
      ),
    );
    final chosen = <(String, String?)>[];
    await show(
      tester,
      d,
      results({
        'q': const QueryResult(
          rows: [
            {'region': 'South'},
            {'region': 'Mars'},
          ],
        ),
      }),
      onControl: (id, v) => chosen.add((id, v)),
    );
    await tester.tap(find.text('South'));
    await tester.tap(find.text('Mars'));
    expect(chosen, [('region', 'South')]);
    await tester.tap(find.byType(DropdownButtonFormField<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('North').last);
    await tester.pumpAndSettle();
    expect(chosen.last, ('region', 'North'));
  });

  testWidgets('a chart can be opened full screen and reads out a tapped value', (tester) async {
    final repository = demoRepository();
    final d = await repository.definition('demo-trends');
    await show(tester, d, await repository.data('demo-trends', {}), size: const Size(390, 900));
    await tester.tap(find.byTooltip('Full screen').first);
    await tester.pumpAndSettle();
    expect(find.text('Revenue, last 30 days'), findsOneWidget);
    await tester.tap(find.bySemanticsLabel(RegExp('^line chart')));
    await tester.pump();
    expect(find.textContaining(RegExp(r'^\d{4}-\d\d-\d\d  ·  ')), findsOneWidget);
  });

  testWidgets('a builder can be replaced without touching the renderer', (tester) async {
    final registry = defaultRegistry()..register<TextWidget>('text', (context, spec, render) => Text('custom: ${spec.markdown}'));
    await show(tester, reader().readDashboard(jsonEncode(document())), results({}), registry: registry);
    expect(find.text('custom: Hello'), findsOneWidget);
  });
}
