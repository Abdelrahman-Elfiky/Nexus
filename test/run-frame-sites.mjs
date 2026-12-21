// Starts ONLY the harmless local test websites (loopback ports 8801-8808), for testing against the real Nexus server.
// They hold no real data; the Basic-auth password is a made-up test value (see frame-sites.mjs). Stop with Ctrl+C.
import { FAKE_PASSWORD, FAKE_USER, startSites } from "./frame-sites.mjs";

const stop = startSites();
console.log("test sites running on http://localhost:8801 .. 8808 (loopback only)");
console.log(`Basic-auth site (8805), fake credentials only: ${FAKE_USER} / ${FAKE_PASSWORD}`);
const done = async () => { await stop(); process.exit(0); };
process.on("SIGINT", done); process.on("SIGTERM", done);
