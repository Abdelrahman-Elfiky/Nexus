import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { issuerFromPublishableKey } from "../src/config.mjs";
import { keys, sign, start, ISSUER, PK } from "./helpers.mjs";

let s;
before(async () => { s = await start(18901); });
after(async () => { await s.close(); rmSync(s.dir, { recursive: true, force: true }); });
const check = (token) => s.verify(`Bearer ${token}`);
const now = () => Math.floor(Date.now() / 1000);

test("a correct token is accepted and yields the principal", async () => {
  const v = await check(sign(s.resource));
  assert.equal(v.ok, true, v.reason);
  assert.equal(v.principal.userId, "user_alice");
  assert.equal(v.principal.orgId, "org_a");
  assert.ok(v.principal.scopes.includes("nexus:dashboards.read"));
});
test("audience: wrong and missing are refused", async () => {
  assert.equal((await check(sign(`${s.resource}-other`))).ok, false);
  assert.equal((await check(sign(s.resource, { claims: { aud: undefined } }))).ok, false);
});
test("issuer: wrong and missing are refused by our own check", async () => {
  assert.equal((await check(sign(s.resource, { claims: { iss: "https://evil.clerk.accounts.dev" } }))).reason, "wrong issuer");
  assert.equal((await check(sign(s.resource, { claims: { iss: undefined } }))).ok, false);
});
test("expired, not yet valid and without expiry are refused", async () => {
  assert.equal((await check(sign(s.resource, { claims: { exp: now() - 60 } }))).ok, false);
  assert.equal((await check(sign(s.resource, { claims: { nbf: now() + 600 } }))).ok, false);
  assert.equal((await check(sign(s.resource, { claims: { exp: undefined } }))).ok, false);
});
test("signature, algorithm and type", async () => {
  assert.equal((await check(sign(s.resource, { key: keys().privateKey }))).ok, false);
  const [h, , sig] = sign(s.resource).split(".");
  const forged = Buffer.from(JSON.stringify({ iss: ISSUER, sub: "user_bob", aud: s.resource, exp: now() + 600 })).toString("base64url");
  assert.equal((await check(`${h}.${forged}.${sig}`)).ok, false);
  const none = `${Buffer.from('{"alg":"none","typ":"at+jwt"}').toString("base64url")}.${forged}.`;
  assert.equal((await check(none)).ok, false);
  assert.equal((await check(sign(s.resource, { header: { typ: "JWT" } }))).ok, false, "a session-style token is not an access token");
  assert.equal((await check("junk")).ok, false);
  assert.equal((await s.verify(undefined)).ok, false);
});
test("only development keys are accepted", () => {
  assert.equal(issuerFromPublishableKey(PK), ISSUER);
  assert.throws(() => issuerFromPublishableKey(`pk_live_${PK.slice(8)}`));
  assert.throws(() => issuerFromPublishableKey(`pk_test_${Buffer.from("clerk.example.com$").toString("base64")}`));
});
