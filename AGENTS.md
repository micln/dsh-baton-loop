# dsh-baton-loop（Baton）— agent 指南

包名 `dsh-baton-loop`，显示名 **Baton**（侧栏行、面板标题同）。Cordis entry id / Typert 服务 / `main` panel key 是 `workbench`，工具前缀是 `baton_*`，本机存储域为 `baton`；旧 `wb_*` / `role` 名称仍可能出现在历史数据里，不要改名或迁移它们。用户文档在 `README.md` / `README.zh.md`；完整文档地图见 `docs/README.md`。

## 命令

```sh
npm test                            # node --test --test-concurrency=4 "test/**/*.test.js"，离线；全过才算完成
node --test test/domain/bus.test.js # 只跑一个文件（测试在 test/<group>/）
npm run watch:client                # 改 src/web/client.*.js chunk 时自动 touch src/web/client.js
npm pack --dry-run                  # 核对发布白名单；tests/docs 不进包
node scripts/host-smoke.mjs         # 隔离 DSH_HOME 的真实宿主冒烟（--keep / --port）
```

`WB_DEBUG=1` 时启动轨迹写 `/tmp/wb-workbench-debug.log`。`src/host/` 与 `src/index.js` 的改动要重启宿主；浏览器 bundle 支持客户端热更新。`scripts/host-smoke.mjs` 不覆盖面板渲染、真实 LLM turn 或真实 webhook；当前宿主有已知的 `client module /plugins/events` 404 基线失败，未通过时按实际记录。

## 非显然规则（必须遵守）

- **宿主调用只在适配器。** `src/index.js`、`src/host/host-dsh.js`、`src/host/service.js` 与 `src/web/client*.js` 是 `test/meta/arch-boundary.test.js` 的 ALLOWED 棘轮（只许减）；其它文件不得出现 `ctx` / DSH 服务名。新增宿主能力：改 `host-dsh.js` 端口 + `docs/contributing/ARCHITECTURE.md` §2 + `test/host/port-contract.test.js`（`host-memory.js` 同步实现）再用到内核；可选能力用 `undefined/false/null/[]` 显式降级。
- **入口永不直接唤醒。** `handleIngress` 只归一化 + append；唤醒只发生在 `dispatch`。评论不触发起工/复活（`suppressPromotions` + `pumpNow({ promote:false })`）；验收通过不唤醒（`policy` 对 accept 返回 `mode:'none'`），reject 必须继续唤醒。每次写事件带 `bySessionId`；只有 `leadSessionId` 能调 `baton_issue_submit`。
- **wire 契约双写。** `src/host/wire.js` 与 `src/web/client.spec.js` 的镜像逐字段一致（`test/web/wire-contract.test.js` 钉死）。改 RPC 顺序：api → wire → client.spec → service → client；client 跑在旧宿主上，新参数要能降级重试，旧签名表达不出的选项必须报错，不能静默丢。Remote 方法返回对象里不得有未 await 的 Promise；路由 handler 整体 try/catch（宿主不兜异常）。
- **浏览器 chunk 只能放 `src/web/` 且命名 `client.<name>.js`**，与 `client.js` 同目录；DSH 只热更新主 bundle，改 chunk 后要 `npm run watch:client`（或 touch `client.js`）。浏览器 bundle 不能 import 宿主模块。
- **可选服务一律 `ctx.get()`，不进硬 `inject`**；对外提供先 `ctx.provide()` 再 `ctx.set()`（只在 `src/host/` 与 `src/index.js`）。
- **草稿清除必须显式**：空表单只跳过写入，绝不 `removeItem`（HMR 旧副本会擦掉新草稿）。
- **时间戳比较用 `>=`**；空数组不是「未知」，回退用 `Array.isArray(x) && x.length > 0`。
- **单文件行数**：>600 警告、>800 失败；`src/web/client.js` 的 LEGACY 额度在 `test/meta/size-limit.test.js`，只由当次改动的负责人按最终行数上调一次，不许预留或替别人上调。
- **发布白名单**：`package.json` 的 `files` 用 `src` 加否定排除测试适配器与未发布的迁移草稿；新增运行时文件后必须用 `npm pack --dry-run` 确认在包里。不本地 `npm publish`。
- **文档跟随行为**：改行为同步 `README.md` / `README.zh.md` 的摘要、对应 `docs/guides/` 专题、`docs/contributing/HARD-CONSTRAINTS.md` 的坑（如有）。一次性交接写 `docs/handoffs/HANDOFF-<YYYY-MM-DD>.md` 并在 `docs/handoffs/README.md` 加一行；验证结论写 `docs/contributing/VALIDATION.md`。文档只用仓库相对路径或 `$DSH_HOME` 占位，不写具体机器的绝对路径、用户名、主机名。
- `AGENTS.md` 必须留在 65536 字节以内（宿主注入预算）；本文件只留高频且无法从代码直接看出的约定，细节放 `docs/`。

## 完成前验证

- 运行 `npm test`；全过才算完成（离线）；当前测试数与未验证边界见 `docs/contributing/VALIDATION.md` 最新条目。改架构或边界时至少跑 `node --test test/meta/arch-boundary.test.js test/meta/size-limit.test.js test/host/port-contract.test.js`。
- 改 `package.json` 或新增文件后运行 `npm pack --dry-run`，确认新增文件在/不在白名单符合预期。
- 改 host 半（`src/host/`、`src/index.js`、入口/装配）后运行 `node scripts/host-smoke.mjs` 并如实记录结果（当前宿主有已知 404 基线）。
- 改文档后检查相对链接可解析，别留下旧路径（如 `docs/HANDOFF-*.md`、`docs/ARCHITECTURE.md`）。

## 按需阅读（满足条件时先读）

- 改唤醒/派发/恢复/验收：`docs/guides/LIFECYCLE.md`、`docs/guides/FLOWS.md`、`docs/guides/PROGRESS.md`。
- 改机器人/设置：`docs/guides/BOTS.md`、`docs/guides/SETTINGS.md`、`docs/guides/CONFIGURATION.md`。
- 改阶段/worktree/CI/MR/通知/MCP：对应的 `docs/guides/STAGES.md`、`WORKTREE.md`、`CI-LINK.md`、`MR-LINK.md`、`REVIEW-NOTIFY.md`、`MCP.md`。
- 改 UI：`docs/guides/PANEL-CLIENT.md`；改存储/迁移：`docs/guides/DATA-MODEL.md` 与 `docs/design/P0-SPEC.md`。
- 改端口/新增宿主调用：`docs/contributing/ARCHITECTURE.md`；改任何行为前：`docs/contributing/HARD-CONSTRAINTS.md`。
- 找不到某个文件，或不确定模块职责、改动该放哪：`docs/contributing/MODULES.md`（逐文件职责）、`docs/contributing/ARCHITECTURE.md`（分层与端口）。
- 查当前进度/历史：`docs/contributing/VALIDATION.md`、`docs/handoffs/README.md`。
- 改其它插件或通用插件流程：`docs/WORKSPACE-DEV.md`（工作区共用手册，留在原位，由工作区根 `AGENTS.md` 引用）。
