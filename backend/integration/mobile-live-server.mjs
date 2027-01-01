// TEST ONLY. Starts the real app with the real mobile verifier on loopback with synthetic people and a key generated for this run (the
// same offline tokens the test-suite uses), prints one access token for the Flutter live test, and stays up until stopped.
// Nothing here reaches Clerk, a provider or real data: temporary store folder under .state/.
import { A, tenants } from "../test/tenants.mjs";
import { sign } from "../test/helpers.mjs";
import { mobileAudience } from "../src/mobile-auth.mjs";

const PORT = Number(process.argv[2] ?? 19140), CLIENT = "oauth_client_nexus_mobile";
const s = await tenants(PORT, { mobileClientIds: [CLIENT] });
const token = sign(mobileAudience(s.resource), { user: A.user, org: A.org, claims: { client_id: CLIENT, exp: Math.floor(Date.now() / 1000) + 1800 } });
console.log(JSON.stringify({ port: PORT, token }));
process.on("SIGTERM", async () => { await s.close(); process.exit(0); });
setInterval(() => {}, 1 << 30);
