// Repository completeness and safety check. Read-only, Node built-ins only. Checks the files git would publish (tracked + not ignored).
//   node scripts/check-repo.mjs
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n").filter(Boolean);
const problems = [];
const fail = (m) => problems.push(m);

// 1. Required files (a project that cannot be built without them).
const REQUIRED = [
  "LICENSE", "NOTICE", "README.md", "docs/GETTING-STARTED.md", "docs/NETWORK.md", "docs/CONFIGURATION.md", "docs/REPOSITORY-MAP.md", "docs/VERIFICATION.md",
  "backend/package.json", "backend/package-lock.json", "backend/.node-version", "backend/config.json", "backend/.env.example", "backend/src/server.mjs", "backend/src/app.mjs",
  "backend/scripts/setup-clerk.mjs", "backend/scripts/set-secret.ps1", "backend/vendor/SHA256SUMS", "backend/vendor/schema.js", "backend/vendor/documents.js",
  "mobile/pubspec.yaml", "mobile/pubspec.lock", "mobile/lib/main.dart", "mobile/analysis_options.yaml", "mobile/android/app/build.gradle.kts", "mobile/android/settings.gradle.kts",
  "mobile/android/app/src/main/AndroidManifest.xml", "mobile/android/app/src/release/AndroidManifest.xml", "mobile/assets/brand/nexus-app-icon.svg", "mobile/assets/contracts/dashboard.schema.json",
  "mobile/packages/nds_contracts/pubspec.yaml", "mobile/scripts/build-apk.ps1",
  "claude-connector/.mcp.json", "claude-connector/.claude/settings.json", "claude-connector/.claude/only-nexus.mjs",
  "scripts/check-prereqs.ps1", "scripts/setup.ps1", "scripts/test-all.ps1", "scripts/build-apk.ps1", "scripts/start-backend.ps1", ".github/workflows/ci.yml",
  "legacy/hub-agent/pnpm-lock.yaml", "legacy/hub-agent/package.json",
];
for (const f of REQUIRED) if (!files.includes(f)) fail(`required file missing from the repository: ${f}`);

// 2. Files that must never be published.
const FORBIDDEN_NAME = /(^|\/)(\.env(\..*)?|key\.properties|local\.properties|settings\.local\.json|store\.json|clerk-secret[^/]*)$|\.(jks|keystore|pem|key|pfx|p12|p8|dpapi)$|(^|\/)(secrets|\.state|\.claude-profile|node_modules)\//;
for (const f of files) if (FORBIDDEN_NAME.test(f) && f !== "backend/.env.example") fail(`forbidden file would be published: ${f}`);

// 3. Secret patterns and machine-specific values inside text files.
const SECRET = [
  [/sk_(test|live)_[A-Za-z0-9]{16,}/, "Clerk secret key"], [/-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]{40,}/, "private key block"],
  [/\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/, "JWT"], [/ghp_[A-Za-z0-9]{36}/, "GitHub token"], [/sk-ant-[A-Za-z0-9_-]{20,}/, "Anthropic key"],
  [/AKIA[0-9A-Z]{16}/, "AWS key id"],
];
const SKIP_CONTENT = /\.(png|jpg|ico|jar|lock|svg)$|(^|\/)package-lock\.json$|pnpm-lock\.yaml$|^legacy\/hub-agent\/(packages|services)\/[^/]+\/test\//;
// Test files deliberately contain fake secrets and example paths to prove redaction works; only real-looking shapes outside tests matter.
const DENY = existsSync(join(dirname(fileURLToPath(import.meta.url)), ".private-denylist.txt"))
  ? readFileSync(join(dirname(fileURLToPath(import.meta.url)), ".private-denylist.txt"), "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  : [];
const isTest = (f) => /(^|\/)(test|spike)\//.test(f) || /_test\.dart$/.test(f) || /\.test\.(mjs|ts)$/.test(f);
for (const f of files) {
  if (SKIP_CONTENT.test(f) || f === "scripts/check-repo.mjs") continue; // the checker names the patterns it searches for
  const p = join(root, f);
  if (!existsSync(p)) continue;
  const st = statSync(p);
  if (st.size > 5 * 1024 * 1024) { fail(`file larger than 5 MB: ${f}`); continue; }
  if (st.size > 2 * 1024 * 1024) continue;
  let text; try { text = readFileSync(p, "utf8"); } catch { continue; }
  if (text.includes("\u0000")) continue;
  if (!isTest(f)) for (const [re, what] of SECRET) if (re.test(text)) fail(`${what} pattern in ${f}`);
  if (!isTest(f) && !f.endsWith(".md") && /\b[C-Z]:[\\/](nexus|Nexus|Users\/|Users\\)/.test(text)) fail(`machine-specific path in ${f}`);
  // Generic: a real Tailscale name (anything under .ts.net except the documented placeholder), a quick-tunnel name, a personal Windows profile path.
  for (const m of text.matchAll(/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net/gi)) if (!/^your-node\.your-tailnet\.ts\.net$/i.test(m[0]) && !/example/i.test(m[0])) fail(`real tailnet host in ${f}`);
  if (!isTest(f) && /C:\\Users\\(?!Public|Default|\w*example|<)[A-Za-z0-9._-]+\\/.test(text) && !f.endsWith(".md")) fail(`personal profile path in ${f}`);
  // Optional, local only: scripts/.private-denylist.txt (git-ignored) holds one personal identifier per line (host names, serials, company domains).
  for (const term of DENY) if (text.includes(term)) fail(`private identifier from scripts/.private-denylist.txt in ${f}`);
}

// 4. The shipped backend config must be placeholders, never a real instance.
try {
  const cfg = JSON.parse(readFileSync(join(root, "backend/config.json"), "utf8"));
  const host = Buffer.from(String(cfg.publishableKey).slice(8), "base64").toString("utf8").replace(/\$$/, "");
  if (!host.startsWith("example-")) fail(`backend/config.json publishableKey names a real Clerk instance (${host}); commit placeholders only`);
  if (!/REPLACE_WITH/.test(JSON.stringify(cfg.mobile?.clientIds ?? []))) fail("backend/config.json mobile.clientIds is not a placeholder");
} catch (e) { fail(`backend/config.json unreadable: ${e.message}`); }

// 5. The release manifest and build must never allow a localhost distributable.
const relCfg = readFileSync(join(root, "mobile/lib/app/backend_config.dart"), "utf8");
if (!/https/.test(relCfg) || !/NEXUS_API_ORIGIN/.test(relCfg)) fail("mobile/lib/app/backend_config.dart no longer enforces an https NEXUS_API_ORIGIN");

console.log(`${files.length} files checked.`);
if (problems.length) { console.error(`\n${problems.length} problem(s):`); for (const p of problems) console.error(" - " + p); process.exit(1); }
console.log("Repository check passed: required files present, no secrets, no machine-specific paths, placeholders only.");
