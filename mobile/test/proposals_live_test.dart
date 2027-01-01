// LIVE: a proposal made over the REAL /mcp endpoint (by the dev-issued MCP token, standing in for an outside assistant: NOT Claude) is reviewed,
// approved and rejected through the real HttpDevBackend and ProposalController, against a REAL isolated development server (synthetic data).
// Skipped unless NEXUS_DEV_LIVE_PORT and NEXUS_DEV_LIVE_CODE are set.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_mobile/features/dashboards/data/backend_dashboard_repository.dart';
import 'package:nexus_mobile/features/devmcp/application/dev_session_controller.dart';
import 'package:nexus_mobile/features/devmcp/data/http_dev_backend.dart';
import 'package:nexus_mobile/features/devmcp/domain/dev_session.dart';
import 'package:nexus_mobile/features/proposals/application/proposal_controller.dart';

import 'support.dart';

Future<Map<String, dynamic>> _propose(int port, String mcpToken, Map<String, dynamic> definition) async {
  final client = HttpClient();
  try {
    final r = await client.postUrl(Uri.parse('http://localhost:$port/mcp'));
    r.headers
      ..set('authorization', 'Bearer $mcpToken')
      ..set('content-type', 'application/json')
      ..set('accept', 'application/json, text/event-stream');
    r.write(
      jsonEncode({
        'jsonrpc': '2.0',
        'id': 1,
        'method': 'tools/call',
        'params': {
          'name': 'propose_dashboard',
          'arguments': {'definition': definition},
        },
      }),
    );
    final text = await (await r.close()).transform(utf8.decoder).join();
    final line = text.startsWith('{') ? text : text.split('\n').firstWhere((l) => l.startsWith('data:')).substring(5);
    final result = (jsonDecode(line) as Map<String, dynamic>)['result'] as Map<String, dynamic>;
    return jsonDecode(((result['content'] as List).first as Map)['text'] as String) as Map<String, dynamic>;
  } finally {
    client.close(force: true);
  }
}

Map<String, dynamic> _board(String title) => {
  'nds': 2,
  'title': title,
  'data': <String, dynamic>{},
  'controls': <dynamic>[],
  'widgets': [
    {'id': 'note', 'type': 'text', 'markdown': 'Proposed by a stand-in client, approved by a person.'},
  ],
  'layout': {
    'wide': [
      ['note'],
    ],
    'compact': [
      ['note'],
    ],
  },
};

void main() {
  final port = int.tryParse(Platform.environment['NEXUS_DEV_LIVE_PORT'] ?? ''), code = Platform.environment['NEXUS_DEV_LIVE_CODE'];
  test('live: propose over /mcp, review, approve with the shown fingerprint, reject another, and the approved one appears in the library', () async {
    final http = HttpDevBackend(port: port!);
    final session = DevSessionController(http);
    final proposals = ProposalController(session, http);
    final repo = BackendDashboardRepository(session, http, FileBundle());
    await session.pair(code!);
    expect(session.status, ConnectionStatus.connected, reason: session.message);
    await session.grantConsent();
    final token = session.liveCredentials!.mcpToken;

    final a = await _propose(port, token, _board('Live proposal A'));
    final b = await _propose(port, token, _board('Live proposal B'));
    expect(a['status'], 'pending_approval');
    expect(a['proposalId'], matches(RegExp(r'^p_[a-z0-9]{24}$')));
    expect((await repo.list()).where((d) => d.title.startsWith('Live proposal')), isEmpty, reason: 'a proposal is not a dashboard');

    await proposals.load();
    expect(proposals.pending.map((p) => p.title), containsAll(['Live proposal A', 'Live proposal B']));
    final detailA = await proposals.detail(a['proposalId'] as String);
    expect(detailA.problem, isNull);
    expect(detailA.summary.sha256, matches(RegExp(r'^[0-9a-f]{64}$')));
    expect(await proposals.approve(detailA), isNull);
    final detailB = await proposals.detail(b['proposalId'] as String);
    expect(await proposals.reject(detailB.summary), isNull);
    expect(proposals.pending.where((p) => p.title.startsWith('Live proposal')), isEmpty);

    final titles = (await repo.list()).map((d) => d.title);
    expect(titles, contains('Live proposal A'));
    expect(titles, isNot(contains('Live proposal B')));
    expect(await proposals.approve(detailA), isNotNull, reason: 'decided once');

    await session.revokeSession();
    await proposals.load();
    expect(proposals.count, 0);
  }, skip: (port == null || code == null) ? 'needs NEXUS_DEV_LIVE_PORT and NEXUS_DEV_LIVE_CODE' : false);
}
