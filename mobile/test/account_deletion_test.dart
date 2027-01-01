// Account deletion on the phone. The backend is a TEST DOUBLE; the real rules (own account only, two steps, tombstone, purge, Clerk boundary) are proved by the
// backend's account-deletion.test.mjs. Here: the explanation, the typed confirmation, local sign-in cleared at once, status honesty, cancellation, failures.
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/features/account/application/account_deletion_controller.dart';
import 'package:nexus_mobile/features/account/domain/account_deletion.dart';
import 'package:nexus_mobile/features/account/presentation/account_deletion_screen.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/data/http_dev_backend.dart' show HttpDevBackend;
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

import 'devmcp_test.dart' show FakeBackend;

class FakeDeletion implements AccountDeletionBackend {
  DeletionStatus state = DeletionStatus.none;
  BackendFailure? failure;
  final calls = <String>[];
  String? lastPhrase;
  @override
  Future<DeletionStatus> deletionStatus(DevCredentials c) async {
    calls.add('status');
    if (failure != null) throw failure!;
    return state;
  }

  @override
  Future<DeletionPreview> prepareDeletion(DevCredentials c) async {
    calls.add('prepare');
    if (failure != null) throw failure!;
    return const DeletionPreview(confirmationId: 'c1', dashboards: 3, sources: 2, rows: 40, pendingProposals: 1, conversations: 5, graceDays: 7);
  }

  @override
  Future<DeletionStatus> requestDeletion(DevCredentials c, {required String confirmationId, required String phrase}) async {
    calls.add('request');
    lastPhrase = phrase;
    if (failure != null) throw failure!;
    return state = DeletionStatus(phase: DeletionPhase.pending, purgeAfter: DateTime.utc(2027, 1, 5), canCancel: true);
  }

  @override
  Future<DeletionStatus> cancelDeletion(DevCredentials c) async {
    calls.add('cancel');
    if (failure != null) throw failure!;
    return state = DeletionStatus.none;
  }
}

Future<(DevSessionController, AccountDeletionController, FakeDeletion, List<String>)> _make() async {
  final session = DevSessionController(FakeBackend());
  await session.pair('ABCD2345');
  final b = FakeDeletion();
  final cleared = <String>[];
  final c = AccountDeletionController(session, b, clearLocalSignIn: () async => cleared.add('cleared'));
  return (session, c, b, cleared);
}

void main() {
  test('parsing the backend shapes: every state, and nothing unknown is guessed', () {
    expect(DeletionStatus.parse({'state': 'none'})!.phase, DeletionPhase.none);
    final p = DeletionStatus.parse({'state': 'pending', 'purgeAfter': 1798542673829, 'canCancel': true, 'dataRemoved': false, 'identityRemoved': false})!;
    expect(p.phase, DeletionPhase.pending);
    expect(p.canCancel, isTrue);
    expect(p.purgeAfter, isNotNull);
    expect(DeletionStatus.parse({'state': 'awaiting_identity', 'dataRemoved': true})!.dataRemoved, isTrue);
    expect(DeletionStatus.parse({'state': 'martian'}), isNull);
    expect(DeletionStatus.parse(null), isNull);
    expect(
      DeletionPreview.parse({
        'confirmationId': 'x',
        'summary': {'dashboards': 1},
      })!.graceDays,
      7,
    );
    expect(DeletionPreview.parse({'summary': {}}), isNull);
  });

  test('the real backend client turns every status into a safe state or a safe failure', () {
    expect(HttpDevBackend.parseDeletion(200, '{"state":"pending","canCancel":true}').phase, DeletionPhase.pending);
    expect(HttpDevBackend.parseDeletion(409, '{"error":"already_requested","state":"pending"}').phase, DeletionPhase.pending);
    expect(() => HttpDevBackend.parseDeletion(401, ''), throwsA(isA<BackendFailure>().having((f) => f.kind, 'kind', FailureKind.unauthorized)));
    expect(() => HttpDevBackend.parseDeletion(403, '{"error":"forbidden"}'), throwsA(isA<BackendFailure>().having((f) => f.message, 'message', contains('owner'))));
    expect(() => HttpDevBackend.parseDeletion(400, '{"error":"invalid"}'), throwsA(isA<BackendFailure>().having((f) => f.message, 'message', contains('expired'))));
    expect(() => HttpDevBackend.parseDeletion(200, 'not json'), throwsA(isA<BackendFailure>()));
  });

  test('the controller needs the exact phrase and a prepared confirmation; a wrong phrase sends nothing', () async {
    final (_, c, b, cleared) = await _make();
    expect(await c.confirm('DELETE'), isFalse, reason: 'nothing was prepared');
    expect(b.calls, isEmpty);
    expect(await c.prepare(), isTrue);
    expect(await c.confirm('delete'), isFalse);
    expect(c.message, contains('DELETE'));
    expect(b.calls, ['prepare']);
    expect(cleared, isEmpty);
    expect(await c.confirm('DELETE'), isTrue);
    expect(b.lastPhrase, 'DELETE');
    expect(cleared, ['cleared'], reason: 'the local sign-in ends as soon as the backend closed the account');
    expect(c.deletion.phase, DeletionPhase.pending);
    expect(c.requestedHere, isTrue);
  });

  test('a failed request keeps the person signed in and says nothing was deleted', () async {
    final (_, c, b, cleared) = await _make();
    await c.prepare();
    b.failure = const BackendFailure(FailureKind.unreachable, 'x');
    expect(await c.confirm('DELETE'), isFalse);
    expect(c.message, contains('Nothing was deleted'));
    expect(cleared, isEmpty);
    expect(c.requestedHere, isFalse);
  });

  test('cancelling returns to normal; a failed cancel says the deletion still stands', () async {
    final (_, c, b, _) = await _make();
    b.state = DeletionStatus(phase: DeletionPhase.pending, purgeAfter: DateTime.utc(2027, 1, 5), canCancel: true);
    await c.load();
    expect(c.deletion.phase, DeletionPhase.pending);
    b.failure = const BackendFailure(FailureKind.unreachable, 'x');
    expect(await c.cancel(), isFalse);
    expect(c.message, contains('still scheduled'));
    b.failure = null;
    expect(await c.cancel(), isTrue);
    expect(c.deletion.phase, DeletionPhase.none);
  });

  test('another account never inherits the state: reset forgets it, and a signed-out phone loads nothing', () async {
    final (session, c, b, _) = await _make();
    b.state = DeletionStatus(phase: DeletionPhase.pending, purgeAfter: DateTime.utc(2027, 1, 5), canCancel: true);
    await c.load();
    session.disconnect();
    b.calls.clear();
    await c.load();
    expect(c.deletion.phase, DeletionPhase.none);
    expect(b.calls, isEmpty);
  });

  testWidgets('the screen explains, needs the typed phrase, then shows the scheduled state with the date', (tester) async {
    final (_, c, b, cleared) = await _make();
    await tester.pumpWidget(MaterialApp(home: AccountDeletionScreen(controller: c)));
    await tester.pumpAndSettle();
    expect(find.textContaining('dashboards, data sources'), findsOneWidget);
    await tester.tap(find.byKey(const Key('delete-start')));
    await tester.pumpAndSettle();
    expect(find.textContaining('3 dashboards'), findsOneWidget);
    expect(find.textContaining('40 rows'), findsOneWidget);
    expect(tester.widget<FilledButton>(find.byKey(const Key('delete-confirm'))).onPressed, isNull, reason: 'disabled until the phrase is typed');
    await tester.enterText(find.byKey(const Key('delete-confirm-field')), 'DELET');
    await tester.pump();
    expect(tester.widget<FilledButton>(find.byKey(const Key('delete-confirm'))).onPressed, isNull);
    await tester.enterText(find.byKey(const Key('delete-confirm-field')), 'DELETE');
    await tester.pump();
    await tester.tap(find.byKey(const Key('delete-confirm')));
    await tester.pumpAndSettle();
    expect(b.calls, contains('request'));
    expect(cleared, ['cleared']);
    expect(find.byKey(const Key('deletion-pending')), findsOneWidget);
    expect(find.textContaining('2027-01-05'), findsOneWidget);
    expect(find.textContaining('Sign in again'), findsOneWidget);
  });

  testWidgets('declining the dialog deletes nothing', (tester) async {
    final (_, c, b, cleared) = await _make();
    await tester.pumpWidget(MaterialApp(home: AccountDeletionScreen(controller: c)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('delete-start')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('delete-cancel')));
    await tester.pumpAndSettle();
    expect(b.calls, ['status', 'prepare']);
    expect(cleared, isEmpty);
  });

  testWidgets('signed in again during the grace period: the scheduled state offers cancellation; awaiting_identity is never shown as finished', (tester) async {
    final (_, c, b, _) = await _make();
    b.state = DeletionStatus(phase: DeletionPhase.pending, purgeAfter: DateTime.utc(2027, 1, 5), canCancel: true);
    await tester.pumpWidget(MaterialApp(home: AccountDeletionScreen(controller: c)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('delete-undo')), findsOneWidget);
    await tester.tap(find.byKey(const Key('delete-undo')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('delete-start')), findsOneWidget);
    b.state = const DeletionStatus(phase: DeletionPhase.awaitingIdentity, dataRemoved: true);
    await c.load();
    await tester.pumpAndSettle();
    expect(find.textContaining('not removed yet'), findsOneWidget);
    expect(find.byKey(const Key('deletion-completed')), findsNothing);
  });
}
