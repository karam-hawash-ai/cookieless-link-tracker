import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify, nextFree, contentBase } from '../src/core/slug.ts';
import { codeCandidates, pickCode } from '../src/core/codes.ts';
import { parseUa } from '../src/core/ua.ts';
import { buildFinalUrl, normalizeUrl, findUrls, isOwned, shortCode, hasUtm, configureOwned, parseOwned } from '../src/core/url.ts';

configureOwned('example.com, github.com/example-org, instagram.com/example.handle, youtube.com/@examplechannel');
import { checkText } from '../src/core/textcheck.ts';

test('YouTube title becomes a readable id', () => {
  assert.equal(slugify('Claude Code Just Changed 11 Things (Here’s What Matters)'), 'claude-code-just-changed-11-things-heres-what-matters');
  assert.equal(slugify('CLAUDE.md: Stop Writing It Wrong!'), 'claude-md-stop-writing-it-wrong');
  assert.equal(slugify('Café & Crème 🚀'), 'cafe-and-creme');
  assert.equal(slugify('!!!'), 'untitled');
});

test('long titles are cut at a word boundary', () => {
  const s = slugify('The Complete Guide To Building AI Agents With n8n And Claude Code For Small Bakeries In Lisbon');
  assert.ok(s.length <= 60, s);
  assert.ok(!s.endsWith('-'));
  assert.equal(s, 'the-complete-guide-to-building-ai-agents-with-n8n-and-claude');
});

test('a repeated title gets -2, then -3', () => {
  const taken = new Set(['same-title', 'same-title-2']);
  assert.equal(nextFree('same-title', (x) => taken.has(x)), 'same-title-3');
  assert.equal(nextFree('fresh', (x) => taken.has(x)), 'fresh');
});

test('content kinds get their prefix; YouTube gets none', () => {
  assert.equal(contentBase('youtube_video', 'My Video'), 'my-video');
  assert.equal(contentBase('youtube_short', 'My Short'), 'my-short');
  assert.equal(contentBase('community_post', 'Hooks that crash'), 'community-hooks-that-crash');
  assert.equal(contentBase('podcast_episode', 'Ep One'), 'podcast-episode-ep-one', 'a kind without a rule gets its own name as prefix');
});

test('codes: shortest free form wins, then placement, then source, then -n', () => {
  const c = codeCandidates('my-video', 'community', 'youtube', 'pinned_comment', 'short');
  assert.deepEqual(c, ['my-video-community', 'my-video-community-pc', 'my-video-community-yt-pc']);
  assert.equal(pickCode(c, () => false), 'my-video-community');
  assert.equal(pickCode(c, (x) => x === 'my-video-community'), 'my-video-community-pc');
  const all = new Set(c);
  assert.equal(pickCode(c, (x) => all.has(x)), 'my-video-community-yt-pc-2');
  assert.equal(codeCandidates('ads-webinar', 'call', 'meta', 'cta', 'direct')[0], 'ads-webinar-call-dl');
});

test('final URL keeps Community ref and adds the five params', () => {
  const u = new URL(buildFinalUrl('https://www.github.com/example-org/about?ref=abc', {
    source: 'youtube', medium: 'video', campaign: 'my-video', content: 'description', id: 'my-video-community',
  }));
  assert.equal(u.searchParams.get('ref'), 'abc');
  assert.equal(u.searchParams.get('utm_source'), 'youtube');
  assert.equal(u.searchParams.get('utm_medium'), 'video');
  assert.equal(u.searchParams.get('utm_campaign'), 'my-video');
  assert.equal(u.searchParams.get('utm_content'), 'description');
  assert.equal(u.searchParams.get('utm_id'), 'my-video-community');
});

test('normalizeUrl makes duplicates comparable', () => {
  assert.equal(normalizeUrl('https://WWW.Example.com/call/'), 'https://example.com/call');
  assert.equal(normalizeUrl('http://example.com/call?utm_source=x&b=2&a=1'), 'https://example.com/call?a=1&b=2');
  assert.ok(hasUtm('https://example.com/call?utm_source=x'));
});

test('owned vs third-party links come from OWNED_HOSTS', () => {
  assert.ok(isOwned('https://example.com/call'));
  assert.ok(isOwned('https://www.example.com/blog/x'));
  assert.ok(isOwned('https://www.github.com/example-org/about'));
  assert.ok(!isOwned('https://www.github.com/someone-else'));
  assert.ok(!isOwned('https://www.github.com/example-org-other'), 'a path prefix matches whole segments only');
  assert.ok(!isOwned('https://github.com/anthropics/claude-code'));
  assert.ok(isOwned('https://www.instagram.com/example.handle/'));
  assert.ok(isOwned('https://m.youtube.com/@examplechannel/videos'));
  assert.ok(!isOwned('https://example.com.attacker.example.net/'));
  assert.deepEqual(parseOwned(' https://www.Example.com/ , community.com/Club/ ,, '), [{ host: 'example.com', path: '' }, { host: 'community.com', path: '/club' }]);
  assert.equal(isOwned('https://example.com/x', []), false, 'no rules: nothing is owned');
  assert.equal(shortCode('https://go.example.com/my-video-community', 'https://go.example.com'), 'my-video-community');
  assert.equal(shortCode('https://example.com/call', 'https://go.example.com'), null);
});

test('findUrls catches bare links and ignores filenames', () => {
  const f = findUrls('Mail contact@example.com. Book here example.com/call. Read CLAUDE.md and https://github.com/x/y, or go.example.com/abc!');
  assert.deepEqual(f.map((x) => x.raw), ['example.com/call', 'https://github.com/x/y', 'go.example.com/abc']);
});

test('user agents: devices, in-app browsers, bots', () => {
  assert.deepEqual(parseUa('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Instagram 350.0'), { isBot: false, device: 'mobile', os: 'ios', browser: 'instagram_app' });
  assert.equal(parseUa('Slackbot-LinkExpanding 1.0 (+robots)').isBot, true);
  assert.equal(parseUa('facebookexternalhit/1.1').isBot, true);
  assert.equal(parseUa('Mozilla/5.0 (compatible; Twitterbot/1.0)').isBot, true);
  assert.equal(parseUa('').isBot, true);
  assert.equal(parseUa('node').isBot, true);
  assert.equal(parseUa('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/141.0 Safari/537.36').device, 'desktop');
  assert.equal(parseUa('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36').os, 'android');
});

test('text check flags raw owned links and wrong-content codes', async () => {
  const links: Record<string, any> = {
    'my-video-call': { code: 'my-video-call', content_id: 'my-video', status: 'active' },
    'other-call': { code: 'other-call', content_id: 'other', status: 'active' },
  };
  const r = await checkText(
    'Book: https://go.example.com/my-video-call or example.com/call, also go.example.com/other-call and go.example.com/nope. Docs: https://docs.anthropic.com',
    'https://go.example.com',
    async (c) => links[c] ?? null,
    'my-video',
  );
  assert.equal(r.ok, false);
  assert.deepEqual(r.issues.map((i) => i.kind).sort(), ['other_content', 'unknown_code', 'untracked']);
  const clean = await checkText('Book: go.example.com/my-video-call', 'https://go.example.com', async (c) => links[c] ?? null, 'my-video');
  assert.equal(clean.ok, true);
});

import { resolveDestination } from '../src/core/resolve.ts';

test('resolve: existing destinations, new owned pages, own videos, third-party links', () => {
  const dests = [
    { id: 'call', short: 'call', url: 'https://example.com/call', normalized_url: 'https://example.com/call', kind: 'booking' },
    { id: 'community_about', short: 'community', url: 'https://www.github.com/example-org/about?ref=abc', normalized_url: 'https://github.com/example-org/about?ref=abc', kind: 'community' },
  ];
  for (const u of ['https://example.com/call', 'https://www.example.com/call/', 'http://example.com/call?utm_source=x']) {
    assert.deepEqual(resolveDestination(u, dests), { kind: 'existing', id: 'call' }, u);
  }
  assert.deepEqual(resolveDestination('https://www.github.com/example-org/about', dests), { kind: 'existing', id: 'community_about' });
  const yt = resolveDestination('https://youtu.be/Vid0000001a', dests, new Set(['Vid0000001a']));
  assert.equal(yt.kind, 'create');
  assert.equal(yt.kind === 'create' && yt.dest.id, 'yt_Vid0000001a');
  const blog = resolveDestination('https://example.com/blog/cut-token-usage/', dests);
  assert.equal(blog.kind, 'create');
  assert.equal(blog.kind === 'create' && blog.dest.id, 'example_com_blog_cut_token_usage');
  assert.equal(blog.kind === 'create' && blog.dest.short, 'blog');
  const guide = resolveDestination('https://example.com/guide', dests);
  assert.equal(guide.kind === 'create' && guide.dest.short, 'guide');
  const home = resolveDestination('https://example.com/?utm_source=old', dests);
  assert.equal(home.kind === 'create' && home.dest.id, 'example_com');
  assert.equal(home.kind === 'create' && home.dest.url, 'https://example.com/');
  assert.deepEqual(resolveDestination('https://github.com/anthropics/claude-code', dests), { kind: 'skip', reason: 'third-party link' });
});

test('resolve: a YouTube link means its own video id, never another registered video; a video not yours is left alone', () => {
  const dests = [
    { id: 'yt_AaaaaaaaaaA_t5', short: 'watch', url: 'https://www.youtube.com/watch?v=AaaaaaaaaaA&t=5', normalized_url: 'https://youtube.com/watch?t=5&v=AaaaaaaaaaA', kind: 'youtube_video' },
    { id: 'yt_Vid0000002b_t108', short: 'watch', url: 'https://www.youtube.com/watch?v=Vid0000002b&t=108', normalized_url: 'https://youtube.com/watch?t=108&v=Vid0000002b', kind: 'youtube_video' },
    { id: 'yt_Vid0000002b', short: 'watch', url: 'https://www.youtube.com/watch?v=Vid0000002b', normalized_url: 'https://youtube.com/watch?v=Vid0000002b', kind: 'youtube_video' },
  ];
  assert.deepEqual(resolveDestination('https://www.youtube.com/watch?v=Vid0000002b', dests), { kind: 'existing', id: 'yt_Vid0000002b' }, 'the plain video, not its timestamp');
  // The same video with a timestamp, as youtu.be or a short: that destination.
  for (const u of ['https://www.youtube.com/watch?v=Vid0000002b&t=95s', 'https://youtu.be/Vid0000002b?t=12', 'https://www.youtube.com/shorts/Vid0000002b']) {
    assert.deepEqual(resolveDestination(u, dests), { kind: 'existing', id: 'yt_Vid0000002b' }, u);
  }
  // Someone else's video: never credited to one of yours, never given a destination.
  const other = resolveDestination('https://www.youtube.com/watch?v=AbCdEfGhIjK&t=30s', dests);
  assert.equal(other.kind, 'skip');
  // Your own new video (registered as content): a destination of its own.
  const mine = resolveDestination('https://www.youtube.com/watch?v=AbCdEfGhIjK&t=30s', dests, new Set(['AbCdEfGhIjK']));
  assert.equal(mine.kind === 'create' && mine.dest.id, 'yt_AbCdEfGhIjK');
});
