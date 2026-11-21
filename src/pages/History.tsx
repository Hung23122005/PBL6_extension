import { formatProbability } from '../utils/probability'
import { useEffect, useState } from 'react'
import { Clock3, Search, Trash2 } from 'lucide-react'
import { getHistory, send } from '../services/storage'
import { MODE_NAMES, type HistoryEntry } from '../types/api'

export function History() {
  const [entries, setEntries] = useState<HistoryEntry[]>([]), [query, setQuery] = useState(''), [filter, setFilter] = useState('all'), [error, setError] = useState('')
  useEffect(() => {
    const refresh = () => { void getHistory().then(setEntries).catch((e: Error) => setError(e.message)) }
    refresh(); chrome.storage.onChanged.addListener(refresh)
    return () => chrome.storage.onChanged.removeListener(refresh)
  }, [])
  const remove = async (id?: string) => { try { await send({ type: 'DELETE_HISTORY', id }); setError('') } catch (e) { setError((e as Error).message) } }
  const filtered = entries.filter((entry) => entry.url.toLowerCase().includes(query.toLowerCase()) && (filter === 'all' || entry.prediction === filter || entry.status === filter))
  return <><div className="section-heading"><div><span className="eyebrow">ON THIS DEVICE</span><h2>Scan history</h2></div><button className="icon-button" title="Clear history" disabled={!entries.length} onClick={() => { if (window.confirm('Delete all scan history from this device?')) void remove() }}><Trash2 size={18} /></button></div><div className="history-toolbar"><label className="search"><Search size={16} /><input aria-label="Search history URL" placeholder="Search URL or domain" value={query} onChange={(event) => setQuery(event.target.value)} /></label><select aria-label="Filter history" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="all">All results</option><option value="phishing">Phishing</option><option value="benign">Benign</option><option value="error">Errors</option></select></div><p className="muted">{filtered.length} records · Query strings and fragments are excluded.</p>{error && <p role="alert" className="error">{error}</p>}{filtered.length ? filtered.map((entry) => <article className="card history-entry" key={entry.id}><div className="row"><strong>{entry.domain}</strong><span className={entry.prediction === 'phishing' ? 'text-danger' : entry.status === 'error' ? 'muted' : 'text-safe'}>{entry.prediction?.toUpperCase() ?? 'ERROR'}</span><button className="icon-button" title={`Delete scan for ${entry.domain}`} onClick={() => void remove(entry.id)}><Trash2 size={14} /></button></div><p className="truncate" title={entry.url}>{entry.url}</p><div className="row metadata"><span>{entry.probability !== undefined ? `${formatProbability(entry.probability)}% phishing` : 'No prediction'} · {entry.mode ? MODE_NAMES[entry.mode] : '—'}</span><time>{new Date(entry.timestamp).toLocaleString()}</time></div><p className="model-name">{entry.model ?? entry.error}</p></article>) : <div className="empty"><Clock3 size={32} /><h3>{entries.length ? 'No matching scans' : 'Your history starts here'}</h3><p>Scan a website to save its result on this device.</p></div>}</>
}
