// AFFiNE on Dopame OS: one Bun process that owns the app's socket and brings the whole
// upstream stack up behind it — unpack the shipped runtime, run PostgreSQL and Redis as
// children, migrate the database, then hand the socket over to AFFiNE's own `dist/main.js`.
import {
  appendFileSync,
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import http from 'node:http'
import net from 'node:net'
import { untarGz } from './tar'

const APP_ROOT = join(import.meta.dir, '..')
const RUNTIME_DIR = join(APP_ROOT, 'runtime')
const GLUE_DIR = join(APP_ROOT, 'glue')

const DATA_DIR = process.env.ACDE_APP_DATA || process.cwd()
const PORT = Number(process.env.PORT || 3010)
const SOCKET_DIR = process.env.ACDE_APP_SOCKETS || ''

const LOGS = join(DATA_DIR, 'logs')
const AFFINE_DIR = join(DATA_DIR, 'affine')
const PG_DIR = join(DATA_DIR, 'postgres')
/** The bundled PostgreSQL binaries carry the build machine's RUNPATH (/home/user/affine-build/pgsql16/lib),
 *  so point the loader at the unpacked postgres/lib on every machine. */
const pgEnv = () => ({
  ...process.env,
  LD_LIBRARY_PATH: [join(PG_DIR, 'lib'), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':'),
})
const PG_DATA = join(DATA_DIR, 'pgdata')
const REDIS_DIR = join(DATA_DIR, 'redis')
const STATE_PATH = join(DATA_DIR, 'state.json')

const ADMIN_EMAIL = 'admin@dopame.local'
const ADMIN_PASSWORD = 'dopame-affine-2026'
const ADMIN_NAME = 'Dopame'

type Manifest = { affine: string; postgres: string; redis: string }
const MANIFEST: Manifest = JSON.parse(readFileSync(join(RUNTIME_DIR, 'VERSION.json'), 'utf8'))

type Phase = 'starting' | 'unpack' | 'services' | 'migrate' | 'glue' | 'affine' | 'ready' | 'failed'
const status: { phase: Phase; detail: string; ready: boolean; error: string | null; since: number } = {
  phase: 'starting',
  detail: '',
  ready: false,
  error: null,
  since: Date.now(),
}

function log(message: string) {
  const line = `${new Date().toISOString()} ${message}\n`
  try {
    appendFileSync(join(LOGS, 'bootstrap.log'), line)
  } catch {}
  console.log(`[affine] ${message}`)
}

function setPhase(phase: Phase, detail = '') {
  status.phase = phase
  status.detail = detail
  status.since = Date.now()
  log(`${phase}: ${detail}`)
}

mkdirSync(LOGS, { recursive: true })

// ---------------------------------------------------------------- boot page

const BOOT_PAGE = /* html */ `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="color-scheme" content="light dark" />
<title>AFFiNE · 启动中</title>
<style>
  :root { color-scheme: light dark; --fg:#1f1d26; --dim:#6f6c7c; --bg:#fafafa; --card:#ffffff; --line:#e6e4ee; --accent:#1e96eb }
  @media (prefers-color-scheme: dark) { :root { --fg:#e8e6f0; --dim:#9c98ab; --bg:#141317; --card:#1d1c22; --line:#2c2a34 } }
  * { box-sizing: border-box }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; background:var(--bg); color:var(--fg);
         font: 15px/1.6 -apple-system, "Segoe UI", "Noto Sans SC", system-ui, sans-serif }
  main { width: min(520px, calc(100vw - 48px)); padding: 40px 0 }
  .brand { display:flex; align-items:center; gap:12px; margin-bottom:28px }
  .brand svg { width:38px; height:38px; flex:none }
  .brand b { font-size:22px; letter-spacing:.2px }
  .brand span { color:var(--dim); font-size:13px }
  .card { background:var(--card); border:1px solid var(--line); border-radius:16px; padding:24px }
  .bar { height:4px; border-radius:99px; background:var(--line); overflow:hidden; margin:18px 0 14px }
  .bar i { display:block; height:100%; width:30%; border-radius:99px; background:var(--accent); transition:width .4s ease;
           animation: slide 1.4s ease-in-out infinite }
  @keyframes slide { 0%{transform:translateX(-60%)} 100%{transform:translateX(360%)} }
  h1 { margin:0 0 6px; font-size:16px; font-weight:600 }
  p { margin:0; color:var(--dim); font-size:13.5px }
  code { background:rgba(127,127,127,.12); padding:1px 6px; border-radius:6px; font-size:12.5px }
  ol { margin:12px 0 0; padding-left:18px; color:var(--dim); font-size:13px }
  .hint { margin-top:16px; padding-top:14px; border-top:1px dashed var(--line) }
  .error { color:#d33; font-weight:600 }
  pre { white-space:pre-wrap; word-break:break-all; font-size:12px; color:var(--dim); margin:10px 0 0 }
</style>
</head>
<body>
<main>
  <div class="brand">
    <svg viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="10" fill="#1e96eb"/><path d="M11 27.5 20 12l9 15.5h-4.6L20 20.4l-4.4 7.1z" fill="#fff"/></svg>
    <div><b>AFFiNE</b><br /><span>Dopame OS 应用 · 自带 PostgreSQL 与 Redis</span></div>
  </div>
  <div class="card">
    <h1 id="title">正在启动 AFFiNE…</h1>
    <p id="detail">首次启动会解包运行时、初始化数据库并执行迁移，大约需要 30 秒。</p>
    <div class="bar"><i id="bar"></i></div>
    <p id="phase">准备中</p>
    <div class="hint">
      <p>默认管理员账号：<code id="admin">admin@dopame.local</code> / <code>dopame-affine-2026</code></p>
      <ol><li>进入后可直接用上面的账号登录，或点「Sign up」注册新账号。</li><li>登录后左侧「New doc」新建文档，右上角可切换白板模式。</li></ol>
    </div>
    <div id="err" hidden><p class="error">启动失败</p><pre id="errtext"></pre></div>
  </div>
</main>
<script>
  const titles = { starting:'正在启动 AFFiNE…', unpack:'正在解包运行时…', services:'正在启动数据库…', migrate:'正在迁移数据库…', glue:'正在准备界面…', affine:'正在启动 AFFiNE 服务…', ready:'准备完成，正在进入…', failed:'启动失败' }
  const phaseEl = document.getElementById('phase'), titleEl = document.getElementById('title'), detailEl = document.getElementById('detail')
  async function boot() {
    let last = null
    for (;;) {
      try {
        const res = await fetch('/__boot', { cache: 'no-store' })
        if (res.ok) last = await res.json()
      } catch {}
      if (last) {
        titleEl.textContent = titles[last.phase] || titles.starting
        phaseEl.textContent = last.detail || last.phase
        if (last.error) {
          document.getElementById('err').hidden = false
          document.getElementById('errtext').textContent = last.error
          detailEl.textContent = '应用日志：' + (last.logs || '') + ' —— 关闭窗口后重新打开应用即可重试。'
          return
        }
      }
      // AFFiNE answers its own GraphQL once it owns the socket.
      try {
        const res = await fetch('/graphql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"query":"{ serverConfig { name } }"}' })
        if (res.ok) {
          const body = await res.json()
          if (body && body.data && body.data.serverConfig) {
            titleEl.textContent = titles.ready
            location.replace('/')
            return
          }
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 700))
    }
  }
  boot()
</script>
</body>
</html>`

function bootFetch(request: Request): Response {
  const url = new URL(request.url)
  if (url.pathname === '/__boot') {
    return Response.json({ ...status, logs: join(LOGS, 'bootstrap.log'), uptime: Date.now() - status.since })
  }
  return new Response(BOOT_PAGE, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
}

function startBootServer() {
  if (SOCKET_DIR) {
    mkdirSync(SOCKET_DIR, { recursive: true })
    const socketPath = join(SOCKET_DIR, `${PORT}.sock`)
    try {
      if (existsSync(socketPath)) rmSync(socketPath, { force: true })
    } catch {}
    return Bun.serve({ unix: socketPath, fetch: bootFetch })
  }
  return Bun.serve({ port: PORT, fetch: bootFetch })
}

// ---------------------------------------------------------------- helpers

let pgChild: ReturnType<typeof Bun.spawn> | null = null
let redisChild: ReturnType<typeof Bun.spawn> | null = null

/** An append-free log file opened as a stdio target for Bun.spawn. */
function logTarget(name: string): { fd: number; close: () => void } {
  const fd = openSync(join(LOGS, name), 'w')
  return { fd, close: () => closeSync(fd) }
}

async function run(
  command: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string | undefined>; log?: string; timeout?: number } = {},
): Promise<{ code: number; output: string }> {
  const out = options.log ? logTarget(options.log) : null
  const started = Date.now()
  log(`$ ${command} ${args.join(' ')}`)
  const child = Bun.spawn([command, ...args], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env } as Record<string, string>,
    stdout: out ? out.fd : 'ignore',
    stderr: 'pipe',
  })
  const timer = setTimeout(() => {
    try {
      child.kill()
    } catch {}
  }, options.timeout ?? 240000)
  const stderr = child.stderr && child.stderr !== 'ignore' ? await new Response(child.stderr as ReadableStream).text() : ''
  const code = await child.exited
  clearTimeout(timer)
  out?.close()
  log(`  -> exit ${code} in ${Date.now() - started}ms${stderr ? ` :: ${stderr.slice(-400).trim()}` : ''}`)
  return { code, output: stderr }
}

async function freePort(): Promise<number> {
  const server = net.createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  await new Promise<void>((resolve) => server.close(() => resolve()))
  if (!port) throw new Error('could not find a free port')
  return port
}

async function waitForPort(port: number, timeout: number, label: string) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const socket = net.connect({ port, host: '127.0.0.1' })
      socket.once('connect', () => {
        socket.destroy()
        resolve(true)
      })
      socket.once('error', () => {
        socket.destroy()
        resolve(false)
      })
    })
    if (ok) return
    await Bun.sleep(120)
  }
  throw new Error(`${label} did not listen on 127.0.0.1:${port} within ${timeout}ms`)
}

// ---------------------------------------------------------------- runtime unpack

function readState(): { affine?: string; migrated?: boolean; admin?: boolean } {
  try {
    return JSON.parse(readFileSync(STATE_PATH, 'utf8'))
  } catch {
    return {}
  }
}

function writeState(patch: Record<string, unknown>) {
  const next = { ...readState(), ...patch }
  writeFileSync(STATE_PATH, JSON.stringify(next, null, 2))
}

async function ensureAffine() {
  const marker = join(AFFINE_DIR, '.runtime-version')
  if (existsSync(marker) && readFileSync(marker, 'utf8').trim() === MANIFEST.affine) {
    setPhase('unpack', `AFFiNE ${MANIFEST.affine} 已就绪`)
    return
  }
  setPhase('unpack', `解包 AFFiNE ${MANIFEST.affine}（约 350 MB，仅首次）`)
  rmSync(AFFINE_DIR, { recursive: true, force: true })
  mkdirSync(AFFINE_DIR, { recursive: true })
  const parts = [...new Bun.Glob('affine-*.tar.gz.part-*').scanSync({ cwd: RUNTIME_DIR, absolute: true })].sort()
  if (!parts.length) throw new Error('runtime/affine-*.tar.gz.part-* 缺失：请先运行 scripts/build-runtime.sh 生成运行时')
  let lastReport = 0
  const files = await untarGz(parts, DATA_DIR, (done, total) => {
    if (Date.now() - lastReport > 1500) {
      lastReport = Date.now()
      setPhase('unpack', `解包 AFFiNE ${MANIFEST.affine}：${Math.round((done / total) * 100)}%`)
    }
  })
  writeFileSync(marker, MANIFEST.affine)
  log(`unpacked ${files} files into ${AFFINE_DIR}`)
}

async function ensurePostgres() {
  const marker = join(PG_DIR, '.runtime-version')
  if (existsSync(marker) && readFileSync(marker, 'utf8').trim() === MANIFEST.postgres) return
  setPhase('unpack', `解包 PostgreSQL ${MANIFEST.postgres}`)
  rmSync(PG_DIR, { recursive: true, force: true })
  mkdirSync(PG_DIR, { recursive: true })
  const archive = join(RUNTIME_DIR, `postgres-${MANIFEST.postgres}.tar.gz`)
  if (!existsSync(archive)) throw new Error(`runtime/postgres-${MANIFEST.postgres}.tar.gz 缺失`)
  await untarGz([archive], DATA_DIR)
  writeFileSync(marker, MANIFEST.postgres)
}

// ---------------------------------------------------------------- services

async function startPostgres(): Promise<number> {
  const bin = join(PG_DIR, 'bin')
  const initdb = join(bin, 'initdb')
  if (!existsSync(join(PG_DATA, 'PG_VERSION'))) {
    setPhase('services', '初始化 PostgreSQL 数据目录（仅首次）')
    rmSync(PG_DATA, { recursive: true, force: true })
    mkdirSync(PG_DATA, { recursive: true })
    const result = await run(initdb, ['-D', PG_DATA, '-U', 'affine', '--auth=trust', '-E', 'UTF8', '--locale=C'], {
      log: 'initdb.log',
      timeout: 180000,
      env: pgEnv(),
    })
    if (result.code !== 0) throw new Error('initdb 失败，详见 logs/initdb.log')
  }

  clearStalePostmasterPid()
  const port = await freePort()
  const out = logTarget('postgres.log')
  pgChild = Bun.spawn(
    [
      join(bin, 'postgres'),
      '-D',
      PG_DATA,
      '-p',
      String(port),
      '-c',
      'listen_addresses=127.0.0.1',
      '-c',
      'unix_socket_directories=',
      '-c',
      'max_connections=60',
      '-c',
      'shared_buffers=128MB',
      '-c',
      'synchronous_commit=off',
    ],
    { stdout: out.fd, stderr: out.fd, env: pgEnv() as Record<string, string> },
  )
  await waitForPort(port, 30000, 'PostgreSQL')
  await waitForPostgres(port)
  await ensureDatabase(port)
  log(`postgres ready on 127.0.0.1:${port}`)
  return port
}

/**
 * The runtime stops the backend with SIGTERM and SIGKILL three seconds later, so PostgreSQL can
 * be killed hard. Its lock file then survives, and PID reuse can make the next start refuse to
 * run, so drop a lock whose owner is not a live postgres.
 */
function clearStalePostmasterPid() {
  const pidFile = join(PG_DATA, 'postmaster.pid')
  if (!existsSync(pidFile)) return
  let alive = false
  try {
    const pid = Number(readFileSync(pidFile, 'utf8').split('\n')[0]?.trim())
    if (pid > 0 && existsSync(`/proc/${pid}`)) {
      alive = readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('postgres')
    }
  } catch {}
  if (!alive) {
    rmSync(pidFile, { force: true })
    log('removed a stale postmaster.pid')
  }
}

async function waitForPostgres(port: number) {
  const isReady = join(PG_DIR, 'bin', 'pg_isready')
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    const probe = Bun.spawn([isReady, '-q', '-h', '127.0.0.1', '-p', String(port), '-U', 'affine'], {
      stdout: 'ignore',
      stderr: 'ignore',
      env: pgEnv() as Record<string, string>,
    })
    if ((await probe.exited) === 0) return
    await Bun.sleep(200)
  }
  throw new Error('PostgreSQL did not become ready in 30s')
}

async function ensureDatabase(port: number) {
  // createdb ships with our PostgreSQL; a "database already exists" failure is expected on
  // every start after the first.
  const result = await run(join(PG_DIR, 'bin', 'createdb'), ['-h', '127.0.0.1', '-p', String(port), '-U', 'affine', 'affine'], {
    log: 'createdb.log',
    timeout: 30000,
    env: pgEnv(),
  })
  if (result.code !== 0 && !/already exists/i.test(result.output)) {
    log(`createdb exited ${result.code}: ${result.output.slice(-300)}`)
  }
}

async function startRedis(): Promise<number> {
  const binary = join(RUNTIME_DIR, 'redis-server')
  if (!existsSync(binary)) throw new Error('runtime/redis-server 缺失')
  try {
    chmodSync(binary, 0o755)
  } catch {}
  mkdirSync(REDIS_DIR, { recursive: true })
  const port = await freePort()
  const out = logTarget('redis.log')
  redisChild = Bun.spawn(
    [
      binary,
      '--port',
      String(port),
      '--bind',
      '127.0.0.1',
      '--save',
      '',
      '--appendonly',
      'no',
      '--protected-mode',
      'no',
      '--dir',
      REDIS_DIR,
      '--maxmemory',
      '256mb',
      '--maxmemory-policy',
      'noeviction',
    ],
    { stdout: out.fd, stderr: out.fd, env: process.env as Record<string, string> },
  )
  await waitForPort(port, 15000, 'Redis')
  log(`redis ready on 127.0.0.1:${port}`)
  return port
}

// ---------------------------------------------------------------- migrations

async function migrate(databaseUrl: string, redisPort: number) {
  const state = readState()
  if (state.affine === MANIFEST.affine && state.migrated) {
    setPhase('migrate', '数据库结构已是最新')
    return
  }
  setPhase('migrate', '执行 Prisma 迁移')
  const env = { DATABASE_URL: databaseUrl, REDIS_SERVER_PORT: String(redisPort) }
  const prisma = join(AFFINE_DIR, 'node_modules', 'prisma', 'build', 'index.js')
  const deployed = await run(process.execPath, [prisma, 'migrate', 'deploy', '--schema', join(AFFINE_DIR, 'schema.prisma')], {
    cwd: AFFINE_DIR,
    env,
    log: 'prisma.log',
    timeout: 240000,
  })
  if (deployed.code !== 0) throw new Error('prisma migrate deploy 失败，详见 logs/prisma.log')

  setPhase('migrate', '执行 AFFiNE 数据迁移')
  const migrated = await run(process.execPath, [join(AFFINE_DIR, 'dist', 'main.js'), 'run'], {
    cwd: AFFINE_DIR,
    env: { ...env, SERVER_FLAVOR: 'script' },
    log: 'data-migration.log',
    timeout: 240000,
  })
  if (migrated.code !== 0) throw new Error('AFFiNE 数据迁移失败，详见 logs/data-migration.log')

  writeState({ affine: MANIFEST.affine, migrated: true })
}

// ---------------------------------------------------------------- glue

function prepareGlue(databaseUrl: string, redisPort: number) {
  setPhase('glue', '注入桌面端胶水')
  // 1. One config file drives both halves of upstream: the Node side and the native
  //    runtime (dist/server-native.x64.node) that owns the document/CRDT engine.
  //    The native half resolves `config.json` next to the working directory (it ignores
  //    DATABASE_URL), so the file is written both there and in the app tree; otherwise the
  //    connection strings fall back to localhost:5432 and the backend dies with
  //    "BackendRuntime failed to connect postgres: pool timed out".
  //    allowGuestDemoWorkspace=false: sign-in against this app's own PostgreSQL, documents
  //    synced through the server's CRDT gateway instead of staying in the browser.
  const config = JSON.stringify(
    {
      db: { datasourceUrl: databaseUrl },
      redis: { host: '127.0.0.1', port: redisPort, database: 0 },
      flags: { allowGuestDemoWorkspace: false },
    },
    null,
    2,
  )
  for (const dir of [DATA_DIR, AFFINE_DIR]) {
    writeFileSync(join(dir, 'config.json'), config + '\n')
  }

  // 2. The upstream image serves its SPA from the CDN; this app must work offline.
  //    static/index.html (the cloud template), static/selfhost.html (the one actually served
  //    in self-hosted mode) and the glue tag. Static assets themselves already resolve locally.
  for (const name of ['index.html', 'selfhost.html']) {
    const file = join(AFFINE_DIR, 'static', name)
    if (!existsSync(file)) continue
    let html = readFileSync(file, 'utf8')
    if (html.includes('https://prod.affineassets.com')) {
      html = html.replaceAll('https://prod.affineassets.com', '')
      log(`${name}: rewrote CDN asset URLs to local ones`)
    }
    if (!html.includes('/dopame/glue.js')) {
      html = html.replace('</body>', '  <script type="module" src="/dopame/glue.js"></script>\n</body>')
    }
    writeFileSync(file, html)
  }

  // 3. Registration. Upstream self-hosted has no sign-up route at all: the server's own
  //    signUp() throws outside test builds, /api/auth/preflight answers "password: unavailable"
  //    for unknown emails, and the only other path (magic link) needs SMTP. Offline that means
  //    "invite a colleague" is impossible, so the two guards that make the first-run endpoint
  //    single-use are dropped here: the endpoint keeps its validation and session issuing, but
  //    it no longer refuses once an admin exists and no longer grants administrator.
  applyRegistrationPatch()

  // 4. The glue itself (a plain module the page loads next to AFFiNE's own bundle).
  mkdirSync(join(AFFINE_DIR, 'static', 'dopame'), { recursive: true })
  copyFileSync(join(GLUE_DIR, 'glue.js'), join(AFFINE_DIR, 'static', 'dopame', 'glue.js'))

  // 5. The HTML templates the server answers "/" with are re-serialized before they are sent,
  //    which drops any script tag they carry, so the glue is also pulled in from AFFiNE's own
  //    entry bundle. A dynamic import works from a classic script, so this survives minification.
  const jsDir = join(AFFINE_DIR, 'static', 'js')
  for (const file of readdirSync(jsDir)) {
    if (!/^index\..*\.js$/.test(file)) continue
    const target = join(jsDir, file)
    const source = readFileSync(target, 'utf8')
    if (source.includes('\u0000dopame-glue')) continue
    appendFileSync(target, "\n;try{/*\u0000dopame-glue*/import('/dopame/glue.js')}catch(e){}\n")
    log(`glue: hooked into ${file}`)
  }
}

/**
 * Turn upstream's one-shot "create first admin" endpoint into an ordinary registration
 * endpoint for additional accounts. Only two expressions are rewritten; everything else
 * (email/password validation, locking, session issuing) stays upstream's.
 */
function applyRegistrationPatch() {
  const marker = join(AFFINE_DIR, '.registration-patch')
  if (existsSync(marker)) return
  const file = join(AFFINE_DIR, 'dist', 'main.js')
  let source: string
  try {
    source = readFileSync(file, 'utf8')
  } catch {
    log('registration patch skipped: dist/main.js not readable')
    return
  }
  let patched = source.replace(
    /if\(await this\.server\.initialized\(\)\)throw new [\w$.]+\("First user already created"\);/,
    '',
  )
  patched = patched.replace('await this.models.userFeature.add(a.id,"administrator","selfhost setup"),', 'void 0,')
  if (patched === source) {
    log('registration patch skipped: upstream expressions not found')
    return
  }
  writeFileSync(file, patched)
  writeFileSync(marker, MANIFEST.affine)
  log('registration patch applied: /api/setup/create-admin-user now creates plain accounts')
}

// ---------------------------------------------------------------- admin

function affineRequest(pathname: string, method: string, body?: unknown): Promise<{ status: number; text: string }> {
  const payload = body === undefined ? null : JSON.stringify(body)
  const headers: Record<string, string> = { host: 'acde.local', accept: 'application/json' }
  if (payload) {
    headers['content-type'] = 'application/json'
    headers['content-length'] = String(Buffer.byteLength(payload))
  }
  const target = SOCKET_DIR ? { socketPath: join(SOCKET_DIR, `${PORT}.sock`) } : { port: PORT, host: '127.0.0.1' }
  return new Promise((resolve) => {
    const req = http.request({ ...target, path: pathname, method, headers, timeout: 15000 }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => (text += chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
    })
    req.on('timeout', () => {
      req.destroy()
      resolve({ status: 0, text: 'timeout' })
    })
    req.on('error', (error) => resolve({ status: 0, text: String(error) }))
    if (payload) req.write(payload)
    req.end()
  })
}

async function waitForAffine(timeout: number) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const res = await affineRequest('/graphql', 'POST', { query: '{ serverConfig { name } }' })
    if (res.status === 200) return true
    await Bun.sleep(400)
  }
  return false
}

async function ensureAdmin() {
  if (!(await waitForAffine(180000))) {
    log('affine did not answer /graphql in time; skipping admin setup')
    return
  }
  if (readState().admin) return
  const root = await affineRequest('/', 'GET')
  const initialized = root.status === 200
  if (!initialized) {
    const created = await affineRequest('/api/setup/create-admin-user', 'POST', {
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
      name: ADMIN_NAME,
    })
    log(`create-admin-user -> ${created.status} ${created.text.slice(0, 200)}`)
  } else {
    log('server already initialized; keeping existing accounts')
  }
  writeState({ admin: true })
  status.ready = true
  setPhase('ready', 'AFFiNE 已就绪')
}

// ---------------------------------------------------------------- main

function configureAffine(pgPort: number, redisPort: number) {
  const databaseUrl = `postgresql://affine@127.0.0.1:${pgPort}/affine`
  Object.assign(process.env, {
    NODE_ENV: 'production',
    DATABASE_URL: databaseUrl,
    REDIS_SERVER_HOST: '127.0.0.1',
    REDIS_SERVER_PORT: String(redisPort),
    AFFINE_SERVER_PORT: String(PORT),
    AFFINE_SERVER_HOST: '0.0.0.0',
    AFFINE_SERVER_HTTPS: 'false',
    AFFINE_REVISION: MANIFEST.affine,
    AFFINE_ENV: 'production',
    // no SERVER_FLAVOR here: upstream defaults to allinone; only the migration CLI sets "script"
    // config.json lives inside the app tree, matching the upstream image layout.
    AFFINE_CONFIG_PATH: join(AFFINE_DIR, 'config.json'),
    // The window opens the app at this origin; AFFiNE trusts it for cookies and origin checks.
    AFFINE_SERVER_EXTERNAL_URL: process.env.AFFINE_EXTERNAL_URL || 'http://acde.local',
    // Never let Prisma fetch engines at run time: the package ships the ones it needs, and a
    // clean machine may be offline. (Platform detection can also pick a different suffix.)
    CHECKPOINT_DISABLE: '1',
    PRISMA_HIDE_UPDATE_MESSAGE: '1',
  })
  pinPrismaEngines()
  delete process.env.DOC_SERVICE_ENDPOINT
  return databaseUrl
}

function pinPrismaEngines() {
  const dir = join(AFFINE_DIR, 'node_modules', '@prisma', 'engines')
  const pick = (prefix: string) => {
    try {
      const hit = readdirSync(dir)
        .filter((name) => name.startsWith(`${prefix}-`) && !name.endsWith('.sha256'))
        .sort()[0]
      return hit ? join(dir, hit) : null
    } catch {
      return null
    }
  }
  const schemaEngine = pick('schema-engine')
  const queryEngine = pick('libquery_engine')
  if (schemaEngine) process.env.PRISMA_SCHEMA_ENGINE_BINARY = schemaEngine
  if (queryEngine) process.env.PRISMA_QUERY_ENGINE_LIBRARY = queryEngine
  log(`prisma engines: ${schemaEngine ?? '-'} / ${queryEngine ?? '-'}`)
}

async function prepare(): Promise<{ databaseUrl: string; redisPort: number }> {
  mkdirSync(AFFINE_DIR, { recursive: true })
  mkdirSync(REDIS_DIR, { recursive: true })
  await ensureAffine()
  await ensurePostgres()
  setPhase('services', '启动 PostgreSQL 与 Redis')
  const pgPort = await startPostgres()
  const redisPort = await startRedis()
  const databaseUrl = configureAffine(pgPort, redisPort)
  await migrate(databaseUrl, redisPort)
  prepareGlue(databaseUrl, redisPort)
  return { databaseUrl, redisPort }
}

async function main() {
  try {
    process.chdir(DATA_DIR)
  } catch {}
  log(`starting: data=${DATA_DIR} port=${PORT} sockets=${SOCKET_DIR || '(tcp)'} affine=${MANIFEST.affine}`)
  const boot = startBootServer()
  log('boot page is listening; preparing the stack')

  let prepared: { databaseUrl: string; redisPort: number }
  try {
    prepared = await prepare()
  } catch (error) {
    status.error = error instanceof Error ? error.message : String(error)
    status.phase = 'failed'
    log(`FAILED: ${status.error}`)
    return // keep serving the boot page so the window shows what went wrong
  }
  log(`database=${prepared.databaseUrl.replace(/:[^:@/]*@/, ':***@')} redis=127.0.0.1:${prepared.redisPort}`)

  // Hand the app's socket over to AFFiNE: stop the boot page, then let upstream bind it.
  setPhase('affine', '启动 AFFiNE 服务')
  boot.stop(true)
  await Bun.sleep(150)

  try {
    await import(pathToFileURL(join(AFFINE_DIR, 'dist', 'main.js')).href)
  } catch (error) {
    log(`affine failed to start: ${error instanceof Error ? error.stack : String(error)}`)
    throw error
  }

  // The module import resolves once Nest has booted; the admin account is created in the
  // background so nothing delays the window.
  ensureAdmin().catch((error) => log(`admin setup failed: ${error}`))
}

function shutdown(signal: string) {
  log(`received ${signal}; stopping services`)
  try {
    pgChild?.kill()
  } catch {}
  try {
    redisChild?.kill()
  } catch {}
  process.exit(0)
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('exit', () => {
  try {
    pgChild?.kill()
  } catch {}
  try {
    redisChild?.kill()
  } catch {}
})

main()
