/// Validator for the restricted JSON Schema subset of protocol/contracts/v1. Mirrors
/// packages/protocol-ts/src/contracts/schema.ts; both must accept exactly the same documents.
library;

import 'dart:convert';

const supportedKeywords = {
  r'$id', r'$defs', r'$ref', 'oneOf', 'type', 'const', 'enum', 'minLength', 'maxLength', 'pattern', 'minimum', 'maximum',
  'items', 'minItems', 'maxItems', 'uniqueItems', 'properties', 'required', 'additionalProperties', 'propertyNames', 'maxProperties',
};

class SchemaError implements Exception {
  SchemaError(this.message);
  final String message;
  @override
  String toString() => 'SchemaError: $message';
}

typedef Schema = Map<String, dynamic>;
typedef SchemaRegistry = Map<String, Schema>;

void assertSupportedSchema(Object? schema) {
  if (schema is! Map<String, dynamic>) throw SchemaError('schema must be an object');
  for (final k in schema.keys) {
    if (!supportedKeywords.contains(k)) throw SchemaError('unsupported keyword $k');
  }
  for (final k in ['items', 'propertyNames', 'additionalProperties']) {
    if (schema[k] is Map) assertSupportedSchema(schema[k]);
  }
  for (final k in ['properties', r'$defs']) {
    final v = schema[k];
    if (v is Map) v.values.forEach(assertSupportedSchema);
  }
  final oneOf = schema['oneOf'];
  if (oneOf is List) oneOf.forEach(assertSupportedSchema);
}

bool _typeMatches(Object? type, Object? v) {
  switch (type) {
    case 'object':
      return v is Map;
    case 'array':
      return v is List;
    case 'string':
      return v is String;
    case 'boolean':
      return v is bool;
    case 'number':
      return v is num && v.isFinite;
    case 'integer':
      return v is num && v.isFinite && v.floorToDouble() == v;
    default:
      throw SchemaError('unsupported type $type');
  }
}

/// Returns the path of the first violation, or null when the value is valid.
String? schemaViolation(Object? value, Schema schema, [SchemaRegistry registry = const {}, Schema? rootSchema, String path = r'$']) {
  final root = rootSchema ?? schema;
  final ref = schema[r'$ref'];
  if (ref is String) {
    final local = ref.startsWith(r'#/$defs/');
    final target = local ? ((root[r'$defs'] as Map?)?[ref.substring(8)] as Schema?) : registry[ref];
    if (target == null) throw SchemaError('unknown ref $ref');
    return schemaViolation(value, target, registry, local ? root : target, path);
  }
  final oneOf = schema['oneOf'];
  if (oneOf is List) {
    final ok = oneOf.where((s) => schemaViolation(value, s as Schema, registry, root, path) == null).length;
    if (ok != 1) return path;
  }
  if (schema.containsKey('type') && !_typeMatches(schema['type'], value)) return path;
  if (schema.containsKey('const') && value != schema['const']) return path;
  final options = schema['enum'];
  if (options is List && !options.contains(value)) return path;
  if (value is String) {
    final min = schema['minLength'] as int?;
    final max = schema['maxLength'] as int?;
    final pattern = schema['pattern'] as String?;
    if (min != null && value.length < min) return path;
    if (max != null && value.length > max) return path;
    if (pattern != null && !RegExp(pattern).hasMatch(value)) return path;
  }
  if (value is num) {
    final min = schema['minimum'] as num?;
    final max = schema['maximum'] as num?;
    if (min != null && value < min) return path;
    if (max != null && value > max) return path;
  }
  if (value is List) {
    final min = schema['minItems'] as int?;
    final max = schema['maxItems'] as int?;
    if (min != null && value.length < min) return path;
    if (max != null && value.length > max) return path;
    if (schema['uniqueItems'] == true && value.map(jsonEncode).toSet().length != value.length) return path;
    final items = schema['items'];
    if (items is Map<String, dynamic>) {
      for (var i = 0; i < value.length; i++) {
        final bad = schemaViolation(value[i], items, registry, root, '$path[$i]');
        if (bad != null) return bad;
      }
    }
  }
  if (value is Map<String, dynamic>) {
    final max = schema['maxProperties'] as int?;
    if (max != null && value.length > max) return path;
    for (final r in (schema['required'] as List?) ?? const []) {
      if (!value.containsKey(r)) return '$path.$r';
    }
    final props = (schema['properties'] as Map<String, dynamic>?) ?? const <String, dynamic>{};
    final names = schema['propertyNames'];
    final extra = schema['additionalProperties'];
    for (final k in value.keys) {
      if (names is Map<String, dynamic> && schemaViolation(k, names, registry, root, path) != null) return '$path.$k';
      final sub = props.containsKey(k) ? props[k] as Schema : (extra is Map<String, dynamic> ? extra : null);
      if (sub != null) {
        final bad = schemaViolation(value[k], sub, registry, root, '$path.$k');
        if (bad != null) return bad;
      } else if (extra == false) {
        return '$path.$k';
      }
    }
  }
  return null;
}
