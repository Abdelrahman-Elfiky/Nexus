import { test } from "node:test";
import assert from "node:assert/strict";
import { registrationReadiness } from "../src/oauth-readiness.mjs";
const base = { code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none", "client_secret_basic"] };
test("CIMD with the none auth method is self-service", () => assert.deepEqual(registrationReadiness({ ...base, client_id_metadata_document_supported: true }), { selfService: true, mode: "cimd", reasons: [] }));
test("DCR is self-service", () => assert.equal(registrationReadiness({ ...base, registration_endpoint: "https://x.example/register" }).mode, "dcr"));
test("neither CIMD nor DCR: every customer would need a manual client", () => { const r = registrationReadiness(base); assert.equal(r.selfService, false); assert.equal(r.mode, "none"); });
test("CIMD without the none method is not enough, and missing PKCE blocks", () => {
  assert.equal(registrationReadiness({ ...base, token_endpoint_auth_methods_supported: ["client_secret_basic"], client_id_metadata_document_supported: true }).selfService, false);
  assert.equal(registrationReadiness({ ...base, code_challenge_methods_supported: [], client_id_metadata_document_supported: true }).selfService, false);
  assert.equal(registrationReadiness(null).mode, "unknown");
});
