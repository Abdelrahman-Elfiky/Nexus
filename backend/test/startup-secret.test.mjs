// The server's secret boundary, exercised in a throw-away copy of the application under .state/. The copy has its own
// secrets/ folder, so the developer's real secret is never read or needed, and every secret here is synthetic.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { ROOT } from "../src/config.mjs";
import { protect } from "../src/dpapi.mjs";
import { PK } from "./helpers.mjs";

let dir, secretFile;
before(() => {
  mkdirSync(`${ROOT}.state`, { recursive: true });
  dir = mkdtempSync(`${ROOT}.state/secret-boundary-`);
  secretFile = `${dir}/secrets/clerk-secret.dpapi`;
  for (const part of ["src", "vendor/documents.js", "vendor/schema.js", "vendor/nexus", "vendor/dashboard.schema.json", "vendor/workspace.schema.json", "vendor/query.schema.json"]) cpSync(`${ROOT}${part}`, `${dir}/${part}`, { recursive: true });
  writeFileSync(`${dir}/config.json`, JSON.stringify({ publishableKey: PK, scriptClientId: "client_test", port: 18921 }));
  mkdirSync(`${dir}/secrets`);
});
after(() => { rmSync(dir, { recursive: true, force: true }); });

// The real server entry point. It must end on its own, before it listens.
const startServer = () => spawnSync(process.execPath, [`${dir}/src/server.mjs`], { cwd: dir, encoding: "utf8", timeout: 120000 });
const refused = (run, why) => {
  assert.equal(run.signal, null, "it exited by itself");
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, why);
  assert.doesNotMatch(run.stdout, /listening/);
};
const secretModule = () => import(pathToFileURL(`${dir}/src/secret.mjs`).href);

test("production startup is refused when the secret is missing: no default, no listener", async () => {
  refused(startServer(), /ENOENT[\s\S]*clerk-secret\.dpapi/);
  const { clerkSecretKey } = await secretModule();
  assert.throws(() => clerkSecretKey(), { code: "ENOENT" });
});

test("a stored secret that is not a Clerk development key is refused, and is not printed", async () => {
  writeFileSync(secretFile, protect("sk_live_SYNTHETIC_not_a_real_key"));
  const run = startServer();
  refused(run, /not a Clerk development key/);
  assert.doesNotMatch(run.stdout + run.stderr, /SYNTHETIC_not_a_real_key/);
  const { clerkSecretKey } = await secretModule();
  assert.throws(() => clerkSecretKey(), /not a Clerk development key/);
});

test("synthetic test material loads through the real protected-file path", async () => {
  writeFileSync(secretFile, protect("sk_test_SYNTHETIC_offline_only"));
  const { clerkSecretKey } = await secretModule();
  assert.equal(clerkSecretKey(), "sk_test_SYNTHETIC_offline_only");
});
