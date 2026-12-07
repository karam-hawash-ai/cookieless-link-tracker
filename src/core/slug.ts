// Readable ids. YouTube content uses the video title itself; a repeated title
// gets -2, -3. Ids are frozen once registered, so retitling a video never breaks a published link.

export const SLUG_MAX = 60;

export function slugify(title: string, max = SLUG_MAX): string {
  const s = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!s) return 'untitled';
  if (s.length <= max) return s;
  // Cut at the last word boundary that keeps most of the title; a single huge word is hard-cut.
  const cut = s.slice(0, max + 1);
  const i = cut.lastIndexOf('-');
  return (i >= Math.floor(max / 2) ? cut.slice(0, i) : s.slice(0, max)).replace(/-+$/, '');
}

/** The first of base, base-2, base-3 … that is not taken. */
export function nextFree(base: string, taken: (id: string) => boolean): string {
  if (!taken(base)) return base;
  for (let n = 2; n < 10000; n++) {
    const id = `${base}-${n}`;
    if (!taken(id)) return id;
  }
  throw new Error(`no free id for ${base}`);
}

// Content kinds and the prefix their ids carry. YouTube ids are the bare title slug.
export const KIND_PREFIX: Record<string, string> = {
  youtube_video: '',
  youtube_short: '',
  community_post: 'community',
  course_lesson: 'lesson',
  social_post: 'post',
  carousel: 'carousel',
  newsletter: 'newsletter',
  email: 'email',
  ad_campaign: 'ads',
  blog_post: 'blog',
  lead_magnet: 'magnet',
  profile: 'profile',
  webinar: 'webinar',
  product: 'product',
};

export function contentBase(kind: string, title: string): string {
  const prefix = KIND_PREFIX[kind];
  // A kind added to the vocabulary without an entry here gets its own name as prefix (blog_post -> blog-post).
  const p = prefix ?? kind.replace(/_/g, '-');
  const slug = slugify(title, p ? SLUG_MAX - p.length - 1 : SLUG_MAX);
  return p ? `${p}-${slug}` : slug;
}
