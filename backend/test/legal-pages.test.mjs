import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { privacyPage } from "../src/legal-pages.mjs";

test("an unfinished policy (any [OWNER placeholder) is never rendered", () => {
  assert.equal(privacyPage(() => "# Policy\nContact: [OWNER EMAIL]"), null);
  assert.equal(privacyPage(() => ""), null);
  assert.equal(privacyPage(() => { throw new Error("missing"); }), null);
});
test("a finished policy renders escaped HTML with headings, lists and bold", () => {
  const h = privacyPage(() => "# Title\nText <script>x</script> **bold**\n- one\n- two\n## Next\nDone");
  assert.ok(h.includes("<h1>Title</h1>") && h.includes("<li>one</li>") && h.includes("<b>bold</b>") && h.includes("<h2>Next</h2>"));
  assert.ok(!h.includes("<script>x"));
});
test("the policy shipped in the repo states only behavior the code has, and is gated while owner fields remain", () => {
  const md = readFileSync(new URL("../legal/privacy-policy.md", import.meta.url), "utf8");
  for (const fact of ["24 hours", "7 days", "7-day grace", "30 days", "Tailscale", "Clerk", "Anthropic"]) assert.ok(md.includes(fact), fact);
  assert.ok(!/cloudflare/i.test(md));
  if (/\[OWNER/.test(md)) assert.equal(privacyPage(), null); else assert.ok(privacyPage().includes("Privacy Policy"));
});
