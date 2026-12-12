import { SCAN_TIMEOUT_MS, type Message } from '../types/api'
chrome.runtime.onMessage.addListener((message: Message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return
  if (message.type !== 'RUN_SCAN' || message.target !== 'offscreen') return
  const worker = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' })
  let finished = false
  let ready = false
  const finish = (result: { jobId: string; error?: string; result?: unknown }) => {
    if (finished) return
    finished = true
    clearTimeout(timer)
    clearTimeout(startupTimer)
    worker.terminate()
    void chrome.runtime.sendMessage({ type: 'SCAN_COMPLETE', ...result }).catch(() => undefined)
  }
  const timer = setTimeout(() => finish({ jobId: message.job.id, error: 'Scan exceeded its time limit. Please retry.' }), SCAN_TIMEOUT_MS + 5000)
  const startupTimer = setTimeout(() => finish({ jobId: message.job.id, error: 'Scan worker could not start. Reload PhishGuard at chrome://extensions, then retry.' }), 10000)
  worker.onmessage = (event) => {
    if (event.data.type === 'ready') {
      if (ready) return
      ready = true
      clearTimeout(startupTimer)
      worker.postMessage(message.job)
    } else if (event.data.type === 'progress') {
      void chrome.runtime.sendMessage({ ...event.data, type: 'SCAN_PROGRESS' }).catch(() => undefined)
    } else finish(event.data)
  }
  worker.onerror = () => finish({ jobId: message.job.id, error: ready
    ? 'Scan worker stopped during analysis. Reload PhishGuard at chrome://extensions, then retry.'
    : 'Scan worker could not load. Reload PhishGuard at chrome://extensions, then retry.' })
  worker.onmessageerror = () => finish({ jobId: message.job.id, error: 'Scan worker returned an unreadable message. Please retry.' })
  worker.postMessage({ type: 'PING' })
  respond({ ok: true })
})
