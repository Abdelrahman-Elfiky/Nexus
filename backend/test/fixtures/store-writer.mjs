// Child process for the store tests: argv = dir, prefix, count, [pairs]. Writes `count` records through its own Store (own connection, own process).
import { Store } from "../../src/store.mjs";
const [, , dir, prefix, count, pairs] = process.argv;
const store = new Store(`${dir}/store.json`);
for (let i = 0; i < Number(count); i++) {
  store.change((d) => { d.roles[`${prefix}${i}|org`] = "editor"; if (pairs) d.seeded[`${prefix}${i}|a`] = true, d.seeded[`${prefix}${i}|b`] = true; });
  if (pairs) await new Promise((r) => setTimeout(r, 2));
}
process.exit(0);
