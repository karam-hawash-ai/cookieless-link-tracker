-- Link tracker schema. Every uniqueness rule here is what makes a duplicate link impossible.
-- Times are ISO 8601 UTC text.

CREATE TABLE vocab (
  kind  TEXT NOT NULL CHECK (kind IN ('source','medium','account','placement','content_kind')),
  value TEXT NOT NULL CHECK (value GLOB '[a-z0-9]*' AND value NOT GLOB '*[^a-z0-9_]*'),
  label TEXT NOT NULL,
  PRIMARY KEY (kind, value)
);

CREATE TABLE destinations (
  id              TEXT PRIMARY KEY CHECK (id NOT GLOB '*[^A-Za-z0-9_-]*'),
  -- The destination's word inside link codes (call, watch, shop). Not unique: codes are.
  short           TEXT NOT NULL CHECK (short NOT GLOB '*[^a-z0-9]*'),
  url             TEXT NOT NULL,
  normalized_url  TEXT NOT NULL UNIQUE,
  kind            TEXT NOT NULL,
  label           TEXT NOT NULL,
  active          INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  -- Filled by the destination health check (POST /api/health/run).
  last_checked_at TEXT,
  last_status     INTEGER,
  last_error      TEXT
);

CREATE TABLE content (
  id            TEXT PRIMARY KEY CHECK (id NOT GLOB '*[^a-z0-9-]*'),
  kind          TEXT NOT NULL,
  title         TEXT NOT NULL,
  alias         TEXT UNIQUE,
  -- The caller's idempotency key: yt:<videoId>, post:2026-10-12-launch. Registering twice with the same
  -- key returns the same row, so two sessions can never register one piece twice.
  ext_key       TEXT NOT NULL UNIQUE,
  platform_urls TEXT NOT NULL DEFAULT '{}',
  published_at  TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  created_by    TEXT NOT NULL
);

CREATE TABLE links (
  code           TEXT PRIMARY KEY CHECK (code NOT GLOB '*[^a-z0-9-]*'),
  mode           TEXT NOT NULL CHECK (mode IN ('short','direct')),
  content_id     TEXT NOT NULL REFERENCES content(id),
  destination_id TEXT NOT NULL REFERENCES destinations(id),
  source         TEXT NOT NULL,
  medium         TEXT NOT NULL,
  account        TEXT NOT NULL,
  placement      TEXT NOT NULL,
  final_url      TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','retired')),
  created_at     TEXT NOT NULL,
  created_by     TEXT NOT NULL,
  UNIQUE (content_id, destination_id, source, medium, account, placement, mode)
);
CREATE INDEX links_content ON links(content_id);

-- One row per click. No IP, no cookie, no persistent id: uniq_hash = sha256(day salt | IP | user agent)
-- with a random salt that is deleted when its UTC day ends (db/salt.ts).
-- bot_reason: ua | prefetch | hosting | no_site_referrer (src/core/track.ts); NULL = counted.
CREATE TABLE clicks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ts            TEXT NOT NULL,
  code          TEXT NOT NULL,
  known         INTEGER NOT NULL,
  is_bot        INTEGER NOT NULL,
  country       TEXT,
  device        TEXT,
  os            TEXT,
  browser       TEXT,
  referrer_host TEXT,
  uniq_hash     TEXT,
  bot_reason    TEXT
);
CREATE INDEX clicks_code_ts ON clicks(code, ts);
CREATE INDEX clicks_ts ON clicks(ts);

CREATE TABLE audit (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  ts        TEXT NOT NULL,
  principal TEXT NOT NULL,
  action    TEXT NOT NULL,
  detail    TEXT NOT NULL DEFAULT ''
);

-- A random salt per UTC day for clicks.uniq_hash. Each row is deleted once its day is over
-- (db/retention.ts), so past hashes cannot be recomputed from an IP address.
CREATE TABLE day_salt (
  day        TEXT PRIMARY KEY CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  salt       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Permanent daily totals per link, written just before clicks older than 24 months are deleted.
-- Report days and the same counting rule as /api/summary. No hash, no IP, nothing per person.
-- clicks: counted (known code, not a bot, not the smoke link, not a sweep).
-- uniques: distinct daily hashes among the counted clicks. bots: known-code clicks that did not count.
CREATE TABLE click_daily (
  day     TEXT    NOT NULL,
  code    TEXT    NOT NULL,
  clicks  INTEGER NOT NULL,
  uniques INTEGER NOT NULL,
  bots    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, code)
) WITHOUT ROWID;

CREATE TABLE click_daily_country (
  day     TEXT    NOT NULL,
  code    TEXT    NOT NULL,
  country TEXT    NOT NULL,
  clicks  INTEGER NOT NULL,
  PRIMARY KEY (day, code, country)
) WITHOUT ROWID;

CREATE TABLE click_daily_device (
  day     TEXT    NOT NULL,
  code    TEXT    NOT NULL,
  device  TEXT    NOT NULL,
  os      TEXT    NOT NULL,
  browser TEXT    NOT NULL,
  clicks  INTEGER NOT NULL,
  PRIMARY KEY (day, code, device, os, browser)
) WITHOUT ROWID;

-- When the daily maintenance job last ran and what it did (counts only).
CREATE TABLE maintenance (
  name        TEXT PRIMARY KEY,
  last_run_at TEXT NOT NULL,
  detail      TEXT NOT NULL DEFAULT '{}'
);
