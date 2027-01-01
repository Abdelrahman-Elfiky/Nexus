import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:nexus_mobile/features/datasources/application/data_sources_controller.dart';
import 'package:nexus_mobile/features/datasources/domain/data_source.dart';
import 'package:nexus_mobile/features/datasources/presentation/data_sources_card.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';

import 'data_sources_fakes.dart';

void main() {
  group('section visibility', () {
    testWidgets('the whole card stays through idle, loading, uploading, success, refusal and a flapping backend session', (tester) async {
      final session = signedIn();
      final backend = FakeSources()..list = [DataSourceInfo.parse(meta('Sales'))!];
      final picker = FakePicker();
      final controller = DataSourcesController(session, backend, picker);
      var person = true; // the person's sign-in itself
      final gate = ValueNotifier(0);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: DataSourcesSection(listenable: Listenable.merge([session, gate]), visible: () => session.viaOAuth || person, controller: controller),
            ),
          ),
        ),
      );
      void present() {
        expect(find.byKey(const Key('data-sources-card')), findsOneWidget);
        expect(find.text('Your data sources'), findsOneWidget);
        expect(find.byKey(const Key('upload-csv')), findsOneWidget);
      }

      present(); // loading
      await tester.pumpAndSettle();
      present(); // idle, loaded
      // the backend session flaps (a refresh, a retried request) while the person stays signed in
      final creds = session.liveCredentials!;
      for (var i = 0; i < 3; i++) {
        session.endOAuth();
        await tester.pump();
        present();
        session.adoptOAuth(creds);
        await tester.pumpAndSettle();
        present();
      }
      // an upload in progress: progress is INSIDE the card
      final hold = Completer<void>();
      backend.gate = hold.future;
      picker.next = PickedCsv('new.csv', Uint8List.fromList(utf8.encode('a,b\n1,2\n')));
      await tester.tap(find.byKey(const Key('upload-csv')));
      await tester.pump();
      present();
      expect(find.text('Working…'), findsOneWidget);
      hold.complete();
      await tester.pumpAndSettle();
      present(); // success
      expect(find.text('Working…'), findsNothing);
      backend.failure = const BackendFailure(FailureKind.server, 'The file has column names but no rows.');
      picker.next = PickedCsv('bad.csv', Uint8List.fromList(utf8.encode('a,b\n')));
      await tester.tap(find.byKey(const Key('upload-csv')));
      await tester.pumpAndSettle();
      present(); // refusal
      expect(find.text('The file has column names but no rows.'), findsOneWidget);
      // only a real sign-out removes it
      person = false;
      session.endOAuth();
      await tester.pump();
      expect(find.byKey(const Key('data-sources-card')), findsNothing);
    });
  });

  group('card', () {
    testWidgets('lists sources, uploads on tap, shows a refusal, and creates a dashboard from a chosen mapping', (tester) async {
      final session = signedIn();
      final backend = FakeSources()..list = [DataSourceInfo.parse(meta('Sales'))!];
      final picker = FakePicker();
      final controller = DataSourcesController(session, backend, picker);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(child: DataSourcesCard(controller: controller)),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Sales'), findsOneWidget);
      expect(find.text('4 rows · 2 columns'), findsOneWidget);

      picker.next = PickedCsv('new.csv', Uint8List.fromList(utf8.encode('a,b\n1,2\n')));
      backend.failure = const BackendFailure(FailureKind.server, 'The file has column names but no rows.');
      await tester.tap(find.byKey(const Key('upload-csv')));
      await tester.pumpAndSettle();
      expect(find.text('The file has column names but no rows.'), findsOneWidget);

      backend.failure = null;
      await tester.tap(find.byKey(const Key('make-$id1')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('mapping-create')));
      await tester.pumpAndSettle();
      expect(backend.calls, contains('create'));
      expect(backend.lastMapping!.dimension, 'region');
      expect(backend.lastMapping!.measure, 'units');
      expect(find.text('Dashboard created. Find it in your Library.'), findsOneWidget);

      await tester.tap(find.byKey(const Key('delete-$id1')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('confirm-delete-source')));
      await tester.pumpAndSettle();
      expect(backend.calls, contains('delete'));
      expect(find.text('Sales'), findsNothing);
    });
  });
}
