// SYNTHETIC data only, generated per organization. The organization always comes from the verified
// identity, never from a request argument or a dashboard definition, so one tenant cannot name another's data.
import { createHash } from "node:crypto";
import { parseJsonTable } from "../vendor/nexus/core/tabular.js";

const DAY = 86_400_000;

function generator(seed) {
  let n = 0;
  return (max) => createHash("sha256").update(`${seed}|${n++}`).digest().readUInt32BE(0) % max;
}
const day = (now, back) => new Date(Math.floor(now / DAY) * DAY - back * DAY).toISOString();
const pick = (r, list) => list[r(list.length)];

export const CATALOG = {
  sales: {
    title: "Sales (synthetic)", description: "Daily orders and revenue by region and product, last 400 days.",
    rows(r, now) {
      const scale = 1 + r(5);
      return Array.from({ length: 400 }, (_, back) => ["North", "South", "East"].map((region) => {
        const orders = (5 + r(40)) * scale;
        return { date: day(now, back), region, product: pick(r, ["Basic", "Plus", "Pro"]), orders, revenue: orders * (20 + r(30)) };
      })).flat();
    },
  },
  support: {
    title: "Support tickets (synthetic)", description: "Tickets with status, priority and first response time.",
    rows: (r, now) => Array.from({ length: 120 }, (_, i) => ({
      opened: day(now, r(120)), ticket: `T-${1000 + i}`, subject: pick(r, ["Login problem", "Billing question", "Slow report", "Export failed", "Feature request"]),
      status: pick(r, ["open", "pending", "closed"]), priority: pick(r, ["low", "normal", "high"]), responseHours: 1 + r(48),
    })),
  },
  operations: {
    title: "Service health (synthetic)", description: "Current state of the services, with progress against monthly targets.",
    rows: (r, now) => ["api", "web", "worker", "database"].map((service) => ({
      service, state: pick(r, ["ok", "ok", "ok", "degraded"]), uptime: 99 + r(100) / 100, checkedAt: day(now, r(2)), completed: 20 + r(80), target: 100,
    })),
  },
};

export function listSources() {
  return Object.entries(CATALOG).map(([id, s]) => ({ id, title: s.title, description: s.description, datasets: ["data"] }));
}

/** The typed table of one source for one organization, or undefined. */
export function table(orgId, source, dataset, now = Date.now()) {
  if (!orgId || dataset !== "data" || !Object.hasOwn(CATALOG, source)) return undefined;
  return parseJsonTable(Buffer.from(JSON.stringify(CATALOG[source].rows(generator(`${orgId}|${source}`), now))));
}
