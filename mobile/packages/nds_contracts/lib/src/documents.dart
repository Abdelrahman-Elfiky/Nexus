/// Parse, limit, schema and cross-reference checks. Mirrors contracts/documents.ts.
library;

import 'dart:convert';

import 'schema.dart';

enum DocumentKind { dashboard, workspace, command, hub, query, tool, method }

const maxDocumentBytes = 64 * 1024;
const maxDocumentDepth = 12;

const _schemaIds = {
  DocumentKind.dashboard: 'nexus:dashboard-2',
  DocumentKind.workspace: 'nexus:workspace-1',
  DocumentKind.command: 'nexus:command-1',
  DocumentKind.hub: 'nexus:hub-enrolment-1',
  DocumentKind.query: 'nexus:query-1',
};

/// Outcome: [reason] is null when valid, else parse, limits, schema or semantic.
class ValidationResult {
  ValidationResult.ok(this.value)
      : reason = null,
        path = r'$';
  ValidationResult.reject(this.reason, [this.path = r'$']) : value = null;
  final String? reason;
  final String path;
  final Map<String, dynamic>? value;
  bool get ok => reason == null;
}

class Contracts {
  Contracts(this.schemas, this.catalogue, [this.tools = const {}]);
  final SchemaRegistry schemas;

  /// Parsed app-methods.json.
  final Map<String, dynamic> catalogue;

  /// Parsed mcp-tools.json.
  final Map<String, dynamic> tools;
}

bool _tooDeep(Object? value) {
  final stack = <(Object?, int)>[(value, 1)];
  while (stack.isNotEmpty) {
    final (v, d) = stack.removeLast();
    final Iterable<Object?> children;
    if (v is Map) {
      children = v.values;
    } else if (v is List) {
      children = v;
    } else {
      continue;
    }
    if (d > maxDocumentDepth) return true;
    for (final c in children) {
      stack.add((c, d + 1));
    }
  }
  return false;
}

void _placeholders(Map<String, dynamic> doc, Schema schema) {
  final variants = (((schema['properties'] as Map)['widgets'] as Map)['items'] as Map)['oneOf'] as List;
  final known = variants.map((v) => (((v as Map)['properties'] as Map)['type'] as Map)['const']).toSet();
  final widgets = doc['widgets'];
  if (widgets is! List) return;
  doc['widgets'] = widgets.map((w) {
    if (w is Map && w['type'] is String && !known.contains(w['type'])) {
      return <String, dynamic>{'id': w['id'], 'type': 'text', 'markdown': 'Unsupported component'};
    }
    return w;
  }).toList();
}

Schema? _inputSchema(Object? list, String? name, String key) =>
    (list as List?)?.cast<Map<String, dynamic>>().where((e) => e['name'] == name).firstOrNull?[key] as Schema?;

ValidationResult validateDocument(DocumentKind kind, String text, Contracts contracts, {bool render = false, String? name}) {
  if (utf8.encode(text).length > maxDocumentBytes) return ValidationResult.reject('limits');
  Object? value;
  try {
    value = jsonDecode(text);
  } on FormatException {
    return ValidationResult.reject('parse');
  }
  if (_tooDeep(value)) return ValidationResult.reject('limits');
  final schema = switch (kind) {
    DocumentKind.tool => _inputSchema(contracts.tools['tools'], name, 'inputSchema'),
    DocumentKind.method => _inputSchema(contracts.catalogue['methods'], name, 'params'),
    _ => contracts.schemas[_schemaIds[kind]],
  };
  if (schema == null) return ValidationResult.reject('semantic', r'$.name');
  if (kind == DocumentKind.dashboard && render && value is Map<String, dynamic>) _placeholders(value, schema);
  final bad = schemaViolation(value, schema, contracts.schemas);
  if (bad != null) return ValidationResult.reject('schema', bad);
  final doc = value! as Map<String, dynamic>;
  final path = _semantic(kind, doc, contracts, name);
  return path == null ? ValidationResult.ok(doc) : ValidationResult.reject('semantic', path);
}

String? _semantic(DocumentKind kind, Map<String, dynamic> doc, Contracts contracts, String? name) {
  switch (kind) {
    case DocumentKind.dashboard:
      return _dashboard(doc);
    case DocumentKind.workspace:
      return _workspace(doc);
    case DocumentKind.command:
      return _command(doc, contracts.catalogue);
    case DocumentKind.query:
      return _query(doc);
    case DocumentKind.hub:
      return null;
    case DocumentKind.tool:
    case DocumentKind.method:
      final of = RegExp(r'^(dashboard|workspace)[._](create|update)$').firstMatch(name ?? '')?.group(1);
      if (of != null) {
        final definition = doc['definition'] as Map<String, dynamic>;
        return of == 'dashboard' ? _dashboard(definition) : _workspace(definition);
      }
      if (kind == DocumentKind.tool && name == 'data_query') return _query(doc['query'] as Map<String, dynamic>);
      return null;
  }
}

String? _query(Map<String, dynamic> q) => _dashboard({
      'data': <String, dynamic>{'q': q},
      'controls': <dynamic>[],
      'widgets': <dynamic>[],
      'layout': <String, dynamic>{},
    })?.replaceFirst(r'$.data.q', r'$.query');

bool _duplicates(Iterable<Object?> ids) => ids.toSet().length != ids.length;
List<Map<String, dynamic>> _objects(Object? v) => ((v as List?) ?? const []).cast<Map<String, dynamic>>();
List<String> _strings(Object? v) => ((v as List?) ?? const []).cast<String>();

/// Restricted Markdown: no raw HTML, no images, links only to https.
bool unsafeMarkdown(String md) {
  if (RegExp(r'<[A-Za-z!/?]').hasMatch(md) || md.contains('![')) return true;
  if (RegExp(r'\]\s*\(\s*(?!https://)').hasMatch(md)) return true;
  if (md.contains(']:')) return true;
  return RegExp(r'[\u0000-\u0008\u000b-\u001f\u007f]').hasMatch(md);
}

String? _dashboard(Map<String, dynamic> doc) {
  final data = (doc['data'] as Map<String, dynamic>).cast<String, Map<String, dynamic>>();
  final controls = _objects(doc['controls']);
  final widgets = _objects(doc['widgets']);
  if (_duplicates(controls.map((c) => c['id']))) return r'$.controls';
  if (_duplicates(widgets.map((w) => w['id']))) return r'$.widgets';
  final controlType = {for (final c in controls) c['id'] as String: c['type'] as String};
  final outputs = <String, Set<String>>{};
  bool isChoice(Object? id) => controlType[id] == 'select' || controlType[id] == 'toggle';

  for (final MapEntry(key: name, value: d) in data.entries) {
    final p = '\$.data.$name';
    final select = _strings(d['select']).toSet();
    final groupBy = _strings(d['groupBy']);
    final aggregates = _objects(d['aggregates']);
    final filters = _objects(d['filter']);
    final read = [...groupBy, ...filters.map((x) => x['field'] as String), ...aggregates.map((x) => x['field'] as String)];
    if (read.any((f) => !select.contains(f))) return p;
    final range = d['range'] as Map<String, dynamic>?;
    if (range != null) {
      if (!select.contains(range['field'])) return '$p.range';
      if (range.containsKey('preset') == range.containsKey('control')) return '$p.range';
      if (range.containsKey('control') && controlType[range['control']] != 'dateRange') return '$p.range';
    }
    for (final f in filters) {
      if (f.containsKey('value') == f.containsKey('control')) return '$p.filter';
      if (f.containsKey('control') && !isChoice(f['control'])) return '$p.filter';
      if (f.containsKey('value') && (f['value'] is List) != (f['op'] == 'in')) return '$p.filter';
    }
    final grouped = groupBy.isNotEmpty || aggregates.isNotEmpty;
    final out = grouped ? [...groupBy, ...aggregates.map((x) => x['as'] as String)] : select.toList();
    if (_duplicates(out)) return p;
    outputs[name] = out.toSet();
    for (final s in _objects(d['sort'])) {
      if (!out.contains(s['field'])) return '$p.sort';
    }
    final refresh = d['refresh'] as Map<String, dynamic>?;
    if (refresh != null && (refresh['mode'] == 'interval') != refresh.containsKey('seconds')) return '$p.refresh';
  }

  for (final w in widgets) {
    final p = '\$.widgets.${w['id']}';
    if (w.containsKey('data')) {
      final out = outputs[w['data']];
      if (out == null) return p;
      final used = <Object?>[
        w['x'], w['primary'], w['secondary'], w['time'], w['label'], w['message'], w['severity'], w['field'],
        (w['value'] as Map?)?['field'], ..._strings(w['y']), ..._strings(w['columns']),
      ];
      if (used.any((f) => f != null && !out.contains(f))) return p;
    }
    if (w['type'] == 'text' && unsafeMarkdown(w['markdown'] as String)) return p;
    if (w['type'] == 'filter' && !isChoice(w['control'])) return p;
    if (w['type'] == 'dateRange' && controlType[w['control']] != 'dateRange') return p;
    final onSelect = w['onSelect'] as Map<String, dynamic>?;
    if (onSelect != null && !controlType.containsKey(onSelect['setControl'])) return p;
  }

  final ids = widgets.map((w) => w['id'] as String).toList()..sort();
  for (final MapEntry(key: cls, value: rows) in (doc['layout'] as Map<String, dynamic>).entries) {
    final placed = (rows as List).expand((r) => (r as List).cast<String>()).toList()..sort();
    if (placed.length != ids.length) return '\$.layout.$cls';
    for (var i = 0; i < ids.length; i++) {
      if (placed[i] != ids[i]) return '\$.layout.$cls';
    }
  }
  return null;
}

String? _workspace(Map<String, dynamic> doc) {
  final panels = _objects(doc['panels']);
  if (_duplicates(panels.map((p) => p['panelId']))) return r'$.panels';
  for (final (cls, columns) in [('wide', 12), ('medium', 8)]) {
    final boxes = [
      for (final p in panels)
        if ((p['grid'] as Map)[cls] case final Map<String, dynamic> b) (x: b['x'] as num, y: b['y'] as num, w: b['w'] as num, h: b['h'] as num),
    ];
    for (var i = 0; i < boxes.length; i++) {
      final a = boxes[i];
      if (a.x + a.w > columns) return '\$.panels.$cls';
      for (final b in boxes.skip(i + 1)) {
        if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) return '\$.panels.$cls';
      }
    }
  }
  return null;
}

String? _command(Map<String, dynamic> doc, Map<String, dynamic> catalogue) {
  final method = (catalogue['methods'] as List).cast<Map<String, dynamic>>().where((m) => m['name'] == doc['m']).firstOrNull;
  if (method == null) return r'$.m';
  final life = (doc['exp'] as num) - (doc['iat'] as num);
  final limit = (catalogue['ttlSeconds'] as Map)[method['class']] as num;
  return life <= 0 || life > limit ? r'$.exp' : null;
}
