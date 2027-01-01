// Milestone R1: the pending-approval screens. The backend is a TEST DOUBLE; the real routes, hash check and persistence are exercised by the
// backend's proposals.test.mjs, by proposals_live_test.dart against the isolated dev server, and on the phone. Nothing in lib/ holds a proposal.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/app/app.dart';
import 'package:nexus_mobile/core/load_state.dart';
import 'package:nexus_mobile/features/activity/domain/activity.dart';
import 'package:nexus_mobile/features/dashboards/data/backend_dashboard_repository.dart';
import 'package:nexus_mobile/features/dashboards/data/demo_dashboard_repository.dart' show snapshotKey;
import 'package:nexus_mobile/features/dashboards/data/switching_dashboard_repository.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_chat_controller.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_proposals.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';
import 'package:nexus_mobile/features/proposals/application/proposal_controller.dart';
import 'package:nexus_mobile/features/proposals/domain/proposal.dart';

import 'backend_dashboards_test.dart' show FakeDashboards;
import 'devchat_test.dart' show FakeChat;
import 'devmcp_test.dart' show FakeBackend;
import 'support.dart';

final _sha = 'a' * 64;

Map<String, dynamic> _row(String id, {String title = 'Proposed board', String status = 'pending', String? sha}) => {
  'id': id,
  'title': title,
  'status': status,
  'createdAt': DateTime.now().toUtc().toIso8601String(),
  'expiresAt': DateTime.now().add(const Duration(hours: 20)).toUtc().toIso8601String(),
  'sha256': sha ?? _sha,
  'widgets': 2,
};

class FakeProposals implements DevProposalBackend {
  FakeProposals() {
    final j = jsonDecode(File('assets/demo/demo-sales.json').readAsStringSync()) as Map<String, dynamic>;
    definition = Map<String, dynamic>.from(j['definition'] as Map)..['id'] = 'd_proposal';
    snapshots = j['snapshots'] as Map<String, dynamic>;
  }
  late Map<String, dynamic> definition;
  late Map<String, dynamic> snapshots;
  final rows = <Map<String, dynamic>>[_row('p_aaaaaaaaaaaaaaaaaaaaaaaa')];
  String? problem;

  /// A bundle: the data files that travel with the proposal (as the backend sends them for review).
  List<Map<String, dynamic>>? files;
  final calls = <String>[];
  BackendFailure? failure, decisionFailure;
  String? approvedWith;

  Future<T> _run<T>(String call, T Function() body) async {
    calls.add(call);
    if (failure != null) throw failure!;
    return body();
  }

  @override
  Future<List<Map<String, dynamic>>> listProposals(DevCredentials c) => _run(
    'list',
    () => [
      for (final r in rows) {...Map<String, dynamic>.from(r), if (files != null) 'files': files!.length},
    ],
  );

  @override
  Future<Map<String, dynamic>> proposal(DevCredentials c, String id) => _run(
    'read:$id',
    () => {
      ...rows.firstWhere((r) => r['id'] == id),
      'definition': definition,
      if (problem != null) 'problem': {'path': 'data.daily', 'message': problem},
      if (files != null) 'files': files,
    },
  );

  @override
  Future<Map<String, dynamic>> proposalData(DevCredentials c, String id, Map<String, String> controls) => _run('data:$id', () {
    final dash = reader().readDashboard(jsonEncode(definition));
    return Map<String, dynamic>.from(snapshots[snapshotKey(dash.controls, controls)] as Map);
  });

  @override
  Future<String> approveProposal(DevCredentials c, String id, String sha256) => _run('approve:$id', () {
    if (decisionFailure != null) throw decisionFailure!;
    approvedWith = sha256;
    rows.removeWhere((r) => r['id'] == id);
    return 'd_new';
  });

  @override
  Future<void> rejectProposal(DevCredentials c, String id) => _run('reject:$id', () {
    if (decisionFailure != null) throw decisionFailure!;
    rows.removeWhere((r) => r['id'] == id);
  });
}

Future<({DevSessionController session, FakeProposals backend, ProposalController proposals, FakeDashboards dashboards})> _make() async {
  final session = DevSessionController(FakeBackend());
  await session.pair('ABCD2345');
  final backend = FakeProposals();
  return (session: session, backend: backend, proposals: ProposalController(session, backend), dashboards: FakeDashboards());
}

Future<void> _pumpApp(WidgetTester tester, ({DevSessionController session, FakeProposals backend, ProposalController proposals, FakeDashboards dashboards}) x) async {
  tester.view.physicalSize = const Size(390, 1800);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  addTearDown(() => tester.pumpWidget(const SizedBox.shrink()));
  final repo = SwitchingDashboardRepository(session: x.session, backend: BackendDashboardRepository(x.session, x.dashboards, FileBundle()), demo: demoRepository());
  await tester.pumpWidget(
    DefaultAssetBundle(
      bundle: FileBundle(),
      child: NexusApp(dashboards: repo, activity: DemoActivityRepository(), devSession: x.session, devChat: DevChatController(x.session, FakeChat()), proposals: x.proposals),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  bundleTests();
  test('only well-formed proposals are understood: a bad id, fingerprint or status field is dropped, never guessed at', () {
    expect(ProposalSummary.parse(_row('p_aaaaaaaaaaaaaaaaaaaaaaaa')), isNotNull);
    expect(ProposalSummary.parse(_row('../etc')), isNull);
    expect(ProposalSummary.parse(_row('p_aaaaaaaaaaaaaaaaaaaaaaaa', sha: 'xyz')), isNull);
    expect(ProposalSummary.parse({..._row('p_aaaaaaaaaaaaaaaaaaaaaaaa'), 'widgets': 'many'}), isNull);
    expect(ProposalSummary.parse('nope'), isNull);
    expect(isProposalId('p_abc'), isFalse);
  });

  test('the list holds only what is still waiting, newest first, and nothing is read while not paired', () async {
    final x = await _make();
    x.backend.rows
      ..add(_row('p_bbbbbbbbbbbbbbbbbbbbbbbb', status: 'approved'))
      ..add(_row('p_cccccccccccccccccccccccc', status: 'expired'));
    await x.proposals.load();
    expect(x.proposals.pending.map((p) => p.id), ['p_aaaaaaaaaaaaaaaaaaaaaaaa']);
    expect(x.proposals.status, LoadStatus.ready);
    x.session.sessionRejected();
    x.backend.calls.clear();
    await x.proposals.load();
    expect(x.backend.calls, isEmpty, reason: 'unpaired: no request is made');
    expect(x.proposals.count, 0);
  });

  test('offline and an expired session are reported without losing safety', () async {
    final x = await _make();
    x.backend.failure = const BackendFailure(FailureKind.unreachable, 'x');
    await x.proposals.load();
    expect(x.proposals.status, LoadStatus.offline);
    x.backend.failure = const BackendFailure(FailureKind.unauthorized, 'x');
    await x.proposals.load();
    expect(x.proposals.status, LoadStatus.error, reason: 'the session was dropped');
    expect(x.proposals.count, 0);
    expect(x.session.connected, isFalse);
  });

  test('approving sends exactly the fingerprint that was shown, then the library is read again', () async {
    final x = await _make();
    await x.proposals.load();
    var reloaded = 0;
    x.proposals.onApproved = () => reloaded++;
    final d = await x.proposals.detail('p_aaaaaaaaaaaaaaaaaaaaaaaa');
    expect(await x.proposals.approve(d), isNull);
    expect(x.backend.approvedWith, _sha);
    expect(reloaded, 1);
    expect(x.proposals.count, 0);
  });

  test('a proposal with a problem cannot be approved at all, and the backend is not even asked', () async {
    final x = await _make();
    x.backend.problem = 'Unknown source';
    final d = await x.proposals.detail('p_aaaaaaaaaaaaaaaaaaaaaaaa');
    expect(d.problem, 'Unknown source');
    expect(await x.proposals.approve(d), isNotNull);
    expect(x.backend.calls.where((c) => c.startsWith('approve')), isEmpty);
  });

  test('a refused decision shows a safe message and changes nothing locally; the id is validated before any request', () async {
    final x = await _make();
    await x.proposals.load();
    final d = await x.proposals.detail('p_aaaaaaaaaaaaaaaaaaaaaaaa');
    x.backend.decisionFailure = const BackendFailure(FailureKind.server, 'This proposal expired. Ask for it again.');
    expect(await x.proposals.approve(d), 'This proposal expired. Ask for it again.');
    x.backend.decisionFailure = const BackendFailure(FailureKind.unreachable, 'x');
    expect(await x.proposals.reject(d.summary), contains('Nothing was changed'));
    await expectLater(x.proposals.detail('../../etc'), throwsA(isA<RepositoryException>()));
  });

  testWidgets('Home shows a waiting card only while something waits; it opens the list and the review screen with an Approve and a Reject', (tester) async {
    final x = await _make();
    await _pumpApp(tester, x);
    await x.proposals.load();
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('proposals-card')), findsOneWidget);
    expect(find.text('1 dashboard is waiting for your approval'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('proposals-card')));
    await tester.pumpAndSettle();
    expect(find.text('Waiting for approval'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('proposal-p_aaaaaaaaaaaaaaaaaaaaaaaa')));
    await tester.pumpAndSettle();
    expect(find.text('PROPOSAL · NOT SAVED'), findsOneWidget);
    expect(find.byKey(const ValueKey('proposal-approve')), findsOneWidget);
    expect(find.byKey(const ValueKey('proposal-reject')), findsOneWidget);
    expect(find.byTooltip('Favorite'), findsNothing, reason: 'a proposal is not a library item');
    expect(find.textContaining('Nothing is saved until you approve'), findsOneWidget);
  });

  testWidgets('approving saves, tells the person, returns to the list, and the library is read from the backend again', (tester) async {
    final x = await _make();
    await _pumpApp(tester, x);
    await x.proposals.load();
    await tester.pumpAndSettle();
    final before = x.dashboards.calls.where((c) => c == 'list').length;
    await tester.tap(find.byKey(const ValueKey('proposals-card')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposal-p_aaaaaaaaaaaaaaaaaaaaaaaa')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposal-approve')));
    await tester.pumpAndSettle();
    expect(x.backend.approvedWith, _sha);
    expect(find.textContaining('Saved to your library'), findsOneWidget);
    expect(x.dashboards.calls.where((c) => c == 'list').length, greaterThan(before));
    expect(find.text('Nothing is waiting'), findsOneWidget);
  });

  testWidgets('rejecting says nothing was saved and never calls approve', (tester) async {
    final x = await _make();
    await _pumpApp(tester, x);
    await x.proposals.load();
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposals-card')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposal-p_aaaaaaaaaaaaaaaaaaaaaaaa')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposal-reject')));
    await tester.pumpAndSettle();
    expect(find.textContaining('Nothing was saved'), findsOneWidget);
    expect(x.backend.calls.any((c) => c.startsWith('approve')), isFalse);
    expect(x.backend.calls.any((c) => c.startsWith('reject')), isTrue);
  });

  testWidgets('a proposal with a problem shows it and the Approve button is disabled', (tester) async {
    final x = await _make();
    x.backend.problem = 'Unknown source';
    await _pumpApp(tester, x);
    await x.proposals.load();
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposals-card')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposal-p_aaaaaaaaaaaaaaaaaaaaaaaa')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('proposal-problem')), findsOneWidget);
    expect(tester.widget<FilledButton>(find.byKey(const ValueKey('proposal-approve'))).onPressed, isNull);
    expect(tester.widget<OutlinedButton>(find.byKey(const ValueKey('proposal-reject'))).onPressed, isNotNull);
  });

  testWidgets('a proposal that expired or changed while it was open is refused with a clear message and stays on screen', (tester) async {
    final x = await _make();
    await _pumpApp(tester, x);
    await x.proposals.load();
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposals-card')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposal-p_aaaaaaaaaaaaaaaaaaaaaaaa')));
    await tester.pumpAndSettle();
    x.backend.decisionFailure = const BackendFailure(FailureKind.server, 'This proposal changed since you opened it. Open it again and review it.');
    await tester.tap(find.byKey(const ValueKey('proposal-approve')));
    await tester.pumpAndSettle();
    expect(find.textContaining('changed since you opened it'), findsOneWidget);
    expect(find.byKey(const ValueKey('proposal-approve')), findsOneWidget, reason: 'still on the review screen');
  });

  testWidgets('cold start with a sign-in already restored reads the waiting proposals once, with no resume and no manual load', (tester) async {
    final x = await _make();
    expect(x.session.connected, isTrue, reason: 'the session was restored before the app was built, as main() does');
    await _pumpApp(tester, x);
    expect(x.backend.calls.where((c) => c == 'list').length, 1, reason: 'one read at start-up: not zero, and not repeated by the session listener');
    expect(find.byKey(const ValueKey('proposals-card')), findsOneWidget);
    expect(find.text('1 dashboard is waiting for your approval'), findsOneWidget);
    // Neither a session notification that changes nothing nor a rebuild asks again.
    x.session.notifyListeners();
    await tester.pumpAndSettle();
    expect(x.backend.calls.where((c) => c == 'list').length, 1);
  });

  testWidgets('with no backend session there is no card and nothing is asked', (tester) async {
    final session = DevSessionController(FakeBackend());
    final backend = FakeProposals();
    final proposals = ProposalController(session, backend);
    tester.view.physicalSize = const Size(390, 1800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(NexusApp(dashboards: demoRepository(), activity: DemoActivityRepository(), devSession: session, proposals: proposals));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('proposals-card')), findsNothing);
    expect(backend.calls, isEmpty);
  });
}

Map<String, dynamic> _file(String ref, String name, int rows, List<String> cols) => {
  'ref': ref,
  'name': name,
  'sha256': 'b' * 64,
  'rowCount': rows,
  'columnCount': cols.length,
  'bytes': 100,
  'fields': [
    for (final c in cols) {'name': c, 'type': 'string'},
  ],
  'preview': [
    {for (final c in cols) c: 'v_$c'},
  ],
};

void bundleTests() {
  test('a bundle is understood completely or not at all: files with a missing count are never approved blind', () {
    final ok = ProposalDetail.parse({
      ..._row('p_aaaaaaaaaaaaaaaaaaaaaaaa'),
      'definition': <String, dynamic>{},
      'files': [
        _file('file-a', 'Mailings', 594, ['date', 'brand']),
      ],
    });
    expect(ok, isNotNull);
    expect(ok!.files.single.rowCount, 594);
    expect(ok.files.single.columnCount, 2);
    expect(
      ProposalDetail.parse({
        ..._row('p_aaaaaaaaaaaaaaaaaaaaaaaa'),
        'definition': <String, dynamic>{},
        'files': [
          <String, dynamic>{'name': 'x'},
        ],
      }),
      isNull,
    );
    expect(ProposalSummary.parse({..._row('p_aaaaaaaaaaaaaaaaaaaaaaaa'), 'files': 3})!.fileCount, 3);
    expect(ProposalSummary.parse(_row('p_aaaaaaaaaaaaaaaaaaaaaaaa'))!.fileCount, 0, reason: 'an ordinary proposal has no files');
  });

  testWidgets('a bundle whose files already exist unchanged says so: they are used as they are, not added again', (tester) async {
    final x = await _make();
    x.backend.files = [
      {
        ..._file('file-m', 'mailings', 594, ['date', 'brand']),
        'existing': true,
      },
      _file('file-w', 'Weekly new', 20, ['week_start']),
    ];
    await _pumpApp(tester, x);
    await x.proposals.load();
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposals-card')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposal-p_aaaaaaaaaaaaaaaaaaaaaaaa')));
    await tester.pumpAndSettle();
    expect(find.textContaining('adds 1 data file to your data sources: Weekly new'), findsOneWidget);
    expect(find.textContaining('Already in your data sources with identical data, used as they are: mailings'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('proposal-files')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('file-existing-file-m')), findsOneWidget);
    expect(find.byKey(const ValueKey('file-existing-file-w')), findsNothing);
  });

  testWidgets('a bundle review shows the dashboard and every file (name, rows, columns, preview) with ONE approval', (tester) async {
    final x = await _make();
    x.backend.files = [
      _file('file-m', 'Mailings', 594, ['date', 'brand', 'recipients']),
      _file('file-w', 'Weekly totals', 20, ['week_start', 'subscribed']),
    ];
    await _pumpApp(tester, x);
    await x.proposals.load();
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposals-card')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposal-p_aaaaaaaaaaaaaaaaaaaaaaaa')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('proposal-bundle')), findsOneWidget);
    expect(find.textContaining('adds 2 data files to your data sources'), findsOneWidget);
    expect(find.text('Approve dashboard and 2 files'), findsOneWidget);
    expect(find.byKey(const ValueKey('proposal-approve')), findsOneWidget, reason: 'one approval, not one per file');
    await tester.tap(find.byKey(const ValueKey('proposal-files')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('proposal-files-sheet')), findsOneWidget);
    expect(find.byKey(const ValueKey('file-name-file-m')), findsOneWidget);
    expect(find.text('594 rows · 3 columns'), findsOneWidget);
    expect(find.text('20 rows · 2 columns'), findsOneWidget);
    expect(find.byKey(const ValueKey('file-preview-file-m')), findsOneWidget);
    expect(find.text('v_brand'), findsOneWidget);
    expect(
      find.descendant(of: find.byKey(const ValueKey('proposal-files-sheet')), matching: find.byType(FilledButton)),
      findsNothing,
      reason: 'the sheet only shows; the decision stays on the review screen',
    );
  });

  testWidgets('approving a bundle makes ONE approve call with the fingerprint and says the files were saved too', (tester) async {
    final x = await _make();
    x.backend.files = [
      _file('file-m', 'Mailings', 594, ['date']),
      _file('file-w', 'Weekly totals', 20, ['week_start']),
    ];
    await _pumpApp(tester, x);
    await x.proposals.load();
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposals-card')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposal-p_aaaaaaaaaaaaaaaaaaaaaaaa')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposal-approve')));
    await tester.pumpAndSettle();
    expect(x.backend.calls.where((c) => c.startsWith('approve')).length, 1);
    expect(x.backend.approvedWith, _sha);
    expect(find.textContaining('and 2 data files'), findsOneWidget);
  });

  testWidgets('an ordinary proposal shows no file section and keeps its original wording', (tester) async {
    final x = await _make();
    await _pumpApp(tester, x);
    await x.proposals.load();
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposals-card')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('proposal-p_aaaaaaaaaaaaaaaaaaaaaaaa')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('proposal-bundle')), findsNothing);
    expect(find.byKey(const ValueKey('proposal-files')), findsNothing);
    expect(find.text('Approve and save'), findsOneWidget);
  });
}
