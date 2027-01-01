// Can an ordinary customer's Claude connect to Nexus without anyone registering anything for them? That depends on how the AUTHORIZATION SERVER
// (Clerk) lets a new client appear. Claude (per Anthropic's connector documentation) uses a Client ID Metadata Document (CIMD) when the server advertises
// it AND allows the "none" token-endpoint auth method; otherwise it falls back to Dynamic Client Registration (DCR). A pre-registered client id/secret typed
// into Claude by each customer is NOT self-service. Pure: takes the server's published metadata document.
export function registrationReadiness(meta) {
  const reasons = [];
  if (meta === null || typeof meta !== "object") return { selfService: false, mode: "unknown", reasons: ["no authorization-server metadata"] };
  const methods = Array.isArray(meta.token_endpoint_auth_methods_supported) ? meta.token_endpoint_auth_methods_supported : [];
  const pkce = Array.isArray(meta.code_challenge_methods_supported) && meta.code_challenge_methods_supported.includes("S256");
  if (!pkce) reasons.push("PKCE S256 is not advertised");
  const cimd = meta.client_id_metadata_document_supported === true && methods.includes("none");
  const dcr = typeof meta.registration_endpoint === "string" && meta.registration_endpoint.startsWith("https://");
  if (meta.client_id_metadata_document_supported === true && !methods.includes("none")) reasons.push('CIMD is advertised but the "none" token auth method is not');
  if (!cimd && !dcr) reasons.push("neither CIMD nor Dynamic Client Registration is available: every customer would need a manually registered client");
  return { selfService: pkce && (cimd || dcr), mode: cimd ? "cimd" : dcr ? "dcr" : "none", reasons };
}
