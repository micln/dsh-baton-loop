# 交接：架构端口化（内核 / 端口 / 适配器）

> **状态：历史快照（2026-12-19）。** 本文只保留当时的交接记录，不代表现行行为；现行文档见 [docs/README.md](../README.md)，最新验证见 [VALIDATION.md](../contributing/VALIDATION.md)。

（2026-12-19，工作树改动，未提交。）

## 做了什么

按 `docs/contributing/ARCHITECTURE.md` 把宿主调用从业务模块收敛到一个适配器：

| 文件 | 变化 |
|---|---|
| `docs/contributing/ARCHITECTURE.md` | 新增。分层图、6 类端口语义与可靠性契约、ARCH-1…14 规约、换宿主清单、未做边界 |
| `host-dsh.js` | 新增。`createDshHost(ctx)` → `agentRuntime` / `toolPolicy` / `workspaces` / `sessions` / `teams` / `models` / `http` / `storage` / `logger`。唯一的 DSH 适配器：raw agent → 端口句柄；DSH 收件箱消息 ↔ `{id,text}`；`agent/created|disposed`；`getAll→schemas→definitions`、`acquireScope`、workingDirectory 等兼容都在这里 |
| `tool-catalog.js` | 新增（纯函数）。`toolDefinitions` / `toolNames` / `mcpServerOfTool` / `isMcpToolName` / `mcpServerNames`，原 `roles.js` 里那组宿主探测函数迁到这里改为显式入参 |
| `host-memory.js` | 新增。契约测试用的纯端口内存实现（不 import DSH / 内核） |
| `arch-boundary.test.js` | 新增。剥注释（状态机，支持模板嵌套）后扫描宿主标记；`ALLOWED` 棘轮（`host-dsh.js`, `index.js`, `service.js`, `client*.js` 共 6 个）；依赖方向断言 |
| `port-contract.test.js` | 新增。14 个共享契约断言，同一套跑 `host-memory` 与 `host-dsh`（假 DSH ctx）两个实现 |
| `index.js` | 组合根：`const host = createDshHost(ctx, { trace })`；helper（`hostPresetIds`/`withPresetScope`/`botToolNames`/skills/models 目录）改为调端口；agent 事件改 `host.agentRuntime.onCreated/onDisposed`；`registerTools(host.toolPolicy, api)`；默认存储 `openStore(host.storage)`。663 → 594 行 |
| `agent-sessions.js` | 端口签名 `agentRuntime`；`resume` 的 preset 发现+挂载移进适配器；`selectPreset` 替代 `presets.select` |
| `wake.js` / `wake-message.js` | 端口消息 `{id,text}`（不再在核心里构造/改 `content[0].text`）；`pending()` / `recordedMessage()` 对账；`agentRuntime.flush(handle)`；`handle.status()` |
| `liveness.js` | `agentRuntime.get/list`、`handle.pending()`、`handle.steer({id,text})`、`handle.status()` |
| `auto-review.js` | `agentRuntime.sessionModel()` / `model()` / `creationModel()`；`models.available/providers/list`；删掉本地 `modelFromEvents`（DSH 事件解析进适配器） |
| `queries.js` | `agentRuntime.list/get` + `handle.info()/status()`；`teams.listTasks(handle)` 已在适配器里转成行 |
| `roles.js` | `agentRuntime.get`、`toolPolicy.names()/mcpServers()`、`handle.restrictTools()`、`handle.skillsAvailable()/listSkills()/hideSkill()`、`handle.cwd()` |
| `projects.js` / `workspace-sync.js` | `workspaces.current()` / `onAvailable()`；`sessions.live()/stored()`（`runtime.workspaceRegistry` 缓存删除，由适配器持有 injected registry fallback） |
| `settings-api.js` | `agentRuntime.presets()` |
| `ingress-http.js` | `http.available()` / `http.register(route)`（生命周期 effect 在适配器里） |
| `tools.js` | `registerTools(toolPolicy, api)`（只把 `ctx.tools.register` 换成 `toolPolicy.register`） |
| `session-retire.js` | `agent.status()` 方法（原 `agent.status` 属性） |
| `package.json` | `files` 加 `host-dsh.js`、`tool-catalog.js`（`host-memory.js` 是测试用，不进包） |
| `bot-access.test.js` | 工具目录断言改 import `tool-catalog.js` 的纯函数（入参从 ctx 改为 tools 对象 / manager 对象） |
| `queries-events.test.js` / `queries-flows.test.js` / `workspace-sync.test.js` / `session-retire.test.js` / `ingress-http.test.js` / `service.test.js` | 直接构造被改模块的测试改用端口或新签名 |
| `AGENTS.md` / `README.md` / `README.zh.md` / `docs/contributing/HARD-CONSTRAINTS.md` | 结构表、速查（12/13）、规约 ARCH-1…14、开发段架构说明 |

## 语义/行为变化（有意，但需知道）

- `buildWakeMessage()` 现在返回 `{ id, text }`（端口消息），DSH 收件箱的 `{role, content:[…], source}` 由 `host-dsh.js` 的 `toInbox()` 生成。
- 端口句柄的 `status()` 是**方法**（不再是属性）；`agentAgent` 句柄不是 raw DSH agent（没有 `.session`/`.ctx`/`.inbox`/`.options`）。
- 内核里的 `agent.inbox` → `handle.pending()`；`ctx.sessions.flush(agent.session)` → `agentRuntime.flush(handle)`；`sessionQuery.readSession` → `agentRuntime.recordedMessage()/sessionModel()`（事件类型 `agent/inbox/spliced`、`model/selection`、`request/header` 的解析搬进 `host-dsh.js`）。
- `agentRuntime.onCreated/onDisposed` 不吞 `ctx.on` 的异常（`plugin-dispose` 的 “failed registration should report a boot error” 依赖它）。
- `http.register()` 只在没有 web server 时返回 `false`；`webServer.register` 自身抛错仍向上冒（boot catch 记 `bootError`）。
- `handle.steer` 恒存在；raw agent 没有 `steer` 时调用抛「待处理消息无法唤醒：宿主缺少 steer，请人工处理」（原 liveness 的 typeof 分支删除）。
- `workspace-sync` 不再写 `runtime.workspaceRegistry`；适配器的 `workspaces.current()` 先读 `ctx.get('workspaceRegistry')`，未定义时回退到 `ctx.inject` 注入的 scope。`runtime.workspaceRegistry` 这个字段不再存在（index 也不再读它）。

## 验证

- `npm test`：**799 tests / 799 pass / 0 fail**（旧 779 + arch-boundary 5 + port-contract 14 + 其他新测；全量）。
- `node --test size-limit.test.js` 通过；`npm pack --dry-run` **59 files**（含 `host-dsh.js` 18.3kB、`tool-catalog.js` 3.0kB；不含 `host-memory.js`）。
- `node scripts/host-smoke.mjs`：见 `docs/contributing/VALIDATION.md` 当条（当前宿主 0.3.0-rc.4 已知 `client module /plugins/events` 404 基线问题）。
- 未验证：真实模型会话里的行为（与本次重构无关，行为应不变）；真实宿主下 `api.tools()`/`api.skills()`/`api.mcpServers()` 的实测依赖冒烟（若冒烟被已知 404 卡住则只能记录未通过）。

## 还没做 / 下一步

1. **client.js 宿主接入壳还没拆出**（原方案第 4 步）。现在 `client.js` 的 `apply(ctx)` 是唯一宿主调用点，其余宿主相关 helper（`pendingFeed(uiSession)`、`createSessionShell(scope)`、`restoreLastView(layout)` 等）已把宿主对象作为参数传入；但文件仍是 6166 行同一 bundle。**不能把逻辑挪进 `client.*.js` chunk**：宿主只对主 bundle 做热更新（chunk 只是纯数据，见 HARD-CONSTRAINTS 0），逻辑进 chunk 会改掉 HMR 行为。要真正拆，得先决定 HMR/打包策略（或把宿主接入壳变成一个带 `apply` 的独立入口并由主 bundle 装配）。当前只有 ARCH-11 的评审约定，没有静态强制。
2. `store.js` 的 storage 端口仍是宿主既有表契约（未再收敛）。
3. 没有第二个正式适配器（独立应用 / 其他 harness）；`host-memory.js` 是最小端口实现，不是可用产品。
4. 未拆 monorepo / 未做 codegen；等第二适配器验证后再评估。

## 以后要加宿主调用时

1. 在 `docs/contributing/ARCHITECTURE.md` §2 加端口方法（写清语义：至少一次/幂等/失败含义）。
2. 在 `host-dsh.js` 实现；`host-memory.js` 同步实现（可只实现最小语义）；`port-contract.test.js` 加共享断言。
3. 内核模块只经端口调用；跑 `node --test arch-boundary.test.js port-contract.test.js` 与全量。
4. 如果某个文件不再含宿主标记，把它从 `arch-boundary.test.js` 的 `ALLOWED` 删掉（否则测试失败）。
5. 宿主专有名词/事件名/服务名不要出现在内核（`docs/contributing/HARD-CONSTRAINTS.md` ARCH-1）。
