# Changelog

## 1.0.0 — 2026-12-01 (first public kit)
- Cloudflare Worker + D1 link registry: vocabulary-checked minting, idempotent links, short redirects,
  `direct` mode, text tagging and checking, destination health check, REST API and MCP endpoint (bearer).
- Cookieless click counting: daily random salt deleted after its day, no IP stored, bot / prefetch /
  data-center / sweep / on-site-crawler filtering, 24-month retention with anonymous daily roll-ups.
- Configurable: `OWNED_HOSTS`, `SITE_HOSTS`, `DAY_OFFSET_HOURS`; neutral starter vocabulary.
- Daily cron trigger for maintenance (also runs on the first click of each day).
- `npm run smoke:local`: full end-to-end test against a throwaway local Worker, no Cloudflare account.
