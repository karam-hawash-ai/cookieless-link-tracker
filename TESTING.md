# Testing

Date: 2026-12-01. Machine: macOS (Apple silicon), Node 24.14, wrangler 4.114 (local mode). Linux/Windows not run;
nothing in the code or scripts is OS-specific (Node scripts, no shell scripts).

## 1. Unit tests (`npm run check`)

Typecheck clean; **27/27 tests pass** against a real SQLite (`node:sqlite`) with every migration applied:
slugs and codes, URL normalisation, configurable owned hosts (incl. path-prefix and look-alike hosts),
destination resolution (own vs other people's YouTube videos), user agents, bot reasons (incl. `SITE_HOSTS` off),
hosting networks, sweeps, summary and `clicks_summary` agreeing, daily salt, hash format, no IP stored,
maintenance, retention cutoff (UTC days), roll-up + delete, lifetime totals unchanged after roll-up.

## 2. End-to-end, no Cloudflare account (`npm run smoke:local`)

Applies the migrations to a throwaway local D1, starts `wrangler dev --local` with test settings and random
tokens, and runs `scripts/smoke.mjs`: **23/23 PASS** — auth (401/403, MCP 401), vocab, content + destination
registration, parallel mint → one code, unknown value refused with valid values, 302 with all five UTM params,
no cookie set, bots still redirected, unknown code → fallback, text check, MCP initialize / 11 tools / `link_mint`
equals REST, `text_tag` mints owned links and keeps third-party ones, `text_check` passes tagged copy, one human
click counted and the bot not, smoke link excluded, maintenance status without salts, cron handler runs.

## 3. Fresh-folder battle test

Copied the kit (no `node_modules`) to a new temp folder; ran with `env -i HOME=<temp> PATH=<system + node>` (no
wrangler login, no Cloudflare credentials): `npm ci` → `npm run check` (27/27) → `npm run smoke:local`
(RESULT: PASS). No `workerd` process left running afterwards.

## 4. Bugs found and fixed while building/testing

- Owned page at the site root got the destination id `..._untitled` → now `example_com`.
- The smoke script could not find short links in copy when the origin was a bare IP (the link finder needs a
  domain) → the local run uses `https://go.example.com` as `PUBLIC_ORIGIN` while calling `127.0.0.1`.

## 5. Not tested here

- A real deploy (`wrangler deploy`, remote D1, secrets, custom domain, cron on Cloudflare): needs a Cloudflare
  account; run `scripts/smoke.mjs` against your own deploy to cover it.
- `scripts/smoke.mjs` against a deployed Worker (same checks minus the local-only ones).

## Also run on Linux (2026-12-07)

Ubuntu, Python 3.13, Node 22: `npm test` 27/27.
