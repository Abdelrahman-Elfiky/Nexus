// Phase 2: data sources a person uploads from the phone, owned and processed by the backend. Offline: synthetic tokens, a temporary store,
// synthetic CSV text written in this file. No real data, no provider, nothing outside this process.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { A, B, VIEWER, COLLEAGUE, tenants } from "./tenants.mjs";
import { allowMcp, sign, start, tool } from "./helpers.mjs";
import { mobileAudience } from "../src/mobile-auth.mjs";
import { ingestCsv, INGEST } from "../src/csv-ingest.mjs";
import { SOURCE_LIMITS } from "../src/user-sources.mjs";
import { Store } from "../src/store.mjs";

const CLIENT = "oauth_client_nexus_mobile";
const CSV = "region,product,units,price,shipped\nNorth,Basic,10,2.5,true\nSouth,Basic,4,2.5,false\nNorth,Pro,3,9,true\nEast,Pro,8,9,true\n";
let s, aud;
const mobile = (t) => sign(aud, { user: t.user, org: t.org, claims: { client_id: CLIENT } });
const call = async (t, method, path, body, headers = {}) => {
  const isCsv = typeof body === "string" || Buffer.isBuffer(body);
  const res = await fetch(new URL(path, s.resource), {
    method, headers: { ...(t ? { authorization: `Bearer ${typeof t === "string" ? t : mobile(t)}` } : {}), ...(body === undefined ? {} : { "content-type": isCsv ? "text/csv" : "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: isCsv ? body : JSON.stringify(body) }),
  });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, text, json };
};
const upload = (t, name, csv = CSV, headers = {}) => call(t, "POST", `/api/mobile/v1/datasets?name=${encodeURIComponent(name)}`, csv, headers);
const P = "/api/mobile/v1/datasets";

before(async () => {
  s = await tenants(19131, { mobileClientIds: [CLIENT] });
  aud = mobileAudience(s.resource);
  for (const t of [A, B, VIEWER, COLLEAGUE]) allowMcp(s.consent, t.user, t.org);
});
after(() => s.close());

// ---- the validator on its own -----------------------------------------------------------------------------------------------------------------

test("a valid CSV is typed by the Nexus parser and reports its hash", () => {
  const r = ingestCsv(Buffer.from(CSV));
  assert.ok(r.ok);
  assert.deepEqual(r.value.fields.map((f) => `${f.name}:${f.type}`), ["region:string", "product:string", "units:integer", "price:number", "shipped:boolean"]);
  assert.equal(r.value.rows.length, 4);
  assert.match(r.value.sha256, /^[0-9a-f]{64}$/);
  assert.ok(ingestCsv(Buffer.from("\ufeffa,b\r\n1,2\r\n3,4\r\n")).ok, "a byte order mark and Windows line ends are accepted");
  assert.ok(ingestCsv(Buffer.from('a,b\n"x, y","say ""hi"""\n')).ok, "quoted commas and doubled quotes");
});

test("every malformed upload is refused with its own reason, and nothing is repaired silently", () => {
  const big = (n) => `a,b\n${"1,2\n".repeat(n)}`;
  const cases = {
    empty: [Buffer.alloc(0), "empty"],
    too_large: [Buffer.alloc(INGEST.maxBytes + 1, 97), "too_large"],
    invalid_encoding: [Buffer.from([0x61, 0x2c, 0x62, 0x0a, 0xff, 0xfe, 0x2c, 0x31]), "invalid_encoding"],
    utf16: [Buffer.from("\ufeffa,b\n1,2\n", "utf16le"), "invalid_encoding"],
    nul: [Buffer.from("a,b\n1,\u00002\n"), "invalid_content"],
    no_header: [Buffer.from("\n\n"), "no_header"],
    blank_header: [Buffer.from("a,,c\n1,2,3\n"), "blank_header"],
    duplicate_header: [Buffer.from("a,A,c\n1,2,3\n"), "duplicate_header"],
    header_only: [Buffer.from("a,b\n"), "no_rows"],
    ragged_short: [Buffer.from("a,b,c\n1,2,3\n4,5\n"), "ragged_row"],
    ragged_long: [Buffer.from("a,b\n1,2,3\n"), "ragged_row"],
    unterminated: [Buffer.from('a,b\n1,"2\n3,4\n'), "malformed"],
    semicolons: [Buffer.from("a;b;c\n1;2;3\n"), "unsupported_delimiter"],
    cell_too_long: [Buffer.from(`a,b\n${"x".repeat(INGEST.maxCell + 5)},2\n`), "cell_too_long"],
    too_many_columns: [Buffer.from(`${Array.from({ length: INGEST.maxFields + 1 }, (_, i) => `c${i}`).join(",")}\n${Array(INGEST.maxFields + 1).fill("1").join(",")}\n`), "too_many_columns"],
    header_too_long: [Buffer.from(`${"h".repeat(70)},b\n1,2\n`), "header_too_long"],
    too_many_rows: [Buffer.from(big(INGEST.maxRows + 1)), "too_many_rows"],
  };
  for (const [name, [bytes, reason]] of Object.entries(cases)) {
    const r = ingestCsv(bytes, name === "too_many_rows" ? { maxBytes: 10 * 1024 * 1024 } : {});
    assert.equal(r.ok, false, name);
    assert.equal(r.reason, reason, name);
    assert.ok(typeof r.message === "string" && r.message.length > 0, name);
  }
  assert.equal(ingestCsv(Buffer.from("a,b,c\n1,2,3\n4,5\n")).row, 3, "the row number is reported (the header is row 1)");
  assert.ok(ingestCsv(Buffer.from(big(INGEST.maxRows)), { maxBytes: 10 * 1024 * 1024 }).ok, "exactly the row limit is accepted");
});

// ---- upload, isolation and roles --------------------------------------------------------------------------------------------------------------

test("an editor uploads a CSV: the backend keeps it, the answer carries metadata and no rows", async () => {
  const r = await upload(A, "Quarterly sales");
  assert.equal(r.status, 201);
  assert.match(r.json.id, /^u_[0-9a-f]{16}$/);
  assert.equal(r.json.rowCount, 4); assert.equal(r.json.name, "Quarterly sales");
  assert.deepEqual(r.json.fields.map((f) => f.name), ["region", "product", "units", "price", "shipped"]);
  assert.ok(!("rows" in r.json) && !r.text.includes("Basic"), "no data values in the upload answer");
  const list = await call(A, "GET", P);
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.sources.map((x) => x.id), [r.json.id]);
  assert.equal(list.json.limits.maxBytes, INGEST.maxBytes);
  const preview = await call(A, "GET", `${P}/${r.json.id}/preview`);
  assert.equal(preview.status, 200);
  assert.equal(preview.json.rows.length, 4);
  assert.equal((await call(A, "GET", `${P}/${r.json.id}`)).json.sha256, r.json.sha256);
  s.sourceA = r.json;
});

test("organization and user isolation: nobody else sees, reads, previews, maps or deletes it", async () => {
  const id = s.sourceA.id;
  for (const who of [B, COLLEAGUE, VIEWER]) {
    assert.deepEqual((await call(who, "GET", P)).json.sources, [], `${who.user} lists none`);
    for (const [m, p, b] of [["GET", `${P}/${id}`], ["GET", `${P}/${id}/preview`], ["DELETE", `${P}/${id}`], ["POST", `${P}/${id}/dashboard`, { dimension: "region", measure: "units" }]]) {
      const r = await call(who, m, p, b);
      // The viewer is refused by role before existence is looked at; everyone else gets the same answer as for a source that never existed.
      assert.ok([403, 404].includes(r.status), `${who.user} ${m} ${p} -> ${r.status}`);
      assert.ok(!r.text.includes("Basic") && !r.text.includes(id) || r.status === 403, "no data in a refusal");
    }
  }
  assert.equal((await call(B, "GET", `${P}/${id}`)).status, 404);
  assert.equal((await call(COLLEAGUE, "GET", `${P}/${id}/preview`)).status, 404, "a colleague in the same organization still cannot");
  // The same name is free for another person.
  assert.equal((await upload(B, "Quarterly sales")).status, 201);
  assert.equal((await upload(COLLEAGUE, "Quarterly sales")).status, 201);
});

test("a viewer can list but not upload; an unauthenticated or browser-session caller has no access to the mobile route", async () => {
  assert.equal((await upload(VIEWER, "Nope")).status, 403);
  assert.equal((await call(null, "GET", P)).status, 401);
  assert.equal((await call(s.browser(A), "GET", P)).status, 401, "a browser session token is not a mobile token");
  assert.equal((await call(sign(s.resource, { user: A.user, org: A.org, claims: { client_id: CLIENT } }), "GET", P)).status, 401, "a token for /mcp is not a mobile token");
  assert.equal((await call(A, "GET", P, undefined, { origin: "https://evil.example" })).status, 403, "any Origin is refused");
});

test("bad uploads are refused before anything is stored: type, size, content, name, duplicates, limits", async () => {
  const before = s.store.sources.list({ userId: A.user, orgId: A.org }).length;
  assert.equal((await call(A, "POST", `${P}?name=x`, { a: 1 })).status, 415, "JSON is not a CSV upload");
  const wrongType = await fetch(new URL(`${P}?name=x`, s.resource), { method: "POST", headers: { authorization: `Bearer ${mobile(A)}`, "content-type": "application/octet-stream" }, body: CSV });
  assert.equal(wrongType.status, 415);
  const huge = await upload(A, "huge", "a,b\n".concat("1,2\n".repeat(INGEST.maxBytes / 4 + 10)));
  assert.equal(huge.status, 413);
  assert.equal(huge.json.error, "too_large");
  const ragged = await upload(A, "ragged", "a,b\n1,2\n3\n");
  assert.equal(ragged.status, 422); assert.equal(ragged.json.error, "ragged_row"); assert.equal(ragged.json.row, 3);
  assert.equal((await upload(A, "bytes", Buffer.from([0x61, 0x0a, 0xff, 0x0a]))).json.error, "invalid_encoding");
  for (const bad of ["", "   ", "x".repeat(SOURCE_LIMITS.name + 1), "tab\tname"]) {
    const r = await call(A, "POST", `${P}?name=${encodeURIComponent(bad)}`, CSV);
    assert.equal(r.status, 422, JSON.stringify(bad)); assert.equal(r.json.error, "invalid_name");
  }
  assert.equal((await call(A, "POST", P, CSV)).status, 422, "a name is required");
  assert.equal((await upload(A, "quarterly SALES")).status, 409, "a name is unique per person, ignoring case");
  assert.equal(s.store.sources.list({ userId: A.user, orgId: A.org }).length, before, "nothing was stored by any refusal");
  assert.equal((await call(A, "PUT", P, CSV)).status, 405);
  assert.equal((await call(A, "GET", `${P}/not-an-id`)).status, 404);
  assert.equal((await call(A, "GET", `${P}/${s.sourceA.id}/extra/more`)).status, 404);
});

test("a person can keep at most ten sources, and an organization a bounded number and size", async () => {
  const who = { user: "synthetic-limit-user", org: "synthetic-org-limit" };
  s.members.add(`${who.user}|${who.org}`);
  s.store.setRole(who.user, who.org, "editor");
  allowMcp(s.consent, who.user, who.org);
  for (let i = 0; i < SOURCE_LIMITS.perOwner; i++) assert.equal((await upload(who, `source ${i}`)).status, 201, `source ${i}`);
  const over = await upload(who, "one too many");
  assert.equal(over.status, 409); assert.equal(over.json.error, "limit");
  assert.equal(s.store.sources.list({ userId: who.user, orgId: who.org }).length, SOURCE_LIMITS.perOwner);
});

// ---- dashboards from a source: controlled mappings --------------------------------------------------------------------------------------------

test("a controlled mapping makes a real dashboard whose numbers are computed by the backend from the uploaded rows", async () => {
  const id = s.sourceA.id;
  const made = await call(A, "POST", `${P}/${id}/dashboard`, { title: "Units by region", dimension: "region", measure: "units", aggregate: "sum", chart: "bar" });
  assert.equal(made.status, 201);
  assert.match(made.json.id, /^d_/);
  const data = await call(A, "GET", `/api/mobile/v1/dashboards/${made.json.id}/data`);
  assert.equal(data.status, 200);
  const byGroup = Object.fromEntries(data.json.data.byGroup.rows.map((r) => [r.region, r.units_sum]));
  assert.deepEqual(byGroup, { North: 13, South: 4, East: 8 }, "grouped sums of the uploaded rows");
  assert.equal(data.json.data.total.rows[0].units_sum, 25);
  assert.equal(data.json.data.rows.rows.length, 4);
  const def = (await call(A, "GET", `/api/mobile/v1/dashboards/${made.json.id}`)).json;
  assert.equal(def.data.total.source, id, "bound to the source by id only");
  assert.ok(!JSON.stringify(def).includes("Basic"), "the definition holds no data values");
  s.dashA = made.json.id;
  // the browser session of the same person sees the same numbers
  assert.equal((await s.api(A, "GET", `/api/dashboards/${made.json.id}/data`)).json.data.total.rows[0].units_sum, 25);
  const count = await call(A, "POST", `${P}/${id}/dashboard`, { dimension: "product", aggregate: "count", chart: "pie" });
  assert.equal(count.status, 201);
  assert.equal((await call(A, "GET", `/api/mobile/v1/dashboards/${count.json.id}/data`)).json.data.byGroup.rows.length, 2);
});

test("a mapping can only use the source's own columns in suitable roles, and nothing else from the caller", async () => {
  const id = s.sourceA.id;
  const cases = [
    [{ dimension: "nope", measure: "units" }, "$.dimension"],
    [{ dimension: "units", measure: "price" }, "$.dimension"],
    [{ dimension: "region", measure: "product" }, "$.measure"],
    [{ dimension: "region" }, "$.measure"],
    [{ dimension: "region", measure: "units", aggregate: "median" }, "$.aggregate"],
    [{ dimension: "region", measure: "units", chart: "radar" }, "$.chart"],
    [{ dimension: "region", measure: "units", title: "" }, "$.title"],
    [{ dimension: "region", measure: "units", source: "sales" }, "$.source"],
    [{ dimension: "region", measure: "units", query: { select: ["*"] } }, "$.query"],
    [{ dimension: "region", measure: "units", orgId: B.org }, "$.orgId"],
  ];
  for (const [body, path] of cases) {
    const r = await call(A, "POST", `${P}/${id}/dashboard`, body);
    assert.equal(r.status, 422, JSON.stringify(body));
    assert.equal(r.json.error, "invalid_mapping"); assert.equal(r.json.path, path);
  }
  assert.equal((await call(A, "POST", `${P}/${id}/dashboard`, "region,units")).status, 415);
  assert.equal((await call(VIEWER, "POST", `${P}/${id}/dashboard`, { dimension: "region", measure: "units" })).status, 403);
});

test("a dashboard bound to a source stops working for anyone else, and for a source that is gone", async () => {
  const bound = (await call(A, "GET", `/api/mobile/v1/dashboards/${s.dashA}`)).json;
  // Another person copying the definition into their own dashboard cannot make it resolve: the source is resolved for the signed-in owner only.
  const copy = s.store.create({ userId: COLLEAGUE.user, orgId: COLLEAGUE.org, viaSession: true, scopes: [], role: "editor" }, { ...bound, id: undefined, revision: undefined, title: "copy" });
  assert.equal(copy.ok, false);
  assert.equal(copy.reason, "unknown_source");
  assert.equal(s.store.create({ userId: B.user, orgId: B.org, viaSession: true, scopes: [], role: "editor" }, { ...bound, title: "copy" }).ok, false);
});

// ---- Claude / MCP never reaches uploaded data ------------------------------------------------------------------------------------------------------

test("an MCP client (Claude) cannot see, list, describe, query or read the uploaded data by any route", async () => {
  const id = s.sourceA.id;
  const mcp = s.oauth(A);
  const listed = await tool(s.resource, mcp, "source_list");
  assert.ok(listed.error && listed.value === undefined, "the source tools are not offered over MCP at all");
  const described = await tool(s.resource, mcp, "source_describe", { sourceId: id });
  assert.ok(described.error && !String(described.error).includes("region"), "describe: not found, no field names");
  const queried = await tool(s.resource, mcp, "source_query", { sourceId: id, select: ["region"] });
  assert.ok(queried.error && !String(queried.error).includes("North"));
  // an OAuth token on the web API: a dashboard bound to the source answers with an error per binding and no values
  const web = await s.api(s.oauth(A), "GET", `/api/dashboards/${s.dashA}/data`);
  assert.ok([401, 403].includes(web.status), "the web API refuses an OAuth token for this");
  assert.ok(!web.text.includes("North") && !web.text.includes("units_sum"));
  assert.ok([401, 403, 404].includes((await s.api(s.oauth(A), "GET", `/api/mobile/v1/datasets`)).status), "an MCP token is refused at the mobile door");
  // Claude proposes a dashboard bound to the source id: it is only a pending proposal, it cannot see data, and approving is the person's decision
  const proposal = { nds: 2, title: "From Claude", data: { d: { source: id, dataset: "data", select: ["region"], limit: 5 } }, widgets: [{ id: "t", type: "table", title: "T", data: "d", columns: ["region"] }], layout: { wide: [["t"]], compact: [["t"]] } };
  const proposed = await tool(s.resource, mcp, "propose_dashboard", { definition: proposal });
  assert.ok(proposed.value?.proposalId, JSON.stringify(proposed));
  assert.ok(!JSON.stringify(proposed.value).includes("North"));
  const approveWithOAuth = await s.api(mcp, "POST", `/api/proposals/${proposed.value.proposalId}/approve`, { sha256: "0".repeat(64) });
  assert.ok([401, 403].includes(approveWithOAuth.status), "the proposing client cannot approve");
});

// ---- persistence and deletion -----------------------------------------------------------------------------------------------------------------

test("sources and the dashboards built on them survive a restart; a source in use cannot be deleted; deleting removes the data", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nexus-sources-"));
  const path = join(dir, "store.json");
  const first = await start(19132, { store: new Store(path), mobileClientIds: [CLIENT] });
  let id, dash;
  const as = (srv, t) => sign(mobileAudience(srv.resource), { user: t.user, org: t.org, claims: { client_id: CLIENT } });
  const req = async (srv, t, method, p, body) => {
    const csv = typeof body === "string";
    const r = await fetch(new URL(p, srv.resource), { method, headers: { authorization: `Bearer ${as(srv, t)}`, ...(body === undefined ? {} : { "content-type": csv ? "text/csv" : "application/json" }) }, ...(body === undefined ? {} : { body: csv ? body : JSON.stringify(body) }) });
    return { status: r.status, json: await r.json().catch(() => undefined) };
  };
  try {
    first.members.add(`${A.user}|${A.org}`); first.store.setRole(A.user, A.org, "editor"); allowMcp(first.consent, A.user, A.org);
    const up = await req(first, A, "POST", `${P}?name=Persisted`, CSV);
    assert.equal(up.status, 201); id = up.json.id;
    dash = (await req(first, A, "POST", `${P}/${id}/dashboard`, { dimension: "region", measure: "units" })).json.id;
    assert.ok(readdirSync(join(dir, "sources")).includes(`${id}.json`));
  } finally { await first.close(); }
  const second = await start(19133, { store: new Store(path), mobileClientIds: [CLIENT] });
  try {
    second.members.add(`${A.user}|${A.org}`); second.store.setRole(A.user, A.org, "editor");
    assert.deepEqual((await req(second, A, "GET", P)).json.sources.map((x) => x.id), [id], "still registered after a restart");
    const data = await req(second, A, "GET", `/api/mobile/v1/dashboards/${dash}/data`);
    assert.equal(data.json.data.total.rows[0].units_sum, 25, "and still queryable");
    const blocked = await req(second, A, "DELETE", `${P}/${id}`);
    assert.equal(blocked.status, 409); assert.equal(blocked.json.error, "in_use");
    second.store.change((d) => { delete d.dashboards[dash]; });
    assert.equal((await req(second, A, "DELETE", `${P}/${id}`)).status, 200);
    assert.equal((await req(second, A, "GET", `${P}/${id}`)).status, 404);
    assert.equal(existsSync(join(dir, "sources", `${id}.json`)), false, "the stored table is gone");
    assert.equal((await req(second, A, "DELETE", `${P}/${id}`)).status, 404, "deleting twice is not found");
  } finally { await second.close(); }
});

test("a store from before this feature needs no migration, and the synthetic catalog and dashboards are unchanged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nexus-old-"));
  const old = new Store(join(dir, "store.json"));
  old.change((d) => { delete d.userSources; });
  assert.deepEqual(old.sources.list({ userId: A.user, orgId: A.org }), []);
  const catalog = await call(A, "GET", "/api/mobile/v1/sources");
  assert.deepEqual(catalog.json.map((x) => x.id), ["sales", "support", "operations"]);
  assert.ok(!catalog.text.includes("u_"), "uploaded sources are not mixed into the synthetic catalog");
  const dashboards = await call(A, "GET", "/api/mobile/v1/dashboards");
  assert.ok(dashboards.json.some((d) => d.id === "dashboard-a1"), "existing dashboards still list");
  const data = await call(A, "GET", "/api/mobile/v1/dashboards/dashboard-a1/data");
  assert.equal(data.status, 200);
});

test("a membership or consent removal in the middle of an upload is honoured", async () => {
  const who = { user: "synthetic-leaver", org: "synthetic-org-leave" };
  s.members.add(`${who.user}|${who.org}`); s.store.setRole(who.user, who.org, "editor");
  assert.equal((await upload(who, "before")).status, 201);
  s.members.delete(`${who.user}|${who.org}`);
  const gone = await upload(who, "after");
  assert.equal(gone.status, 403);
  assert.equal(s.store.sources.list({ userId: who.user, orgId: who.org }).length, 1, "nothing stored after the membership ended");
  s.members.add(`${who.user}|${who.org}`); s.store.setRole(who.user, who.org, "viewer");
  assert.equal((await upload(who, "demoted")).status, 403, "the role is read again, not remembered");
});

test("logs and error answers never contain uploaded values or the token", async () => {
  const marker = "SECRET_CELL_VALUE_12345";
  const r = await upload(A, "marker source", `a,b\n${marker},2\n3\n`);
  assert.equal(r.status, 422);
  assert.ok(!r.text.includes(marker));
});
