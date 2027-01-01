import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { b64u, ed25519Sign, fromB64u, generateIdentity, HubClient, hubAuthBytes } from "@nexus/protocol";
import { connectDevice, HUB_NAME, rawSocket, startHub, waitFor, type Fixture } from "./helpers.js";

let fx: Fixture;
beforeEach(async () => { fx = await startHub(); });
afterEach(async () => { await fx.stop(); });

describe("device authentication", () => {
  it("authenticates a device by key signature and reports ready", async () => {
    const d = await connectDevice(fx);
    expect(d.client.currentState).toBe("ready");
    expect(fx.hub.isOnline(d.identity.id)).toBe(true);
    expect(fx.store.deviceExists(d.identity.id)).toBe(true);
  });

  it("rejects a hello whose device id does not match the signing key", async () => {
    const a = generateIdentity();
    const b = generateIdentity();
    const s = await rawSocket(fx);
    s.ws.send(JSON.stringify({ t: "hello", v: 1, id: b.id, spk: b64u(a.spk) }));
    expect((await s.closed).code).toBe(4401);
  });

  it("rejects a signature made with a different key (impersonation)", async () => {
    const victim = generateIdentity();
    const attacker = generateIdentity();
    const s = await rawSocket(fx);
    s.ws.send(JSON.stringify({ t: "hello", v: 1, id: victim.id, spk: b64u(victim.spk) }));
    const ch = await waitFor(() => s.frames[0] as { nonce: string } | undefined);
    const sig = ed25519Sign(attacker.signSeed, hubAuthBytes(HUB_NAME, fromB64u(ch.nonce), victim.id, victim.spk));
    s.ws.send(JSON.stringify({ t: "auth", sig: b64u(sig) }));
    expect((await s.closed).code).toBe(4401);
    expect(fx.hub.isOnline(victim.id)).toBe(false);
  });

  it("a recorded auth message cannot be replayed on a new connection (fresh nonce)", async () => {
    const d = generateIdentity();
    const s1 = await rawSocket(fx);
    s1.ws.send(JSON.stringify({ t: "hello", v: 1, id: d.id, spk: b64u(d.spk) }));
    const ch1 = await waitFor(() => s1.frames[0] as { nonce: string } | undefined);
    const recorded = JSON.stringify({ t: "auth", sig: b64u(ed25519Sign(d.signSeed, hubAuthBytes(HUB_NAME, fromB64u(ch1.nonce), d.id, d.spk))) });
    s1.ws.close();
    const s2 = await rawSocket(fx);
    s2.ws.send(JSON.stringify({ t: "hello", v: 1, id: d.id, spk: b64u(d.spk) }));
    await waitFor(() => s2.frames[0]);
    s2.ws.send(recorded);
    expect((await s2.closed).code).toBe(4401);
  });

  it("a signature for another hub name is rejected (no cross-hub relay of auth)", async () => {
    const d = generateIdentity();
    const s = await rawSocket(fx);
    s.ws.send(JSON.stringify({ t: "hello", v: 1, id: d.id, spk: b64u(d.spk) }));
    const ch = await waitFor(() => s.frames[0] as { nonce: string } | undefined);
    s.ws.send(JSON.stringify({ t: "auth", sig: b64u(ed25519Sign(d.signSeed, hubAuthBytes("other-hub", fromB64u(ch.nonce), d.id, d.spk))) }));
    expect((await s.closed).code).toBe(4401);
  });

  it("no request is served before authentication", async () => {
    const s = await rawSocket(fx);
    s.ws.send(JSON.stringify({ t: "grant.list" }));
    expect((await s.closed).code).toBe(4401);
  });

  it("garbage before auth closes the connection", async () => {
    const s = await rawSocket(fx);
    s.ws.send("not json");
    expect((await s.closed).code).toBe(4400);
  });

  it("the client refuses a hub that presents a different name", async () => {
    const errors: Error[] = [];
    const c = new HubClient({ url: fx.url, hubName: "expected-hub", identity: generateIdentity(), reconnect: false, onError: (e) => errors.push(e) });
    await expect(c.connect()).rejects.toThrow();
    expect(errors.some((e) => /hub name/.test(e.message))).toBe(true);
  });

  it("a newer connection for the same device replaces the older one", async () => {
    const id = generateIdentity();
    const first = await connectDevice(fx, id);
    const second = await connectDevice(fx, id);
    await waitFor(() => first.client.currentState === "closed", 3000, "old connection closed");
    expect(second.client.currentState).toBe("ready");
    expect(fx.hub.isOnline(id.id)).toBe(true);
  });
});
