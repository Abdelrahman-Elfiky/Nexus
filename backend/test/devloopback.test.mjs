// OFFLINE: the development-only exception for plain-http loopback destinations, and the proof that production refuses it.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { sign, start } from "./helpers.mjs";
import { createApp } from "../src/app.mjs";
import { checkUrl, devLoopbackAllowed } from "../src/destinations.mjs";
import { Store } from "../src/store.mjs";

let prod, dev, origin;
const session = (s, user = "user_alice", org = "org_a") => sign(s.resource, { user, header: { typ: "JWT", cat: "cl_B7d4PD111AAA" },
  claims: { aud: undefined, org_id: undefined, scope: undefined, client_id: undefined, azp: new URL(s.resource).origin, sid: "sess_test", o: { id: org } } });
const post = (s, url, extra = {}) => fetch(new URL("/api/destinations", s.resource), { method: "POST", headers: { authorization: `Bearer ${session(s)}`, "content-type": "application/json" }, body: JSON.stringify({ name: `T ${Math.random()}`, url, ...extra }) }).then(async (r) => ({ status: r.status, body: await r.json() }));

before(async () => { prod = await start(18911); dev = await start(18912, { devLoopback: true }); origin = new URL(dev.resource).origin; });
after(async () => { await prod.close(); await dev.close(); for (const x of [prod, dev]) rmSync(x.dir, { recursive: true, force: true }); });

const LOOPBACK = ["http://localhost:8801", "http://127.0.0.1:8801/page?x=1", "http://[::1]:8801", "http://localhost:8801/"];
const NOT_LOOPBACK = ["http://example.com:8801", "http://10.0.0.5:8801", "http://192.168.1.2:8801", "http://172.16.0.1:8801", "http://169.254.169.254:80", "http://0.0.0.0:8801", "http://127.0.0.2:8801",
  "http://127.1:8801", "http://2130706433:8801", "http://0x7f.0.0.1:8801", "http://[::ffff:127.0.0.1]:8801", "http://[::2]:8801", "http://localhost.example.com:8801", "http://127.0.0.1.example.com:8801",
  "http://foo.localhost:8801", "http://user:pass@127.0.0.1:8801", "http://127.0.0.1", "http://localhost", "ftp://127.0.0.1:8801", "file:///C:/x", "javascript:alert(1)", "http://127.0.0.1:8801\\@evil.com", "http://127.0.0.1 :8801",
  "https://localhost:8801", "https://127.0.0.1:8801", "HTTP://EXAMPLE.COM"];

test("production configuration refuses every plain-http and loopback address", async () => {
  for (const url of [...LOOPBACK, ...NOT_LOOPBACK]) {
    const r = await post(prod, url);
    assert.equal(r.status, 400, url); assert.equal(r.body.path, "$.url", url);
  }
  assert.equal((await post(prod, "https://sales.example.com")).status, 201, "a normal https address still works");
  assert.equal(checkUrl("http://127.0.0.1:8801").ok, false);
  assert.equal(checkUrl("http://127.0.0.1:8801", {}).ok, false);
  assert.equal(checkUrl("http://127.0.0.1:8801", { devLoopback: "true" }).ok, false, "only the boolean true enables it");
  assert.equal(checkUrl("http://127.0.0.1:8801", { devLoopback: 1 }).ok, false);
});

test("a server cannot be started in development-loopback mode in production, or away from a loopback address", () => {
  const base = { verify: async () => ({ ok: false }), isMember: async () => false, store: new Store(`${dev.dir}/other.json`), issuer: "https://i.example" };
  const noop = (opts) => () => createApp({ ...base, ...opts });
  assert.throws(noop({ resource: "http://localhost:8787/mcp", devLoopback: true, env: { NODE_ENV: "production" } }), /development on a loopback address only/);
  assert.throws(noop({ resource: "https://nexus.example.com/mcp", devLoopback: true, env: {} }), /development on a loopback address only/);
  assert.throws(noop({ resource: "http://192.168.1.5:8787/mcp", devLoopback: true, env: {} }), /development on a loopback address only/);
  assert.throws(noop({ resource: "http://localhost.example.com:8787/mcp", devLoopback: true, env: {} }), /development on a loopback address only/);
  assert.doesNotThrow(noop({ resource: "http://localhost:8787/mcp", devLoopback: true, env: {} }));
  assert.doesNotThrow(noop({ resource: "http://127.0.0.1:8787/mcp", devLoopback: true, env: { NODE_ENV: "development" } }));
  assert.doesNotThrow(noop({ resource: "https://nexus.example.com/mcp", devLoopback: false, env: { NODE_ENV: "production" } }), "off is always fine");
  assert.equal(devLoopbackAllowed({ resource: "http://localhost:8787/mcp", env: { NODE_ENV: "production" } }), false);
  assert.equal(devLoopbackAllowed({ resource: "not a url", env: {} }), false);
  assert.equal(devLoopbackAllowed({ resource: "http://localhost:8787/mcp", env: { NODE_ENV: "test" } }), true);
});

test("the real server only turns the switch on from an explicit environment variable, and passes nothing else", async () => {
  const { readFileSync } = await import("node:fs");
  const server = readFileSync(new URL("../src/server.mjs", import.meta.url), "utf8");
  assert.match(server, /devLoopback: process\.env\.NEXUS_DEV_LOOPBACK === "1"/);
  assert.equal((server.match(/devLoopback/g) ?? []).length, 1);
});

test("development mode accepts exactly localhost, 127.0.0.1 and [::1] over http with a port, and nothing else", async () => {
  for (const url of LOOPBACK) {
    const r = await post(dev, url);
    assert.equal(r.status, 201, `${url} -> ${JSON.stringify(r.body).slice(0, 100)}`);
    assert.match(r.body.origin, /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):8801$/);
  }
  for (const url of NOT_LOOPBACK) {
    const r = await post(dev, url);
    assert.equal(r.status, 400, url);
  }
  assert.equal((await post(dev, "https://sales.example.com")).status, 201, "https still works in development");
  assert.equal((await post(dev, "https://localhost:8801")).status, 400, "https to a private name stays refused");
});

test("a development address registered earlier is not framed when the same store is served in production", async () => {
  const made = await post(dev, "http://127.0.0.1:8801/stored");
  assert.equal(made.status, 201);
  const sharing = await start(18913, { store: dev.store }); // same data, production settings
  try {
    const t = await fetch(new URL(`/api/destinations/${made.body.id}/view`, sharing.resource), { method: "POST", headers: { authorization: `Bearer ${session(sharing)}` } });
    assert.equal(t.status, 422); assert.equal((await t.json()).error, "not_allowed");
    const ok = await fetch(new URL(`/api/destinations/${made.body.id}/view`, dev.resource), { method: "POST", headers: { authorization: `Bearer ${session(dev)}` } });
    assert.equal(ok.status, 200);
    const page = await fetch(new URL((await ok.json()).src, dev.resource));
    assert.equal(page.headers.get("content-security-policy"), "default-src 'none'; script-src 'self'; style-src 'self'; frame-src http://127.0.0.1:8801; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
  } finally { await sharing.close(); rmSync(sharing.dir, { recursive: true, force: true }); }
});

test("even in development, Nexus will not frame itself", async () => {
  const own = await post(dev, `http://localhost:18912/app/`);
  assert.equal(own.status, 201, "registering is allowed (it is a loopback address)");
  const t = await fetch(new URL(`/api/destinations/${own.body.id}/view`, dev.resource), { method: "POST", headers: { authorization: `Bearer ${session(dev)}` } });
  assert.equal(t.status, 422); assert.equal((await t.json()).error, "same_origin");
});
