---
name: link-tracker
description: Use whenever you write, edit or prepare copy that will be published with links in it (video descriptions, pinned comments, social posts, captions, newsletters, emails, ads, bios, landing pages), or when the user asks which links or posts got clicks. Mints tracked links through the `links` MCP server from the Cookieless Link Tracker kit instead of hand-writing UTM parameters, tags whole blocks of copy, checks copy before it ships, and reads click stats.
---

# Link tracker

The `links` MCP server is the only place links to the user's own things are made. Never write a
`utm_` parameter by hand, never shorten a link with another service, never paste a raw owned URL into
copy that will be published.

## Workflow for a piece of copy

1. **Know the vocabulary.** `vocab_list` once per session: allowed `source`, `medium`, `placement`,
   `account` values and every registered destination.
2. **Register the piece.** `content_upsert` with a stable `key` (`yt:<videoId>`, `post:<date>-<slug>`,
   `newsletter:<number>`), its `kind` and `title`. Calling it again with the same key returns the same
   piece; the id is frozen.
3. **Tag the copy.** `text_tag` with the full text and the surface (`source`, `medium`, `placement`).
   It returns the rewritten text: owned links become minted links, third-party links stay as written,
   `skipped` explains anything left alone. Use the returned text verbatim.
   For a single link use `link_mint`. Use `mode: "direct"` for ads, checkouts and anywhere a redirect
   is not allowed.
4. **Check before it ships.** `text_check` with the final text and the content key. Ship only when
   `ok` is `true`. Fix every `untracked`, `unknown_code`, `other_content` or `retired` issue.

One piece of copy per surface: the same video description on YouTube and in a newsletter gets two
`text_tag` calls with different `source`/`medium`/`placement`, so clicks are attributed correctly.

## Reading results

`clicks_summary` with `group_by` = `code`, `content`, `source`, `day`, `country` or `device`, optional
`content` filter and `days`. These are human clicks only: bots, previews, data-center traffic and
link sweeps are excluded. Report clicks and unique clicks; do not present them as revenue or
conversions.

## Rules

- An unknown value is refused with `valid_values`: pick one of those. If none fits, tell the user a
  new value needs a migration (README › Adding vocabulary); do not invent one.
- A new destination for an owned page is created by `text_tag` automatically; add others with
  `dest_upsert` (no `utm_` parameters in its URL).
- `link_retire` only stops a link being suggested. Published links keep working forever; never
  promise that retiring breaks a link.
- Tracking is cookieless. Never add visitor ids, email addresses or ad click ids to a link.
