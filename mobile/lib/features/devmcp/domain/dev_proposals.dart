/// DEVELOPMENT ONLY: reviewing the dashboards an outside assistant proposed. The backend keeps every proposal and makes every decision;
/// this app shows what it is sent and sends back the person's answer together with the fingerprint of what they were shown.
library;

import 'dev_session.dart';

abstract interface class DevProposalBackend {
  /// The signed-in person's own proposals, as the backend sent them.
  Future<List<Map<String, dynamic>>> listProposals(DevCredentials c);
  Future<Map<String, dynamic>> proposal(DevCredentials c, String id);

  /// The backend's computed result for the proposed dashboard (a preview): control values go out, results come back.
  Future<Map<String, dynamic>> proposalData(DevCredentials c, String id, Map<String, String> controls);

  /// Approves exactly the document with this fingerprint. Returns the id of the dashboard the backend created.
  Future<String> approveProposal(DevCredentials c, String id, String sha256);
  Future<void> rejectProposal(DevCredentials c, String id);
}
