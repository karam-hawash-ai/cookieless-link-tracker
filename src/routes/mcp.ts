// `/mcp`: the Links connector. Stateless Streamable HTTP, a fresh server per request (sharing one
// across requests is GHSA-345p-7cg4-v4c7). Every tool goes through the same repo functions as the
// REST API, so a link minted here and one minted by a script are the same row.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z, ZodError } from 'zod';
import type { Env } from '../env.ts';
import { can, type Principal } from '../auth.ts';
import {
  ContentInput, DestInput, InputError, audit, getContent, getLink, listDestinations, listLinks, loadVocab,
  mintLink, present, retireLink, upsertContent, upsertDestination,
} from '../db/repo.ts';
import { checkText } from '../core/textcheck.ts';
import { tagText } from '../core/tag.ts';
import { clickSummary } from '../db/stats.ts';

const INSTRUCTIONS = `Links is your link registry. Every link to something you own (your site, booking page, community, profiles, your own videos) that goes into published copy (video descriptions, posts, emails, ads, bios) must be minted here; never write a utm string by hand.
Typical flow: vocab_list (once, to see the allowed values) → content_upsert (once per piece, with a stable key like yt:<videoId> or post:2026-10-12-launch) → text_tag (rewrites a whole block of copy for one surface) or link_mint (one link) → text_check before shipping.
Parameters (source, medium, placement, account) come from vocab_list; an unknown value is refused with the valid values. Content ids are the title slug, -2 on a repeat, frozen once registered.
Tracking is cookieless: never add per-person ids, ad click ids or anything that identifies a visitor.`;

type Out = { content: { type: 'text'; text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };

function result(data: unknown, meta: Record<string, unknown> = {}): Out {
  const body = { ok: true, data, meta: { as_of: new Date().toISOString(), ...meta } };
  return { content: [{ type: 'text', text: JSON.stringify(body, null, 2) }] };
}
function error(e: unknown): Out {
  let body: Record<string, unknown>;
  if (e instanceof InputError) body = { ok: false, error: { code: e.code, message: e.message, ...(e.validValues ? { valid_values: e.validValues } : {}) } };
  else if (e instanceof ZodError) body = { ok: false, error: { code: 'invalid_input', message: 'Input failed validation.', issues: e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) } };
  else {
    console.error('mcp tool', String(e));
    body = { ok: false, error: { code: 'internal', message: 'Something went wrong.' } };
  }
  return { content: [{ type: 'text', text: JSON.stringify(body, null, 2) }], isError: true };
}

export async function handleMcp(req: Request, env: Env, principal: Principal): Promise<Response> {
  const server = new McpServer({ name: 'links', version: '1.0.0' }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
  const db = env.DB;
  const origin = env.PUBLIC_ORIGIN;
  const by = principal.id;

  const guard = (scope: 'read' | 'write') => {
    if (!can(principal, scope)) throw new InputError('forbidden', `This connection cannot ${scope}. Use the WRITE_TOKEN for ${scope} access.`);
  };
  const tool = <S extends z.ZodRawShape>(name: string, description: string, scope: 'read' | 'write', shape: S, fn: (a: z.objectOutputType<S, z.ZodTypeAny>) => Promise<Out>) => {
    server.registerTool(
      name,
      {
        description,
        inputSchema: shape,
        annotations: { readOnlyHint: scope === 'read', destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      (async (args: any) => {
        try {
          guard(scope);
          return await fn(z.object(shape).parse(args ?? {}));
        } catch (e) {
          return error(e);
        }
      }) as any,
    );
  };

  tool('vocab_list', 'The allowed sources, mediums, placements, accounts, content kinds and every destination. Read this before minting.', 'read', {}, async () => {
    const v = await loadVocab(db);
    return result({
      ...Object.fromEntries(Object.entries(v).map(([k, m]) => [k, Object.fromEntries(m)])),
      destinations: (await listDestinations(db)).map((d) => ({ id: d.id, url: d.url, kind: d.kind, label: d.label })),
    });
  });

  tool('content_upsert', 'Register a piece of content (or update its title/urls). The id is assigned by the server: YouTube = title slug, -2 on a repeat, frozen. Pass a stable key (yt:<videoId>, post:2026-10-14-launch, newsletter:42) so registering twice returns the same row.', 'write', ContentInput.shape, async (a) => {
    const r = await upsertContent(db, await loadVocab(db), a, by);
    await audit(db, by, r.created ? 'content.create' : 'content.update', `${r.row.id} ${a.key}`);
    return result({ ...r.row, platform_urls: JSON.parse(r.row.platform_urls || '{}') }, { created: r.created });
  });

  tool('content_get', 'One content piece by id, alias (e.g. EP12) or key, with all its links.', 'read', { ref: z.string().min(1).max(200) }, async (a) => {
    const c = await getContent(db, a.ref);
    if (!c) throw new InputError('not_found', `No content "${a.ref}".`);
    const links = (await listLinks(db, { content: c.id })).map((l) => present(origin, l));
    return result({ ...c, platform_urls: JSON.parse(c.platform_urls || '{}'), links });
  });

  tool('link_mint', 'Mint (or fetch) the link for one placement. Same input always returns the same link. mode "direct" (ads, cold email, checkouts) returns the destination with UTMs instead of a short link on your domain.', 'write', {
    content: z.string().min(1).max(200),
    destination: z.string().min(2).max(60),
    source: z.string().min(1).max(30),
    medium: z.string().min(1).max(30),
    placement: z.string().min(1).max(30),
    account: z.string().min(1).max(30).optional(),
    mode: z.enum(['short', 'direct']).optional(),
  }, async (a) => {
    const r = await mintLink(db, await loadVocab(db), a, by);
    if (r.created) await audit(db, by, 'link.mint', r.row.code);
    return result(present(origin, r.row), { created: r.created });
  });

  tool('text_tag', 'Rewrite a whole block of copy for one surface: every owned link (your site, booking page, community, profiles, your own YouTube videos) becomes its minted link; third-party links stay as written. Returns the new text and each replacement.', 'write', {
    text: z.string().max(200_000),
    content: z.string().min(1).max(200),
    source: z.string().min(1).max(30),
    medium: z.string().min(1).max(30),
    placement: z.string().min(1).max(30),
    account: z.string().min(1).max(30).optional(),
    mode: z.enum(['short', 'direct']).optional(),
  }, async (a) => {
    const r = await tagText(db, await loadVocab(db), origin, a, by);
    if (r.replacements.some((x) => x.created) || r.destinations_created.length) await audit(db, by, 'text.tag', `${a.content} ${a.source}/${a.placement}: ${r.replacements.length} links`);
    return result(r);
  });

  tool('text_check', 'Check copy before it ships: lists owned links that were not minted, unknown go codes, and links that belong to a different content piece. ok=true means it can ship.', 'read', {
    text: z.string().max(200_000),
    content: z.string().min(1).max(200).optional(),
  }, async (a) => {
    let expect: string | undefined;
    if (a.content) {
      const c = await getContent(db, a.content);
      if (!c) throw new InputError('not_found', `No content "${a.content}".`);
      expect = c.id;
    }
    return result(await checkText(a.text, origin, (code) => getLink(db, code), expect));
  });

  tool('link_list', 'Links for one content piece or one destination (newest 500 when neither is given).', 'read', {
    content: z.string().min(1).max(200).optional(),
    destination: z.string().min(2).max(60).optional(),
  }, async (a) => {
    const rows = await listLinks(db, a);
    return result(rows.map((l) => present(origin, l)), { count: rows.length });
  });

  tool('link_get', 'One link by its code.', 'read', { code: z.string().regex(/^[a-z0-9-]{1,120}$/) }, async (a) => {
    const l = await getLink(db, a.code);
    if (!l) throw new InputError('not_found', `No link "${a.code}".`);
    return result(present(origin, l));
  });

  tool('link_retire', 'Mark a link retired. It keeps redirecting (published links never break); it only stops being suggested.', 'write', { code: z.string().regex(/^[a-z0-9-]{1,120}$/) }, async (a) => {
    const l = await retireLink(db, a.code);
    if (!l) throw new InputError('not_found', `No link "${a.code}".`);
    await audit(db, by, 'link.retire', l.code);
    return result(present(origin, l));
  });

  tool('dest_upsert', 'Add a destination (a lead magnet file, a new page). Must not carry utm_ parameters. Returns the existing one when the same URL is already registered.', 'write', DestInput.shape, async (a) => {
    const r = await upsertDestination(db, a);
    if (r.created) await audit(db, by, 'destination.create', `${r.row.id} ${r.row.url}`);
    return result(r.row, { created: r.created });
  });

  tool('clicks_summary', 'Human clicks (bots, link sweeps, the smoke link and unknown codes excluded) by link, content, source, day, country or device over the last N days (days are report days, UTC unless DAY_OFFSET_HOURS is set).', 'read', {
    days: z.number().int().min(1).max(400).optional(),
    group_by: z.enum(['code', 'content', 'source', 'day', 'country', 'device']).optional(),
    content: z.string().min(1).max(200).optional(),
  }, async (a) => result(await clickSummary(db, a.days ?? 30, a.group_by ?? 'code', a.content)));

  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    await transport.close().catch(() => {});
    await server.close().catch(() => {});
  }
}
