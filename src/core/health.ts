// Checks destinations, oldest-checked first, within the free plan's 50 subrequests per invocation.

export async function runHealth(db: D1Database, limit = 40) {
  const { results } = await db
    .prepare("SELECT id, url FROM destinations WHERE active = 1 AND kind != 'test' ORDER BY COALESCE(last_checked_at, '') ASC LIMIT ?1")
    .bind(limit)
    .all<{ id: string; url: string }>();
  const out: { id: string; url: string; status: number; error: string | null }[] = [];
  await Promise.all(results.map(async (d) => {
    let status = 0;
    let error: string | null = null;
    try {
      // GET, not HEAD: several platforms answer HEAD with 405/404 for pages that work.
      const r = await fetch(d.url, { method: 'GET', redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LinkTrackerHealth/1.0)' }, signal: AbortSignal.timeout(10_000) });
      status = r.status;
      await r.body?.cancel();
    } catch (e) {
      error = String(e).slice(0, 200);
    }
    await db.prepare('UPDATE destinations SET last_checked_at = ?2, last_status = ?3, last_error = ?4 WHERE id = ?1')
      .bind(d.id, new Date().toISOString(), status, error).run();
    out.push({ id: d.id, url: d.url, status, error });
  }));
  // 403/429 from Instagram, TikTok and X are bot walls, not broken links. So is a hang or a dropped connection from
  // them: TikTok profile pages often time out for a server fetch while they open fine in a browser. A real 404 or
  // 5xx from them still counts.
  const broken = out.filter((r) => (r.error && !botWall(r.url)) || r.status === 404 || r.status === 410 || r.status >= 500);
  return { checked: out.length, broken, results: out };
}

const BOT_WALL_HOSTS = /(^|\.)(instagram|tiktok|x|twitter|facebook|linkedin)\.com$/i;

export function botWall(url: string): boolean {
  try { return BOT_WALL_HOSTS.test(new URL(url).hostname); } catch { return false; }
}
