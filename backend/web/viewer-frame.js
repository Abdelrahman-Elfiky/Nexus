// Runs inside the viewer page (/view/<ticket>), which frames exactly one destination. It only tells the Nexus page what the
// browser reported about the frame. A load event is NOT proof that the site rendered: a site that refuses framing fires it too.
const site = document.getElementById("site");
let sent = "";
const tell = (state) => { if (sent === state) return; sent = state; parent.postMessage({ source: "nexus-viewer", state }, location.origin); };
site.addEventListener("load", () => tell("loaded"));
setTimeout(() => { if (!sent) tell("timeout"); }, 4000);
