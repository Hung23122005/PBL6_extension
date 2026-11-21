import { scanUrl } from '../services/api'
import type { Job } from '../types/api'
self.onmessage = async (event: MessageEvent<Job>) => {
  try { self.postMessage({ jobId: event.data.id, result: await scanUrl(event.data.apiBase, event.data.url) }) }
  catch (error) { self.postMessage({ jobId: event.data.id, error: error instanceof Error ? error.message : 'Scan failed.' }) }
}
