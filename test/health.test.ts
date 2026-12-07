import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runHealth, botWall } from '../src/core/health.ts';

/** A D1 stand-in: the select returns the given destinations, every update is accepted. */
function fakeDb(rows: Array<{ id: string; url: string }>) {
  const stmt = (results: unknown[]) => ({ bind: () => ({ all: async () => ({ results }), run: async () => ({}) }) });
  return { prepare: (sql: string) => stmt(/^SELECT/i.test(sql) ? rows : []) } as unknown as D1Database;
}

test('a bot-wall host that hangs is not a broken link, a real 404 or a plain host that hangs is', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    if (url.includes('tiktok.com')) throw new Error('TimeoutError: The operation was aborted due to timeout.');
    if (url.includes('missing')) return new Response('', { status: 404 });
    if (url.includes('hangs')) throw new Error('TimeoutError: The operation was aborted due to timeout.');
    return new Response('', { status: 200 });
  }) as typeof fetch;
  try {
    const h = await runHealth(fakeDb([
      { id: 'tt', url: 'https://www.tiktok.com/@example' },
      { id: 'gone', url: 'https://example.com/missing' },
      { id: 'slow', url: 'https://example.org/hangs' },
      { id: 'ok', url: 'https://example.net/fine' },
    ]));
    assert.deepEqual(h.broken.map((b) => b.id).sort(), ['gone', 'slow']);
    assert.equal(h.checked, 4);
  } finally { globalThis.fetch = real; }
});

test('botWall: Instagram, TikTok, X, Facebook, LinkedIn and their subdomains; not look-alikes or bad URLs', () => {
  for (const u of ['https://www.tiktok.com/@a', 'https://instagram.com/a', 'https://x.com/a', 'https://m.facebook.com/a', 'https://www.linkedin.com/in/a']) assert.equal(botWall(u), true, u);
  for (const u of ['https://nottiktok.example.org/a', 'https://tiktok.com.example.org/a', 'https://example.com/tiktok.com', 'not a url']) assert.equal(botWall(u), false, u);
});
