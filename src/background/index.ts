import { formatProbability } from '../utils/probability'
import { checkHealth, modelInfo } from '../services/api'
import { getHistory, getSettings, saveHistory } from '../services/storage'
import { SCAN_TIMEOUT_MS, type Job, type Message, type Reply, type ScanResult, type Settings, type TabState } from '../types/api'
import { apiBaseUrl, autoScanUrl, backendPattern, privateHistoryUrl, sameWebsite, websiteUrl } from '../utils/url'
import { showWarning } from './warning'

// Serialize mutations; all durable state lives in Chrome storage, not this queue.
let mutations: Promise<unknown> = Promise.resolve()
function serialize<T>(work: () => Promise<T>): Promise<T> {
  const next = mutations.then(work, work)
  mutations = next.catch(() => undefined)
  return next
}
const stateKey = (tabId: number) => `tab:${tabId}`
async function badge(tabId: number, state?: TabState) {
  const text = !state ? '' : state.status === 'scanning' ? '...' : state.status === 'error' ? '!' : state.result?.prediction === 'phishing' ? 'WARN' : 'OK'
  const color = !state || state.status === 'scanning' ? '#475569' : state.status === 'error' ? '#d97706' : state.result?.prediction === 'phishing' ? '#ef4444' : '#10b981'
  await Promise.all([chrome.action.setBadgeText({ tabId, text }), chrome.action.setBadgeBackgroundColor({ tabId, color })]).catch(() => undefined)
}
async function offscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT] })
  // A previous document may still refer to worker assets removed by a rebuild.
  // Scans are serialized, so no active scan is interrupted here.
  if (contexts.length) await chrome.offscreen.closeDocument()
  await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: [chrome.offscreen.Reason.WORKERS], justification: 'Run AI backend requests and polling in a Web Worker after the popup closes.' })
}
async function finish(message: Extract<Message, { type: 'SCAN_COMPLETE' }>) {
  const { activeJob } = await chrome.storage.session.get('activeJob') as { activeJob?: Job }
  if (!activeJob || activeJob.id !== message.jobId) return
  const settings = await getSettings()
  const previous = (await chrome.storage.session.get(stateKey(activeJob.tabId)))[stateKey(activeJob.tabId)] as TabState | undefined
  const result = message.result ?? (previous?.jobId === activeJob.id ? previous.result : undefined)
  const error = message.error || (!result ? 'Scan did not return a result.' : undefined)
  const state: TabState = { url: activeJob.url, apiBase: activeJob.apiBase, jobId: activeJob.id, startedAt: activeJob.startedAt, status: error ? 'error' : 'complete', result, error, auto: activeJob.auto, warned: previous?.jobId === activeJob.id ? previous.warned : undefined }
  if (activeJob.auto && error) {
    // An automatic check that failed stays silent: no error badge on every page while the backend is down.
    await drop(activeJob)
    await nextAutoScan()
    return
  }
  // Never persist raw response, HTML, screenshot bytes, query parameters or fragments in history.
  // Automatic checks are kept in history only when they found phishing.
  if (!activeJob.auto || result?.prediction === 'phishing') await saveHistory({
    id: activeJob.id, url: privateHistoryUrl(activeJob.url), domain: new URL(activeJob.url).hostname,
    timestamp: new Date().toISOString(), status: state.status === 'complete' ? 'complete' : 'error',
    prediction: result?.prediction, probability: result?.probability, model: result?.model, mode: result?.mode,
    error: error ? 'Scan failed. Run a new scan to see current error details.' : undefined, auto: activeJob.auto || undefined,
  }, settings.historyLimit)
  const tab = await chrome.tabs.get(activeJob.tabId).catch(() => undefined)
  const stored = (await chrome.storage.session.get(stateKey(activeJob.tabId)))[stateKey(activeJob.tabId)] as TabState | undefined
  const shown = Boolean(tab && stored?.jobId === activeJob.id && sameWebsite(tab.url, activeJob.url))
  if (shown) {
    if (!error && result?.prediction === 'phishing' && !state.warned) { state.warned = true; await warn(activeJob.tabId, activeJob.url, result, settings) }
    await chrome.storage.session.set({ [stateKey(activeJob.tabId)]: state })
    await badge(activeJob.tabId, state)
    if (activeJob.auto && result) await remember(activeJob.url, state)
  } else {
    await chrome.storage.session.remove(stateKey(activeJob.tabId))
    await badge(activeJob.tabId)
  }
  await chrome.storage.session.remove('activeJob')
  await nextAutoScan()
}
/** Phishing found: a system notification (when enabled) and a red warning bar on the page itself. Never blocks or closes the page. */
async function warn(tabId: number, url: string, result: ScanResult, settings: Settings) {
  const host = new URL(url).hostname, score = formatProbability(result.probability)
  try {
    if (settings.notifications && await chrome.permissions.contains({ permissions: ['notifications'] })) {
      await chrome.notifications.create(`warn:${tabId}:${Date.now()}`, { type: 'basic', iconUrl: 'icons/shield.png', priority: 2, requireInteraction: true,
        title: 'Cảnh báo: trang có dấu hiệu lừa đảo', message: `${host} · điểm lừa đảo ${score}%. Đừng nhập mật khẩu, mã OTP hay thông tin thẻ ở trang này.` })
    }
  } catch { /* notifications are optional */ }
  try { await chrome.scripting.executeScript({ target: { tabId }, func: showWarning, args: [host, score] }) } catch { /* pages the browser protects cannot show the bar; the badge and notification remain */ }
}
/** Forget a job without recording a result (a manual scan replaced it, or an automatic check failed). */
async function drop(job: Job) {
  const key = stateKey(job.tabId)
  const state = (await chrome.storage.session.get(key))[key] as TabState | undefined
  if (state?.jobId === job.id) { await chrome.storage.session.remove(key); await badge(job.tabId) }
  await chrome.storage.session.remove('activeJob')
}
// Results of automatic checks are reused for half an hour, so reloading or going back does not scan again.
const RECENT_MS = 30 * 60 * 1000, RECENT_LIMIT = 40
type Recent = Record<string, { at: number; state: TabState }>
async function recent(): Promise<Recent> {
  const saved = (await chrome.storage.session.get('recent')).recent as Recent | undefined
  return saved && typeof saved === 'object' ? saved : {}
}
async function remember(url: string, state: TabState) {
  const entries = Object.entries({ ...await recent(), [url]: { at: Date.now(), state } }).filter(([, item]) => Date.now() - item.at < RECENT_MS)
  await chrome.storage.session.set({ recent: Object.fromEntries(entries.sort((a, b) => b[1].at - a[1].at).slice(0, RECENT_LIMIT)) })
}
/** Check the page a tab just opened: the model only, no brand lookup. One scan runs at a time; others wait for it. */
async function autoScan(tabId: number) {
  const settings = await getSettings()
  if (!settings.autoScan) return
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  const url = tab?.active ? autoScanUrl(tab.url, settings) : undefined
  if (!url) return
  const key = stateKey(tabId)
  const state = (await chrome.storage.session.get(key))[key] as TabState | undefined
  if (state?.url === url) return                                   // already checked, or being checked
  const known = (await recent())[url]
  if (known && Date.now() - known.at < RECENT_MS && known.state.apiBase === settings.apiBase) {
    const again: TabState = { ...known.state, warned: true }
    await chrome.storage.session.set({ [key]: again })
    await badge(tabId, again)
    if (again.result?.prediction === 'phishing') await warn(tabId, url, again.result, { ...settings, notifications: false })   // the bar again, not a second notification
    return
  }
  const { activeJob } = await chrome.storage.session.get('activeJob') as { activeJob?: Job }
  if (activeJob && Date.now() - activeJob.startedAt < SCAN_TIMEOUT_MS + 15000) {
    const waiting = ((await chrome.storage.session.get('autoQueue')).autoQueue as number[] | undefined) ?? []
    await chrome.storage.session.set({ autoQueue: [tabId, ...waiting.filter((id) => id !== tabId)].slice(0, 3) })
    return
  }
  await startScan(tabId, url, true)
}
async function nextAutoScan() {
  const waiting = (await chrome.storage.session.get('autoQueue')).autoQueue as number[] | undefined
  if (!Array.isArray(waiting) || !waiting.length) return
  await chrome.storage.session.remove('autoQueue')
  for (const tabId of waiting) await autoScan(tabId).catch(() => undefined)   // the first starts; the others queue again
}
async function startScan(tabId: number, raw: string, auto = false) {
  const url = websiteUrl(raw), tab = await chrome.tabs.get(tabId)
  if (!sameWebsite(tab.url, url)) throw new Error('The tab changed URL. Reopen the popup and try again.')
  const { activeJob } = await chrome.storage.session.get('activeJob') as { activeJob?: Job }
  if (activeJob && Date.now() - activeJob.startedAt < SCAN_TIMEOUT_MS + 15000) {
    if (activeJob.tabId === tabId && activeJob.url === url && (auto || !activeJob.auto)) return
    if (auto || !activeJob.auto) throw new Error('Another scan is in progress. Wait for it to finish before starting a new scan.')
    await drop(activeJob)                                            // the user's scan replaces an automatic check
  } else if (activeJob) await finish({ type: 'SCAN_COMPLETE', jobId: activeJob.id, error: 'Previous scan was interrupted. Please retry.' })
  const settings = await getSettings()
  if (!await chrome.permissions.contains({ origins: [backendPattern(settings.apiBase)] })) throw new Error('Backend host access is missing. Check Settings and manifest host_permissions.')
  const job: Job = { id: crypto.randomUUID(), tabId, url, apiBase: settings.apiBase, startedAt: Date.now(), ...(auto ? { auto: true } : {}) }
  const state: TabState = { url, apiBase: job.apiBase, jobId: job.id, startedAt: job.startedAt, status: 'scanning', ...(auto ? { auto: true } : {}) }
  await chrome.storage.session.set({ activeJob: job, [stateKey(tabId)]: state })
  await badge(tabId, state)
  try {
    await offscreen()
    await chrome.runtime.sendMessage({ type: 'RUN_SCAN', target: 'offscreen', job: { ...job, apiKey: settings.apiKey } } satisfies Message)
  } catch (error) {
    await finish({ type: 'SCAN_COMPLETE', jobId: job.id, error: error instanceof Error ? error.message : 'Could not start scan worker.' })
  }
}
async function handle(message: Message): Promise<unknown> {
  switch (message.type) {
    case 'SCAN_PROGRESS': return serialize(async () => {
      const { activeJob } = await chrome.storage.session.get('activeJob') as { activeJob?: Job }
      if (!activeJob || activeJob.id !== message.jobId) return
      const key = stateKey(activeJob.tabId)
      const state = (await chrome.storage.session.get(key))[key] as TabState | undefined
      const tab = await chrome.tabs.get(activeJob.tabId).catch(() => undefined)
      if (!state || state.jobId !== message.jobId || !sameWebsite(tab?.url, activeJob.url)) return
      const updated: TabState = { ...state, stage: message.stage, result: message.result ?? state.result }
      // The model result arrives before the brand lookup ends: warn right away.
      if (updated.result?.prediction === 'phishing' && !updated.warned) { updated.warned = true; await warn(activeJob.tabId, activeJob.url, updated.result, await getSettings()) }
      await chrome.storage.session.set({ [key]: updated })
      if (updated.result) await badge(activeJob.tabId, { ...updated, status: 'complete' })
    })
    case 'START_SCAN': return serialize(() => startScan(message.tabId, message.url))
    case 'SCAN_COMPLETE': return serialize(() => finish(message))
    case 'HEALTH': return checkHealth((await getSettings()).apiBase)
    case 'MODEL_INFO': { const settings = await getSettings(); return modelInfo(settings.apiBase, undefined, undefined, settings.apiKey) }
    case 'DELETE_HISTORY': return serialize(async () => { await chrome.storage.local.set({ history: message.id ? (await getHistory()).filter((entry) => entry.id !== message.id) : [] }) })
    case 'SAVE_SETTINGS': return serialize(async () => {
      const settings = { ...message.settings, apiBase: apiBaseUrl(message.settings.apiBase), apiKey: message.settings.apiKey?.trim() ?? '', autoScan: message.settings.autoScan !== false }
      const dashboard = new URL(settings.dashboardUrl)
      if (!['http:', 'https:'].includes(dashboard.protocol) || dashboard.username || dashboard.password) throw new Error('Dashboard must be an HTTP(S) URL without credentials.')
      if (!Number.isInteger(settings.historyLimit) || settings.historyLimit < 10 || settings.historyLimit > 500) throw new Error('History limit must be an integer from 10 to 500.')
      if (!await chrome.permissions.contains({ origins: [backendPattern(settings.apiBase)] })) throw new Error('Add the exact backend host to manifest.json host_permissions, rebuild and reload the extension first.')
      if (settings.notifications && !await chrome.permissions.contains({ permissions: ['notifications'] })) throw new Error('Notification permission was not granted.')
      await chrome.storage.local.set({ settings, history: (await getHistory()).slice(0, settings.historyLimit) })
    })
  }
}
chrome.runtime.onMessage.addListener((message: Message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || message?.type === 'RUN_SCAN') return
  if (['SCAN_COMPLETE', 'SCAN_PROGRESS'].includes(message?.type) && sender.url !== chrome.runtime.getURL('offscreen.html')) return
  if (!['START_SCAN', 'SCAN_COMPLETE', 'SCAN_PROGRESS', 'HEALTH', 'MODEL_INFO', 'DELETE_HISTORY', 'SAVE_SETTINGS'].includes(message?.type)) return
  void handle(message).then((data) => respond({ ok: true, data } satisfies Reply)).catch((error) => respond({ ok: false, error: error instanceof Error ? error.message : 'Extension request failed.' } satisfies Reply))
  return true
})
async function invalidate(tabId: number) {
  await chrome.storage.session.remove(stateKey(tabId))
  await badge(tabId)
}
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.url !== undefined || change.status === 'loading') void serialize(() => invalidate(tabId))
  // A page finished loading, or a loaded page changed its address without reloading: check it.
  if (change.status === 'complete' || (change.url !== undefined && tab?.status === 'complete')) void serialize(() => autoScan(tabId).catch(() => undefined))
})
chrome.tabs.onRemoved.addListener((tabId) => { void serialize(() => invalidate(tabId)) })
chrome.tabs.onActivated.addListener(({ tabId }) => {
  void serialize(async () => {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined)
    const state = (await chrome.storage.session.get(stateKey(tabId)))[stateKey(tabId)] as TabState | undefined
    if (state && !sameWebsite(tab?.url, state.url)) await invalidate(tabId)
    else await badge(tabId, state)
    await autoScan(tabId).catch(() => undefined)                     // a page opened in the background is checked when it is looked at
  })
})
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== 'scan-watchdog') return
  void serialize(async () => {
    const { activeJob } = await chrome.storage.session.get('activeJob') as { activeJob?: Job }
    if (activeJob && Date.now() - activeJob.startedAt > SCAN_TIMEOUT_MS + 15000) await finish({ type: 'SCAN_COMPLETE', jobId: activeJob.id, error: 'Scan was interrupted or timed out. Please retry.' })
  })
})
void chrome.alarms.create('scan-watchdog', { periodInMinutes: 1 })
void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
