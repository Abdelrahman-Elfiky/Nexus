// Rehearses `oauth-client.mjs flow` and `lifecycle` against the stand-in. Run: node test/dryrun/dryrun.mjs
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { protect } from "../../src/dpapi.mjs";
import { ROOT } from "../../src/config.mjs";
import { createApp, listen } from "../../src/app.mjs";
import { createVerifier } from "../../src/auth.mjs";
import { Store } from "../../src/store.mjs";
import { ISSUER, KEY, PK } from "../helpers.mjs";

const dir = `${ROOT}.state/dryrun`;
rmSync(dir, { recursive: true, force: true });
for (const d of ["src", "vendor", "results", "secrets", ".state", "data"]) mkdirSync(`${dir}/${d}`, { recursive: true });
cpSync(`${ROOT}src`, `${dir}/src`, { recursive: true }); cpSync(`${ROOT}vendor`, `${dir}/vendor`, { recursive: true }); cpSync(`${ROOT}web`, `${dir}/web`, { recursive: true });
writeFileSync(`${dir}/config.json`, JSON.stringify({ publishableKey: PK, scriptClientId: "client_test", port: 18903 }));
writeFileSync(`${dir}/secrets/clerk-secret.dpapi`, protect("sk_test_offline_dummy"));

const resource = "http://localhost:18903/mcp";
const store = new Store(`${dir}/data/store.json`);
const members = new Set(["user_alice|org_3NYoI3qZmrwWQjLU6KUbYz7NOKc", "user_bob|org_3NYoKK36buPQ9VFlfvpUrZJeMww"]);
const close = await listen(createApp({ verify: createVerifier({ secretKey: "sk_test_offline_dummy", publishableKey: PK, issuer: ISSUER, resource, jwtKey: KEY.publicKey }),
  isMember: async (u, o) => members.has(`${u}|${o}`), store, issuer: ISSUER, resource }), 18903);

async function run(command) {
  const child = spawn(process.execPath, ["--import", pathToFileURL(`${ROOT}test/dryrun/fake-clerk.mjs`).href, `${dir}/src/oauth-client.mjs`, command, "--extra"], { env: { ...process.env, DRYRUN_KEYS: JSON.stringify(KEY) } });
  let out = "", seen = 0, label = "", disconnected = false, released = new Set();
  const onData = async (d) => {
    out += d;
    const lines = out.split("\n");
    for (; seen < lines.length - 1; seen++) {
      const line = lines[seen];
      if (line.startsWith(">>> ") && !line.startsWith(">>> Open")) label = line;
      if (!line.startsWith(`${ISSUER}/oauth/authorize?`)) continue;
      const q = new URL(line.trim()).searchParams;
      const bob = label.includes("BOB");
      const code = Buffer.from(JSON.stringify({ user: bob ? "user_bob" : "user_alice", org: bob ? "org_3NYoKK36buPQ9VFlfvpUrZJeMww" : "org_3NYoI3qZmrwWQjLU6KUbYz7NOKc", scope: q.get("scope"), resource: q.get("resource"), challenge: q.get("code_challenge") })).toString("base64url");
      fetch(`${q.get("redirect_uri")}?${new URLSearchParams({ code, state: q.get("state"), iss: ISSUER })}`);
    }
    const waits = [...out.matchAll(/>>> WAITING: nothing more happens until \.state\/([\w-]+) exists/g)].map((m) => m[1]);
    for (const w of waits) if (!released.has(w)) { released.add(w); writeFileSync(`${dir}/.state/${w}`, ""); }
    if (!disconnected && out.includes("Press Enter when done")) { disconnected = true; store.setRevoked("user_alice", "client_test", true); child.stdin.write("\n"); }
  };
  child.stdout.on("data", onData); let err = ""; child.stderr.on("data", (d) => (err += d));
  const code = await new Promise((r) => child.on("exit", r));
  console.log(`== ${command}: exit ${code}`);
  for (const f of readdirSync(`${dir}/results`).filter((f) => f.startsWith(`${command}-`))) console.log(readFileSync(`${dir}/results/${f}`, "utf8"));
  if (code) console.log(err.slice(-1500));
}
try { await run("flow"); await run("permissions"); await run("lifecycle"); store.setRevoked("user_alice", "client_test", false); await run("verify"); } finally { await close(); rmSync(dir, { recursive: true, force: true }); }
