# Cookieless Link Tracker

> Give this repo's URL to Claude Code and say: **set this up for me.**

Your own link registry on Cloudflare's free tier: Claude **mints** every link you publish (no hand-typed
UTM strings ever again), serves them as short links on your domain, and counts real human clicks
**without cookies, without storing IP addresses, and without a consent banner**.

One Worker + one D1 database. A REST API for scripts, an MCP endpoint for Claude Code, and a
`link-tracker` skill that teaches Claude to tag every piece of copy before it ships.

## What it does

- **Mint, don't type.** A link is `content × destination × source × medium × placement`. Values come
  from a fixed vocabulary (`youtube`, `newsletter`, `description`, `bio`…); a typo like `Youtube` is
  refused with the list of valid values. The same input always returns the same link, even from two
  sessions at once.
- **Readable short links.** `https://go.example.com/my-video-call` → `https://example.com/call?utm_source=youtube&utm_medium=video&utm_campaign=my-video&utm_content=description&utm_id=my-video-call`.
  Or `direct` mode (the full URL with UTMs, for ads and checkouts).
- **Tag a whole block of copy.** `text_tag` rewrites every link to something you own (your site,
  booking page, community, profiles, your own videos) into its minted link for one surface and leaves
  third-party links alone. `text_check` refuses copy with an untracked owned link before it ships.
- **Counts people, not bots.** User-agent bots, link previews and prefetches, data-center networks,
  "sweeps" (one visitor opening every link on a page within seconds) and crawlers hitting on-site buttons
  without your site as referrer are all excluded, with the reason recorded.
- **Private by design.** No cookie is read or set. Unique visitors are counted per day with
  `sha256(random daily salt | IP | user agent)`; the salt is deleted when the day ends, so yesterday's
  hashes can never be recomputed. The IP is never stored. Raw clicks are kept 24 months, then rolled up
  into anonymous daily totals and deleted. Cloudflare's per-request invocation logs (which contain IPs)
  are switched off.
- **Destination health.** `POST /api/health/run` checks every destination and lists broken ones.

## Short example

```
You:    Tag this for the YouTube description of "My First Video":
        "Book a call: example.com/call — free guide: example.com/guide — docs: https://docs.python.org"
Claude: (content_upsert → text_tag) Done:
        "Book a call: https://go.example.com/my-first-video-call — free guide:
         https://go.example.com/my-first-video-guide — docs: https://docs.python.org"
...a week later...
You:    Which links from My First Video got clicked?
Claude: (clicks_summary) my-first-video-call: 41 clicks, 37 unique; my-first-video-guide: 12 / 12.
```

## Requirements

- **Node.js 22.13+** (the tests use the built-in `node:sqlite`)
- A **Cloudflare account** (free plan is enough) — only to deploy. Everything, including a full
  end-to-end test, runs locally without one.
- Optional: a domain on Cloudflare for short links (otherwise `link-tracker.<you>.workers.dev` works).

Works on macOS, Linux and Windows.

## What you will be asked for

| Value | Example | Goes into |
|---|---|---|
| Short-link origin | `https://go.example.com` or the workers.dev URL | `PUBLIC_ORIGIN` |
| Homepage (fallback) | `https://example.com/` | `FALLBACK_URL` |
| Links that are yours | `example.com, youtube.com/@yourchannel, github.com/your-org` | `OWNED_HOSTS` |
| Your website's hosts | `example.com` (or empty) | `SITE_HOSTS` |
| Report-day timezone (optional) | `0` (UTC), `-5`, `1`, `5.5`, `9` | `DAY_OFFSET_HOURS` in `src/db/sweeps.ts` |
| Extra vocabulary (optional) | another account, a new platform | a new migration |
| Cloudflare login | `npx wrangler login` in your browser | deploy only |

Two tokens (`WRITE_TOKEN`, `READ_TOKEN`) are generated for you and stored as Wrangler secrets.

## Manual setup

```bash
npm ci
npm run check              # typecheck + 27 unit tests
npm run smoke:local        # full end-to-end against a throwaway local Worker: expect RESULT: PASS
```

Deploy:

```bash
npx wrangler login
npx wrangler d1 create link-tracker          # answer "no" if it offers to edit the config; paste the database_id yourself
# edit the {{...}} values in wrangler.jsonc (vars + database_id; uncomment "routes" for a custom domain)
npm run db:migrate                           # applies migrations/ to the remote D1
npm run deploy                               # first deploy creates the Worker and prints its workers.dev URL
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" > .write_token
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" > .read_token
npx wrangler secret put WRITE_TOKEN < .write_token
npx wrangler secret put READ_TOKEN < .read_token
```

PowerShell: `Get-Content .write_token | npx wrangler secret put WRITE_TOKEN` (same for READ_TOKEN).
Copy both tokens into a password manager, then delete the two files; Cloudflare will not show them again.
Using workers.dev: put the printed URL into `PUBLIC_ORIGIN` and `npm run deploy` again. A brand-new
Cloudflare account may first ask you to pick a workers.dev subdomain (Workers & Pages in the dashboard).
Custom domain: the host must not already have a DNS record, and its certificate can take a few minutes.

Connect Claude Code (write token so Claude can mint):

```bash
claude mcp add --transport http --scope user links https://go.example.com/mcp \
  --header "Authorization: Bearer <WRITE_TOKEN>"
mkdir -p "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"
cp -R skills/link-tracker "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/"
```

Check the live Worker: fill the three `LINK_TRACKER_*` lines of a local `.env` (copy `.env.example`;
`.env` is gitignored), then

```bash
node --env-file=.env scripts/smoke.mjs
```

It is safe on production: clicks on the smoke link never count. It leaves one content row
(`product-link-tracker-smoke-test`) and one destination `smoke_test` (kind `test`, skipped by the health check).

## API

All JSON, `Authorization: Bearer <token>`. Write token = read + write.

| Method & path | Scope | What |
|---|---|---|
| `GET /<code>` | public | 302 to the destination; records the click after answering |
| `GET /healthz` | public | liveness, no data |
| `GET /api/vocab` | read | allowed values + destinations |
| `POST /api/content` | write | register a piece `{kind, title, key, alias?, platform_urls?, published_at?}` |
| `GET /api/content/<id\|alias\|key>` | read | one piece with its links |
| `POST /api/destinations` | write | `{id, short, url, kind, label}` |
| `POST /api/links/mint` | write | `{content, destination, source, medium, placement, account?, mode?}` |
| `GET /api/links?content=&destination=` | read | list |
| `GET /api/links/<code>` | read | one link |
| `POST /api/links/<code>/retire` | write | stops suggesting it; it keeps redirecting |
| `POST /api/text/tag` | write | `{text, content, source, medium, placement}` → rewritten text |
| `POST /api/text/check` | read | `{text, content?}` → issues |
| `GET /api/summary?days=90` | read | dashboard feed: totals, per link/day/country/device/referrer |
| `GET /api/maintenance`, `POST /api/maintenance/run` | read | retention status / run now |
| `POST /api/health/run` | read | check destinations |
| `POST /mcp` | read/write | MCP (Streamable HTTP): the same 11 tools |

## Adding vocabulary

Values are rows in the `vocab` table. Add a new migration file, e.g. `migrations/0003_my_vocab.sql`:

```sql
INSERT OR IGNORE INTO vocab(kind,value,label) VALUES('account','podcast','Podcast account');
INSERT OR IGNORE INTO vocab(kind,value,label) VALUES('source','mastodon','Mastodon');
```

then `npm run db:migrate`. Never edit a migration that has already been applied. A new `content_kind`
gets its own name as id prefix (`podcast_episode` → `podcast-episode-<title>`); add it to `KIND_PREFIX` in
`src/core/slug.ts` for a different prefix.

## Troubleshooting

- **`npm test` fails with `No such built-in module: node:sqlite`.** Node is older than 22.13; upgrade.
- **401 on every API call.** Missing `Bearer` prefix, or the secret was set on a different Worker
  name. `npx wrangler secret list`.
- **`invalid_value` with `valid_values`.** That source/medium/placement/account is not in the vocabulary;
  use one listed or add it with a migration.
- **`text_tag` leaves my link alone.** Its host is not in `OWNED_HOSTS` (third-party links are never
  touched), or it is a YouTube video not registered as yours (register it with key `yt:<videoId>`).
- **Deploy fails on `triggers`.** Your account has no free cron slot left: delete the `triggers` block.
  Maintenance still runs on the first click of each day.
- **No clicks counted while testing.** `curl` and scripts are bots by user agent, and clicks from cloud
  servers are `hosting`. Click from a phone. `/api/summary` lists `bot_reasons`.
- **`wrangler dev` port busy.** `SMOKE_PORT=8800 npm run smoke:local` (PowerShell: `$env:SMOKE_PORT=8800; npm run smoke:local`).

## Limits

- The MCP endpoint uses a bearer token, which Claude Code supports. Claude.ai "custom connectors"
  need OAuth, which this kit does not include.
- Report days are a fixed UTC offset (no daylight saving).
- D1 free tier: 100k writes/day ≈ 100k clicks/day. Unknown codes are capped at 100 per isolate per hour.

## License

MIT
