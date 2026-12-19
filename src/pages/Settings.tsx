import { useEffect, useState } from 'react'
import { Check, PlugZap, Save } from 'lucide-react'
import { DEFAULT_SETTINGS, getSettings, send } from '../services/storage'
import type { Health, Settings as SettingsType } from '../types/api'

export function Settings() {
  const [settings, setSettings] = useState<SettingsType>(DEFAULT_SETTINGS), [message, setMessage] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  useEffect(() => { void getSettings().then(setSettings).catch((e: Error) => setError(e.message)) }, [])
  const save = async () => {
    setError(''); setMessage(''); setBusy(true)
    try {
      // Request optional notification access only in this explicit user gesture.
      if (settings.notifications && !await chrome.permissions.request({ permissions: ['notifications'] })) throw new Error('Notification permission was declined.')
      await send({ type: 'SAVE_SETTINGS', settings }); setMessage('Settings saved.')
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const test = async () => {
    setBusy(true); setMessage(''); setError('')
    try {
      await send({ type: 'SAVE_SETTINGS', settings })
      const health = await send<Health>({ type: 'HEALTH' })
      if (!health.modelLoaded) { setMessage(`Backend online · Model not ready. ${health.message ?? ''}`); return }
      const model = await send<string>({ type: 'MODEL_INFO' })
      setMessage(`Backend online · Model ready. ${model}`)
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  return <><div className="section-heading"><div><span className="eyebrow">YOUR WORKSPACE</span><h2>Settings</h2></div></div><section className="card settings"><h3>Backend connection</h3><label>API Base URL<input type="url" value={settings.apiBase} onChange={(e) => setSettings({ ...settings, apiBase: e.target.value })} /></label><p className="muted">Connect to your U-PIG or CrossPhire API. VPS: http://103.157.205.235:1806. For a new HTTPS host, add its exact origin to manifest host_permissions, rebuild and reload.</p><label>U-PIG API key<input type="password" autoComplete="off" value={settings.apiKey ?? ''} onChange={(e) => setSettings({ ...settings, apiKey: e.target.value })} /></label><p className="muted">Sent as X-API-Key to U-PIG and saved in extension settings on this browser.</p><p><a href="http://103.157.205.235:8765" target="_blank" rel="noreferrer">Open Brand Search</a></p><button className="button secondary" disabled={busy} onClick={() => void test()}><PlugZap size={16} /> Test connection</button><label>Full dashboard URL<input type="url" value={settings.dashboardUrl} onChange={(e) => setSettings({ ...settings, dashboardUrl: e.target.value })} /></label></section><section className="card settings"><h3>Scanning & privacy</h3><div className="setting-row"><span>Manual scan</span><span className="text-safe"><Check size={14} /> Enabled</span></div><label className="setting-row"><span>Automatic scan of pages you open</span><input type="checkbox" checked={settings.autoScan} onChange={(e) => setSettings({ ...settings, autoScan: e.target.checked })} /></label><p className="muted">When on, the address of every public website you open is sent to your backend and checked by the model (no brand lookup). A phishing result shows a warning bar on the page. The brand is identified only when you press Scan.</p><label className="setting-row"><span>Phishing notifications</span><input type="checkbox" checked={settings.notifications} onChange={(e) => setSettings({ ...settings, notifications: e.target.checked })} /></label><label>History retention limit<input type="number" min={10} max={500} step={1} value={settings.historyLimit} onChange={(e) => setSettings({ ...settings, historyLimit: Number(e.target.value) })} /></label><p className="muted">10–500 records. No HTML, screenshot or API key is saved in history. Scan URLs stay in session storage until the browser closes; history omits query strings and fragments.</p></section>{error && <p className="error" role="alert">{error}</p>}{message && <p className="notice" role="status">{message}</p>}<button className="button primary" disabled={busy} onClick={() => void save()}><Save size={17} /> {busy ? 'Please wait…' : 'Save settings'}</button></>
}
