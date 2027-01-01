# Vendored files

## Nexus files (committed)
The nine files listed in `SHA256SUMS`. The backend imports or reads them at startup, so a clone cannot start without them.

- Source: the Nexus project at `legacy\hub-agent`, copied by `scripts/sync-vendor.mjs` (paths are in `README.txt`).
- The `.js` files are **built output** (`dist/`). The three `.schema.json` files are source contracts.
- Licence: Apache-2.0. `LICENSE` and `NOTICE` here are unmodified copies from `legacy\hub-agent` and apply to these files.

**Limitation.** When these copies were first committed (2026-12-21) each matched its file in `legacy\hub-agent` byte for byte.
That repository had no commits, so no source revision identifies them, and nobody has rebuilt Nexus to show that the
`dist/` files come from the current source. These committed copies are the reference.

`SHA256SUMS` shows accidental change. Check from this folder (Git Bash): `sha256sum -c SHA256SUMS`.

`scripts/sync-vendor.mjs` overwrites these files with whatever `legacy\hub-agent` holds. It does not update `SHA256SUMS`,
so review the differences before committing anything it changed.

## Clerk (not committed)
`@clerk/clerk-js` 6.50.5, MIT (its `LICENSE` arrives with the package). Restore it with `node scripts/setup-clerk.mjs`.
The pinned version and checksum are in `scripts/clerk-pin.mjs`.
