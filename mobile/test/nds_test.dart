import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:nds_contracts/nds_contracts.dart';
import 'package:nexus_mobile/nds/model/dashboard.dart';
import 'package:nexus_mobile/nds/validation/nds_reader.dart';

import 'support.dart';

Matcher rejected(String reason) => throwsA(isA<NdsException>().having((e) => e.reason, 'reason', reason));

void main() {
  group('shared contract vectors from the original project', () {
    final schemas = [
      for (final n in ['dashboard', 'workspace', 'query']) jsonDecode(File('assets/contracts/$n.schema.json').readAsStringSync()) as Map<String, dynamic>,
    ];
    final contracts = Contracts({for (final s in schemas) s[r'$id'] as String: s}, const {});
    final all = (jsonDecode(File('test/fixtures/contracts-v1.json').readAsStringSync())['vectors'] as List).cast<Map<String, dynamic>>();
    // Only the document kinds the mobile app carries schemas for.
    final vectors = all.where((v) => const {'dashboard', 'workspace', 'query'}.contains(v['kind'])).toList();

    test('there are vectors to run', () => expect(vectors.length, greaterThan(50)));

    for (var i = 0; i < vectors.length; i++) {
      final v = vectors[i];
      test('#$i ${v['kind']}: ${v['name']} -> ${v['reason']}', () {
        final r = validateDocument(DocumentKind.values.byName(v['kind'] as String), v['json'] as String, contracts, render: v['mode'] == 'render');
        expect(r.ok ? 'ok' : r.reason, v['reason'], reason: r.path);
      });
    }
  });

  group('typed models', () {
    final nds = reader();

    test('a document becomes typed widgets, controls and layouts', () {
      final d = nds.readDashboard(
        jsonEncode(
          document(
            controls: [
              {'id': 'on', 'type': 'toggle', 'label': 'Active', 'default': true},
            ],
            data: {
              'q': {
                'source': 'sales',
                'dataset': 'data',
                'select': ['region', 'n'],
              },
            },
            widgets: [
              {
                'id': 'c',
                'type': 'chart',
                'data': 'q',
                'chart': 'area',
                'x': 'region',
                'y': ['n'],
              },
              {'id': 'f', 'type': 'filter', 'control': 'on'},
            ],
          ),
        ),
      );
      expect(d.widgets[0], isA<ChartWidget>().having((c) => c.kind, 'kind', ChartKind.area));
      expect(d.widgets[1], isA<ControlWidget>());
      expect(d.control('on')!.defaultValue, 'true');
      expect(d.sources, {'sales'});
      expect(d.rows(LayoutClass.medium), d.rows(LayoutClass.wide), reason: 'medium is optional and falls back to wide');
    });

    test('a component from a newer schema is kept as unsupported', () {
      final d = nds.readDashboard(
        jsonEncode(
          document(
            widgets: [
              {'id': 'm', 'type': 'heatmap', 'cells': 4},
              {'id': 'n', 'type': 'text', 'markdown': 'still here'},
            ],
          ),
        ),
      );
      expect(d.widgets.first, isA<UnsupportedWidget>().having((w) => w.originalType, 'type', 'heatmap'));
      expect(d.widgets.last, isA<TextWidget>());
    });

    test('a newer schema version is refused as such', () => expect(() => nds.readDashboard(jsonEncode(document(nds: 3))), rejected('unsupported_version')));

    test('invalid documents are refused', () {
      expect(() => nds.readDashboard('not json'), rejected('parse'));
      expect(() => nds.readDashboard(jsonEncode({...document(), 'script': 'x'})), rejected('schema'));
      expect(
        () => nds.readDashboard(
          jsonEncode(
            document(
              widgets: [
                {'id': 'a', 'type': 'text', 'markdown': '<img src=x>'},
              ],
            ),
          ),
        ),
        rejected('semantic'),
      );
      expect(
        () => nds.readDashboard(
          jsonEncode(
            document(
              widgets: [
                {
                  'id': 'a',
                  'type': 'metric',
                  'data': 'missing',
                  'value': {'field': 'x'},
                },
              ],
            ),
          ),
        ),
        rejected('semantic'),
      );
      expect(() => nds.readDashboard(jsonEncode({...document(), 'description': 'x' * 70000})), rejected('limits'));
    });

    test('query results keep errors and truncation', () {
      final data = DashboardData.fromJson({
        'controls': {'region': null, 'period': '7d'},
        'data': {
          'a': {'error': 'unknown_source'},
          'b': {
            'rows': [
              {'n': 1},
            ],
            'truncated': true,
          },
        },
      }, DateTime.utc(2026));
      expect(data.controls, {'period': '7d'});
      expect(data.results['a']!.error, 'unknown_source');
      expect(data.results['b']!.truncated, isTrue);
    });
  });
}
