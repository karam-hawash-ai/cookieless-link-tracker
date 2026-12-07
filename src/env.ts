export interface Env {
  DB: D1Database;
  /** The origin short links live on, e.g. https://go.example.com (no trailing slash). */
  PUBLIC_ORIGIN: string;
  /** Where `/` and unknown codes redirect to (your homepage). */
  FALLBACK_URL: string;
  /**
   * Comma-separated list of links that are YOURS, so they must be minted before they ship.
   * Each entry is a host (`example.com`, covers www.) or a host plus path prefix
   * (`youtube.com/@yourchannel`, `github.com/your-org`). Everything else is third-party.
   */
  OWNED_HOSTS?: string;
  /**
   * Comma-separated hosts of your own website. A click on a link whose source is `blog` or `website`
   * that does not arrive with one of these as Referer is a crawler, not a person. Empty = rule off.
   */
  SITE_HOSTS?: string;
  /** Scripts and writers (mint, register content). Wrangler secret. At least 32 characters. */
  WRITE_TOKEN?: string;
  /** Dashboards and readers (summary, lists, text check). Wrangler secret. At least 32 characters. */
  READ_TOKEN?: string;
}
