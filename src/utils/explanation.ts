// The backend's Vietnamese explanation of a scan for normal users (schema upig-explanation-v2), as in the web app:
// GET /api/v1/scans/{id}/explanation. Its sources (quotes found by the RAG service) follow about a minute later.
/** observed: what the scan saw on this very page for the sign ("Trên trang này: …"), written by the RAG service from
 *  the XAI evidence, not by its language model; shown under the quote. */
export interface ExplanationSource { title: string; url: string; quote?: string; text?: string; observed?: string }
export interface ExplanationSign { id: string; title: string; seen?: string; influence?: 'strong' | 'medium' | 'weak'; why?: string; source?: ExplanationSource }
export interface UserExplanation {
  label: 'PHISHING' | 'BENIGN'; level: 'high' | 'medium' | 'low'; headline: string; summary: string
  reasons: ExplanationSign[]; facts: ExplanationSign[]; advice: string[]; ifHarmed?: string; adviceSource?: ExplanationSource
  technical: { label: string; value: string }[]; notes: string[]
  /** pending: the sources are still being looked up. */
  sourcesStatus: 'pending' | 'completed' | 'unavailable'
}
export interface ExplanationState { status: 'queued' | 'running' | 'completed' | 'unavailable' | 'expired'; explanation?: UserExplanation; reason?: string }

type Raw = Record<string, unknown>
const obj = (value: unknown): Raw | undefined => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Raw : undefined
const str = (value: unknown, limit: number): string | undefined => typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : undefined
const items = (value: unknown, limit: number): unknown[] => Array.isArray(value) ? value.slice(0, limit) : []
function link(value: unknown): string | undefined {
  const text = str(value, 2048)
  if (!text) return undefined
  try { const url = new URL(text); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined } catch { return undefined }
}
function source(raw: unknown): ExplanationSource | undefined {
  const data = obj(raw)
  const title = str(data?.title, 200), url = link(data?.url)
  return data && title && url ? { title, url, quote: str(data.quote, 1200), text: str(data.text, 1200), observed: str(data.observed, 300) } : undefined
}
function sign(raw: unknown): ExplanationSign[] {
  const data = obj(raw)
  const id = str(data?.id, 8), title = str(data?.title, 200)
  if (!data || !id || !title) return []
  const influence = data.influence === 'strong' || data.influence === 'medium' || data.influence === 'weak' ? data.influence : undefined
  return [{ id, title, seen: str(data.seen, 300), influence, why: str(data.why, 600), source: source(data.source) }]
}
export function adaptExplanation(raw: unknown): UserExplanation | undefined {
  const data = obj(raw)
  const headline = str(data?.headline, 200), summary = str(data?.summary, 1500)
  if (!data || !headline || !summary || (data.label !== 'PHISHING' && data.label !== 'BENIGN')) return undefined
  const status = data.sources_status ?? data.sourcesStatus
  return {
    label: data.label, level: data.level === 'high' || data.level === 'medium' ? data.level : 'low', headline, summary,
    reasons: items(data.reasons, 12).flatMap(sign), facts: items(data.facts, 8).flatMap(sign),
    advice: items(data.advice, 6).flatMap((item) => str(item, 400) ?? []), ifHarmed: str(data.if_harmed ?? data.ifHarmed, 600),
    adviceSource: source(data.advice_source ?? data.adviceSource),
    technical: items(data.technical, 30).flatMap((item) => { const row = obj(item); const label = str(row?.label, 200), value = str(row?.value, 800); return label && value ? [{ label, value }] : [] }),
    notes: items(data.notes, 5).flatMap((item) => str(item, 400) ?? []),
    // Only a page judged PHISHING gets sources: the backend asks the RAG service nothing for a benign one, so there is
    // nothing to wait for and nothing missing (its status can stay "queued" behind other scans).
    sourcesStatus: data.label === 'BENIGN' || status === 'completed' ? 'completed' : status === 'unavailable' ? status : 'pending',
  }
}
