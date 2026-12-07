# Installing the Cookieless Link Tracker (instructions for Claude Code)

You are setting this kit up for the user. Follow the steps in order. Ask only for the values marked
ASK. Never print a token in chat after it has been stored, never commit one, never put one in
`wrangler.jsonc`. Do not deploy anything until the user has said yes to deploying.

## 1. Prerequisites

- `node -v` must be **22.13 or newer** (tests use `node:sqlite`). If older, stop and tell the user.
- `npm -v` works.
- Note the OS (on Windows use PowerShell equivalents).

## 2. Install and test locally (no account needed)

```bash
npm ci
npm run check        # typecheck + unit tests: expect the lines "ℹ pass 27" and "ℹ fail 0"
npm run smoke:local  # starts a throwaway local Worker, expect "RESULT: PASS"
```

If `smoke:local` cannot bind its port, re-run with `SMOKE_PORT=8800` (PowerShell: `$env:SMOKE_PORT=8800; npm run smoke:local`). Fix any failure before going on.
Tell the user both results.

## 3. Ask for the user's settings

ASK, one at a time, explaining each:

1. **Short-link domain.** "Do you have a domain on Cloudflare you want short links on (e.g.
   `go.example.com`)? If not, we use the free `workers.dev` address." → `PUBLIC_ORIGIN`
   (with `https://`, no trailing slash). For workers.dev you learn the exact URL
   (`link-tracker.<their-subdomain>.workers.dev`, with https://) from the first deploy: leave
   `{{YOUR_PUBLIC_ORIGIN}}` in place until then.
2. **Homepage** for `/` and unknown codes → `FALLBACK_URL`.
3. **What links are theirs.** "List the domains and profile/community URLs that are yours — your site,
   booking page host, your YouTube channel, community, etc." → `OWNED_HOSTS`, comma-separated, each a
   host (`example.com`) or host + path (`youtube.com/@channel`). Strip `https://` and `www.`. Their own
   YouTube videos are recognised once each is registered with `content_upsert` key `yt:<videoId>`.
4. **Website hosts** (for the on-site crawler filter), usually the main domain, or empty → `SITE_HOSTS`.
5. **Timezone for daily reports** (optional). Default UTC. If they want another, set
   `DAY_OFFSET_HOURS` in `src/db/sweeps.ts` (e.g. `-5`, `1`, `5.5`) now, before any real clicks, and
   re-run `npm run check` (two tests written for UTC days are then skipped; the rest must pass).
6. **Extra vocabulary** (optional): another `account` name than `main`, or a platform missing from
   `migrations/0002_seed.sql`. If yes, write `migrations/0003_custom_vocab.sql` with
   `INSERT OR IGNORE INTO vocab(kind,value,label) VALUES(...)` rows (values: lowercase letters, digits,
   underscore). A new `content_kind` gets its own name as id prefix unless added to `KIND_PREFIX` in
   `src/core/slug.ts`.

Write the answers into `wrangler.jsonc` `vars`, replacing the `{{...}}` placeholders. If they have a
custom domain, uncomment `routes` and set the pattern to the bare host (no `https://`).

## 4. Deploy (only after the user says yes)

1. `npx wrangler login` — the user approves in their browser. (A brand-new Cloudflare account may first
   need a workers.dev subdomain: Workers & Pages in the dashboard. That is the user's click.)
2. `npx wrangler d1 create link-tracker` — if it offers to add the binding to the config, answer **no**;
   put the printed `database_id` into the existing `d1_databases` entry in `wrangler.jsonc` yourself.
3. `npm run db:migrate` — answer yes to applying.
4. `npm run deploy` (creates the Worker). If it fails on `triggers` (no free cron slot), remove the
   `triggers` block and deploy again. For workers.dev: set `PUBLIC_ORIGIN` to the printed URL and deploy
   again. For a custom domain: the host must have no existing DNS record; the certificate may take a few
   minutes before step 6 works.
5. Generate two tokens and store them as secrets without echoing them:
   ```bash
   node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" > .write_token
   node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" > .read_token
   npx wrangler secret put WRITE_TOKEN < .write_token
   npx wrangler secret put READ_TOKEN < .read_token
   ```
   PowerShell: `Get-Content .write_token | npx wrangler secret put WRITE_TOKEN` (same for READ_TOKEN).
6. Write a local `.env` (gitignored) with `LINK_TRACKER_URL=<origin>` and the two tokens as
   `LINK_TRACKER_WRITE_TOKEN` / `LINK_TRACKER_READ_TOKEN` (see `.env.example`), then
   `node --env-file=.env scripts/smoke.mjs` — expect `all passed`. It leaves one smoke content row and a
   `smoke_test` destination (kind `test`); its clicks never count.

## 5. Connect Claude Code

```bash
claude mcp add --transport http --scope user links <origin>/mcp --header "Authorization: Bearer $(cat .write_token)"
mkdir -p "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"
cp -R skills/link-tracker "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/"
```

PowerShell: use `$(Get-Content .write_token)` in the header, and
`New-Item -ItemType Directory -Force "$env:USERPROFILE\.claude\skills" | Out-Null; Copy-Item -Recurse skills\link-tracker "$env:USERPROFILE\.claude\skills\"`.

Ask before overwriting an existing `links` MCP entry or skill folder.

## 6. Hand over the tokens, then delete the files

Tell the user: "Your two tokens are in `.write_token` and `.read_token` in this folder. Copy them into
your password manager now; I will delete the files after you confirm." After they confirm, delete both
files and the token lines from `.env`. (They are gitignored, but must not stay on disk.)

## 7. Report back

- local test results and deployed smoke result,
- the short-link origin and the MCP command you ran,
- that they should restart Claude Code and check `/mcp` shows `links` connected,
- how to add vocabulary later (README › Adding vocabulary).
