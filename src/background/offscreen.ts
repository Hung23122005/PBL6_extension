import { SCAN_TIMEOUT_MS, type Message } from '../types/api'
chrome.runtime.onMessage.addListener((message: Message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return
  if (message.type !== 'RUN_SCAN' || message.target !== 'offscreen') return
  const worker = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' })
  let finished = false
  const finish = (result: { jobId: string; error?: string; result?: unknown }) => {
    if (finished) return
    finished = true
    clearTimeout(timer)
    worker.terminate()
    void chrome.runtime.sendMessage({ type: 'SCAN_COMPLETE', ...result }).catch(() => undefined)
  }
  const timer = setTimeout(() => finish({ jobId: message.job.id, error: 'Scan exceeded its time limit. Please retry.' }), SCAN_TIMEOUT_MS + 5000)
  worker.onmessage = (event) => finish(event.data)
  worker.onerror = () => finish({ jobId: message.job.id, error: 'Scan worker stopped unexpectedly. Please retry.' })
  worker.postMessage(message.job)
  respond({ ok: true })
})
