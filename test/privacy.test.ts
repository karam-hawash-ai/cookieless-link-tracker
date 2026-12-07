// Privacy hardening (2026-11-05): a random salt per UTC day that is deleted after its day, no long-lived
// secret behind uniq_hash, and 24-month retention with a permanent daily roll-up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { d1 } from './d1.ts';
import { recordClick } from '../src/core/track.ts';
import { sha256Hex } from '../src/core/hash.ts';
import { resetSaltCache, todaysSalt } from '../src/db/salt.ts';
import { maintenanceStatus, retentionCutoff, runMaintenance } from '../src/db/retention.ts';
import { summary } from '../src/db/summary.ts';
import { DAY_OFFSET_HOURS } from '../src/db/sweeps.ts';

// Two tests pin exact UTC day boundaries; they are skipped when you set a report-day offset.
const UTC_ONLY = { skip: DAY_OFFSET_HOURS !== 0 ? 'written for UTC report days (DAY_OFFSET_HOURS = 0)' : false };
import type { LinkRow } from '../src/db/repo.ts';
import type { Env } from '../src/env.ts';

const DAY = 86_400_000;
const today = () => new Date().toISOString().slice(0, 10);
const rows = (raw: DatabaseSync, sql: string, ...a: never[]) => raw.prepare(sql).all(...a).map((r) => ({ ...(r as object) })) as Array<Record<string, unknown>>;

function seed(raw: DatabaseSync) {
  const t = '2026-10-01T00:00:00.000Z';
  raw.prepare('INSERT INTO content (id, kind, title, ext_key, created_at, updated_at, created_by) VALUES (?,?,?,?,?,?,?)').run('vid', 'youtube_video', 'Vid', 'yt:vid', t, t, 't');
  raw.prepare('INSERT INTO content (id, kind, title, ext_key, created_at, updated_at, created_by) VALUES (?,?,?,?,?,?,?)').run('bio', 'profile', 'Bio', 'bio', t, t, 't');
  for (const [id, short] of [['d_call', 'call'], ['d_community', 'community'], ['d_yt', 'yt']]) {
    raw.prepare('INSERT OR IGNORE INTO destinations (id, short, url, normalized_url, kind, label, created_at) VALUES (?,?,?,?,?,?,?)').run(id, short, `https://example.test/${id}`, `https://example.test/${id}`, 'website', id, t);
  }
  const link = (code: string, content: string, dest: string) =>
    raw.prepare("INSERT INTO links (code, mode, content_id, destination_id, source, medium, account, placement, final_url, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run(code, 'short', content, dest, 'youtube', 'video', 'main', 'description', 'https://example.test/x', t, 't');
  link('vid-call', 'vid', 'd_call');
  link('vid-community', 'vid', 'd_community');
  link('bio-call', 'bio', 'd_call');
  link('bio-community', 'bio', 'd_community');
  link('bio-yt', 'bio', 'd_yt');
}

function click(raw: DatabaseSync, ts: string, code: string, hash: string | null, o: { known?: number; is_bot?: number; country?: string; device?: string } = {}) {
  raw.prepare('INSERT INTO clicks (ts, code, known, is_bot, country, device, os, browser, referrer_host, uniq_hash) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(ts, code, o.known ?? 1, o.is_bot ?? 0, o.country ?? 'FR', o.device ?? 'mobile', 'ios', 'safari', null, hash);
}

const req = (ip: string, ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/605.1') =>
  ({ headers: new Headers({ 'User-Agent': ua, 'CF-Connecting-IP': ip }), cf: { country: 'FR', asn: 3215, asOrganization: 'Orange S.A.' } }) as unknown as Request;
const link = { code: 'vid-call', source: 'youtube', mode: 'short', final_url: 'https://example.test/x', content_id: 'vid', destination_id: 'd_call', account: 'main' } as unknown as LinkRow;

test('the day salt is random, made once per UTC day, and a past day never gets a new one', async () => {
  resetSaltCache();
  const { raw, d1: db } = d1();
  const a = await todaysSalt(db, today());
  assert.ok(a && a.first && /^[0-9a-f]{64}$/.test(a.salt));
  const b = await todaysSalt(db, today());
  assert.deepEqual(b, { salt: a.salt, first: false }, 'cached for the rest of the day');
  resetSaltCache(); // another isolate reads the same row
  assert.equal((await todaysSalt(db, today()))?.salt, a.salt);
  assert.equal(rows(raw, 'SELECT * FROM day_salt').length, 1);
  assert.equal(await todaysSalt(db, '2020-01-01'), null, 'a past day with no salt gets none, and none is created');
  assert.equal(rows(raw, 'SELECT * FROM day_salt').length, 1);
  resetSaltCache();
});

test('uniq_hash = sha256(day salt | IP | full user agent) cut to 20 hex; same person once a day, new salt = unrelated hash', async () => {
  resetSaltCache();
  const { raw, d1: db } = d1();
  seed(raw);
  const env = { DB: db, PUBLIC_ORIGIN: 'https://go.example.test' } as unknown as Env; // no HASH_SALT anywhere
  const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/605.1';
  await recordClick(env, req('203.0.113.9'), 'vid-call', link);
  await recordClick(env, req('203.0.113.9'), 'vid-call', link);
  await recordClick(env, req('203.0.113.10'), 'vid-call', link);
  const [r1, r2, r3] = rows(raw, 'SELECT uniq_hash FROM clicks ORDER BY id').map((r) => r.uniq_hash as string);
  const salt1 = (rows(raw, 'SELECT salt FROM day_salt')[0] as { salt: string }).salt;
  assert.equal(r1, (await sha256Hex(`${salt1}|203.0.113.9|${ua}`)).slice(0, 20));
  assert.equal(r1, r2, 'same IP and user agent, same day: one visitor');
  assert.notEqual(r1, r3, 'another IP: another visitor');
  // "Tomorrow": a different salt for the same person gives an unrelated hash.
  raw.prepare('UPDATE day_salt SET salt = ?').run('f'.repeat(64));
  resetSaltCache();
  await recordClick(env, req('203.0.113.9'), 'vid-call', link);
  const r4 = (rows(raw, 'SELECT uniq_hash FROM clicks ORDER BY id DESC LIMIT 1')[0] as { uniq_hash: string }).uniq_hash;
  assert.notEqual(r4, r1);
  const stored = JSON.stringify(rows(raw, 'SELECT * FROM clicks'));
  assert.ok(!stored.includes('203.0.113'), 'no address in the click rows');
  resetSaltCache();
});

test('if the salt cannot be read the click is still saved, without a hash', async () => {
  resetSaltCache();
  const { raw, d1: db } = d1();
  seed(raw);
  raw.exec('DROP TABLE day_salt');
  const env = { DB: db, PUBLIC_ORIGIN: 'https://go.example.test' } as unknown as Env;
  const prev = console.error;
  console.error = () => {};
  try { await recordClick(env, req('203.0.113.9'), 'vid-call', link); } finally { console.error = prev; }
  const r = rows(raw, 'SELECT code, uniq_hash FROM clicks');
  assert.deepEqual(r, [{ code: 'vid-call', uniq_hash: null }]);
  resetSaltCache();
});

test('maintenance deletes every salt older than today and keeps today\'s; it runs once a day unless forced', async () => {
  const { raw, d1: db } = d1();
  const now = new Date('2026-11-05T10:00:00.000Z');
  for (const d of ['2026-11-03', '2026-11-04', '2026-11-05']) raw.prepare('INSERT INTO day_salt (day, salt, created_at) VALUES (?,?,?)').run(d, 'aa', d);
  const r1 = await runMaintenance(db, now);
  assert.equal(r1.ran, true);
  assert.equal(r1.salts_deleted, 2);
  assert.deepEqual(rows(raw, 'SELECT day FROM day_salt'), [{ day: '2026-11-05' }]);
  const r2 = await runMaintenance(db, new Date('2026-11-05T18:00:00.000Z'));
  assert.deepEqual([r2.ran, r2.reason], [false, 'already_ran_today']);
  const r3 = await runMaintenance(db, new Date('2026-11-05T18:00:00.000Z'), { force: true });
  assert.equal(r3.ran, true);
  const st = await maintenanceStatus(db, now);
  assert.equal(st.salts_held.count, 1);
  assert.equal(st.retention_months, 24);
  assert.ok(!JSON.stringify(st).includes('"salt"'), 'status never carries a salt');
});

test('retention cutoff: the first report-day boundary at or after now minus 24 months (UTC days)', UTC_ONLY, () => {
  assert.equal(retentionCutoff(new Date('2028-11-05T13:00:00.000Z')), '2026-11-06T00:00:00.000Z');
  assert.equal(retentionCutoff(new Date('2028-11-06T00:00:00.000Z')), '2026-11-06T00:00:00.000Z', 'exactly on a boundary');
  assert.equal(retentionCutoff(new Date('2028-11-06T00:00:00.001Z')), '2026-11-07T00:00:00.000Z');
  // Nothing is ever kept longer than 24 months.
  const now = new Date('2030-03-17T05:30:00.000Z');
  const limit = new Date('2028-03-17T05:30:00.000Z').getTime();
  assert.ok(Date.parse(retentionCutoff(now)) >= limit && Date.parse(retentionCutoff(now)) - limit < DAY);
});

test('clicks older than the cutoff are rolled up and deleted (bots, unknown codes, smoke included); newer ones stay; a re-run changes nothing', UTC_ONLY, async () => {
  const { raw, d1: db } = d1();
  seed(raw);
  const now = new Date('2028-11-05T13:00:00.000Z'); // cutoff 2026-11-06T00:00:00Z
  // UTC day 2026-10-20
  click(raw, '2026-10-20T08:00:00.000Z', 'vid-call', 'hhh1', { country: 'FR' });
  click(raw, '2026-10-20T09:00:00.000Z', 'vid-call', 'hhh1', { country: 'FR' }); // same visitor
  click(raw, '2026-10-20T10:00:00.000Z', 'vid-call', 'hhh2', { country: 'DE', device: 'desktop' });
  click(raw, '2026-10-20T11:00:00.000Z', 'vid-call', 'bot1', { is_bot: 1 });
  click(raw, '2026-10-20T12:00:00.000Z', 'nope-xyz', 'hhh3', { known: 0 });
  click(raw, '2026-10-20T12:30:00.000Z', 'product-link-tracker-smoke-test-call', 'smk1'); // the smoke link never counts anywhere
  // a sweep: one visitor opens three bio links within 2 seconds
  click(raw, '2026-10-20T13:00:00.000Z', 'bio-call', 'swp1');
  click(raw, '2026-10-20T13:00:01.000Z', 'bio-community', 'swp1');
  click(raw, '2026-10-20T13:00:02.000Z', 'bio-yt', 'swp1');
  // UTC day 2026-11-05 ends exactly at the cutoff; the next click is the first one that stays
  click(raw, '2026-11-05T23:59:59.000Z', 'vid-community', 'hhh4');
  click(raw, '2026-11-06T00:00:00.000Z', 'vid-community', 'hhh5');
  click(raw, '2028-11-04T08:00:00.000Z', 'vid-call', 'new1');

  const report = await runMaintenance(db, now, { force: true });
  assert.deepEqual([report.ran, report.days_rolled, report.clicks_deleted, report.more_days_waiting], [true, 2, 10, false]);
  assert.equal(rows(raw, "SELECT * FROM click_daily WHERE code LIKE 'product-link-tracker-smoke-test%'").length, 0, 'smoke is deleted, never rolled up');
  assert.deepEqual(rows(raw, 'SELECT code, uniq_hash FROM clicks ORDER BY ts'), [{ code: 'vid-community', uniq_hash: 'hhh5' }, { code: 'vid-call', uniq_hash: 'new1' }]);

  assert.deepEqual(rows(raw, "SELECT code, clicks, uniques, bots FROM click_daily WHERE day = '2026-10-20' ORDER BY code"), [
    { code: 'bio-call', clicks: 0, uniques: 0, bots: 1 },
    { code: 'bio-community', clicks: 0, uniques: 0, bots: 1 },
    { code: 'bio-yt', clicks: 0, uniques: 0, bots: 1 },
    { code: 'vid-call', clicks: 3, uniques: 2, bots: 1 },
  ]);
  assert.deepEqual(rows(raw, "SELECT code, clicks, uniques, bots FROM click_daily WHERE day = '2026-11-05'"), [{ code: 'vid-community', clicks: 1, uniques: 1, bots: 0 }]);
  assert.deepEqual(rows(raw, "SELECT country, clicks FROM click_daily_country WHERE day = '2026-10-20' AND code = 'vid-call' ORDER BY country"), [{ country: 'DE', clicks: 1 }, { country: 'FR', clicks: 2 }]);
  assert.deepEqual(rows(raw, "SELECT device, clicks FROM click_daily_device WHERE day = '2026-10-20' AND code = 'vid-call' ORDER BY device"), [{ device: 'desktop', clicks: 1 }, { device: 'mobile', clicks: 2 }]);
  // nothing per person survives in any roll-up table
  for (const t of ['click_daily', 'click_daily_country', 'click_daily_device']) {
    assert.ok(!rows(raw, `SELECT name FROM pragma_table_info('${t}')`).some((c) => /hash|ip|agent|ref/i.test(String(c.name))), t);
  }
  const before = JSON.stringify(rows(raw, 'SELECT * FROM click_daily ORDER BY day, code'));
  const again = await runMaintenance(db, now, { force: true });
  assert.deepEqual([again.days_rolled, again.clicks_deleted], [0, 0]);
  assert.equal(JSON.stringify(rows(raw, 'SELECT * FROM click_daily ORDER BY day, code')), before);
});

test('Lifetime keeps working: after the raw clicks are rolled up and deleted, /api/summary gives the same totals', async () => {
  const { raw, d1: db } = d1();
  seed(raw);
  const at = (daysAgo: number, hour: number, min = 0) => {
    const d = new Date(Date.now() - daysAgo * DAY);
    d.setUTCHours(hour, min, 0, 0);
    return d.toISOString();
  };
  // Mid-day times on three recent days, a distinct visitor hash per day, plus a bot and a sweep.
  for (const [d, tag] of [[3, 'a'], [4, 'b'], [5, 'c']] as const) {
    click(raw, at(d, 8), 'vid-call', `${tag}1`, { country: 'FR' });
    click(raw, at(d, 9), 'vid-call', `${tag}2`, { country: 'DE', device: 'desktop' });
    click(raw, at(d, 9, 30), 'vid-community', `${tag}3`, { country: 'FR' });
    click(raw, at(d, 10), 'vid-call', `${tag}bot`, { is_bot: 1 });
    click(raw, at(d, 11), 'bio-call', `${tag}s`);
    click(raw, at(d, 11, 0), 'bio-community', `${tag}s`);
    click(raw, at(d, 11, 0), 'bio-yt', `${tag}s`);
  }
  const live = (await summary(db, 30)) as Record<string, any>;
  assert.ok(live.totals.clicks > 0 && live.totals.bots > 0);
  assert.equal(rows(raw, 'SELECT * FROM click_daily').length, 0, 'nothing rolled up yet: the roll-up adds nothing today');

  // Two years and a few days later every one of those clicks is past retention.
  await runMaintenance(db, new Date(Date.now() + 735 * DAY), { force: true });
  assert.equal(rows(raw, 'SELECT COUNT(*) AS n FROM clicks')[0].n, 0, 'the raw clicks are gone');
  const lifetime = (await summary(db, 30)) as Record<string, any>;

  const norm = (a: Array<Record<string, unknown>>, ...keys: string[]) =>
    a.map((r) => keys.map((k) => String(r[k])).join('|')).sort();
  assert.deepEqual(lifetime.totals.clicks, live.totals.clicks);
  assert.deepEqual(lifetime.totals.uniques, live.totals.uniques);
  assert.deepEqual(lifetime.totals.bots, live.totals.bots);
  assert.deepEqual(norm(lifetime.per_link_day, 'code', 'day', 'clicks', 'uniques'), norm(live.per_link_day, 'code', 'day', 'clicks', 'uniques'));
  assert.deepEqual(norm(lifetime.per_link, 'code', 'clicks', 'uniques'), norm(live.per_link, 'code', 'clicks', 'uniques'));
  assert.deepEqual(norm(lifetime.countries, 'day', 'country', 'clicks'), norm(live.countries, 'day', 'country', 'clicks'));
  assert.deepEqual(norm(lifetime.devices, 'day', 'device', 'os', 'browser', 'clicks'), norm(live.devices, 'day', 'device', 'os', 'browser', 'clicks'));
  assert.deepEqual(norm(lifetime.per_day, 'day', 'source', 'clicks'), norm(live.per_day, 'day', 'source', 'clicks'));
});
