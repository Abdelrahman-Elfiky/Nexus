// Data files an outside assistant (Claude) offers. The backend is a TEST DOUBLE; its real routes, fingerprint check, consent and persistence are
// exercised by the backend's source-proposals.test.mjs. Nothing here keeps a file: the app shows what the backend sends and sends back the person's answer.
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/app/app.dart';
import 'package:nexus_mobile/features/activity/domain/activity.dart';
import 'package:nexus_mobile/features/datasources/application/data_sources_controller.dart';
import 'package:nexus_mobile/features/datasources/domain/data_source.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

import 'data_sources_fakes.dart';
import 'support.dart';

final _sha = 'b' * 64;
const _id = 'sp_0123456789abcdef01234567';

Map<String, dynamic> _row({String id = _id, String status = 'pending', String? sha, Object? rows}) => {
  'id': id,
  'name': 'mailings',
  'status': status,
  'createdAt': '2026-12-25T10:00:00.000Z',
  'expiresAt': '2026-12-26T10:00:00.000Z',
  'sha256': sha ?? _sha,
  'rowCount': 2,
  'fields': [
    {'name': 'region', 'type': 'string'},
    {'name': 'units', 'type': 'integer'},
  ],
  'preview': ?rows,
};

class FakeFiles extends FakeSources implements DevSourceProposalBackend {
  final waiting = <Map<String, dynamic>>[_row()];
  final log = <String>[];
  Object? decisionFailure;
  String? approvedWith;

  @override
  Future<List<Map<String, dynamic>>> listSourceProposals(DevCredentials c) async {
    log.add('list');
    return [...waiting];
  }

  @override
  Future<Map<String, dynamic>> sourceProposal(DevCredentials c, String id) async {
    log.add('read:$id');
    return _row(
      id: id,
      rows: [
        {'region': 'North', 'units': 10},
        {'region': 'South', 'units': 4},
      ],
    );
  }

  @override
  Future<void> approveSourceProposal(DevCredentials c, String id, String sha256) async {
    log.add('approve:$id');
    if (decisionFailure != null) throw decisionFailure!;
    approvedWith = sha256;
    waiting.removeWhere((r) => r['id'] == id);
  }

  @override
  Future<void> rejectSourceProposal(DevCredentials c, String id) async {
    log.add('reject:$id');
    if (decisionFailure != null) throw decisionFailure!;
    waiting.removeWhere((r) => r['id'] == id);
  }
}

Future<(FakeFiles, DataSourcesController)> _make() async {
  final backend = FakeFiles();
  final controller = DataSourcesController(signedIn(), backend, FakePicker(), backend);
  await controller.loadWaiting();
  return (backend, controller);
}

Future<void> _pump(WidgetTester tester, DataSourcesController c) async {
  tester.view.physicalSize = const Size(390, 1800);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  addTearDown(() => tester.pumpWidget(const SizedBox.shrink()));
  await tester.pumpWidget(NexusApp(dashboards: demoRepository(), activity: DemoActivityRepository(), dataSources: c));
  await tester.pumpAndSettle();
}

void main() {
  test('only a well-formed, pending file is understood: a bad id, fingerprint or status is dropped, never guessed at', () {
    expect(SourceProposal.parse(_row()), isNotNull);
    expect(SourceProposal.parse(_row(id: '../etc')), isNull);
    expect(SourceProposal.parse(_row(id: 'p_0123456789abcdef01234567')), isNull, reason: 'a dashboard proposal id is not a file');
    expect(SourceProposal.parse(_row(sha: 'xyz')), isNull);
    expect(SourceProposal.parse(_row(status: 'approved')), isNull);
    expect(SourceProposal.parse('nope'), isNull);
  });

  test('the controller lists what waits, approves exactly the fingerprint it was shown, and reads the sources again afterwards', () async {
    final (b, c) = await _make();
    expect(c.waiting.map((x) => x.id), [_id]);
    final shown = await c.reviewFile(_id);
    expect(shown.preview.length, 2);
    expect(await c.approveFile(shown), isNull);
    expect(b.approvedWith, _sha);
    expect(c.waiting, isEmpty);
    expect(b.calls.contains('list'), isTrue, reason: 'the source list is read again after an approval');
  });

  test('a refused or unreachable decision says so and leaves the file waiting; nothing is sent while a decision is in flight', () async {
    final (b, c) = await _make();
    final shown = await c.reviewFile(_id);
    b.decisionFailure = const BackendFailure(FailureKind.unreachable, 'x');
    expect(await c.approveFile(shown), 'Cannot reach the backend. Nothing was changed.');
    expect(c.waiting.length, 1);
    b.decisionFailure = const BackendFailure(FailureKind.server, 'You already have a data source named "mailings".');
    expect(await c.approveFile(shown), contains('already have'));
    b.decisionFailure = null;
    expect(await c.rejectFile(shown), isNull);
    expect(c.waiting, isEmpty);
  });

  test('without a backend for files, or without a real sign-in, nothing is read or shown', () async {
    final noFiles = DataSourcesController(signedIn(), FakeSources(), FakePicker());
    await noFiles.loadWaiting();
    expect(noFiles.waiting, isEmpty);
    final paired = FakeFiles();
    final c = DataSourcesController(DevSessionController(NoBackend()), paired, FakePicker(), paired);
    await c.loadWaiting();
    expect(paired.log, isEmpty);
  });

  testWidgets('the card appears only while a file waits, opens the review, and Approve sends the fingerprint shown', (tester) async {
    final (b, c) = await _make();
    await _pump(tester, c);
    expect(find.byKey(const ValueKey('source-proposals-card')), findsOneWidget);
    expect(find.text('1 data file is waiting for your approval'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('source-proposals-card')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('source-proposal-$_id')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('review-name')), findsOneWidget);
    expect(find.text('mailings'), findsWidgets);
    expect(find.byKey(const Key('review-preview')), findsOneWidget);
    expect(find.text('North'), findsOneWidget);
    expect(find.textContaining('only you can approve it'), findsOneWidget);
    expect(find.byKey(const Key('source-approve')), findsOneWidget);
    expect(find.byKey(const Key('source-reject')), findsOneWidget);
    await tester.tap(find.byKey(const Key('source-approve')));
    await tester.pumpAndSettle();
    expect(b.approvedWith, _sha);
    expect(find.byKey(const ValueKey('source-proposals-card')), findsNothing, reason: 'nothing waits any more');
  });

  testWidgets('Reject discards it; a failed decision keeps the review open with the reason', (tester) async {
    final (b, c) = await _make();
    await _pump(tester, c);
    await tester.tap(find.byKey(const ValueKey('source-proposals-card')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('source-proposal-$_id')));
    await tester.pumpAndSettle();
    b.decisionFailure = const BackendFailure(FailureKind.server, 'This file expired. Ask for it again.');
    await tester.tap(find.byKey(const Key('source-reject')));
    await tester.pumpAndSettle();
    expect(find.text('This file expired. Ask for it again.'), findsOneWidget);
    expect(find.byKey(const Key('source-reject')), findsOneWidget, reason: 'still on the review');
    b.decisionFailure = null;
    await tester.tap(find.byKey(const Key('source-reject')));
    await tester.pumpAndSettle();
    expect(b.log.where((l) => l.startsWith('reject')).length, 2);
    expect(c.waiting, isEmpty);
  });
}
