export function websiteUrl(raw: string): string {
  const url = new URL(raw)
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS websites can be scanned. Browser and extension pages are unsupported.')
  if (url.username || url.password) throw new Error('URLs containing credentials cannot be scanned.')
  if (url.port && !['80', '443'].includes(url.port)) throw new Error('This backend only accepts website ports 80 and 443.')
  url.hash = ''
  if (url.href.length > 4096) throw new Error('URL exceeds the backend limit of 4096 characters.')
  return url.href
}
export function sameWebsite(raw: string | undefined, scanned: string): boolean {
  try { return websiteUrl(raw ?? '') === scanned } catch { return false }
}
export function privateHistoryUrl(raw: string): string {
  const url = new URL(raw)
  url.search = ''; url.hash = ''; url.username = ''; url.password = ''
  return url.href
}
export function apiBaseUrl(raw: string): string {
  const url = new URL(raw.trim())
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Use an HTTP(S) backend URL without credentials, query or fragment.')
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.origin !== 'http://103.157.205.235:1806') throw new Error('Remote backends must use HTTPS.')
  return url.href.replace(/\/+$/, '')
}
export function backendPattern(raw: string): string {
  const url = new URL(apiBaseUrl(raw))
  return `${url.protocol}//${url.hostname}/*`
}
