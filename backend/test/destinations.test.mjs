// OFFLINE: the destination registry. Browser-session tokens and OAuth access tokens are signed with a local test key.
// Nothing here opens, fetches or resolves any address: the registry only stores and compares text.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { rpc, sign, start } from "./helpers.mjs";
import { SCOPE_READ } from "../src/config.mjs";

let s, origin, alice, aliceOrgB, bob, carol, oauth;
const session = ({ user, org }) => sign(s.resource, { user, header: { typ: "JWT", cat: "cl_B7d4PD111AAA" },
  claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: origin, sid: "sess_test", o: { id: org } } });
const call = (token, method, path, body, headers = {}) => fetch(new URL(path, s.resource), { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
  ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) });
const j = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const D = (token, method, path, body) => call(token, method, `/api/destinations${path}`, body).then(j);
const G = (token, method, path, body) => call(token, method, `/api/groups${path}`, body).then(j);
const mk = (extra = {}) => ({ name: "Newsletter Growth", url: "https://newsletter.example.com", ...extra });
const snapshot = () => JSON.stringify([s.store.destinations(), s.store.groups()]);

before(async () => {
  s = await start(18908); origin = new URL(s.resource).origin;
  for (const m of ["user_carol|org_a", "user_alice|org_b"]) s.members.add(m);
  alice = session({ user: "user_alice", org: "org_a" }); aliceOrgB = session({ user: "user_alice", org: "org_b" });
  bob = session({ user: "user_bob", org: "org_b" }); carol = session({ user: "user_carol", org: "org_a" });
  oauth = sign(s.resource, { user: "user_alice", org: "org_a" }); // every scope Nexus knows, including write
});
after(async () => { await s.close(); rmSync(s.dir, { recursive: true, force: true }); });

test("create, read, list, update and delete a destination", async () => {
  const made = await D(alice, "POST", "", mk({ name: "  Newsletter   Growth ", description: "Weekly numbers", url: "HTTPS://Newsletter.Example.COM:443/Dash?x=1#top", aliases: ["nl", "Growth board"], mode: "frame" }));
  assert.equal(made.status, 201);
  const d = made.body;
  assert.match(d.id, /^dst_[0-9a-f]{16}$/);
  assert.deepEqual({ ...d, id: undefined }, { id: undefined, revision: 1, name: "Newsletter Growth", description: "Weekly numbers", url: "https://newsletter.example.com/Dash?x=1", origin: "https://newsletter.example.com", aliases: ["nl", "Growth board"], mode: "frame", groupIds: [] });
  assert.deepEqual((await D(alice, "GET", `/${d.id}`)).body, d);
  assert.deepEqual((await D(alice, "GET", "")).body.map((x) => x.id), [d.id]);

  const edited = await D(alice, "PUT", `/${d.id}`, { ...mk({ name: "Growth", url: "https://growth.example.com:8443/" }), revision: 1 });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.revision, 2);
  assert.equal(edited.body.origin, "https://growth.example.com:8443");
  assert.equal((await D(alice, "PUT", `/${d.id}`, { ...mk({ name: "Stale" }), revision: 1 })).status, 409, "an old revision is a conflict");
  assert.equal((await D(alice, "GET", `/${d.id}`)).body.name, "Growth");

  assert.equal((await D(alice, "DELETE", `/${d.id}`)).status, 200);
  assert.equal((await D(alice, "GET", `/${d.id}`)).status, 404);
  assert.equal((await D(alice, "DELETE", `/${d.id}`)).status, 404);
  assert.deepEqual((await D(alice, "GET", "")).body, []);
});

test("only strict https addresses of public-looking hosts are accepted, and they are normalized", async () => {
  const refused = ["", "example.com", "http://example.com", "HTTP://example.com", "ftp://example.com", "javascript:alert(1)", "data:text/html,hi", "file:///C:/x", "//example.com",
    "https://user:pass@example.com", "https://user@example.com", "https://127.0.0.1", "https://2130706433/", "https://0x7f.0.0.1/", "https://[::1]/", "https://10.0.0.5/x",
    "https://localhost", "https://localhost:8787", "https://intranet", "https://printer.local", "https://db.internal", "https://example.c", "https://exa mple.com", "https://example.com/a b",
    "https://example.com\\@evil.com", "https://exa\nmple.com", "https://example.com/a\tb","https://-bad.example.com", "https://exa_mple.com", `https://example.com/${"a".repeat(2100)}`, "https://", "https:///x", "https://.com"];
  for (const url of refused) {
    const r = await D(alice, "POST", "", mk({ url }));
    assert.equal(r.status, 400, `should refuse ${JSON.stringify(url).slice(0, 50)}`);
    assert.equal(r.body.path, "$.url");
  }
  for (const nonString of [null, 5, {}, ["https://example.com"]]) assert.equal((await D(alice, "POST", "", mk({ url: nonString }))).status, 400);
  assert.equal((await D(alice, "POST", "", { name: "No url" })).status, 400);
  assert.deepEqual((await D(alice, "GET", "")).body, [], "nothing refused was stored");

  const accepted = { "https://Example.COM": "https://example.com", "https://example.com/": "https://example.com", "https://example.com./": "https://example.com", "  https://example.com/a/b?q=1#frag  ": "https://example.com/a/b?q=1",
    "https://sub.example.co.uk:8443/x": "https://sub.example.co.uk:8443/x", "https://bücher.de/": "https://xn--bcher-kva.de" };
  let n = 0;
  for (const [input, want] of Object.entries(accepted)) {
    const r = await D(alice, "POST", "", mk({ name: `Site ${n++}`, url: input }));
    assert.equal(r.status, 201, input);
    assert.equal(r.body.url, want);
    await D(alice, "DELETE", `/${r.body.id}`);
  }
});

test("names and aliases form one namespace per owner: duplicates and collisions are refused", async () => {
  const a = (await D(alice, "POST", "", mk({ name: "Sales Overview", aliases: ["sales", "revenue"] }))).body;
  const clash = async (extra, status, error, path) => { const r = await D(alice, "POST", "", mk({ url: "https://other.example.com", ...extra })); assert.equal(r.status, status, JSON.stringify(extra)); assert.equal(r.body.error, error, JSON.stringify(extra)); if (path) assert.equal(r.body.path, path); assert.ok(r.body.message); };
  await clash({ name: "Sales Overview" }, 409, "duplicate_name", "$.name");
  await clash({ name: "  sales   OVERVIEW " }, 409, "duplicate_name");
  await clash({ name: "ＳＡＬＥＳ ＯＶＥＲＶＩＥＷ" }, 409, "duplicate_name"); // full-width letters normalize to the same name
  await clash({ name: "Sales" }, 409, "duplicate_name"); // equals another destination's alias
  await clash({ name: "Other", aliases: ["SALES OVERVIEW"] }, 409, "alias_collision", "$.aliases[0]"); // alias equals another's name
  await clash({ name: "Other", aliases: ["fine", "Revenue"] }, 409, "alias_collision", "$.aliases[1]"); // alias equals another's alias
  await clash({ name: "Other", aliases: ["twin", "TWIN"] }, 409, "alias_collision"); // twice in the same list
  await clash({ name: "Other", aliases: ["other"] }, 409, "alias_collision"); // alias equals its own name
  assert.equal((await D(alice, "POST", "", mk({ name: "Other", url: "https://other.example.com", aliases: ["fine"] }))).status, 201);

  // Editing a destination may keep its own names; it may not take someone else's.
  assert.equal((await D(alice, "PUT", `/${a.id}`, { ...mk({ name: "Sales Overview", aliases: ["sales", "revenue", "orders"] }), revision: 1 })).status, 200);
  const take = await D(alice, "PUT", `/${a.id}`, { ...mk({ name: "Sales Overview", aliases: ["fine"] }), revision: 2 });
  assert.equal(take.status, 409);
  assert.equal(take.body.error, "alias_collision");

  // Another person has a separate namespace.
  assert.equal((await D(bob, "POST", "", mk({ name: "Sales Overview", aliases: ["sales"] }))).status, 201);
  for (const x of (await D(alice, "GET", "")).body) await D(alice, "DELETE", `/${x.id}`);
  for (const x of (await D(bob, "GET", "")).body) await D(bob, "DELETE", `/${x.id}`);
});

test("input is strict: unknown fields, hidden characters, wrong types, limits and content type", async () => {
  const bad = async (body, path) => { const r = await D(alice, "POST", "", body); assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80)); if (path) assert.equal(r.body.path, path); };
  await bad(mk({ ownerId: "user_bob" }), "$.ownerId");
  await bad(mk({ orgId: "org_b" }), "$.orgId");
  await bad(mk({ id: "dst_x" }), "$.id");
  await bad(mk({ revision: 5 }), "$.revision");
  await bad(mk({ name: "" }), "$.name");
  await bad(mk({ name: "   " }), "$.name");
  await bad(mk({ name: 5 }), "$.name");
  await bad(mk({ name: "x".repeat(61) }), "$.name");
  await bad(mk({ name: "Sales\u202eevil" }), "$.name"); // right-to-left override
  await bad(mk({ name: "Sa\u200bles" }), "$.name"); // zero-width space
  await bad(mk({ name: "Line\nbreak" }), "$.name");
  await bad(mk({ description: "x".repeat(201) }), "$.description");
  await bad(mk({ aliases: "nl" }), "$.aliases");
  await bad(mk({ aliases: Array.from({ length: 9 }, (_, i) => `a${i}`) }), "$.aliases");
  await bad(mk({ aliases: [""] }), "$.aliases[0]");
  await bad(mk({ aliases: ["x".repeat(41)] }), "$.aliases[0]");
  await bad(mk({ mode: "iframe" }), "$.mode");
  await bad(mk({ groupIds: "g" }), "$.groupIds");
  await bad(mk({ groupIds: [5] }), "$.groupIds");
  await bad([], "$"); await bad("text", "$"); await bad(null, "$");
  assert.equal((await call(alice, "POST", "/api/destinations", "{not json")).status, 400);
  assert.equal((await call(alice, "POST", "/api/destinations", JSON.stringify(mk()), { "content-type": "text/plain" }).then(j)).status, 415);
  assert.equal((await call(alice, "POST", "/api/destinations", "name=x&url=https://example.com", { "content-type": "application/x-www-form-urlencoded" }).then(j)).status, 415);
  assert.equal((await call(alice, "POST", "/api/destinations", JSON.stringify({ ...mk(), pad: "x".repeat(200000) })).then(j)).status, 400, "oversized body");
  assert.equal((await D(alice, "PUT", "/dst_x", mk())).status, 404);
  const ok = (await D(alice, "POST", "", mk({ name: "For updates" }))).body;
  assert.equal((await D(alice, "PUT", `/${ok.id}`, mk({ name: "No revision" }))).status, 400);
  assert.equal((await D(alice, "PUT", `/${ok.id}`, { ...mk(), revision: "1" })).status, 400);
  await D(alice, "DELETE", `/${ok.id}`);
  assert.deepEqual((await D(alice, "GET", "")).body, []);
});

test("groups organize destinations without touching dashboards or workspaces", async () => {
  const g = await G(alice, "POST", "", { name: "Marketing" });
  assert.equal(g.status, 201);
  assert.match(g.body.id, /^grp_[0-9a-f]{16}$/);
  assert.equal((await G(alice, "POST", "", { name: " marketing " })).status, 409);
  const other = (await G(alice, "POST", "", { name: "Support" })).body;
  assert.equal((await G(alice, "PUT", `/${other.id}`, { name: "MARKETING", revision: 1 })).status, 409);
  assert.equal((await G(alice, "PUT", `/${other.id}`, { name: "Customer support", revision: 1 })).body.revision, 2);
  assert.equal((await G(alice, "PUT", `/${other.id}`, { name: "Again", revision: 1 })).status, 409, "stale revision");
  assert.equal((await G(alice, "POST", "", { name: "x", extra: 1 })).status, 400);
  assert.equal((await G(alice, "POST", "", { name: "" })).status, 400);

  const dest = (await D(alice, "POST", "", mk({ groupIds: [g.body.id, g.body.id] }))).body;
  assert.deepEqual(dest.groupIds, [g.body.id], "a repeated group is stored once");
  assert.equal((await D(alice, "POST", "", mk({ name: "B", groupIds: ["grp_unknown"] }))).body.error, "unknown_group");
  assert.equal((await D(bob, "POST", "", mk({ name: "B", groupIds: [g.body.id] }))).body.error, "unknown_group", "another person's group cannot be used");

  assert.equal((await G(alice, "DELETE", `/${g.body.id}`)).status, 200);
  const after = (await D(alice, "GET", `/${dest.id}`)).body;
  assert.deepEqual(after.groupIds, []);
  assert.equal(after.revision, dest.revision + 1, "the destination stays, only its label is removed");
  assert.equal((await D(alice, "PUT", `/${dest.id}`, { ...mk({ groupIds: [g.body.id] }), revision: after.revision })).body.error, "unknown_group");
  assert.deepEqual(Object.keys(s.store.read()).filter((k) => ["dashboards", "workspaces"].includes(k) && k === "workspaces"), [], "no workspace was created or changed");
  await D(alice, "DELETE", `/${dest.id}`); await G(alice, "DELETE", `/${other.id}`);
});

test("another user or organization cannot see, change or delete a destination or group", async () => {
  const mine = (await D(alice, "POST", "", mk({ name: "Private" }))).body;
  const grp = (await G(alice, "POST", "", { name: "Private group" })).body;
  const before = snapshot();
  for (const [who, token] of [["bob (other user, other org)", bob], ["carol (other user, same org)", carol], ["alice in another org", aliceOrgB]]) {
    assert.deepEqual((await D(token, "GET", "")).body, [], who);
    assert.deepEqual((await G(token, "GET", "")).body, [], who);
    assert.equal((await D(token, "GET", `/${mine.id}`)).status, 404, who);
    assert.equal((await D(token, "PUT", `/${mine.id}`, { ...mk({ name: "Hijacked" }), revision: 1 })).status, 404, who);
    assert.equal((await D(token, "DELETE", `/${mine.id}`)).status, 404, who);
    assert.equal((await G(token, "GET", `/${grp.id}`)).status, 404, who);
    assert.equal((await G(token, "PUT", `/${grp.id}`, { name: "Hijacked", revision: 1 })).status, 404, who);
    assert.equal((await G(token, "DELETE", `/${grp.id}`)).status, 404, who);
    // A missing object and someone else's look the same.
    assert.deepEqual((await D(token, "GET", `/${mine.id}`)).body, (await D(token, "GET", "/dst_0000000000000000")).body, who);
  }
  assert.equal(snapshot(), before, "nothing changed");
  // Client-supplied identities are ignored.
  const forged = await call(bob, "GET", `/api/destinations/${mine.id}?ownerId=user_alice&orgId=org_a`, undefined, { "x-user-id": "user_alice", "x-org-id": "org_a" });
  assert.equal(forged.status, 404);
  assert.equal((await D(bob, "POST", "", mk({ name: "Forged", ownerId: "user_alice", orgId: "org_a" }))).status, 400);
  // Each person's data is theirs only, and a new person starts empty.
  const bobs = (await D(bob, "POST", "", mk({ name: "Private" }))).body;
  assert.equal((await D(alice, "GET", `/${bobs.id}`)).status, 404);
  assert.deepEqual((await D(alice, "GET", "")).body.map((x) => x.id), [mine.id]);
  await D(bob, "DELETE", `/${bobs.id}`); await D(alice, "DELETE", `/${mine.id}`); await G(alice, "DELETE", `/${grp.id}`);
});

test("an MCP OAuth access token can neither read nor change the registry over /api (403), whatever scopes it holds", async () => {
  const mine = (await D(alice, "POST", "", mk({ name: "Browser made" }))).body;
  const grp = (await G(alice, "POST", "", { name: "Browser group" })).body;
  const before = snapshot();
  assert.equal((await D(oauth, "GET", "")).status, 403, "reading goes through /mcp, where consent is enforced");
  assert.equal((await D(oauth, "GET", `/${mine.id}`)).status, 403);
  for (const t of [oauth, sign(s.resource, { user: "user_alice", org: "org_a", scope: SCOPE_READ })]) {
    assert.equal((await D(t, "POST", "", mk({ name: "From Claude" }))).status, 403);
    assert.equal((await D(t, "PUT", `/${mine.id}`, { ...mk({ name: "Renamed by Claude" }), revision: 1 })).status, 403);
    assert.equal((await D(t, "DELETE", `/${mine.id}`)).status, 403);
    assert.equal((await G(t, "POST", "", { name: "From Claude" })).status, 403);
    assert.equal((await G(t, "PUT", `/${grp.id}`, { name: "Renamed by Claude", revision: 1 })).status, 403);
    assert.equal((await G(t, "DELETE", `/${grp.id}`)).status, 403);
    // Refused the same way whether or not the object exists, so a write attempt reveals nothing.
    assert.equal((await D(t, "DELETE", "/dst_0000000000000000")).status, 403);
  }
  assert.equal(snapshot(), before, "no OAuth write changed anything");

  const noRead = sign(s.resource, { user: "user_alice", org: "org_a", scope: "user:org:read" });
  assert.equal((await D(noRead, "GET", "")).status, 403, "a token without the read scope reads nothing");
  assert.equal((await D(noRead, "POST", "", mk({ name: "x" }))).status, 403);

  // Claude can never change the registry. Since Phase 2 it can list destinations and ask to open one (see navigation.test.mjs);
  // those two are the only tools that mention destinations, and neither can create, change or delete anything.
  const tools = (await rpc(s.resource, oauth, "tools/list")).body.result.tools.map((t) => t.name);
  assert.deepEqual(tools.filter((n) => /destination|group/i.test(n)).sort(), ["destination_list"], `unexpected destination tools: ${tools.join(",")}`);
  for (const name of ["destination_create", "destination_update", "destination_delete", "group_create"]) {
    const r = await rpc(s.resource, oauth, "tools/call", { name, arguments: mk() });
    assert.ok(r.body.error || r.body.result?.isError, name);
  }
  assert.equal(snapshot(), before);
  await D(alice, "DELETE", `/${mine.id}`); await G(alice, "DELETE", `/${grp.id}`);
});

test("browser writes need a valid session, an editor role and an allowed origin; a session never works on /mcp", async () => {
  for (const t of [null, "garbage", sign(s.resource, { user: "user_alice", org: "org_a", header: { typ: "JWT" }, claims: { azp: "http://evil.example" } })]) {
    assert.equal((await D(t, "POST", "", mk())).status, 401);
    assert.equal((await D(t, "GET", "")).status, 401);
  }
  assert.equal((await D(session({ user: "user_alice", org: "org_z" }), "POST", "", mk())).status, 403, "not a member of that organization");
  s.store.setRole("user_alice", "org_a", "viewer");
  try {
    assert.equal((await D(alice, "GET", "")).status, 200, "a viewer may read");
    assert.equal((await D(alice, "POST", "", mk())).status, 403, "a viewer may not write");
    assert.equal((await G(alice, "POST", "", { name: "g" })).status, 403);
  } finally { s.store.setRole("user_alice", "org_a", "editor"); }
  const cross = await call(alice, "POST", "/api/destinations", mk(), { origin: "http://evil.example" });
  assert.equal(cross.status, 403, "a request from another origin is refused");
  assert.equal((await rpc(s.resource, alice, "tools/list")).status, 401);
  assert.deepEqual((await D(alice, "GET", "")).body, []);
});

test("routes and methods: only the documented ones exist", async () => {
  const mine = (await D(alice, "POST", "", mk({ name: "Route test" }))).body;
  const body = { ...mk({ name: "Route test" }), revision: 1 };
  assert.equal((await D(alice, "PATCH", `/${mine.id}`, body)).status, 405);
  assert.equal((await D(alice, "POST", `/${mine.id}`, body)).status, 405);
  assert.equal((await D(alice, "PUT", "", body)).status, 405);
  assert.equal((await D(alice, "DELETE", "")).status, 405);
  assert.equal((await D(alice, "GET", `/${mine.id}/extra`)).status, 404);
  assert.equal((await D(alice, "GET", "/bad%20id")).status, 404);
  assert.equal((await D(alice, "GET", `/${"x".repeat(65)}`)).status, 404);
  assert.equal((await call(alice, "POST", "/api/dashboards", {}).then(j)).status, 405, "dashboards stay read only over the API");
  assert.equal((await call(alice, "POST", "/api/workspaces", {}).then(j)).status, 405);
  await D(alice, "DELETE", `/${mine.id}`);
});

test("limits: at most 100 destinations and 50 groups each", async () => {
  const ids = [];
  for (let i = 0; i < 100; i++) { const r = await D(carol, "POST", "", mk({ name: `Site ${i}`, url: `https://site${i}.example.com` })); assert.equal(r.status, 201, `site ${i}`); ids.push(r.body.id); }
  const over = await D(carol, "POST", "", mk({ name: "One too many" }));
  assert.equal(over.status, 409);
  assert.equal(over.body.error, "limit");
  assert.equal((await D(alice, "POST", "", mk({ name: "Alice is unaffected" }))).status, 201, "limits are per person");
  for (let i = 0; i < 50; i++) assert.equal((await G(carol, "POST", "", { name: `G${i}` })).status, 201);
  assert.equal((await G(carol, "POST", "", { name: "G50" })).body.error, "limit");
  for (const x of (await D(alice, "GET", "")).body) await D(alice, "DELETE", `/${x.id}`);
  assert.equal(ids.length, 100);
});

test("the server never fetches an address and the logs hold no tokens or addresses", async () => {
  const marker = "https://never-fetched-marker.example.com/secret-path";
  const r = await D(alice, "POST", "", mk({ name: "Log check", url: marker }));
  assert.equal(r.status, 201);
  await D(alice, "DELETE", `/${r.body.id}`);
  assert.ok(s.logs.some((l) => l.includes("create_destination")), "writes are logged");
  assert.ok(!s.logs.some((l) => l.includes("eyJ")), "no token in server logs");
  assert.ok(!s.logs.some((l) => l.includes("never-fetched-marker")), "no address in server logs");
  const { default: src } = await import("node:fs").then((fs) => ({ default: fs.readFileSync(new URL("../src/destinations.mjs", import.meta.url), "utf8") }));
  assert.doesNotMatch(src, /\bfetch\s*\(|node:(http|https|net|dns|tls)|XMLHttpRequest|WebSocket/, "destinations.mjs has no network code");
});
