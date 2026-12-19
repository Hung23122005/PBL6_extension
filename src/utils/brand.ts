export const BRAND_STATUS_LABELS = {
  OFFICIAL_DOMAIN: 'Official domain match',
  SUSPECTED_IMPERSONATION: 'Suspected brand impersonation',
  BRAND_IDENTIFIED: 'Brand identified',
  UNKNOWN: 'Brand unknown',
  UNAVAILABLE: 'Brand lookup unavailable',
} as const
export interface BrandLogo { url?: string; dataUri?: string; verified: boolean }
/** Is the brand in the backend's Brand Knowledge Base? NOT_IN_BKB leaves a proposal for the BKB Review page. */
export interface BkbCheck {
  status: 'IN_BKB' | 'NOT_IN_BKB' | 'UNKNOWN'
  brandId?: string
  brandName?: string
  matchedBy?: 'chatgpt' | 'domain' | 'name'
  domainInBkb?: boolean
  proposalId?: string
}
export interface BrandAnalysis {
  status: keyof typeof BRAND_STATUS_LABELS
  brandName?: string
  registeredDomain?: string
  aliases: string[]
  logos: BrandLogo[]
  organization?: string
  description?: string
  confidence?: string
  reasoning?: string
  officialDomains: string[]
  domainInOfficialList?: boolean
  isOfficialSite?: boolean
  sources: string[]
  bkb?: BkbCheck
}
function text(value: unknown, limit = 2000): string | undefined {
  return typeof value === 'string' ? value.trim().slice(0, limit) || undefined : undefined
}
function sourceLink(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  try {
    const url = new URL(value)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return undefined
    url.search = ''; url.hash = ''
    return url.href
  } catch { return undefined }
}
function logo(value: unknown): BrandLogo[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  const data = value as Record<string, unknown>
  const uri = typeof data.data_uri === 'string' ? data.data_uri : ''
  let dataUri: string | undefined
  if (uri.length <= 128 * 1024 * 4 / 3 + 100 && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(uri)) {
    try { if (atob(uri.slice(uri.indexOf(',') + 1)).length <= 128 * 1024) dataUri = uri } catch { /* Invalid raster data. */ }
  }
  const url = sourceLink(data.url)
  return url || dataUri ? [{ url, dataUri, verified: data.verified === true }] : []
}
function bkbCheck(raw: unknown): BkbCheck | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const data = raw as Record<string, unknown>
  if (data.status !== 'IN_BKB' && data.status !== 'NOT_IN_BKB' && data.status !== 'UNKNOWN') return undefined
  const matchedBy = data.matched_by
  return {
    status: data.status, brandId: text(data.brand_id, 64), brandName: text(data.brand_name, 200),
    matchedBy: matchedBy === 'chatgpt' || matchedBy === 'domain' || matchedBy === 'name' ? matchedBy : undefined,
    domainInBkb: typeof data.domain_in_bkb === 'boolean' ? data.domain_in_bkb : undefined, proposalId: text(data.proposal_id, 40),
  }
}
export function adaptBrandAnalysis(raw: unknown): BrandAnalysis | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const data = raw as Record<string, unknown>
  if (typeof data.status !== 'string' || !Object.hasOwn(BRAND_STATUS_LABELS, data.status)) return undefined
  return {
    status: data.status as BrandAnalysis['status'],
    registeredDomain: text(data.registered_domain, 253),
    aliases: Array.isArray(data.aliases) ? [...new Set(data.aliases.slice(0, 20).flatMap(item => text(item, 200) ?? []))] : [],
    logos: Array.isArray(data.logos) ? data.logos.slice(0, 3).flatMap(logo) : [],
    brandName: text(data.brand_name, 200), organization: text(data.organization, 300),
    description: text(data.description), reasoning: text(data.reasoning),
    confidence: ['HIGH', 'MEDIUM', 'LOW'].includes(String(data.confidence)) ? String(data.confidence) : undefined,
    domainInOfficialList: typeof data.domain_in_official_list === 'boolean' ? data.domain_in_official_list : undefined,
    isOfficialSite: typeof data.is_official_site === 'boolean' ? data.is_official_site : undefined,
    officialDomains: Array.isArray(data.official_domains) ? data.official_domains.slice(0, 20).flatMap((item) => text(item, 253) ?? []) : [],
    sources: Array.isArray(data.sources) ? data.sources.slice(0, 20).flatMap((item) => sourceLink(item) ?? []) : [],
    bkb: bkbCheck(data.bkb),
  }
}
