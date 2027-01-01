// Pure diagnosis of a connector URL's public answers, so "sign-in fails" becomes one named failing step. No network here; the script gathers the facts.
// facts: { origin, dns: "ok"|"fail", metadata: {status, body}|null, mcp: {status, wwwAuthenticate}|null }
export function diagnoseConnector(facts) {
  const steps = [];
  const add = (step, ok, detail) => steps.push({ step, ok, detail });
  const origin = facts.origin.replace(/\/$/, "");
  if (facts.dns !== "ok") {
    add("dns", false, "The host name does not resolve. A Cloudflare Quick Tunnel address stops existing when its tunnel closes; the connector (and any app build) must be given the new address.");
    return { ok: false, failing: "dns", steps };
  }
  add("dns", true, "resolves");
  const m = facts.metadata;
  if (!m || m.status !== 200) {
    add("protected-resource-metadata", false, `GET /.well-known/oauth-protected-resource/mcp answered ${m ? m.status : "nothing"}. Nothing is serving Nexus at this address (backend or tunnel stopped).`);
    return { ok: false, failing: "protected-resource-metadata", steps };
  }
  const b = m.body ?? {};
  if (b.resource !== `${origin}/mcp`) {
    add("resource-matches-url", false, `The server says its resource is "${b.resource}" but the connector URL is ${origin}/mcp. The backend was started with a different NEXUS_PUBLIC_ORIGIN; tokens would carry the wrong audience.`);
    return { ok: false, failing: "resource-matches-url", steps };
  }
  add("resource-matches-url", true, "resource equals the connector URL");
  if (!Array.isArray(b.authorization_servers) || b.authorization_servers.length !== 1 || !/^https:\/\//.test(b.authorization_servers[0])) {
    add("authorization-server", false, "authorization_servers must list exactly one https issuer.");
    return { ok: false, failing: "authorization-server", steps };
  }
  add("authorization-server", true, "one https issuer advertised");
  const w = facts.mcp;
  if (!w || w.status !== 401 || !/resource_metadata=/.test(w.wwwAuthenticate ?? "")) {
    add("challenge", false, `An unauthenticated POST /mcp must answer 401 with WWW-Authenticate resource_metadata; got ${w ? w.status : "nothing"}.`);
    return { ok: false, failing: "challenge", steps };
  }
  add("challenge", true, "401 with resource_metadata");
  return { ok: true, failing: null, steps };
}
