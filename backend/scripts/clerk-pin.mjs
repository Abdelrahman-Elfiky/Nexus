// The one pinned Clerk browser package, shared by setup-clerk.mjs and verify-pack.mjs. Change all of it together,
// and the version in src/static.mjs with it.
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

export const NAME = "@clerk/clerk-js";
export const VERSION = "6.50.5";
export const INTEGRITY = "sha512-mCs6IU/aab6aXdkTW8xzf8+LP0rQScqeMl6+UJOetjdiufhXYu5NEHnld5c+EuCXMrDvhKD9DYecIiYkrM5o7A==";
export const URL_TARBALL = `https://registry.npmjs.org/${NAME}/-/clerk-js-${VERSION}.tgz`;
export const BASE = fileURLToPath(new URL(`../vendor/clerk-js-${VERSION}/`, import.meta.url));
export const ARCHIVE = fileURLToPath(new URL(`../vendor/clerk-js-${VERSION}/archive/clerk-clerk-js-${VERSION}.tgz`, import.meta.url));
export const integrityOf = (bytes) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
