# 改动清单 / What we changed in upstream

本仓库不编译、不 fork AFFiNE 源码，而是把官方发行版（Docker 镜像 `ghcr.io/toeverything/affine:stable`，
对应 tag `v0.27.4`）作为**运行时不变量**随包发行，桌面化改造在启动时由 `server/index.ts` 与
`glue/glue.js` 施加。这样上游可以整体替换而不用重新打补丁，所有差异都收敛在下面 5 条。

## 1. 发行物裁剪（`scripts/build-runtime.sh`）

镜像 `/app` 共 635 MB，只留运行必需的部分，打包后 133 MB（gzip -9，分 3 卷）：

| 删除 | 大小 | 原因 | 是否影响功能 |
| --- | --- | --- | --- |
| `static/mobile/` | 55 MB | 手机端页面 | 否；但 `static/mobile/assets-manifest.json`（647 B）必须留空对象文件，否则 Nest 启动即 ENOENT |
| `static/admin/` | 7.6 MB | 旧独立管理台，0.27 由 `/admin/setup` 取代 | 否 |
| `dist/main.js.map` | 4 MB | sourcemap | 否 |

保留：`dist/`（含 64 MB 已 strip 的 `server-native.x64.node`）、`node_modules/`、`static/`（含 typst、
mermaid、文件类型识别 etc. wasm）、`migrations/`、`schema.prisma`。

## 2. 离线化：SPA 不再走 CDN（`server/index.ts` → `prepareGlue()`）

官方模板 `static/index.html`（云端）与 `static/selfhost.html`（自托管，实际被 `/` 使用）都把 JS/CSS
指向 `https://prod.affineassets.com`，断网即白屏。启动时把该前缀替换为空串，资源回落为同源 `/js/…`、
`/styles.…css`（这些文件本来就在 `static/` 里）。**这是"干净机器独立运行"的关键改动之一。**

## 3. 服务端配置：数据库 / Redis / 账号模式（`prepareGlue()` 写 `config.json`）

```json
{
  "db": { "datasourceUrl": "postgresql://affine@127.0.0.1:<随机端口>/affine" },
  "redis": { "host": "127.0.0.1", "port": <随机端口>, "database": 0 },
  "flags": { "allowGuestDemoWorkspace": false }
}
```

两个细节都是实测踩出来的：

- **`db` / `redis` 必须写进 `config.json`**。AFFiNE 的文档引擎是原生模块 `dist/server-native.x64.node`，
  它只认 `config.json`（并在工作目录下解析该文件），不读 `DATABASE_URL`；缺这两段就退回
  `localhost:5432`，启动报 `BackendRuntime failed to connect postgres: pool timed out`。
- 文件同时写到应用数据根目录与 `affine/` 目录，避免工作目录差异。

`allowGuestDemoWorkspace: false` 关掉上游的"访客演示工作区"（数据只存在浏览器 IndexedDB，标题栏会提示
*Your workspace is saved in this browser*）。关掉之后账号来自本机 PostgreSQL（含 `account`/`session` 表），
文档走服务端 CRDT 同步（`/socket.io` 网关 + `doc_updates`/`snapshot`）。

## 4. 账号：首次启动创建管理员 + 本地注册（`server/index.ts` → `ensureAdmin()` / `applyRegistrationPatch()`）

- 首次启动：读 `GET /` 判断是否已初始化，未初始化则 `POST /api/setup/create-admin-user` 创建
  `admin@dopame.local` / `dopame-affine-2026`（对应上游"首次运行建管理员"流程，未改动）。
- **注册**：上游自托管没有注册路由——`signUp()` 在非测试构建里直接抛错，`/api/auth/preflight` 对未知邮箱
  返回 `password.available=false`，唯一替代路径 magic link 需要 SMTP，离线不可用。
  因此对 `dist/main.js` 做了**两处字符串级改写**（`applyRegistrationPatch()`，带 `.registration-patch` 标记，
  只执行一次）：

  | 改写 | 原文 | 效果 |
  | --- | --- | --- |
  | 去掉"只允许首次"限制 | `if(await this.server.initialized())throw new XXX("First user already created");` | 已有管理员时仍可调用该端点 |
  | 不再授予管理员 | `await this.models.userFeature.add(a.id,"administrator","selfhost setup"),` → `void 0,` | 新账号是普通用户 |

  端点其余部分（邮箱/密码校验、锁、签发会话）保持上游原样，因此 `POST /api/setup/create-admin-user`
  变成一个普通的本地注册接口，注册后直接拿到登录态。**这是全仓库唯一改动上游产物内部逻辑的地方**，
  升级上游时若该表达式变化，`applyRegistrationPatch()` 会打印 `pattern not found` 并跳过（应用照常启动）。

## 5. 桌面胶水（`glue/glue.js`）

上游是纯网页，缺三件桌面端该有的事：

1. **「新窗口」按钮**（右下角浮动按钮）：读取当前文档路径 `/workspace/<ws>/<doc>`，调用
   `open('affine', { kind: 'doc', path }, { newWindow: true })` 打开同应用的第二个窗口；新窗口通过
   `acde:window` 的 `request` 事件（`localStorage` 兜底）跳到同一篇文档 → 两窗口协同编辑同一文档。
2. **登录页默认账号浮层**：展示 `admin@dopame.local` / `dopame-affine-2026`，点一下填入（React 受控组件
   用原生 value setter + input 事件写入）。
3. **注册面板**：登录页浮层上的「注册新账号」，弹窗填昵称/邮箱/密码 → `POST /api/setup/create-admin-user`
   → 成功后直接进工作区。

注入方式：`glue.js` 复制到 `static/dopame/glue.js`；由于服务端会把 `/` 的 HTML 重新序列化（会丢掉新增的
`<script>`），所以同时向 `static/js/index.<hash>.js` 末尾追加一行
`;try{import('/dopame/glue.js')}catch(e){}`（动态 import 在经典脚本里可用）。胶水全部 `try/catch` 包裹，
在普通浏览器里打开时退化为无操作。

## 6. 与上游的差异边界

- 不改 HTTP 服务本身：`dist/main.js` 仍自己 `listen(3010)`，只是端口被 acdev 预加载改写成应用私有
  unix socket，前端与后端同源。
- 不改数据库结构：完全由上游 `prisma migrate deploy` 决定。
- 不改 `node_modules/`、`migrations/`、`schema.prisma`。
- 上方第 4 条的两处字符串改写是唯一的逻辑改动，且可被标记文件与日志审计。
- 升级上游：改 `runtime/VERSION.json` → 重跑 `scripts/build-runtime.sh`；启动顺序
  （解包 → initdb → migrate → 起服务 → 建管理员 → 打注册补丁）与版本无关。
