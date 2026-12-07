import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { d1 } from './d1.ts';
import { botReason, recordClick, siteHosts } from '../src/core/track.ts';
import { resetSaltCache } from '../src/db/salt.ts';
import { isHostingNetwork, cleanAsn, cleanOrg } from '../src/core/network.ts';
import { DAY_OFFSET_HOURS, DAY_TZ, findSweeps, type SweepRow } from '../src/db/sweeps.ts';
import { summary } from '../src/db/summary.ts';
import { clickSummary } from '../src/db/stats.ts';
import type { LinkRow } from '../src/db/repo.ts';
import type { Env } from '../src/env.ts';

const NOW = Date.now();
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

function seed(raw: DatabaseSync) {
  const t = iso(30 * 86_400_000);
  raw.prepare("INSERT INTO content (id, kind, title, ext_key, created_at, updated_at, created_by) VALUES (?,?,?,?,?,?,?)").run('vid', 'youtube_video', 'Vid', 'yt:vid', t, t, 'test');
  raw.prepare("INSERT INTO content (id, kind, title, ext_key, created_at, updated_at, created_by) VALUES (?,?,?,?,?,?,?)").run('bio', 'profile', 'Bio', 'bio', t, t, 'test');
  raw.prepare("INSERT INTO content (id, kind, title, ext_key, created_at, updated_at, created_by) VALUES (?,?,?,?,?,?,?)").run('product-link-tracker-smoke-test', 'product', 'Smoke', 'smoke', t, t, 'test');
  raw.prepare("INSERT OR IGNORE INTO destinations (id, short, url, normalized_url, kind, label, created_at) VALUES (?,?,?,?,?,?,?)").run('d_call', 'call', 'https://example.test/call', 'https://example.test/call', 'booking', 'Call', t);
  raw.prepare("INSERT OR IGNORE INTO destinations (id, short, url, normalized_url, kind, label, created_at) VALUES (?,?,?,?,?,?,?)").run('d_community', 'community', 'https://example.test/community', 'https://example.test/community', 'community', 'Community', t);
  raw.prepare("INSERT OR IGNORE INTO destinations (id, short, url, normalized_url, kind, label, created_at) VALUES (?,?,?,?,?,?,?)").run('d_yt', 'yt', 'https://example.test/yt', 'https://example.test/yt', 'youtube', 'YT', t);
  const link = (code: string, content: string, dest: string, placement: string) =>
    raw.prepare("INSERT INTO links (code, mode, content_id, destination_id, source, medium, account, placement, final_url, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run(code, 'short', content, dest, 'youtube', 'video', 'main', placement, 'https://example.test/x', t, 'test');
  link('vid-call', 'vid', 'd_call', 'description');
  link('vid-community', 'vid', 'd_community', 'description');
  link('bio-call', 'bio', 'd_call', 'bio');
  link('bio-community', 'bio', 'd_community', 'bio');
  link('bio-yt', 'bio', 'd_yt', 'bio');
  link('product-link-tracker-smoke-test-call', 'product-link-tracker-smoke-test', 'd_call', 'cta');
}

function click(raw: DatabaseSync, ts: string, code: string, hash: string, o: { known?: number; is_bot?: number; country?: string } = {}) {
  raw.prepare("INSERT INTO clicks (ts, code, known, is_bot, country, device, os, browser, referrer_host, uniq_hash) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(ts, code, o.known ?? 1, o.is_bot ?? 0, o.country ?? 'FR', 'mobile', 'ios', 'safari', null, hash);
}

test('bot reason: user agent, prefetch, hosting network, on-site link without the site as referrer', () => {
  const base = { uaBot: false, purpose: '', source: 'youtube', referrer: null, asn: 3215, asOrg: 'Orange', sites: siteHosts('https://www.example.com/') };
  assert.equal(botReason(base), null);
  assert.equal(botReason({ ...base, uaBot: true }), 'ua');
  assert.equal(botReason({ ...base, purpose: 'Sec-Purpose prefetch;prerender' }), 'prefetch');
  assert.equal(botReason({ ...base, asn: 24940, asOrg: 'Hetzner Online GmbH' }), 'hosting');
  // A blog or site button needs your site (SITE_HOSTS) as referrer (refHost has already dropped www.).
  assert.equal(botReason({ ...base, source: 'blog' }), 'no_site_referrer');
  assert.equal(botReason({ ...base, source: 'website', referrer: 'google.com' }), 'no_site_referrer');
  assert.equal(botReason({ ...base, source: 'blog', referrer: 'example.com' }), null);
  assert.equal(botReason({ ...base, source: 'website', referrer: 'example.com' }), null);
  assert.equal(botReason({ ...base, source: 'blog', referrer: 'example.com.evil.example' }), 'no_site_referrer');
  // SITE_HOSTS empty: the on-site rule is off.
  assert.equal(botReason({ ...base, source: 'blog', sites: siteHosts('') }), null);
});

test('hosting networks: by number and by name; iCloud Private Relay and ISPs never', () => {
  for (const [asn, org] of [[16509, 'Amazon.com, Inc.'], [396982, 'Google Cloud'], [8075, 'Microsoft Corporation'], [14061, 'DigitalOcean, LLC'], [16276, 'OVH SAS'], [12876, 'Scaleway'], [63949, 'Akamai Connected Cloud'], [31898, 'Oracle Corporation'], [45102, 'Alibaba'], [132203, 'Tencent'], [51167, 'Contabo GmbH'], [20473, 'The Constant Company'], [60781, 'LeaseWeb Netherlands B.V.']] as const) {
    assert.equal(isHostingNetwork(asn, org), true, `${asn} ${org}`);
  }
  assert.equal(isHostingNetwork(999999, 'Hetzner Online GmbH'), true);
  assert.equal(isHostingNetwork(null, 'DigitalOcean, LLC'), true);
  assert.equal(isHostingNetwork(36183, 'Akamai Technologies, Inc.'), false);
  assert.equal(isHostingNetwork(13335, 'Cloudflare, Inc.'), false);
  for (const [asn, org] of [[3215, 'Orange S.A.'], [7922, 'Comcast Cable Communications, LLC'], [3320, 'Deutsche Telekom AG']] as const) {
    assert.equal(isHostingNetwork(asn, org), false, org);
  }
  assert.equal(isHostingNetwork(null, null), false);
  assert.equal(cleanAsn('24940'), 24940);
  assert.equal(cleanAsn(-1), null);
  assert.equal(cleanAsn(1.5), null);
  assert.equal(cleanOrg('  OVH\u0000 SAS '), 'OVH SAS');
  assert.equal(cleanOrg(''), null);
});

test('recordClick stores the reason, never the network or the address', async () => {
  resetSaltCache();
  const { raw, d1: db } = d1();
  const env = { DB: db, SITE_HOSTS: 'example.com', PUBLIC_ORIGIN: 'https://go.example.test' } as unknown as Env;
  const link = (source: string) => ({ code: `x-${source}`, source, final_url: 'https://example.test/', content_id: 'c', destination_id: 'd' }) as unknown as LinkRow;
  const req = (headers: Record<string, string>, cf: Record<string, unknown>) =>
    ({ headers: new Headers({ 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/605.1', 'CF-Connecting-IP': '203.0.113.9', ...headers }), cf }) as unknown as Request;
  const isp = { country: 'FR', asn: 3215, asOrganization: 'Orange S.A.' };
  await recordClick(env, req({}, isp), 'x-blog', link('blog'));
  await recordClick(env, req({ Referer: 'https://www.example.com/blog/rag/' }, isp), 'x-blog', link('blog'));
  await recordClick(env, req({}, { country: 'DE', asn: 24940, asOrganization: 'Hetzner Online GmbH' }), 'x-youtube', link('youtube'));
  await recordClick(env, req({}, isp), 'x-youtube', link('youtube'));
  const rows = raw.prepare('SELECT * FROM clicks ORDER BY id').all() as Array<Record<string, unknown>>;
  assert.deepEqual(rows.map((r) => [r.is_bot, r.bot_reason]), [[1, 'no_site_referrer'], [0, null], [1, 'hosting'], [0, null]]);
  const stored = JSON.stringify(rows);
  for (const s of ['203.0.113.9', 'Hetzner', 'Orange']) assert.ok(!stored.includes(s), s);
  assert.ok(!Object.keys(rows[0]).some((k) => /asn|as_org|ip/i.test(k)), Object.keys(rows[0]).join());
});

test('sweeps: 3 codes in 10 s from one visitor, or one piece to 2 destinations in 90 s', () => {
  const t0 = Date.parse('2026-11-01T19:53:00.000Z');
  const r = (id: number, s: number, code: string, hash: string, content: string, dest: string): SweepRow =>
    ({ id, ts: new Date(t0 + s * 1000).toISOString(), code, uniq_hash: hash, content_id: content, destination_id: dest });
  const swept = findSweeps([
    // a bio sweep: three profile links within 2 s
    r(1, 0, 'bio-call', 'a', 'bio', 'd_call'), r(2, 1, 'bio-community', 'a', 'bio', 'd_community'), r(3, 2, 'bio-yt', 'a', 'bio', 'd_yt'),
    // three codes, but spread over 30 s and across pieces: a person
    r(4, 0, 'p1-call', 'b', 'p1', 'd_call'), r(5, 15, 'p2-call', 'b', 'p2', 'd_call'), r(6, 30, 'p3-call', 'b', 'p3', 'd_call'),
    // one post's call and Community links 60 s apart: a sweep
    r(7, 0, 'vid-call', 'c', 'vid', 'd_call'), r(8, 60, 'vid-community', 'c', 'vid', 'd_community'),
    // the same two links 2 minutes apart: a person who came back
    r(9, 0, 'vid-call', 'd', 'vid', 'd_call'), r(10, 120, 'vid-community', 'd', 'vid', 'd_community'),
    // the same link twice is never a sweep
    r(11, 0, 'vid-call', 'e', 'vid', 'd_call'), r(12, 1, 'vid-call', 'e', 'vid', 'd_call'),
    // two visitors on the same post at once are not one sweep
    r(13, 0, 'vid-call', 'f', 'vid', 'd_call'), r(14, 1, 'vid-community', 'g', 'vid', 'd_community'),
    // no hash (salt unset): never grouped
    { ...r(15, 0, 'vid-call', 'x', 'vid', 'd_call'), uniq_hash: null }, { ...r(16, 1, 'vid-community', 'x', 'vid', 'd_community'), uniq_hash: null },
  ]);
  assert.deepEqual([...swept].sort((a, b) => a - b), [1, 2, 3, 7, 8]);
});

test('summary and clicks_summary count the same clicks: no bots, sweeps, smoke or unknown codes; report days', async () => {
  const { raw, d1: db } = d1();
  seed(raw);
  // 21:30 UTC two days ago (report days are UTC days with the default DAY_OFFSET_HOURS = 0).
  const late = new Date(NOW - 2 * 86_400_000);
  late.setUTCHours(21, 30, 0, 0);
  const lateTs = late.toISOString();
  const reportDayStr = new Date(late.getTime() + DAY_OFFSET_HOURS * 3_600_000).toISOString().slice(0, 10);
  click(raw, lateTs, 'vid-call', 'h1');                                  // counts
  click(raw, iso(3_600_000), 'vid-call', 'h2');                          // counts
  click(raw, iso(3_600_000 - 5_000), 'vid-call', 'h2');                  // counts (same link again)
  click(raw, iso(7_200_000), 'vid-call', 'h3', { is_bot: 1 });           // bot
  click(raw, iso(9_000_000), 'bio-call', 'h4');                          // bio sweep x3
  click(raw, iso(9_000_000 - 900), 'bio-community', 'h4');
  click(raw, iso(9_000_000 - 1_800), 'bio-yt', 'h4');
  click(raw, iso(10_000_000), 'vid-call', 'h5');                         // post sweep x2
  click(raw, iso(10_000_000 - 40_000), 'vid-community', 'h5');
  click(raw, iso(11_000_000), 'product-link-tracker-smoke-test-call', 'h6'); // smoke
  click(raw, iso(12_000_000), 'no-such-code', 'h7', { known: 0 });       // unknown
  raw.prepare("UPDATE clicks SET bot_reason = 'hosting' WHERE is_bot = 1").run();

  const s = await summary(db, 7) as any;
  assert.equal(s.day_tz, DAY_TZ);
  assert.equal(s.totals.clicks, 3);
  assert.equal(s.totals.uniques, 2);
  assert.equal(s.totals.sweeps, 5);
  assert.equal(s.totals.bots, 6);
  assert.equal(s.totals.unknown, 1);
  assert.deepEqual(s.per_link.map((r: any) => [r.code, r.clicks, r.uniques]), [['vid-call', 3, 2]]);
  assert.ok(s.per_link_day.some((r: any) => r.code === 'vid-call' && r.day === reportDayStr && r.clicks === 1), JSON.stringify(s.per_link_day));
  assert.equal(s.per_day.reduce((n: number, r: any) => n + r.clicks, 0), 3);
  assert.equal(s.countries.reduce((n: number, r: any) => n + r.clicks, 0), 3);
  assert.equal(s.devices.reduce((n: number, r: any) => n + r.clicks, 0), 3);
  assert.equal(s.referrers.reduce((n: number, r: any) => n + r.clicks, 0), 3);
  assert.equal(s.hours.reduce((n: number, r: any) => n + r.clicks, 0), 3);
  assert.deepEqual(s.bot_reasons, [{ reason: 'hosting', clicks: 1 }, { reason: 'sweep', clicks: 5 }]);
  assert.deepEqual(s.unknown_codes.map((r: any) => r.code), ['no-such-code']);

  const byCode = await clickSummary(db, 7, 'code') as any;
  assert.deepEqual(byCode.rows.map((r: any) => [r.key, r.clicks, r.unique_clicks]), [['vid-call', 3, 2]]);
  assert.equal(byCode.bots_excluded, 6);
  assert.equal(byCode.sweeps_excluded, 5);
  const byDay = await clickSummary(db, 7, 'day') as any;
  assert.equal(byDay.day_tz, DAY_TZ);
  assert.ok(byDay.rows.some((r: any) => r.key === reportDayStr && r.clicks === 1), JSON.stringify(byDay.rows));
  const byContent = await clickSummary(db, 7, 'source', 'vid') as any;
  assert.deepEqual(byContent.rows.map((r: any) => [r.key, r.clicks]), [['youtube', 3]]);
});
