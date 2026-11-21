import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { adaptScan, adaptUpig, checkHealth, identifyBackend, modelInfo, request, scanUrl } from '../src/services/api'
import { SCAN_TIMEOUT_MS } from '../src/types/api'
import { apiBaseUrl, backendPattern, privateHistoryUrl, sameWebsite, websiteUrl } from '../src/utils/url'

// Contract fixture copied from PhishGuard_Backend/tests/test_backend.py.
// These numbers are test data, never application/demo predictions.
function response() {
  return { prediction: 'benign', phishing_probability: 0.2, input_mode: 'url_only', checkpoint: 'crossphire_data_hao_antiurl_best_resume.pt', crawl: { status: 'failed', error: 'test crawl failure', html_available: false, screenshot_available: false }, screenshot_url: null,
    mode_results: Object.fromEntries(['url_only', 'url_html', 'url_image', 'full'].map((mode) => [mode, { status: mode === 'url_only' ? 'ok' : 'missing_html_and_image', prediction: mode === 'url_only' ? 'benign' : null, phishing_probability: mode === 'url_only' ? 0.2 : null }])) }
}
test('adapter retains URL-only evidence and missing modes from backend contract', () => {
  const result = adaptScan(response())
  assert.equal(result.mode, 'url_only'); assert.equal(result.probability, 0.2)
  assert.equal(result.modes.full?.probability, undefined); assert.equal(result.screenshotPath, undefined)
})
test('adapter rejects invented full result, invalid probability, labels and inconsistent modes', () => {
  for (const patch of [{ input_mode: 'full' }, { phishing_probability: 2 }, { prediction: 'safe' }, { mode_results: {} }, { input_mode: 'unknown' }]) assert.throws(() => adaptScan({ ...response(), ...patch }))
  assert.throws(() => adaptScan(null))
})
test('adapter accepts full evidence and only trusted screenshot route', () => {
  const data = response()
  data.input_mode = 'full'; data.crawl.html_available = true; data.crawl.screenshot_available = true
  data.mode_results.full = { status: 'ok', prediction: 'benign', phishing_probability: 0.2 }
  const good = `/scans/${'a'.repeat(32)}/screenshot`
  assert.equal(adaptScan({ ...data, screenshot_url: good }).screenshotPath, good)
  assert.equal(adaptScan({ ...data, screenshot_url: 'https://other.example/screenshot' }).screenshotPath, undefined)
})
test('website validation and identity prevent stale URL results', () => {
  assert.equal(websiteUrl('https://example.com/path#fragment'), 'https://example.com/path')
  for (const raw of ['chrome://settings', 'edge://newtab', 'file:///test', 'https://user:pass@example.com', 'http://example.com:8080']) assert.throws(() => websiteUrl(raw))
  assert.equal(sameWebsite('https://example.com/new', 'https://example.com/old'), false)
  assert.equal(sameWebsite('https://example.com/?q=2', 'https://example.com/?q=1'), false)
  assert.equal(sameWebsite('https://example.com/#new', 'https://example.com/'), true)
  assert.equal(privateHistoryUrl('https://example.com/a?token=secret#secret'), 'https://example.com/a')
})
test('backend configuration restricts remote transport and generates exact host patterns', () => {
  assert.equal(apiBaseUrl('http://127.0.0.1:8000/'), 'http://127.0.0.1:8000')
  assert.equal(backendPattern('https://api.example.com/base'), 'https://api.example.com/*')
  assert.throws(() => apiBaseUrl('http://remote.example'))
  assert.throws(() => apiBaseUrl('https://key@example.com'))
})
test('network offline is reported without fabricated result', async () => {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await assert.rejects(checkHealth(`http://127.0.0.1:${address.port}`), /Backend unavailable/)
})
test('HTTP errors, invalid JSON and timeout are actionable', async () => {
  const originalFetch = globalThis.fetch
  try {
    for (const [status, pattern] of [[401, /authentication/], [403, /authentication/], [503, /model is not loaded/], [500, /HTTP 500/], [404, /not found/], [429, /HTTP 429/]] as const) {
      globalThis.fetch = async () => new Response('{}', { status })
      await assert.rejects(request('http://localhost', '/scan'), pattern)
    }
    globalThis.fetch = async () => new Response('invalid')
    await assert.rejects(request('http://localhost', '/scan'), /invalid JSON/)
    globalThis.fetch = async (_url, init) => new Promise((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))) })
    await assert.rejects(request('http://localhost', '/scan', {}, 10), /timed out/)
  } finally { globalThis.fetch = originalFetch }
})

test('background isolates tab results, serializes scans and persists bounded sanitized history', async () => {
  const local: Record<string, unknown> = {}, session: Record<string, unknown> = {}, badges: Record<number, string> = {}
  const tabs = new Map<number, { id: number; url: string }>([[1, { id: 1, url: 'https://example.com/a?token=secret' }], [2, { id: 2, url: 'https://other.example/' }]])
  type Listener = (...args: any[]) => any
  const event = () => { const listeners: Listener[] = []; return { addListener: (fn: Listener) => listeners.push(fn), emit: (...args: any[]) => listeners.map((fn) => fn(...args)), listeners } }
  const onMessage = event(), onUpdated = event(), onRemoved = event(), onActivated = event(), onAlarm = event()
  const area = (data: Record<string, unknown>) => ({ get: async (key: string) => ({ [key]: data[key] }), set: async (patch: object) => Object.assign(data, structuredClone(patch)), remove: async (key: string) => { delete data[key] }, setAccessLevel: async () => {} })
  const originalChrome = globalThis.chrome
  globalThis.chrome = {
    runtime: { id: 'test', getURL: (path: string) => `chrome-extension://test/${path}`, getContexts: async () => [{}], ContextType: { OFFSCREEN_DOCUMENT: 'OFFSCREEN_DOCUMENT' }, onMessage, sendMessage: async () => {} },
    storage: { local: area(local), session: area(session) },
    action: { setBadgeText: async ({ tabId, text }: { tabId: number; text: string }) => { badges[tabId] = text }, setBadgeBackgroundColor: async () => {} },
    tabs: { get: async (id: number) => { if (!tabs.has(id)) throw new Error('Tab missing'); return tabs.get(id) }, onUpdated, onRemoved, onActivated },
    permissions: { contains: async () => true }, alarms: { create: async () => {}, onAlarm },
  } as unknown as typeof chrome
  try {
    await import('../src/background/index')
    const dispatch = (message: object, offscreen = false): Promise<{ ok: boolean; error?: string }> => new Promise((resolve) => {
      onMessage.emit(message, { id: 'test', url: `chrome-extension://test/${offscreen ? 'offscreen.html' : 'popup.html'}` }, resolve)
    })
    assert.equal((await dispatch({ type: 'START_SCAN', tabId: 1, url: tabs.get(1)!.url })).ok, true)
    assert.equal(badges[1], '...'); assert.ok(session.activeJob)
    const firstJob = (session.activeJob as { id: string }).id
    assert.equal((await dispatch({ type: 'START_SCAN', tabId: 2, url: tabs.get(2)!.url })).ok, false)
    assert.equal((session.activeJob as { id: string }).id, firstJob)
    tabs.set(1, { id: 1, url: 'https://example.com/changed' })
    onUpdated.emit(1, { url: tabs.get(1)!.url })
    await dispatch({ type: 'SCAN_COMPLETE', jobId: firstJob, result: adaptScan(response()) }, true)
    assert.equal(badges[1], ''); assert.equal(session['tab:1'], undefined)
    const history = local.history as { url: string }[]
    assert.equal(history[0].url, 'https://example.com/a'); assert.equal(JSON.stringify(history).includes('secret'), false)
    assert.equal(JSON.stringify(history).includes('screenshot'), false)
    assert.equal((await dispatch({ type: 'START_SCAN', tabId: 2, url: tabs.get(2)!.url })).ok, true)
    const nextJob = (session.activeJob as { id: string }).id
    const phishing = adaptScan({ ...response(), prediction: 'phishing', phishing_probability: 0.9, mode_results: { url_only: { status: 'ok', prediction: 'phishing', phishing_probability: 0.9 } } })
    await dispatch({ type: 'SCAN_COMPLETE', jobId: nextJob, result: phishing }, true)
    assert.equal(badges[2], 'WARN'); assert.equal(session.activeJob, undefined)
    onActivated.emit({ tabId: 1 })
    await dispatch({ type: 'DELETE_HISTORY', id: firstJob })
    assert.equal(badges[1], ''); assert.equal((local.history as unknown[]).length, 1)
    await dispatch({ type: 'START_SCAN', tabId: 2, url: tabs.get(2)!.url })
    await dispatch({ type: 'SCAN_COMPLETE', jobId: (session.activeJob as { id: string }).id, result: adaptScan(response()) }, true)
    assert.equal(badges[2], 'OK')
    await dispatch({ type: 'START_SCAN', tabId: 2, url: tabs.get(2)!.url })
    await dispatch({ type: 'SCAN_COMPLETE', jobId: (session.activeJob as { id: string }).id, error: 'Backend unavailable' }, true)
    assert.equal(badges[2], '!')
    // Simulate worker suspension: durable active job survives, watchdog marks it interrupted.
    await dispatch({ type: 'START_SCAN', tabId: 2, url: tabs.get(2)!.url })
    ;(session.activeJob as { startedAt: number }).startedAt = Date.now() - SCAN_TIMEOUT_MS - 20000
    onAlarm.emit({ name: 'scan-watchdog' })
    await dispatch({ type: 'DELETE_HISTORY', id: 'not-present' }) // Flush serialized mutation queue.
    assert.equal(session.activeJob, undefined); assert.equal(badges[2], '!')
    await dispatch({ type: 'SAVE_SETTINGS', settings: { apiBase: 'http://127.0.0.1:8000', dashboardUrl: 'http://localhost:5173', historyLimit: 10, notifications: false } })
    const { saveHistory } = await import('../src/services/storage')
    for (let i = 0; i < 15; i++) await saveHistory({ id: String(i), url: 'https://example.com/', domain: 'example.com', timestamp: new Date().toISOString(), status: 'error' }, 10)
    assert.equal((local.history as unknown[]).length, 10)
    await dispatch({ type: 'DELETE_HISTORY' }); assert.deepEqual(local.history, [])
  } finally { globalThis.chrome = originalChrome }
})

function upigResponse(mode = 'url', label = 'BENIGN', prob = 0.2) {
  return { prediction: label, phishing_probability: prob, mode, features_used: { url: true, html: ['url_html', 'full'].includes(mode), screenshot: ['url_image', 'full'].includes(mode) }, screenshot_url: null }
}
test('U-PIG adapter supports every real mode and never fabricates other mode scores', () => {
  for (const mode of ['url', 'url_html', 'url_image', 'full']) {
    const adapted = adaptUpig(upigResponse(mode), 'U-PIG · epoch 8')
    assert.equal(adapted.mode, mode === 'url' ? 'url_only' : mode)
    assert.equal(Object.keys(adapted.modes).length, 1)
  }
  const path = `/api/v1/screenshots/${'a'.repeat(32)}`
  assert.equal(adaptUpig({ ...upigResponse('full'), screenshot_url: path }, 'U-PIG').screenshotPath, path)
  for (const path of ['https://evil.example/image', '/api/v1/screenshots/../model', '//evil.example/image']) assert.equal(adaptUpig({ ...upigResponse(), screenshot_url: path }, 'U-PIG').screenshotPath, undefined)
  assert.throws(() => adaptUpig({ ...upigResponse(), mode: 'full' }, 'U-PIG'), /evidence/)
  assert.throws(() => adaptUpig(upigResponse('url', 'UNKNOWN'), 'U-PIG'))
  assert.throws(() => adaptUpig(upigResponse('url', 'BENIGN', NaN), 'U-PIG'))
})
test('adapter accepts captured live U-PIG result and respects backend decisions below 50%', () => {
  // Captured from the running backend for https://example.com/ on 2026-11-17.
  const actual = { url: 'https://example.com/', prediction: 'BENIGN', phishing_probability: 0.01245097, threshold: 0.25000000000000006, mode: 'full', features_used: { url: true, html: true, screenshot: true }, elapsed_ms: 61893, final_url: 'https://example.com/', http_status: null, html_status: 'CAPTURED', screenshot_status: 'CAPTURED', crawl_attempts: 1, warning: null, screenshot_url: '/api/v1/screenshots/9b18205c83924e2999d220518610f239' }
  const result = adaptUpig(actual, 'U-PIG · epoch 8')
  assert.equal(result.mode, 'full'); assert.equal(result.prediction, 'benign'); assert.equal(result.probability, 0.01245097)
  assert.equal(result.screenshotPath, actual.screenshot_url)
  const flagged = adaptUpig(upigResponse('full', 'PHISHING', 0.3), 'U-PIG')
  assert.equal(flagged.prediction, 'phishing'); assert.equal(flagged.probability, 0.3)
})
test('API detects declared contracts, polls U-PIG jobs, and preserves CrossPhire scans', async () => {
  const original = globalThis.fetch, id = 'a'.repeat(32)
  let posts = 0, polls = 0
  const upigPaths = { '/api/v1/scans': { post: {} }, '/api/v1/scans/{scan_id}': { get: {} }, '/api/v1/model': { get: {} } }
  try {
    globalThis.fetch = async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === '/openapi.json') return Response.json({ paths: upigPaths })
      if (path === '/api/v1/model') return Response.json({ ready: true, architecture: 'U-PIG', epoch: 8 })
      if (path === '/api/v1/scans') { posts++; assert.equal(init?.method, 'POST'); return Response.json({ scan_id: id, status: 'queued' }) }
      polls++; return Response.json({ scan_id: id, status: 'completed', result: upigResponse('full') })
    }
    assert.equal(await identifyBackend('http://localhost'), 'upig')
    assert.match(await modelInfo('http://localhost'), /epoch 8/)
    const result = await scanUrl('http://localhost', 'https://example.com/')
    assert.equal(result.mode, 'full'); assert.equal(posts, 1); assert.equal(polls, 1)
    globalThis.fetch = async (input) => Response.json(new URL(String(input)).pathname === '/openapi.json' ? { paths: { '/scan': { post: {} }, '/model-info': { get: {} } } } : response())
    assert.equal((await scanUrl('http://localhost', 'https://example.com/')).mode, 'url_only')
    globalThis.fetch = async () => Response.json({ paths: {} })
    await assert.rejects(identifyBackend('http://localhost'), /Unsupported backend/)
  } finally { globalThis.fetch = original }
})
test('U-PIG failed jobs, invalid IDs/statuses and polling deadline stop safely', async () => {
  const original = globalThis.fetch, id = 'a'.repeat(32)
  let job: Record<string, unknown> = {}
  try {
    globalThis.fetch = async (input) => {
      const path = new URL(String(input)).pathname
      return Response.json(path === '/openapi.json' ? { paths: { '/api/v1/scans': { post: {} }, '/api/v1/scans/{scan_id}': { get: {} }, '/api/v1/model': { get: {} } } } : path === '/api/v1/model' ? { ready: true, architecture: 'U-PIG', epoch: 8 } : job)
    }
    for (const [value, error] of [[{ scan_id: '../bad', status: 'queued' }, /invalid.*scan ID/], [{ scan_id: id, status: 'failed', error: 'Inference failed' }, /Inference failed/], [{ scan_id: id, status: 'unknown' }, /invalid.*status/]] as const) {
      job = value; await assert.rejects(scanUrl('http://localhost', 'https://example.com/'), error)
    }
    job = { scan_id: id, status: 'running' }
    await assert.rejects(scanUrl('http://localhost', 'https://example.com/', 30), /timed out/)
  } finally { globalThis.fetch = original }
})
test('production manifest references built entries with minimal permissions', () => {
  const manifest = JSON.parse(readFileSync('dist/manifest.json', 'utf8'))
  assert.equal(manifest.manifest_version, 3)
  for (const file of [manifest.action.default_popup, manifest.background.service_worker, manifest.icons['128'], 'offscreen.html']) assert.equal(existsSync(`dist/${file}`), true, file)
  assert.equal(manifest.permissions.includes('tabs'), false)
  assert.equal(manifest.host_permissions.some((host: string) => host.includes('*://*') || host.includes('<all_urls>')), false)
  const background = readFileSync('dist/background.js', 'utf8')
  assert.equal(background.includes('onMessage'), true)
})
