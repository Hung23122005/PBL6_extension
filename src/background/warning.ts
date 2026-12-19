/** Injected into a page the model classified as phishing: a red bar at the top. It never blocks the page.
 *  Runs inside the page, so it must not use anything outside its own body. */
export function showWarning(host: string, score: string) {
  const id = 'phishguard-warning'
  document.getElementById(id)?.remove()
  const root = document.createElement('div')
  root.id = id
  root.style.cssText = 'all:initial;position:fixed;top:0;left:0;right:0;z-index:2147483647'
  const bar = document.createElement('div')
  bar.setAttribute('role', 'alert')
  bar.setAttribute('lang', 'vi')
  bar.style.cssText = 'font:14px/1.5 "Segoe UI",Arial,sans-serif;background:#b3261e;color:#fff;padding:12px 18px;display:flex;gap:10px 16px;align-items:center;flex-wrap:wrap;box-shadow:0 4px 18px rgba(0,0,0,.45)'
  const text = document.createElement('div')
  text.style.cssText = 'flex:1 1 320px;min-width:0;overflow-wrap:anywhere'
  const title = document.createElement('strong')
  title.textContent = 'Cảnh báo lừa đảo. '
  text.append(title, `PhishGuard nhận định ${host} có dấu hiệu lừa đảo (điểm ${score}%). Đừng nhập mật khẩu, mã OTP hay thông tin thẻ ở trang này.`)
  const button = (label: string, solid: boolean, action: () => void) => {
    const item = document.createElement('button')
    item.type = 'button'
    item.textContent = label
    item.style.cssText = `font:600 13px "Segoe UI",Arial,sans-serif;padding:7px 12px;border-radius:7px;cursor:pointer;border:1px solid #fff;background:${solid ? '#fff' : 'transparent'};color:${solid ? '#8c1d18' : '#fff'}`
    item.addEventListener('click', action)
    return item
  }
  bar.append(text, button('Rời khỏi trang', true, () => { if (history.length > 1) history.back(); else location.replace('about:blank') }), button('Tôi hiểu, đóng cảnh báo', false, () => root.remove()))
  root.attachShadow({ mode: 'closed' }).append(bar)
  ;(document.body ?? document.documentElement).append(root)
}
