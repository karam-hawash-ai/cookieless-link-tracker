// The visitor's network, as Cloudflare names it (request.cf.asn / asOrganization): an ISP or a data
// center, never a person. A click from a hosting network is a script on a rented server, not a tap.

// Well-known hosting and cloud networks (ASN -> owner, for reading only).
const HOSTING_ASNS = new Map<number, string>([
  [16509, 'Amazon'], [14618, 'Amazon'], [8987, 'Amazon'],
  [15169, 'Google'], [396982, 'Google Cloud'], [19527, 'Google'], [139070, 'Google'],
  [8075, 'Microsoft Azure'],
  [14061, 'DigitalOcean'], [200130, 'DigitalOcean'], [393406, 'DigitalOcean'],
  [16276, 'OVH'], [35540, 'OVH'],
  [24940, 'Hetzner'], [213230, 'Hetzner'], [212317, 'Hetzner'],
  [12876, 'Scaleway'],
  [63949, 'Linode (Akamai Connected Cloud)'],
  [31898, 'Oracle Cloud'],
  [45102, 'Alibaba Cloud'], [37963, 'Alibaba Cloud'],
  [132203, 'Tencent Cloud'], [45090, 'Tencent Cloud'],
  [51167, 'Contabo'], [40021, 'Contabo'], [141995, 'Contabo'],
  [20473, 'Vultr'],
  [60781, 'Leaseweb'], [16265, 'Leaseweb'], [28753, 'Leaseweb'], [30633, 'Leaseweb'], [59253, 'Leaseweb'], [7203, 'Leaseweb'],
]);

// Name fallback for the same owners' other networks. Bare "akamai" is not here: see NEVER.
const HOSTING_ORG = /amazon|\baws\b|google cloud|microsoft azure|\bazure\b|digitalocean|\bovh|hetzner|scaleway|linode|akamai connected cloud|oracle|alibaba|aliyun|tencent|contabo|vultr|choopa|leaseweb/i;

// iCloud Private Relay leaves through Akamai (36183), Cloudflare (13335) and Fastly (54113): those are
// real Safari users and are never a hosting click, whatever the name says.
const NEVER = new Set([36183, 13335, 54113]);

/** A whole AS number, or null. */
export function cleanAsn(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 4_294_967_295 ? n : null;
}

/** The network's name, printable and short, or null. */
export function cleanOrg(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
  return s || null;
}

export function isHostingNetwork(asn: number | null, org: string | null): boolean {
  if (asn !== null && NEVER.has(asn)) return false;
  if (asn !== null && HOSTING_ASNS.has(asn)) return true;
  return org !== null && HOSTING_ORG.test(org);
}
