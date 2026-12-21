// The SessionHub on its own, with fake streams. These tests do not use HTTP, so they hold even if the routes around the hub were wrong.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { SCOPE_READ, SCOPE_WRITE } from "../src/config.mjs";
import { SessionHub } from "../src/sessions.mjs";

// The hub's own timers are unref'd (the HTTP server keeps the real process alive), so the tests hold the loop open.
const keepAlive = setInterval(() => {}, 1000);
after(() => clearInterval(keepAlive));
const TAB_A = "A".repeat(22), TAB_B = "B".repeat(22), TAB_C = "C".repeat(22);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stream = () => { const s = { sent: [], ended: 0, send: (o) => s.sent.push(o), end: () => { s.ended++; } }; return s; };
const actor = (extra = {}) => ({ userId: "u1", orgId: "o1", scopes: [SCOPE_READ, SCOPE_WRITE], role: "editor", ...extra });
const dest = (extra = {}) => ({ id: "dst_a", orgId: "o1", ownerId: "u1", definition: { name: "Sales" }, ...extra });
const ident = (tabId = TAB_A, userId = "u1", orgId = "o1") => ({ userId, orgId, tabId });
const hubOf = (options = {}) => { const hub = new SessionHub({ commandTtlMs: 5000, ...options }); return Object.assign(hub, { done: () => hub.close() }); };
const plug = (hub, id = ident(), closeAt = Date.now() + 60000) => { const s = stream(); const r = hub.connect(id, s, { closeAt }); assert.ok(r.ok); return { s, ...r }; };
const cmds = (s) => s.sent.filter((e) => e.type === "command");
const open = (hub, a = actor(), d = dest()) => hub.issue(a, { type: "open", destinationId: "dst_a" }, { destination: d });
const goodOpen = { ok: true, view: "destination", destinationId: "dst_a", frame: "loaded", rendered: true };

test("with no tab connected, nothing can be sent and the answer is no_active_session", async () => {
  const hub = hubOf();
  assert.deepEqual(hub.status("u1", "o1"), { tabs: 0, active: null });
  const r = await open(hub);
  assert.equal(r.ok, false); assert.equal(r.code, "no_active_session"); assert.match(r.message, /Enable Claude Link/);
  hub.done();
});

test("one connected tab receives exactly the command it was sent, and success needs its confirmation", async () => {
  const hub = hubOf(); const { s } = plug(hub);
  let settled = false;
  const p = open(hub).then((r) => { settled = true; return r; });
  await sleep(50);
  assert.equal(cmds(s).length, 1);
  const c = cmds(s)[0];
  assert.deepEqual(Object.keys(c).sort(), ["command", "destinationId", "id", "ttlMs", "type"]);
  assert.equal(c.command, "open"); assert.equal(c.destinationId, "dst_a");
  assert.ok(!JSON.stringify(c).includes("http"), "no address in a command");
  assert.equal(settled, false, "delivery alone is not success");
  assert.deepEqual(hub.ack(ident(), c.id, goodOpen), { ok: true });
  const r = await p;
  assert.deepEqual({ ...r, documentVisible: undefined, lastReportedSecondsAgo: undefined }, { ok: true, view: "destination", destinationId: "dst_a", name: "Sales", frame: "loaded", contentVerified: false, documentVisible: undefined, lastReportedSecondsAgo: undefined });
  assert.equal(r.tabVisible, undefined, "the old field name is gone");
  hub.done();
});

test("two tabs for the same user and organization: nothing is sent to either", async () => {
  const hub = hubOf(); const a = plug(hub, ident(TAB_A)); const b = plug(hub, ident(TAB_B));
  assert.equal(hub.status("u1", "o1").tabs, 2);
  assert.equal(hub.status("u1", "o1").active, null, "no single active tab to report");
  const r = await open(hub);
  assert.equal(r.code, "multiple_active_sessions"); assert.equal(r.tabs, 2);
  assert.equal(cmds(a.s).length + cmds(b.s).length, 0);
  b.detach(); // the second tab goes away: the first is now unambiguous
  assert.equal(hub.status("u1", "o1").tabs, 1);
  const p = open(hub); await sleep(30);
  assert.equal(cmds(a.s).length, 1);
  hub.ack(ident(TAB_A), cmds(a.s)[0].id, goodOpen);
  assert.equal((await p).ok, true);
  hub.done();
});

test("tabs of another user or another organization are never eligible", async () => {
  const hub = hubOf(); const other = plug(hub, ident(TAB_A, "u2", "o1")); const otherOrg = plug(hub, ident(TAB_B, "u1", "o2"));
  assert.equal(hub.status("u1", "o1").tabs, 0);
  assert.equal((await open(hub)).code, "no_active_session");
  assert.equal(cmds(other.s).length + cmds(otherOrg.s).length, 0);
  assert.equal(hub.status("u2", "o1").tabs, 1, "each sees only their own");
  hub.done();
});

test("the hub re-checks scope, role, ownership and the shape of the command by itself", async () => {
  const hub = hubOf(); const { s } = plug(hub);
  const refused = [
    ["no write scope", open(hub, actor({ scopes: [SCOPE_READ] })), "forbidden"],
    ["no scopes", open(hub, actor({ scopes: [] })), "forbidden"],
    ["viewer role", open(hub, actor({ role: "viewer" })), "forbidden"],
    ["no role", open(hub, actor({ role: undefined })), "forbidden"],
    ["no actor", open(hub, null), "forbidden"],
    ["no org", open(hub, actor({ orgId: undefined })), "forbidden"],
    ["another owner's destination", open(hub, actor(), dest({ ownerId: "u2" })), "not_found"],
    ["another organization's destination", open(hub, actor(), dest({ orgId: "o2" })), "not_found"],
    ["no destination found", open(hub, actor(), null), "not_found"],
    ["destination of a different id", open(hub, actor(), dest({ id: "dst_other" })), "not_found"],
    ["unknown command type", hub.issue(actor(), { type: "eval" }), "invalid"],
    ["open without an id", hub.issue(actor(), { type: "open" }, { destination: dest() }), "invalid"],
    ["an id that is a path", hub.issue(actor(), { type: "open", destinationId: "../x" }, { destination: dest({ id: "../x" }) }), "invalid"],
    ["an address as the id", hub.issue(actor(), { type: "open", destinationId: "https://evil.example" }, { destination: dest() }), "invalid"],
    ["home with a destination", hub.issue(actor(), { type: "home", destinationId: "dst_a" }), "invalid"],
  ];
  for (const [name, promise, code] of refused) assert.equal((await promise).code, code, name);
  assert.equal(cmds(s).length, 0, "no refused command reached the tab");
  hub.done();
});

test("a command is answered once, only by its own tab, user and organization, and only while valid", async () => {
  const hub = hubOf(); const { s } = plug(hub);
  const p = open(hub); await sleep(30);
  const id = cmds(s)[0].id;
  for (const [who, why] of [[ident(TAB_B), "another tab"], [ident(TAB_A, "u2"), "another user"], [ident(TAB_A, "u1", "o2"), "another organization"]]) assert.equal(hub.ack(who, id, goodOpen).status, 404, why);
  assert.equal(hub.ack(ident(), "does-not-exist-1234567890", goodOpen).status, 404);
  assert.equal(hub.ack(ident(), 5, goodOpen).status, 404);
  assert.equal(hub.ack(ident(), id, goodOpen).ok, true);
  assert.equal(hub.ack(ident(), id, goodOpen).status, 409, "replay");
  assert.equal((await p).ok, true);
  hub.done();
});

test("what the tab reports must match what was asked; anything else is a failure", async () => {
  const hub = hubOf(); const { s } = plug(hub);
  const attempt = async (spec, report) => { const p = hub.issue(actor(), spec, { destination: dest() }); await sleep(20); const c = cmds(s).at(-1); hub.ack(ident(), c.id, report); return p; };
  const open = { type: "open", destinationId: "dst_a" };
  assert.equal((await attempt(open, { ok: true, view: "home", destinationId: "dst_a", rendered: true })).code, "unexpected_result");
  assert.equal((await attempt(open, { ok: true, view: "destination", destinationId: "dst_other", rendered: true })).code, "unexpected_result");
  assert.equal((await attempt(open, { ok: true, view: "destination", destinationId: "dst_a" })).code, "unexpected_result", "must say it rendered");
  assert.equal((await attempt(open, { ok: true, view: "javascript:x", destinationId: "dst_a", rendered: true })).code, "unexpected_result");
  const no = await attempt(open, { ok: false, error: "not_found" });
  assert.equal(no.code, "rejected_by_browser"); assert.equal(no.reason, "not_found");
  assert.equal((await attempt(open, { ok: false, error: "made up <script>" })).reason, "render_failed", "unknown reasons are not passed on");
  for (const junk of [null, "ok", 5, [], {}]) assert.equal((await attempt(open, junk)).ok, false);
  const forced = await attempt(open, { ok: true, view: "destination", destinationId: "dst_a", frame: "loaded", rendered: true, contentVerified: true, embedded: true });
  assert.equal(forced.ok, true); assert.equal(forced.contentVerified, false, "Nexus never verifies a site's content, whatever a tab claims"); assert.equal(forced.embedded, undefined);
  for (const [claimed, expected] of [["timeout", "timeout"], ["window_mode", "window_mode"], ["error", "error"], [undefined, "error"], ["rendered", "error"], ["<script>", "error"], [5, "error"]]) {
    const r = await attempt(open, { ok: true, view: "destination", destinationId: "dst_a", frame: claimed, rendered: true });
    assert.equal(r.frame, expected, `a reported frame state of ${String(claimed)}`);
  }
  assert.equal((await attempt({ type: "home" }, { ok: true, view: "home", frame: "loaded", rendered: true })).frame, undefined, "home has no frame");
  assert.equal((await attempt({ type: "home" }, { ok: true, view: "home", rendered: true })).ok, true);
  assert.equal((await attempt({ type: "home" }, { ok: true, view: "destination", rendered: true })).code, "unexpected_result");
  assert.equal((await attempt({ type: "back" }, { ok: false, error: "no_history" })).reason, "no_history");
  assert.equal((await attempt({ type: "back" }, { ok: true, view: "dashboard", rendered: true })).view, "dashboard");
  hub.done();
});

test("commands go one at a time per tab, in order; a command that was never delivered cannot be answered", async () => {
  const hub = hubOf(); const { s } = plug(hub);
  const p1 = open(hub), p2 = hub.issue(actor(), { type: "home" });
  await sleep(30);
  assert.equal(cmds(s).length, 1, "only the first is delivered");
  const [c1] = cmds(s);
  assert.equal(hub.ack(ident(), c1.id, goodOpen).ok, true);
  await sleep(30);
  assert.equal(cmds(s).length, 2);
  const c2 = cmds(s)[1];
  assert.equal(c2.command, "home");
  assert.equal((await p1).ok, true);
  assert.equal(hub.ack(ident(), c2.id, { ok: true, view: "home", rendered: true }).ok, true);
  assert.equal((await p2).ok, true);
  hub.done();
});

test("a queued command that was never delivered answers 409 to an early acknowledgement", async () => {
  const hub = hubOf(); const { s } = plug(hub);
  open(hub); const p2 = hub.issue(actor(), { type: "home" });
  await sleep(30);
  const queued = [...hub.commands.values()].find((c) => c.state === "queued");
  assert.ok(queued);
  assert.equal(hub.ack(ident(), queued.id, { ok: true, view: "home", rendered: true }).status, 409);
  hub.ack(ident(), cmds(s)[0].id, goodOpen);
  await sleep(30);
  hub.ack(ident(), cmds(s)[1].id, { ok: true, view: "home", rendered: true });
  assert.equal((await p2).ok, true);
  hub.done();
});

test("silence is never success: an unanswered command ends as unconfirmed, and a late answer is refused", async () => {
  const hub = hubOf({ commandTtlMs: 120 }); const { s } = plug(hub);
  const p1 = open(hub), p2 = hub.issue(actor(), { type: "home" });
  await sleep(30);
  const first = cmds(s)[0];
  const r1 = await p1;
  assert.equal(r1.ok, false); assert.equal(r1.code, "unconfirmed"); assert.equal(r1.delivered, true);
  const r2 = await p2;
  assert.equal(r2.code, "unconfirmed");
  assert.equal(hub.ack(ident(), first.id, goodOpen).status, 410, "answer after expiry");
  assert.equal(cmds(s).every((c) => c.id === first.id || c.ttlMs <= 120), true);
  hub.done();
});

test("turning the link off, or losing the stream, removes the tab at once and fails what was waiting", async () => {
  const hub = hubOf();
  let link = plug(hub);
  let p = open(hub); await sleep(20);
  assert.equal(hub.disconnect(ident()), true);
  assert.equal((await p).code, "session_disconnected");
  assert.equal(hub.status("u1", "o1").tabs, 0);
  assert.ok(link.s.sent.some((e) => e.type === "bye") && link.s.ended >= 1);
  assert.equal(hub.disconnect(ident()), false, "already off");

  link = plug(hub);
  p = open(hub); await sleep(20);
  link.detach(); // the browser closed the stream without saying anything
  assert.equal(hub.status("u1", "o1").tabs, 0, "gone immediately, not after a timeout");
  assert.equal((await p).code, "session_disconnected");
  assert.equal((await open(hub)).code, "no_active_session");
  hub.done();
});

test("before its session token expires a stream is ended with 'reconnect'; the tab keeps its place only briefly", async () => {
  let t = 10_000;
  const hub = hubOf({ now: () => t, reconnectGraceMs: 500 });
  const first = plug(hub, ident(), t + 30);
  await sleep(80);
  assert.ok(first.s.sent.some((e) => e.type === "reconnect"));
  assert.equal(first.s.ended, 1);
  first.detach();
  assert.equal(hub.status("u1", "o1").tabs, 1, "still the same tab during the short grace period");
  // A command issued in the gap waits and is delivered when the tab is back.
  const p = open(hub);
  const second = plug(hub, ident(), t + 60000);
  await sleep(20);
  assert.equal(cmds(second.s).length, 1);
  assert.equal(hub.status("u1", "o1").tabs, 1, "reconnecting does not count as a second tab");
  hub.ack(ident(), cmds(second.s)[0].id, goodOpen);
  assert.equal((await p).ok, true);

  // A tab that does not come back within the grace period is gone.
  const third = plug(hub, ident(TAB_C), t + 30);
  await sleep(80); third.detach();
  t += 1000; hub.tick();
  assert.equal(hub.eligible("u1", "o1").length, 1);
  hub.done();
});

test("limits: five tabs per user, queue length, and commands per minute", async () => {
  const hub = hubOf({ maxTabsPerUser: 2, maxQueued: 2, maxPerMinute: 4 });
  plug(hub, ident(TAB_A, "u9", "o1"));
  const again = stream(); assert.ok(hub.connect(ident(TAB_A, "u9", "o1"), again, { closeAt: Date.now() + 60000 }).ok, "the same tab reconnecting is not a new tab");
  plug(hub, ident(TAB_B, "u9", "o1"));
  const refused = hub.connect(ident(TAB_C, "u9", "o1"), stream(), { closeAt: Date.now() + 60000 });
  assert.equal(refused.ok, false); assert.equal(refused.code, "too_many_tabs");
  assert.equal(hub.connect(ident("short"), stream(), { closeAt: 0 }).code, "invalid", "malformed tab id");
  const solo = hubOf({ maxQueued: 2, maxPerMinute: 4 });
  plug(solo);
  const results = [];
  for (let i = 0; i < 4; i++) results.push(await Promise.race([solo.issue(actor(), { type: "home" }), sleep(20).then(() => "waiting")]));
  assert.deepEqual(results.map((r) => r.code ?? r), ["waiting", "waiting", "busy", "busy"]);
  assert.equal((await solo.issue(actor(), { type: "home" })).code, "rate_limited");
  assert.equal((await solo.issue(actor({ userId: "u2" }), { type: "home" })).code, "no_active_session", "the limit is per user");
  hub.done(); solo.done();
});

test("state updates are sanitized and ignored for a tab that is not connected", () => {
  const hub = hubOf();
  assert.equal(hub.update(ident(), { visible: true }), false);
  plug(hub);
  assert.equal(hub.update(ident(), { visible: false, view: { kind: "destination", id: "dst_a" } }), true);
  assert.deepEqual(hub.status("u1", "o1").active.view, { kind: "destination", id: "dst_a" });
  assert.equal(hub.status("u1", "o1").active.documentVisible, false);
  assert.equal(hub.status("u1", "o1").active.visible, undefined, "the old field name is gone");
  hub.update(ident(), { view: { kind: "<script>", id: "x" } });
  assert.deepEqual(hub.status("u1", "o1").active.view, { kind: "destination", id: "dst_a" }, "an unknown view kind is ignored");
  hub.update(ident(), { view: { kind: "home", id: "../x" } });
  assert.deepEqual(hub.status("u1", "o1").active.view, { kind: "home" }, "an invalid id is dropped");
  assert.equal(hub.update(ident(TAB_B), { visible: true }), false, "another tab's state cannot be set");
  hub.done();
});

test("a tab-side deadline is unconfirmed, a delayed answer before the deadline still succeeds, a real rejection stays a rejection", async () => {
  const hub = hubOf(); const { s } = plug(hub);
  // 1. the tab ran out of its own time: not a rejection
  const p1 = open(hub); await sleep(30);
  hub.ack(ident(), cmds(s)[0].id, { ok: false, error: "tab_deadline" });
  const r1 = await p1;
  assert.equal(r1.ok, false); assert.equal(r1.code, "unconfirmed"); assert.equal(r1.delivered, true); assert.match(r1.message, /not known/);
  // 2. a slow site: the tab answers late but inside the command's life, with the frame state it observed
  const p2 = open(hub); await sleep(30);
  await sleep(300);
  hub.ack(ident(), cmds(s)[1].id, { ...goodOpen, frame: "timeout" });
  const r2 = await p2;
  assert.equal(r2.ok, true); assert.equal(r2.frame, "timeout"); assert.equal(r2.contentVerified, false);
  // 3. a genuine rejection keeps its code and reason
  const p3 = open(hub); await sleep(30);
  hub.ack(ident(), cmds(s)[2].id, { ok: false, error: "render_failed" });
  const r3 = await p3;
  assert.equal(r3.code, "rejected_by_browser"); assert.equal(r3.reason, "render_failed");
  hub.done();
});

test("silence from the tab ends as unconfirmed (not a rejection) and the default command life leaves room for the tab's own limits", async () => {
  assert.ok(new SessionHub().commandTtlMs >= 20000);
  const hub = hubOf({ commandTtlMs: 150 }); plug(hub);
  const r = await open(hub);
  assert.equal(r.code, "unconfirmed");
  hub.done();
});

test("documentVisible and lastReportedSecondsAgo: unknown until the tab reports, then what it reported, and never a condition for navigation", async () => {
  let t = 1_000_000; const hub = new SessionHub({ commandTtlMs: 5000, now: () => t });
  const { s } = plug(hub);
  assert.deepEqual({ v: hub.status("u1", "o1").active.documentVisible, a: hub.status("u1", "o1").active.lastReportedSecondsAgo }, { v: null, a: null }, "nothing is claimed before the tab reports");
  hub.update(ident(), { visible: false, view: { kind: "home" } });
  t += 7000;
  const st = hub.status("u1", "o1").active;
  assert.equal(st.documentVisible, false); assert.equal(st.lastReportedSecondsAgo, 7);
  assert.equal(st.visible, undefined); assert.equal(st.lastSeenSecondsAgo, undefined);
  const p = open(hub); await sleep(30);
  assert.equal(cmds(s).length, 1, "a hidden document still receives the command");
  hub.ack(ident(), cmds(s)[0].id, goodOpen);
  const r = await p;
  assert.equal(r.ok, true); assert.equal(r.documentVisible, false); assert.equal(r.lastReportedSecondsAgo, 7);
  hub.close();
});
