// Consent wording and singular/plural grammar. The consent text must describe every tool the backend offers, and must not call the set read-only.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/core/plural.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

void main() {
  test('counts are singular for one and plural otherwise', () {
    expect(count(1, 'component'), '1 component');
    expect(count(0, 'component'), '0 components');
    expect(count(2, 'component'), '2 components');
    expect(count(1, 'dashboard'), '1 dashboard');
    expect(count(3, 'point'), '3 points');
    expect(count(2, 'query', 'queries'), '2 queries');
  });

  test('every consent text names all four tools and says a proposal cannot approve or save itself', () {
    for (final text in [consentSummaryGranted, consentSummaryNeeded, consentConfirmText]) {
      for (final tool in ['destination_list', 'nexus_status', 'schema_get', 'propose_dashboard']) {
        expect(text, contains(tool), reason: text);
      }
      expect(text, contains('cannot approve or save'));
      expect(text, contains('approve it in Nexus'));
      expect(text.toLowerCase(), isNot(contains('read-only')));
      expect(text.toLowerCase(), isNot(contains('two')));
    }
    expect(consentGrantedMessage, contains('4 tools'));
    expect(consentGrantedMessage, contains('approval in Nexus'));
  });

  test('the consent tool list is exactly the four tools, and the wording is described once in lib', () {
    expect(consentTools.map((t) => t.$1), ['destination_list', 'nexus_status', 'schema_get', 'propose_dashboard']);
    final offenders = <String>[];
    for (final f in Directory('lib').listSync(recursive: true).whereType<File>().where((f) => f.path.endsWith('.dart'))) {
      final text = f.readAsStringSync();
      for (final old in ['two read-only', 'exactly two', 'only the two approved', 'nexus_status and destination_list on the development backend']) {
        if (text.contains(old)) offenders.add('${f.path}: $old');
      }
    }
    expect(offenders, isEmpty, reason: 'outdated consent wording');
  });
}
