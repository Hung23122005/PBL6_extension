import type { HistoryEntry, Settings } from '../types/api'
export const DEFAULT_SETTINGS: Settings = { apiBase: 'http://127.0.0.1:8000', dashboardUrl: 'http://localhost:5173', notifications: false, historyLimit: 100 }
export async function getSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get('settings')
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return { ...DEFAULT_SETTINGS }
  return { ...DEFAULT_SETTINGS, ...settings as Partial<Settings> }
}
export async function getHistory(): Promise<HistoryEntry[]> {
  const { history } = await chrome.storage.local.get('history')
  return Array.isArray(history) ? history : []
}
export async function saveHistory(entry: HistoryEntry, limit: number): Promise<void> {
  await chrome.storage.local.set({ history: [entry, ...await getHistory()].slice(0, limit) })
}
export async function send<T = unknown>(message: import('../types/api').Message): Promise<T> {
  const reply = await chrome.runtime.sendMessage(message) as import('../types/api').Reply<T> | undefined
  if (!reply?.ok) throw new Error(reply?.error ?? 'Extension worker is unavailable. Reload the extension.')
  return reply.data as T
}
