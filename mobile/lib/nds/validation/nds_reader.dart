/// Turns untrusted JSON into typed models: version check, then the original NDS validator, then parsing.
library;

import 'dart:convert';

import 'package:nds_contracts/nds_contracts.dart';

import '../model/dashboard.dart';

class NdsException implements Exception {
  const NdsException(this.reason, [this.path = r'$']);

  /// parse, limits, schema, semantic or unsupported_version.
  final String reason;
  final String path;
  @override
  String toString() => 'NdsException($reason at $path)';
}

/// Schema versions this app can read. A future NDS 3 reader is added here without touching NDS 2.
const supportedNdsVersions = {2};

const _knownTypes = {'metric', 'chart', 'table', 'list', 'status', 'progress', 'timeline', 'eventFeed', 'text', 'filter', 'dateRange', 'action'};

class NdsReader {
  NdsReader(Iterable<Map<String, dynamic>> schemas) : _contracts = Contracts({for (final s in schemas) s[r'$id'] as String: s}, const {}) {
    for (final s in _contracts.schemas.values) {
      assertSupportedSchema(s);
    }
  }

  final Contracts _contracts;

  NdsDashboard readDashboard(String text) {
    Object? raw;
    try {
      raw = jsonDecode(text);
    } on FormatException {
      throw const NdsException('parse');
    }
    if (raw is Map && raw['nds'] is int && !supportedNdsVersions.contains(raw['nds'])) throw const NdsException('unsupported_version', r'$.nds');

    // The validator's render mode swaps unknown widgets for a placeholder; remember what they were.
    final unknown = <String, String>{};
    if (raw is Map && raw['widgets'] is List) {
      for (final w in raw['widgets'] as List) {
        if (w is Map && w['type'] is String && w['id'] is String && !_knownTypes.contains(w['type'])) unknown[w['id'] as String] = w['type'] as String;
      }
    }
    final result = validateDocument(DocumentKind.dashboard, text, _contracts, render: true);
    if (!result.ok) throw NdsException(result.reason!, result.path);
    return _parse(result.value!, unknown);
  }

  NdsDashboard _parse(Map<String, dynamic> d, Map<String, String> unknown) => NdsDashboard(
        id: d['id'] as String,
        revision: (d['revision'] as num).toInt(),
        title: d['title'] as String,
        description: d['description'] as String?,
        sources: {for (final b in (d['data'] as Map).values) (b as Map)['source'] as String},
        controls: [for (final c in (d['controls'] as List?) ?? const []) _control(c as Map<String, dynamic>)],
        widgets: [
          for (final w in (d['widgets'] as List).cast<Map<String, dynamic>>())
            unknown.containsKey(w['id']) ? UnsupportedWidget(id: w['id'] as String, originalType: unknown[w['id']]!) : _widget(w),
        ],
        layouts: {
          for (final size in LayoutClass.values)
            if ((d['layout'] as Map)[size.name] case final List rows) size: [for (final r in rows) (r as List).cast<String>()],
        },
      );

  NdsControl _control(Map<String, dynamic> c) => NdsControl(
        id: c['id'] as String,
        type: ControlType.values.byName(c['type'] as String),
        label: (c['label'] as String?) ?? c['id'] as String,
        options: [for (final o in (c['options'] as List?) ?? const []) '$o'],
        defaultValue: c['default'] == null ? null : '${c['default']}',
      );

  NdsWidget _widget(Map<String, dynamic> w) {
    final id = w['id'] as String, title = w['title'] as String?, about = w['description'] as String?;
    final data = w['data'] as String?;
    final setControl = (w['onSelect'] as Map?)?['setControl'] as String?;
    String text(String k) => w[k] as String;
    List<String> strings(String k) => (w[k] as List).map((v) => '$v').toList();
    String valueField() => (w['value'] as Map)['field'] as String;
    return switch (w['type'] as String) {
      'metric' => MetricWidget(id: id, title: title, description: about, data: data!, field: valueField(), format: _format(w['format'] as String?)),
      'chart' => ChartWidget(id: id, title: title, description: about, data: data!, setControl: setControl, kind: ChartKind.values.byName(text('chart')), x: text('x'), y: strings('y')),
      'table' => TableWidget(id: id, title: title, description: about, data: data!, setControl: setControl, columns: strings('columns')),
      'list' => ListDataWidget(id: id, title: title, description: about, data: data!, setControl: setControl, primary: text('primary'), secondary: w['secondary'] as String?),
      'status' => StatusWidget(id: id, title: title, description: about, data: data!, field: text('field'), okValues: strings('okValues')),
      'progress' => ProgressWidget(id: id, title: title, description: about, data: data!, field: valueField(), max: (w['max'] as num).toDouble()),
      'timeline' => TimelineWidget(id: id, title: title, description: about, data: data!, time: text('time'), label: text('label')),
      'eventFeed' => EventFeedWidget(id: id, title: title, description: about, data: data!, time: text('time'), message: text('message'), severity: w['severity'] as String?),
      'text' => TextWidget(id: id, title: title, description: about, markdown: text('markdown')),
      'filter' || 'dateRange' => ControlWidget(id: id, title: title, description: about, type: text('type'), control: text('control')),
      'action' => ActionWidget(id: id, title: title, description: about, label: text('label')),
      final other => UnsupportedWidget(id: id, originalType: other),
    };
  }

  ValueFormat _format(String? f) => switch (f) {
        null || 'number' => ValueFormat.number,
        'integer' => ValueFormat.integer,
        'percent' => ValueFormat.percent,
        _ => ValueFormat.other,
      };
}
