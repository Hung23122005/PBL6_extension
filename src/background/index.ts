import { formatProbability } from '../utils/probability'
import { checkHealth, modelInfo } from '../services/api'
import { getHistory, getSettings, saveHistory } from '../services/storage'
import { SCAN_TIMEOUT_MS, type Job, type Message, type Reply, type TabState } from '../types/api'
import { apiBaseUrl, backendPattern, privateHistoryUrl, sameWebsite, websiteUrl } from '../utils/url'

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
  const state: TabState = { url: activeJob.url, apiBase: activeJob.apiBase, jobId: activeJob.id, startedAt: activeJob.startedAt, status: error ? 'error' : 'complete', result, error }
  // Never persist raw response, HTML, screenshot bytes, query parameters or fragments in history.
  await saveHistory({
    id: activeJob.id, url: privateHistoryUrl(activeJob.url), domain: new URL(activeJob.url).hostname,
    timestamp: new Date().toISOString(), status: state.status === 'complete' ? 'complete' : 'error',
    prediction: result?.prediction, probability: result?.probability, model: result?.model, mode: result?.mode,
    error: error ? 'Scan failed. Run a new scan to see current error details.' : undefined,
  }, settings.historyLimit)
  const tab = await chrome.tabs.get(activeJob.tabId).catch(() => undefined)
  const stored = (await chrome.storage.session.get(stateKey(activeJob.tabId)))[stateKey(activeJob.tabId)] as TabState | undefined
  if (tab && stored?.jobId === activeJob.id && sameWebsite(tab.url, activeJob.url)) {
    await chrome.storage.session.set({ [stateKey(activeJob.tabId)]: state })
    await badge(activeJob.tabId, state)
  } else {
    await chrome.storage.session.remove(stateKey(activeJob.tabId))
    await badge(activeJob.tabId)
  }
  await chrome.storage.session.remove('activeJob')
  if (!error && result?.prediction === 'phishing' && settings.notifications && await chrome.permissions.contains({ permissions: ['notifications'] })) {
    await chrome.notifications.create(activeJob.id, { type: 'basic', iconUrl: 'icons/shield.png', title: 'Potential Phishing Website Detected', message: `${new URL(activeJob.url).hostname} · ${formatProbability(result.probability)}% model phishing score` }).catch(() => undefined)
  }
}
async function startScan(tabId: number, raw: string) {
  const url = websiteUrl(raw), tab = await chrome.tabs.get(tabId)
  if (!sameWebsite(tab.url, url)) throw new Error('The tab changed URL. Reopen the popup and try again.')
  const { activeJob } = await chrome.storage.session.get('activeJob') as { activeJob?: Job }
  if (activeJob && Date.now() - activeJob.startedAt < SCAN_TIMEOUT_MS + 15000) {
    if (activeJob.tabId === tabId && activeJob.url === url) return
    throw new Error('Another scan is in progress. Wait for it to finish before starting a new scan.')
  }
  if (activeJob) await finish({ type: 'SCAN_COMPLETE', jobId: activeJob.id, error: 'Previous scan was interrupted. Please retry.' })
  const settings = await getSettings()
  if (!await chrome.permissions.contains({ origins: [backendPattern(settings.apiBase)] })) throw new Error('Backend host access is missing. Check Settings and manifest host_permissions.')
  const job: Job = { id: crypto.randomUUID(), tabId, url, apiBase: settings.apiBase, startedAt: Date.now() }
  const state: TabState = { url, apiBase: job.apiBase, jobId: job.id, startedAt: job.startedAt, status: 'scanning' }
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
      const updated = { ...state, stage: message.stage, result: message.result ?? state.result }
      await chrome.storage.session.set({ [key]: updated })
      if (updated.result) await badge(activeJob.tabId, { ...updated, status: 'complete' })
    })
    case 'START_SCAN': return serialize(() => startScan(message.tabId, message.url))
    case 'SCAN_COMPLETE': return serialize(() => finish(message))
    case 'HEALTH': return checkHealth((await getSettings()).apiBase)
    case 'MODEL_INFO': { const settings = await getSettings(); return modelInfo(settings.apiBase, undefined, undefined, settings.apiKey) }
    case 'DELETE_HISTORY': return serialize(async () => { await chrome.storage.local.set({ history: message.id ? (await getHistory()).filter((entry) => entry.id !== message.id) : [] }) })
    case 'SAVE_SETTINGS': return serialize(async () => {
      const settings = { ...message.settings, apiBase: apiBaseUrl(message.settings.apiBase), apiKey: message.settings.apiKey?.trim() ?? '' }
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
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url !== undefined || change.status === 'loading') void serialize(() => invalidate(tabId))
})
chrome.tabs.onRemoved.addListener((tabId) => { void serialize(() => invalidate(tabId)) })
chrome.tabs.onActivated.addListener(({ tabId }) => {
  void serialize(async () => {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined)
    const state = (await chrome.storage.session.get(stateKey(tabId)))[stateKey(tabId)] as TabState | undefined
    if (state && !sameWebsite(tab?.url, state.url)) await invalidate(tabId)
    else await badge(tabId, state)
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
