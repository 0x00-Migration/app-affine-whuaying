# AFFiNE for Dopame OS

把 AFFiNE（文档 + 白板一体的知识库）整体搬进 Dopame OS：**前后端一起打包，PostgreSQL 与 Redis 随包启动**，
干净机器上首次打开即完成建库、迁移、初始化管理员，全程离线，不依赖 Docker、Node、系统数据库。

- 上游：<https://github.com/toeverything/AFFiNE> ｜ 版本 **v0.27.4**
- 上游发行物：`ghcr.io/toeverything/affine:stable@sha256:c312116a…`（=`0.27.4`），原样分发，未改其许可条款
- 本仓库新增代码：`server/`、`glue/`、`scripts/`（MIT）；`runtime/` 内为上游文件与自建二进制，遵循各自许可

## 一、快速开始

1. 在 Dopame OS 里打开 **AFFiNE**（首次启动约 40–60 秒，窗口内会显示引导进度）。
2. 登录页填入默认管理员：

   | 项 | 值 |
   | --- | --- |
   | 邮箱 | `admin@dopame.local` |
   | 密码 | `dopame-affine-2026` |

   登录页底部浮层可一键填入；首次启动时由本应用自动创建该账号（只创建一次，之后凭密码登录）。
3. 新建账号：登录页底部 **注册新账号** → 填昵称/邮箱/密码 → 直接进入工作区（本地注册，无需邮件服务）。

## 二、四项核心功能验收

| # | 功能 | 操作路径 | 预期 |
| --- | --- | --- | --- |
| ① | 登录 / 注册 | `/sign-in` 用管理员登录；或底部「注册新账号」新建账号 | 登录后进入工作区列表；新账号创建后自动登录 |
| ② | 新建文档 + 块编辑 | 侧栏 `+` 新建文档 → 输入标题 → 正文里输入 `- ` 出列表、`/code` 出代码块 | 标题、无序列表、代码块均正常渲染并自动保存 |
| ③ | 白板画图 + 便签 | 文档右上角切 **Edgeless** → 底部工具栏选形状拖拽画矩形 → 选 Note 工具落一张便签并输入文字 | 画布上出现图形与便签，可与文档卡片混排 |
| ④ | 两窗口协同编辑 | 文档页右下角 **新窗口** 按钮（同一文档开第二个窗口）→ 在 A 窗口输入 | B 窗口实时出现同一行文字，并显示 `Dopame` 协作光标 |

逐项验证步骤见下文「四、验证步骤」；验证截图见 `docs/verify/`。

## 三、这个应用做了什么

| 层 | 做法 |
| --- | --- |
| 运行时不变量 | 取官方自托管镜像解包（裁剪掉 `static/mobile`、`static/admin`、`main.js.map`），作为只读运行时随包发布；
另外随包附带**源码构建的 PostgreSQL 16.16** 与 **Redis 7.2.7**，两者都可重定位、无需系统依赖 |
| 引导层 | `server/index.ts` 是应用后端：先起引导页（窗口立刻能看到进度）→ 解包运行时 → 起 PG/Redis → `prisma migrate deploy` + 数据迁移 → 注入胶水 → 把应用套接字交给 AFFiNE 自己 `listen` |
| 页面前端 | 直接用 AFFiNE 自带 SPA；启动时把 HTML 里的 CDN 资源地址改成本地，保证断网可用 |
| 桌面胶水 | `glue/glue.js`：文档页「新窗口」按钮（同一文档开第二窗口做协同）、登录页默认账号浮层与「注册新账号」 |
| 账号 | 首次启动自动创建管理员；注册走本应用改写的 `/api/setup/create-admin-user`（见 `patches/README.md`） |
| 数据 | 全部落在应用数据目录：`affine/`（程序）、`pgdata/`（数据库）、`logs/`、`config.json` |

改动清单、上游差异边界与升级方式：**[`patches/README.md`](patches/README.md)**。

## 四、验证步骤

前置：Dopame OS 已安装本应用，首次启动完成（引导页显示「AFFiNE 已就绪」或窗口自动进入登录页）。

1. **登录**：`/sign-in` → 邮箱 `admin@dopame.local` → `Continue with email` → 密码 `dopame-affine-2026` → `Sign in to AFFiNE`。
   首次进入会提示「Create synced workspace」，输入名称后得到工作区（示例为 `Dopame Workspace`）。
2. **注册**：退出登录 → 登录页底部「注册新账号」→ 昵称/邮箱/密码 → `创建账号` → 自动登录并落在工作区列表。
3. **文档与块**：侧栏 `+` → 输入标题 → 回车进正文 → 输入 `- ` 回车得到列表 → 菜单 `/` 选 `Code Block` 输入代码。
4. **白板**：文档右上角切 Edgeless → 底部工具栏「形状」→ 选矩形 → 画布拖拽 → 工具栏「Note」→ 画布落点 → 输入便签文字。
5. **协同**：在文档页点右下角「新窗口」，第二个窗口打开同一文档；在任一窗口输入，另一窗口 1 秒内同步并显示协作光标。

## 五、运行期事实（口径）

| 项 | 值 | 说明 |
| --- | --- | --- |
| 首次启动 | 实测 82 s | 空数据目录起：解包 350 MB 运行时 + `initdb` + 迁移 + 建管理员；期间窗口显示进度，可重复打开 |
| 二次启动 | 实测 6–15 s | 运行时与数据库已就绪，仅做版本校验与迁移检查 |
| 端口 | 应用 3010 | 打包环境里是应用私有 unix socket；独立运行时退回 TCP |
| PG / Redis | 随机空闲端口 | 每次启动探测空闲端口，只监听 `127.0.0.1`，连接串写入 `config.json` |
| 体积 | 运行时 139 MB | `runtime/affine-0.27.4.tar.gz.part-00..02` + `postgres-16.16.tar.gz` + `redis-server` |
| 离线能力 | 完全离线 | 页面资源、字体、数据库、缓存全部本地；Copilot/AI 与邮件相关能力在离线环境不可用 |

## 六、目录结构

```
acde.config.jsonc          应用清单（入口 "/"、后端 server/index.ts、随包文件 runtime/ 与 glue/）
server/index.ts            引导层：解包、起 PG/Redis、迁移、注入胶水、把套接字交给 AFFiNE
server/tar.ts              流式 tar 解包器（多分卷 + gzip + 硬链接/软链接，实测 13172 文件）
glue/glue.js               页面胶水：新窗口按钮、默认账号浮层、注册面板
runtime/                   AFFiNE 0.27.4 分卷包、PostgreSQL 16.16、Redis 7.2.7、VERSION.json
scripts/build-runtime.sh   可复现地从上游镜像重建 runtime/（拉取、裁剪、打包、PG 源码构建）
patches/README.md          与上游的差异清单、边界与升级方式
docs/verify/               四项核心功能的验证截图
```

## 七、重建运行时

```bash
bash scripts/build-runtime.sh          # 需要 docker + 网络，产物写入 runtime/
```

脚本会：拉取 `ghcr.io/toeverything/affine:stable` → 按清单裁剪 → `tar | gzip -9` → 分卷 60 MB；
用源码构建可重定位的 PostgreSQL 16（`--without-readline --without-icu --without-zlib`）；编译并 strip Redis；
最后写 `runtime/VERSION.json`。应用启动时按 `VERSION.json` 里的 `affine` 版本决定是否需要重新解包。

## 八、已知限制

- **注册端点是上游端点改写**：上游自托管没有注册路由（`signUp()` 在非测试构建里直接抛错，magic link 需要 SMTP），
  本应用因此去掉了首次运行端点上的两个限制。这意味着任何能打开应用的人都能注册账号——单机/个人使用无碍，
  多用户部署应换成上游的 magic link + SMTP。
- 管理后台（`/admin`）在上游自托管版本里不可用，账号管理依赖注册与工作区邀请。
- 首次启动耗时取决于磁盘；慢盘上会到 90 秒以上。
- 离线环境下 Copilot、邮件通知、第三方 OAuth 登录不可用（上游行为，非迁移缺陷）。
- 本仓库在 Ubuntu 22.04 + Bun 1.3.3 上完成端到端验证；`acdev build/check` 需在 Dopame OS 构建机（Windows）上执行。

## 九、许可

- 上游 AFFiNE：见 [`LICENSE-AFFiNE`](LICENSE-AFFiNE)（AFFiNE EE License；其 CE 部分按 MPL-2.0 授权）。
  注意：赛事卡片标注为 MIT，但上游仓库实际 LICENSE 是 EE/MPL 双轨，本仓库以上游原文为准，不做改写。
- PostgreSQL（PostgreSQL License）、Redis（RSALv2/SSPLv1 双许可，7.2.7 源自 redis.io 源码）随包二进制保留各自许可。
- 本仓库新增代码（`server/`、`glue/`、`scripts/`）：MIT，见 [`LICENSE`](LICENSE)。
