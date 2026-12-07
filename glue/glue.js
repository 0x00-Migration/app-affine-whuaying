// Dopame OS glue, injected into AFFiNE's own index.html by server/index.ts.
// It adds the two things a desktop app needs that the upstream web app does not do:
//   1. open the document you are reading in a second window (same doc, two windows → live co-editing),
//   2. show the desktop account this app created on first run, and fill it in on demand.
const DOC_PATH = /^\/workspace\/[^/]+\/[^/]+/

let acdeWindow = null
let acdeOpen = null
try {
  acdeWindow = (await import('acde:window')).default
} catch {}
try {
  acdeOpen = (await import('acde:open')).default
} catch {}

const label = (text) => text

function currentDocPath() {
  return DOC_PATH.test(location.pathname) ? location.pathname : null
}

function style() {
  const css = document.createElement('style')
  css.textContent = `
    .dopame-fab { position: fixed; right: 18px; bottom: 84px; z-index: 2147483000; display: flex; gap: 8px; align-items: center;
      padding: 8px 12px; border-radius: 999px; border: 1px solid rgba(0,0,0,.08); background: #fff; color: #1f1d26;
      font: 500 12.5px/1 -apple-system, "Segoe UI", "Noto Sans SC", system-ui, sans-serif; cursor: pointer;
      box-shadow: 0 6px 20px rgba(24,24,40,.16); opacity: .92; transition: opacity .15s, transform .15s }
    .dopame-fab:hover { opacity: 1; transform: translateY(-1px) }
    .dopame-fab svg { width: 14px; height: 14px }
    @media (prefers-color-scheme: dark) {
      .dopame-fab { background: #23212b; color: #eceaf3; border-color: rgba(255,255,255,.1) }
      .dopame-hint { background:#23212b; color:#d8d5e2; border-color: rgba(255,255,255,.1) }
    }
    .dopame-hint { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); z-index: 2147483000;
      display: flex; gap: 10px; align-items: center; padding: 9px 14px; border-radius: 12px; background: #fff; color: #33313d;
      border: 1px solid rgba(0,0,0,.08); box-shadow: 0 8px 24px rgba(24,24,40,.14); cursor: pointer;
      font: 12.5px/1.3 -apple-system, "Segoe UI", "Noto Sans SC", system-ui, sans-serif }
    .dopame-hint b { font-weight: 600 }
    .dopame-hint span { color: #7b788a }
    .dopame-hint em { font-style: normal; color: #6d5cf5; font-weight: 600; padding-left: 6px; border-left: 1px solid rgba(0,0,0,.1) }
    .dopame-reg { position: fixed; inset: 0; z-index: 2147483001; display: flex; align-items: center; justify-content: center;
      background: rgba(24,24,40,.28); backdrop-filter: blur(2px) }
    .dopame-reg form { width: 360px; padding: 22px; border-radius: 16px; background: #fff; color: #1f1d26;
      box-shadow: 0 24px 60px rgba(20,20,40,.24); display: flex; flex-direction: column; gap: 10px;
      font: 13px/1.4 -apple-system, "Segoe UI", "Noto Sans SC", system-ui, sans-serif }
    .dopame-reg h3 { margin: 0 0 4px; font-size: 16px; font-weight: 600 }
    .dopame-reg input { height: 38px; padding: 0 12px; border-radius: 10px; border: 1px solid rgba(0,0,0,.14);
      font: inherit; color: inherit; background: transparent; outline: none }
    .dopame-reg input:focus { border-color: #6d5cf5 }
    .dopame-reg .row { display: flex; gap: 8px; justify-content: flex-end; margin-top: 4px }
    .dopame-reg button { height: 34px; padding: 0 14px; border-radius: 9px; border: 1px solid rgba(0,0,0,.12);
      background: #fff; color: #1f1d26; font: inherit; cursor: pointer }
    .dopame-reg button[type=submit] { background: #1f1d26; border-color: #1f1d26; color: #fff; font-weight: 600 }
    .dopame-reg .msg { margin: 2px 0 0; min-height: 16px; color: #d33b3b }
    @media (prefers-color-scheme: dark) {
      .dopame-reg form { background: #23212b; color: #eceaf3 }
      .dopame-reg input { border-color: rgba(255,255,255,.16) }
      .dopame-reg button { background: transparent; color: #eceaf3; border-color: rgba(255,255,255,.16) }
      .dopame-reg button[type=submit] { background: #eceaf3; color: #1f1d26; border-color: #eceaf3 }
    }
  `
  document.head.append(css)
}

function fab() {
  if (document.querySelector('.dopame-fab')) return
  const button = document.createElement('button')
  button.className = 'dopame-fab'
  button.type = 'button'
  button.title = '在第二个窗口打开当前文档'
  button.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1.5" y="2.5" width="8" height="8" rx="1.5"/><path d="M6.5 13.5h8v-8"/></svg><span>新窗口</span>`
  button.addEventListener('click', async (event) => {
    event.preventDefault()
    event.stopPropagation()
    const path = currentDocPath()
    try {
      if (acdeOpen) {
        // A private request only this app accepts; the new window navigates to the same doc.
        await acdeOpen('affine', path ? { kind: 'doc', path } : null, { newWindow: true, size: [1280, 860] })
        return
      }
    } catch (error) {
      console.warn('[dopame] open() failed, falling back to window.open', error)
    }
    if (path) localStorage.setItem('dopame.pendingPath', path)
    globalThis.open(location.href, '_blank')
  })
  document.body.append(button)
}

function hint() {
  const onSignIn = location.pathname.startsWith('/sign-in')
  const existing = document.querySelector('.dopame-hint')
  if (!onSignIn) {
    existing?.remove()
    return
  }
  if (existing) return
  const box = document.createElement('div')
  box.className = 'dopame-hint'
  box.innerHTML = `<b>桌面端默认管理员</b><span>admin@dopame.local / dopame-affine-2026</span><span>点击填入</span><em>注册新账号</em>`
  box.addEventListener('click', (event) => {
    if (event.target.tagName === 'EM') {
      registerPanel()
      return
    }
    const email = document.querySelector('input[type=email]')
    if (email && !email.value) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(email, 'admin@dopame.local')
      email.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const password = document.querySelector('input[type=password]')
    if (password && !password.value) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(password, 'dopame-affine-2026')
      password.dispatchEvent(new Event('input', { bubbles: true }))
    }
  })
  document.body.append(box)
}

/**
 * Upstream self-hosted AFFiNE has no sign-up screen (its registration path is an emailed
 * magic link), so the desktop build offers the local account creation the server exposes:
 * POST /api/setup/create-admin-user, which this app enables for every account, not just the first.
 */
function registerPanel() {
  if (document.querySelector('.dopame-reg')) return
  const overlay = document.createElement('div')
  overlay.className = 'dopame-reg'
  overlay.innerHTML = `
    <form>
      <h3>注册新账号</h3>
      <input name="name" placeholder="昵称" autocomplete="name" />
      <input name="email" type="email" placeholder="邮箱" autocomplete="email" required />
      <input name="password" type="password" placeholder="密码（至少 8 位）" autocomplete="new-password" required />
      <div class="row"><button type="button" data-close>取消</button><button type="submit">创建账号</button></div>
      <p class="msg"></p>
    </form>`
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay || event.target.dataset.close !== undefined) overlay.remove()
  })
  const form = overlay.querySelector('form')
  const msg = overlay.querySelector('.msg')
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const data = new FormData(form)
    msg.textContent = '正在创建…'
    try {
      const response = await fetch('/api/setup/create-admin-user', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: String(data.get('name') || ''),
          email: String(data.get('email') || ''),
          password: String(data.get('password') || ''),
        }),
      })
      if (response.ok) {
        msg.textContent = '创建成功，正在进入工作区…'
        location.assign('/')
        return
      }
      const body = await response.json().catch(() => ({}))
      msg.textContent = body.message || `创建失败（${response.status}）`
    } catch (error) {
      msg.textContent = '网络错误：' + (error?.message || error)
    }
  })
  document.body.append(overlay)
  form.querySelector('input[name=name]')?.focus()
}

async function onRequest(request) {
  if (!request || typeof request !== 'object') return
  if (request.kind === 'doc' && typeof request.path === 'string' && DOC_PATH.test(request.path)) {
    if (location.pathname !== request.path) location.assign(request.path)
  }
}

function install() {
  style()
  fab()
  hint()
  // A window opened by the "新窗口" button also carries the doc path this way, so the
  // hand-off works even where acde:open is not available.
  const pending = localStorage.getItem('dopame.pendingPath')
  if (pending && DOC_PATH.test(pending) && location.pathname === '/') {
    localStorage.removeItem('dopame.pendingPath')
    location.assign(pending)
    return
  }
  if (acdeWindow?.on) acdeWindow.on('request', onRequest)
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install)
else install()

// Keep the hint in sync with client-side routing.
let lastPath = location.pathname
setInterval(() => {
  if (location.pathname === lastPath) return
  lastPath = location.pathname
  hint()
  fab()
}, 800)
