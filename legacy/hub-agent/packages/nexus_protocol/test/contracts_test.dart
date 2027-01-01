/// Phase P1: the same vectors as packages/protocol-ts/test/contracts.test.ts, plus fuzzing.
library;

import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:nexus_protocol/nexus_protocol.dart';
import 'package:test/test.dart';

Map<String, dynamic> load(String p) => jsonDecode(File('../../protocol/$p').readAsStringSync()) as Map<String, dynamic>;

void main() {
  final files = [for (final n in ['dashboard', 'workspace', 'command', 'hub-enrolment', 'query']) load('contracts/v1/$n.schema.json')];
  final contracts = Contracts({for (final s in files) s[r'$id'] as String: s}, load('contracts/v1/app-methods.json'), load('contracts/v1/mcp-tools.json'));
  final vectors = (load('test-vectors/contracts-v1.json')['vectors'] as List).cast<Map<String, dynamic>>();

  test('schemas use only supported keywords', () {
    for (final s in files) {
      assertSupportedSchema(s);
    }
  });

  group('shared contract vectors', () {
    for (final v in vectors) {
      test('${v['kind']}: ${v['name']} -> ${v['reason']}', () {
        final r = validateDocument(DocumentKind.values.byName(v['kind'] as String), v['json'] as String, contracts, render: v['mode'] == 'render', name: v['target'] as String?);
        expect(r.ok ? 'ok' : r.reason, v['reason'], reason: r.path);
      });
    }
  });

  test('10,000 mutated documents never throw', () {
    final rnd = Random(0x5eed);
    final junk = <Object?>[null, true, -1, 1.5, 1e308, '', 'x', '<script>', '__proto__', <dynamic>[], <String, dynamic>{}, ['a', 'a'], {'a': 1}];
    Object? mutate(Object? node) {
      if (rnd.nextInt(8) == 0) return junk[rnd.nextInt(junk.length)];
      if (node is List && node.isNotEmpty) {
        final c = List<dynamic>.of(node);
        final i = rnd.nextInt(c.length);
        c[i] = mutate(c[i]);
        return c;
      }
      if (node is Map<String, dynamic> && node.isNotEmpty) {
        final c = Map<String, dynamic>.of(node);
        final k = c.keys.elementAt(rnd.nextInt(c.length));
        if (rnd.nextInt(10) == 0) {
          c.remove(k);
        } else if (rnd.nextInt(10) == 0) {
          c['z${rnd.nextInt(9)}'] = c[k];
        } else {
          c[k] = mutate(c[k]);
        }
        return c;
      }
      return junk[rnd.nextInt(junk.length)];
    }

    final seeds = vectors.where((v) => v['reason'] == 'ok').toList();
    for (var i = 0; i < 10000; i++) {
      final v = seeds[i % seeds.length];
      var text = jsonEncode(mutate(mutate(jsonDecode(v['json'] as String))));
      if (i % 7 == 0) text = text.substring(0, rnd.nextInt(text.length + 1)) + ['', '{', ']', '\u0000', '"'][rnd.nextInt(5)];
      validateDocument(DocumentKind.values.byName(v['kind'] as String), text, contracts, render: i % 3 == 0, name: v['target'] as String?);
    }
  });
}
