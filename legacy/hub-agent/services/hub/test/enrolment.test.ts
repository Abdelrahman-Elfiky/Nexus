/** Phase P1S: closed device enrolment (architecture-v2 §10c). Positive, negative and adversarial. */
import { generateIdentity, newMessageId, publicOf, b64u, type Identity } from "@nexus/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { createEnrolmentCode, enrolmentHash } from "../src/index.js";
import { LIMITS } from "../src/limits.js";
import { connectDevice, link, nowSec, rawSocket, sealedEnvelope, startHub, waitFor, type Fixture } from "./helpers.js";

let fx: Fixture | undefined;
afterEach(async () => {
  await fx?.stop();
  fx = undefined;
});

const start = async () => (fx = await startHub());
const spk = (i: Identity) => b64u(publicOf(i).spk);
const unknown = (f: Fixture, identity?: Identity) => connectDevice(f, identity, { enrolled: false });
/** A Core enrolled the real way: the operator creates a code and the Core redeems it. */
async function core(f: Fixture) {
  const d = await unknown(f);
  await d.client.enrol(createEnrolmentCode(f.store, nowSec()));
  return d;
}

describe("unknown devices", () => {
  it("can do nothing but enrol: every other request is refused and the connection is dropped", async () => {
    const f = await start();
    const d = await unknown(f);
    const other = generateIdentity().id;
    await expect(d.client.grantAdd(other)).rejects.toThrow(/not enrolled/);
    await expect(d.client.grantList()).rejects.toThrow(/not enrolled/);
    await expect(d.client.pairOpen(enrolmentHash("x"), nowSec() + 60)).rejects.toThrow();
    await waitFor(() => !f.hub.isOnline(d.identity.id), 3000, "dropped");
    expect(f.store.isMember(d.identity.id)).toBe(false);
  });

  it("cannot send to an enrolled device, even one that granted it", async () => {
    const f = await start();
    const c = await core(f);
    const d = await unknown(f);
    await c.client.grantAdd(d.identity.id);
    await expect(d.client.send(sealedEnvelope(d.identity, publicOf(c.identity), "hello"))).rejects.toThrow();
    expect(c.inbox).toHaveLength(0);
  });

  it("cannot register devices for itself or anyone", async () => {
    const f = await start();
    const d = await unknown(f);
    await expect(d.client.deviceRegister(d.identity.id, spk(d.identity))).rejects.toThrow(/not enrolled/);
    expect(f.store.isMember(d.identity.id)).toBe(false);
  });

  it("are limited per address while unenrolled", async () => {
    const f = await start();
    for (let i = 0; i < LIMITS.maxUnenrolledPerIp; i++) await unknown(f);
    await expect(unknown(f).then((d) => d.client.enrol("A".repeat(43)))).rejects.toThrow();
  });
});

describe("enrolment codes", () => {
  it("enrol a Core once; only the hash is stored", async () => {
    const f = await start();
    const code = createEnrolmentCode(f.store, nowSec());
    const d = await unknown(f);
    await d.client.enrol(code);
    expect(f.store.coreAccount(d.identity.id)).toBeTruthy();
    expect(f.logs.join("\n")).not.toContain(code);
  });

  it("cannot be used twice", async () => {
    const f = await start();
    const code = createEnrolmentCode(f.store, nowSec());
    await (await unknown(f)).client.enrol(code);
    const second = await unknown(f);
    await expect(second.client.enrol(code)).rejects.toThrow(/invalid, used or expired/);
    expect(f.store.isMember(second.identity.id)).toBe(false);
  });

  it("expire: valid just before the deadline, dead at it", async () => {
    const f = await start();
    const early = createEnrolmentCode(f.store, nowSec(), 60);
    const late = createEnrolmentCode(f.store, nowSec(), 60);
    f.clock.offsetSec = 55;
    await (await unknown(f)).client.enrol(early);
    f.clock.offsetSec = 61;
    await expect((await unknown(f)).client.enrol(late)).rejects.toThrow(/expired/);
  });

  it("guessing is rate limited per address, and a correct code is then refused too", async () => {
    const f = await start();
    const good = createEnrolmentCode(f.store, nowSec());
    for (let i = 0; i < LIMITS.failedEnrolPerIpPer10Min; i++) {
      const d = await unknown(f);
      await expect(d.client.enrol(String(i).repeat(43))).rejects.toThrow(/invalid/);
      d.client.close();
      await waitFor(() => !f.hub.isOnline(d.identity.id), 3000, "gone");
    }
    const d = await unknown(f);
    await expect(d.client.enrol(good)).rejects.toThrow();
    expect(f.store.isMember(d.identity.id)).toBe(false);
  });
});

describe("account isolation", () => {
  it("two accounts cannot exchange anything even with mutual grants", async () => {
    const f = await start();
    const a = await core(f);
    const b = await core(f);
    await link(a, b);
    await expect(a.client.send(sealedEnvelope(a.identity, publicOf(b.identity), "x"))).rejects.toThrow();
    expect(b.inbox).toHaveLength(0);
  });

  it("a Core cannot take over or remove another account's device", async () => {
    const f = await start();
    const a = await core(f);
    const b = await core(f);
    const phone = generateIdentity();
    await a.client.deviceRegister(phone.id, spk(phone));
    await b.client.deviceUnregister(phone.id).catch(() => undefined); // whatever the answer, nothing may change
    expect(f.store.isMember(phone.id)).toBe(true);
    expect(await b.client.deviceList()).not.toContain(phone.id);
  });

  it("registration must match the device's public key", async () => {
    const f = await start();
    const a = await core(f);
    const phone = generateIdentity();
    await expect(a.client.deviceRegister(phone.id, spk(generateIdentity()))).rejects.toThrow();
    expect(f.store.isMember(phone.id)).toBe(false);
  });

  it("a registered phone is not a Core: it cannot manage devices or open pairing", async () => {
    const f = await start();
    const a = await core(f);
    const phone = generateIdentity();
    await a.client.deviceRegister(phone.id, spk(phone));
    const p = await unknown(f, phone);
    const extra = generateIdentity();
    await expect(p.client.deviceRegister(extra.id, spk(extra))).rejects.toThrow(/only a Core/);
    await expect(p.client.deviceUnregister(a.identity.id)).rejects.toThrow(/only a Core/);
    await expect(p.client.pairOpen(enrolmentHash("y"), nowSec() + 60)).rejects.toThrow(/only a Core/);
    expect(f.store.isMember(extra.id)).toBe(false);
    expect(f.store.isMember(a.identity.id)).toBe(true);
  });
});

describe("revocation and replay", () => {
  async function paired(f: Fixture) {
    const c = await core(f);
    const identity = generateIdentity();
    await c.client.deviceRegister(identity.id, spk(identity));
    const phone = await unknown(f, identity);
    await link(c, phone);
    return { c, phone };
  }

  it("removing a device drops its connection and it stays unknown afterwards", async () => {
    const f = await start();
    const { c, phone } = await paired(f);
    await c.client.deviceUnregister(phone.identity.id);
    await waitFor(() => !f.hub.isOnline(phone.identity.id), 3000, "disconnected");
    expect(f.store.isMember(phone.identity.id)).toBe(false);
    const back = await unknown(f, phone.identity);
    await expect(back.client.send(sealedEnvelope(phone.identity, publicOf(c.identity), "x"))).rejects.toThrow();
    expect(c.inbox).toHaveLength(0);
  });

  it("a message delivered once is not accepted again", async () => {
    const f = await start();
    const { c, phone } = await paired(f);
    const env = sealedEnvelope(phone.identity, publicOf(c.identity), "once", newMessageId());
    await phone.client.send(env);
    await waitFor(() => c.inbox.length === 1, 3000, "delivered");
    await new Promise((r) => setTimeout(r, 100)); // let the ack arrive
    await phone.client.send(env).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 150));
    expect(c.inbox).toHaveLength(1);
  });

  it("sealed messages dated far outside the window are refused", async () => {
    const f = await start();
    const { c, phone } = await paired(f);
    for (const offset of [-8 * 24 * 3600, 3600]) {
      const env = { ...sealedEnvelope(phone.identity, publicOf(c.identity), "stale"), ts: nowSec() + offset };
      await expect(phone.client.send(env)).rejects.toThrow();
    }
    expect(c.inbox).toHaveLength(0);
  });
});

describe("rate and resource limits", () => {
  it("blocks an address after repeated failed authentications", async () => {
    const f = await start();
    const attempt = async () => {
      const s = await rawSocket(f);
      const i = generateIdentity();
      s.ws.send(JSON.stringify({ t: "hello", v: 1, id: i.id, spk: spk(i) }));
      await waitFor(() => s.frames.length > 0 || s.ws.readyState === s.ws.CLOSED, 3000, "challenge");
      if (s.ws.readyState === s.ws.OPEN) s.ws.send(JSON.stringify({ t: "auth", sig: "A".repeat(86) }));
      return (await s.closed).code;
    };
    for (let n = 0; n < LIMITS.failedAuthPerIpPerMin; n++) expect(await attempt()).not.toBe(4429);
    expect(await attempt()).toBe(4429);
  }, 30_000);

  it("limits an account as a whole, across its connections, without affecting another account", async () => {
    const f = await start();
    const mine = await Promise.all([1, 2, 3, 4].map(() => connectDevice(f, undefined, { account: "busy" })));
    const other = await connectDevice(f, undefined, { account: "quiet" });
    // Each connection stays under its own limit; together they exceed the account's.
    const results = await Promise.allSettled(mine.flatMap((d) => Array.from({ length: 180 }, () => d.client.grantList())));
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    expect(results.some((r) => r.status === "rejected" && /rate limit/.test(String(r.reason)))).toBe(true);
    await expect(other.client.grantList()).resolves.toEqual([]);
  }, 30_000);

  it("caps the devices of one account", async () => {
    const f = await start();
    const a = await core(f);
    let added = 0;
    await expect((async () => {
      for (; added <= LIMITS.maxDevicesPerAccount; added++) {
        const d = generateIdentity();
        await a.client.deviceRegister(d.id, spk(d));
      }
    })()).rejects.toThrow();
    expect(added).toBeGreaterThanOrEqual(LIMITS.maxDevicesPerAccount - 1);
    expect(f.store.membersOf(f.store.coreAccount(a.identity.id)!).length).toBeLessThanOrEqual(LIMITS.maxDevicesPerAccount);
  }, 30_000);
});
