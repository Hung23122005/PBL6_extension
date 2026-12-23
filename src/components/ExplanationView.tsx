import { useEffect, useState } from 'react'
import { Check, ExternalLink, Lightbulb, LoaderCircle, ScanSearch, ShieldCheck, ShieldX, TriangleAlert } from 'lucide-react'
import { getExplanation } from '../services/api'
import { getSettings } from '../services/storage'
import type { ExplanationSign, ExplanationSource, UserExplanation } from '../utils/explanation'

function Source({ source }: { source: ExplanationSource }) {
  // Published figures are our wording, so only real quotes get quotation marks (same as the web and mobile apps).
  const shown = source.quote ? `“${source.text ?? source.quote}”` : source.text
  // What this page itself showed for the sign goes right under the quote, so two pages with the same sign read differently.
  return <div className="explain-source">{shown && <p className={source.quote ? 'quoted' : undefined}>{shown}</p>}
    {source.observed && <p className="explain-observed"><ScanSearch size={13} aria-hidden="true" /><span>{source.observed}</span></p>}
    <a href={source.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"><ExternalLink size={13} /> Nguồn: {source.title}</a></div>
}
function Signs({ title, hint, signs }: { title: string; hint?: string; signs: ExplanationSign[] }) {
  if (!signs.length) return null
  return <div className="explain-block"><h4>{title}</h4>{hint && <p className="explain-hint">{hint}</p>}<ul className="explain-signs">{signs.map((sign) => <li key={sign.id}>
    <strong>{sign.title}</strong>{sign.seen && <p className="explain-seen">{sign.seen}</p>}{sign.why && <p className="explain-why">{sign.why}</p>}{sign.source && <Source source={sign.source} />}</li>)}</ul></div>
}

/** "Giải thích kết quả": the backend's plain-language Vietnamese explanation of this scan, laid out as in the web and
 *  mobile apps. The text is ready with the scan; its sources arrive about a minute later, so this keeps asking. */
export function ExplanationView({ apiBase, path }: { apiBase: string; path: string }) {
  const [state, setState] = useState<{ path: string; explanation?: UserExplanation; note?: string }>()
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined, tries = 0, last: UserExplanation | undefined
    const load = async () => {
      try {
        const settings = await getSettings()
        const answer = await getExplanation(apiBase, path, settings.apiBase === apiBase ? settings.apiKey : '', controller.signal)
        if (controller.signal.aborted) return
        const waiting = (answer.status === 'queued' || answer.status === 'running') && ++tries < 75        // about 5 minutes
        const found = answer.explanation ?? last
        if (found) {
          // No more waiting: sources that never came are shown as unavailable, not as still loading.
          last = waiting || found.sourcesStatus !== 'pending' ? found : { ...found, sourcesStatus: 'unavailable' }
          setState({ path, explanation: last })
        } else if (!waiting) setState({ path, note: answer.status === 'expired' ? 'Lời giải thích của lần quét này không còn trên máy chủ (chỉ giữ trong 1 giờ). Hãy quét lại để xem giải thích.' : answer.reason ?? 'Máy chủ không tạo được lời giải thích cho lần quét này.' })
        if (waiting) timer = window.setTimeout(() => void load(), 4000)
      } catch {
        if (controller.signal.aborted) return
        if (++tries < 5) timer = window.setTimeout(() => void load(), 4000)
        else if (!last) setState({ path, note: 'Không tải được lời giải thích từ máy chủ.' })
      }
    }
    void load()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [apiBase, path])
  const current = state?.path === path ? state : undefined
  const explanation = current?.explanation
  if (!explanation) return <section className="card explain-panel" lang="vi"><p className="explain-note">{current?.note ?? <><LoaderCircle size={14} className="spin" /> Đang tạo phần giải thích…</>}</p></section>
  // Headings follow the label, not the colour.
  const low = explanation.label === 'BENIGN'
  const originals = [...new Set([...explanation.reasons, ...explanation.facts].map((sign) => sign.source).concat(explanation.adviceSource).flatMap((source) => source?.text && source.quote ? [`${source.title}: “${source.quote}”`] : []))]
  return <section className={`card explain-panel explain-${explanation.level}`} aria-label="Giải thích kết quả" lang="vi">
    <div className="explain-title"><Lightbulb size={17} /><h3>Giải thích kết quả</h3></div>
    <div className="explain-head"><div className="explain-icon">{explanation.level === 'low' ? <ShieldCheck size={22} /> : <ShieldX size={22} />}</div><div><h4>{explanation.headline}</h4><p>{explanation.summary}</p></div></div>
    <Signs title={low ? 'Vì sao chưa thấy đáng ngờ' : 'Dấu hiệu khiến trang bị nghi ngờ'} signs={explanation.reasons} />
    <Signs title={low ? 'Cần để ý' : 'Trang này còn có'} hint={low ? undefined : 'Các điểm này có trên trang nhưng không phải lý do chính của kết quả.'} signs={explanation.facts} />
    {(explanation.advice.length > 0 || explanation.ifHarmed) && <div className="explain-block"><h4>Bạn nên làm gì</h4><ul className="explain-advice">{explanation.advice.map((item) => <li key={item}><Check size={15} /><span>{item}</span></li>)}
      {explanation.ifHarmed && <li className="explain-harmed"><TriangleAlert size={15} /><strong>{explanation.ifHarmed}</strong></li>}</ul>{explanation.adviceSource && <Source source={explanation.adviceSource} />}</div>}
    {explanation.sourcesStatus === 'pending' && <p className="explain-note" role="status"><LoaderCircle size={14} className="spin" /> Đang tìm nguồn dẫn chứng uy tín…</p>}
    {explanation.sourcesStatus === 'unavailable' && <p className="explain-note">Chưa lấy được nguồn dẫn chứng cho lần quét này.</p>}
    {(explanation.technical.length > 0 || originals.length > 0 || explanation.notes.length > 0) && <details className="explain-technical"><summary>Chi tiết kỹ thuật</summary><dl>{explanation.technical.map((row) => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl>
      {originals.map((line) => <p className="explain-note" key={line}>Nguyên văn, {line}</p>)}{explanation.notes.map((note) => <p className="explain-note" key={note}>{note}</p>)}</details>}
  </section>
}
