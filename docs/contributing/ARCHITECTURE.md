# 架构：内核 / 端口 / 适配器

（2026-12-19 落地。`arch-boundary.test.js` 和 `port-contract.test.js` 是本文的可执行版本；规则冲突时以测试和更具体的专题文档为准。）

## 1. 目标与形态

Baton Loop 是**需求编排层**：持久事件总线、需求状态机、唤醒决策、验收门禁、CI/MR 关联。它**不实现 agent loop**——会话、模型、工具执行、上下文都属于宿主。要做独立应用或另一个 harness 的插件时，换的是宿主，不是编排规则。

```
DSH 插件（现在）        独立应用（将来）          其他 harness 插件（将来）
      │                       │                          │
      └──────────────┬────────┴──────────────────────────┘
                     ▼
  适配器：src/host/host-dsh.js（+ src/index.js 组合根、src/host/service.js Typert、src/web/client*.js 浏览器壳）
                     │ 实现端口对象
                     ▼
  端口（本文 §2；port-contract.test.js 钉语义）
                     ▲
                     │ 只 import node:* 与内核模块
  内核：src/{domain,storage,runtime,integrations,tools,api}/ · 纯规则、状态、编排与适配器外的集成
```

### 文件归属

| 层 | 文件 | 说明 |
|---|---|---|
| 适配器（允许宿主 API） | `src/host/host-dsh.js`、`src/index.js`、`src/host/service.js`、`src/web/client.js`、`src/web/client.spec.js`、`src/web/client.dicts.js`、`src/web/client.styles.js` | 只有这些文件可以出现 `ctx.`、`@deepseek-ai/*`、`__ModuleLoader__`、`window.`、DSH 服务名/事件名（`test/meta/arch-boundary.test.js` 的 `ALLOWED`，路径相对 `src/`） |
| 纯辅助 | `src/tools/tool-catalog.js` 等 | 不碰宿主；`host-dsh` 与内核都可 import |
| 内核 | `src/` 其余运行时代码（`src/host/host-memory.js` 是契约测试用适配器，不参与扫描） | 不收 `ctx`；只收端口对象或显式回调 |

`src/index.js` 是唯一的**组合根**：它建 `src/host/host-dsh.js` 的端口对象、用 `createXxx({ 端口, … })` 把模块接起来、管 Cordis 生命周期（`ctx.effect`、`provide/set`、`plugin(Service)`）。只有它和测试会 import `host-dsh.js`。

浏览器侧目前仍是 DSH client bundle：React 组件只经 `props.remote`（`src/host/wire.js` 的契约方法，35 个）与后端交互；`src/web/client.js` 的 `apply(ctx)` 是唯一宿主接入壳（`slots`、`remote.$mount`、`locale`、`uiSession`、`layout`）。拆成“UI 组件 / DSH client 接入壳”两部分是下一步（见 §6 未做）。

## 2. 端口清单（`createDshHost(ctx)` 的返回值）

端口按**能力**命名，方法只接受/返回中立数据（`sessionId`、`{ id, text }`、普通对象）；宿主对象（`ctx.agents`、raw agent、DSH 消息 content 块、DSH 事件名）由 `host-dsh.js` 自己消化。返回 `undefined`/`false`/空数组表示该可选能力缺失，内核据此降级。

### `agentRuntime`（最深的一条）

| 方法 | 语义 |
|---|---|
| `get(sessionId)` | 存活会话的端口句柄，或 `undefined`；同一 raw agent 每次返回**同一个**句柄对象（身份比较可用） |
| `list()` | 存活会话句柄（只含 live） |
| `create({ sessionId, meta, agentOptions })` | 建会话，返回 `{ agent: Handle, dispose() }` |
| `resume({ sessionId, agentOptions })` | 续接持久会话；preset 由适配器从会话自身发现并挂载，调用方不需要知道 `agentPresets.mount` |
| `selectPreset(agent, preset)` | 给新建会话选中/挂载 preset（缺 `agentPresets.select` 抛错） |
| `defaultModel()` | 宿主默认模型选择（`{provider, model, reasoningEffort?}`）或 `undefined` |
| `sessionModel(sessionId)` | 从会话日志读出的最后一次模型选择，或 `null` |
| `recordedMessage(sessionId, messageId)` | `{ available, text }`：`available:false` = 读不了会话日志（缺 `sessionQuery`）；`text:undefined` = 这个 id 从未 splice 进会话 |
| `flush(agent)` | 持久化该会话收件箱，`Promise<boolean>`（false = 没落盘；不承诺 fsync） |
| `presets()` | preset 列表或 `null`（不可用/失败）；`withPresetScope(preset, fn)` 在保留的 preset scope 里执行 `fn(scopeKey)` |
| `onCreated(cb)` / `onDisposed(cb)` | 宿主创建/销毁**任何**会话时回调端口句柄（注册失败要抛出，别吞） |
| `supportsScopedSystemPrompt()` | 宿主是否提供 agent 作用域的 system prompt section 服务（`false` = 旧宿主/能力缺失）；`wake` 据此跳过旧的首唤醒提示词前缀 |

**AgentHandle**（端口句柄，不是 DSH agent）：

| 成员 | 语义 |
|---|---|
| `id` | sessionId |
| `status()` | 宿主状态字符串；内核只判 `=== 'idle'` |
| `whenIdle()` | 可等待的“当前轮结束”信号（调用方永远只做有界等待） |
| `pending()` | 收件箱里还没 splice 的消息 `[{ id, text }]` |
| `followup({ id, text })` | 往会话收件箱投一条 user 消息 |
| `steer({ id, text })` | 立即唤醒收件箱里已有的消息；宿主没有 steer 时**必须抛** `待处理消息无法唤醒：宿主缺少 steer，请人工处理` |
| `restrictTools(filter)` | 在会话作用域内施加工具 allow/deny，返回 disposer |
| `cwd()` | 该会话的工作目录（可 `undefined`） |
| `info()` | `{ preset, cwd }` |
| `model()` / `creationModel()` | 当前步的模型选择 / 创建时的模型选项，或 `null` |
| `skillsAvailable()` / `listSkills(cwd)` / `hideSkill(stub)` | 该会话的技能目录与同名遮蔽登记；`listSkills` 在服务不可用时返回 `null` |
| `systemPromptAvailable()` | 该会话自己的 scope 是否暴露 `section` 注册能力 |
| `applySystemPromptSection(name, text)` | 在会话自己的 scope 注册一段静态 system prompt section 并返回 disposer；order 固定 450（deployment persona prefix 0 之后、`PLAN_POLICY` 500 之前）；同一 scope 内同名重复注册会抛，替换须先 dispose 旧段；服务不可用时抛 `agent-scoped systemPrompt service unavailable` |

**可靠性契约**（换宿主时最容易漏的）：
- `followup` 是**至少一次**：内核对每条 wake 先持久化 intent（`wake:<id>`），再调用；崩溃重放时用 `pending()` / `recordedMessage()` 对账，已投递的消息必须可被这两者之一看到（内容按 `{ id, text }` 比较）。
- 内核**不**等待整轮 turn：只 `await Promise.race([whenIdle(), wakeFlushTimeoutMs])` 然后 `flush`。适配器的 `whenIdle()` 不能把 pump 卡死。
- `flush() === false` 视为未持久化，wake 不能 ack。
- `dispose()` 只结束会话、**不删除**日志；之后的评论/打回能用同一 sessionId `resume` 回来。
- **system prompt 能力是可选增强**：宿主没有 agent 作用域 system prompt 服务时 `supportsScopedSystemPrompt()` / `systemPromptAvailable()` 返回 `false`，角色策略跳过 section 注册且不报错，机器人提示词回退为旧的首唤醒消息前缀。支持时提示词由 `roles.js` 的 `applyRolePolicy` 以 section 形式随工具策略一起注册/替换/释放（解绑、删角色、清空提示词都会 dispose）。

### `toolPolicy`

| 方法 | 语义 |
|---|---|
| `register(definition)` | 注册一个 agent 工具（definition 的 schema 形状目前是 DSH `ToolDefinition`：`name/description/parameters/output/execute`） |
| `names()` | 全局工具名（不含 preset scope）；为机器人渲染工具勾选网格用 |
| `catalogNames(preset)` | 全局 + wake preset scope 的并集（异步，失败时降级为全局） |
| `mcpServers()` | MCP 服务器名：manager 列表 ∪ 工具名 `mcp__<server>__*` 推出的名字 |
| `skillCatalog(cwds, preset)` | 跨若干 cwd 合并的技能目录 `[{name, description}]` |

（`mcpServerOfTool` / `isMcpToolName` / `toolNames` / `mcpServerNames` 是 `src/tools/tool-catalog.js` 的纯函数，内核可直接 import。）

### `workspaces` / `sessions` / `teams` / `models`

| 端口 | 方法 | 语义 |
|---|---|---|
| `workspaces` | `current()` | 当前 workspace registry（`list()` 可用的对象）或 `undefined` |
| | `onAvailable(cb)` | 服务晚到时回调（适配器封装 inject/effect） |
| `sessions` | `live()` | `[{ id, cwd }]` |
| | `stored()` | `[{ id, cwd, createdAt }]`（只读会话头，不读整份日志） |
| `teams` | `isEnabled(agent)` / `listTasks(agent)` | 可选；无 `agentTeams` 时分别返回 `undefined` |
| `models` | `available()` / `providers()` / `list(providerId)` | 模型目录；`available()===false` 时内核的“模型名不可用”分支生效 |

### `http` / `storage` / `logger`

| 端口 | 语义 |
|---|---|
| `http.available()` | 宿主是否有 web server |
| `http.register(route)` | `route = { kind:'exact', path, auth:'anonymous', handler(req, res) }`（标准 Node req/res）；成功返回 `true` 并挂生命周期 disposer；无 web server 返回 `false` |
| `storage` | 宿主 storage domain 服务：`open(domainSpec) → { table(name) → { get, put, delete, entries, keys }, close() }`（`store.js` 的既有契约） |
| `logger` | `{ warn(message), error(message) }` |

## 3. 编程规约（normative）

规则编号 **ARCH-1…** 与 `docs/contributing/HARD-CONSTRAINTS.md` 的「架构边界」一节一致。

1. **ARCH-1 内核零宿主标记。** 不在 `test/meta/arch-boundary.test.js` 的 `ALLOWED` 里的运行时代码，不得出现 `ctx.`、`window.`、`__ModuleLoader__`、`@deepseek-ai/*`、`TypertRemoteService`、DSH 服务名（`agentPresets`、`workspaceRegistry`、`sessionQuery`…）和 DSH 事件名（`agent/created|disposed`）。测试用状态机剥掉注释后扫描代码与字符串。
2. **ARCH-2 宿主调用只能在适配器。** 新增宿主调用 → 加到 `src/host/host-dsh.js` 的端口方法；`ALLOWED` 是棘轮（路径相对 `src/`），只许减不许增；某个文件迁出后必须从 `ALLOWED` 删除（测试会逼你删）。
3. **ARCH-3 只走单向依赖。** 内核/纯辅助不得 import `host/host-dsh.js`；`host/host-dsh.js` 只允许 import 纯工具名录（`../tools/tool-catalog.js`），不得反向 import 内核；只有 `index.js` 可以 import `host/host-dsh.js`。
4. **ARCH-4 显式注入，不用全局状态。** 工厂签名是 `createXxx({ 端口/回调, … })`，参数里不出现 `ctx`；模块顶层不 import 宿主、不建单例。
5. **ARCH-5 端口是能力，不是宿主服务名。** 端口方法与参数/返回值用中立数据（`sessionId`、`{id,text}`、`'idle'` 之外的宿主状态码不进内核决策）；`agent` 不进内核，只有端口句柄。新端口先写进本文 §2，再加实现。
6. **ARCH-6 可选能力显式降级，失败不静默。** 端口返回 `undefined`/`false`/`null`/空数组表达“不可用”，内核在唯一一处分支降级并写诊断（`runtime.status.lastXxxError`）；不要在各模块里探测宿主对象。失败路径要么抛稳定错误、要么记录可读诊断，不能悄悄变成空数组。
7. **ARCH-7 端口语义写进文档 + 契约测试。** 新版端口必须加进 `port-contract.test.js` 的共享契约，并用至少两个实现跑（`src/host/host-memory.js` 与 `src/host/host-dsh.js`）；换 harness 的验收标准是过同一套契约。
8. **ARCH-8 持久化形状是对外协议。** store 表、`<project>/.baton/*.json`、事件 payload、`wire.js` 的描述符与返回值形状是跨宿主必须稳定的契约：改形状要 bump version / 迁移 / 兼容读；记录里不得存宿主对象；宿主对象只活在适配器内存里。
9. **ARCH-9 所有入口复用同一命令/查询函数。** 面板、工具、HTTP ingress、未来的 CLI：入口只归一化，写路径只走 `emit` / `commands-api` / `queries`，不得直接改 store，不得另写一套业务逻辑（既有规则「入口永不直接唤醒」继续有效）。
10. **ARCH-10 `wire.js` 是唯一 RPC 清单。** 新面板操作顺序固定：`commands-api`/`queries` 函数 → `wire.js` 描述符 → `service.js` 薄包装（只校验参数/转形状/调 api）→ `client.js` 镜像。`service.js` 放业务逻辑 = 未来独立应用要重写一遍。
11. **ARCH-11 客户端 UI 只认 `props.remote`。** React 组件不读 `ctx`/`slots`/`layout`/`uiSession`/`window.__ModuleLoader__`；宿主接入（`apply`、注册 `main`/`sidebar.panellist`、`$mount`、待决策 feed、侧栏恢复）只属于客户端接入壳。新增交互先加 `wire.js` + `service.js`，不要在组件里碰宿主。
12. **ARCH-12 宿主版本兼容代码只在适配器。** `getAll → schemas → definitions`、`acquireScope`、`pendingInteractions` 之类多代兼容都放 `host-dsh.js` / 客户端壳里，内核不写“如果宿主是 0.2…”；适配器文件注明实测过的宿主版本。
13. **ARCH-13 不做投机抽象。** 不为“将来可能换宿主”引入 DI 容器、通用事件层、第二层端口或 `if (host === 'x')`；差异只在具体适配器里。只包真实会变的 6 个能力（会话、工具、工作区/会话目录、模型目录、HTTP、存储）。
14. **ARCH-14 文档跟随行为。** 改端口/边界/规约时同步本文、`docs/contributing/HARD-CONSTRAINTS.md`、`AGENTS.md` 的目录地图、`docs/contributing/MODULES.md` 与两份 README 的架构段落；新增宿主适配器要在本文 §1 的归属表登记。

## 4. 验证与证据

- `test/meta/arch-boundary.test.js`：递归扫描 `src/`；内核零宿主标记；`ALLOWED` 棘轮；依赖方向；`ALLOWED` 与真实接触面一致。
- `test/host/port-contract.test.js`：同一套语义断言跑 `host-memory.js`（纯端口实现，不碰 DSH）和 `createDshHost(假 DSH ctx)` 两个实现。
- `src/tools/tool-catalog.js` 的纯函数由 `test/tools/bot-access.test.js` 直接覆盖（0.3 `getAll` / 旧 `schemas` / `definitions`）。
- 离线单测 `npm test`（只跑 `test/**/*.test.js`）；真实宿主冒烟仍是 `node scripts/host-smoke.mjs`（宿主侧兼容改动后先跑）。

## 5. 换宿主的清单

新 harness 适配器只需实现 §2 的端口对象，然后把 `index.js` 的装配换成自己的组合根：
1. **五件事必须有**：程序化创建/续接会话、投递消息（`followup`/`steer`）、查询会话是否空闲（`status`/`whenIdle`）、持久化 `flush`、读会话日志或等价事件来对账（`recordedMessage`/`sessionModel`/`pending`）。
2. **可选能力**（工具注册/裁剪、skills、workspace registry、teams、models、HTTP、agent 作用域 system prompt）缺失时返回 `undefined`/`false`，内核按已有分支降级：无 workspace → 按 cwd 分项目；无 skills → 机器人技能白名单 fail-closed；无 system prompt section → 机器人提示词回退为首唤醒消息前缀；无 model catalog → 面板模型下拉为空。
3. **独立应用** 还需要自己的 agent runner（或嵌入某个 SDK/CLI）与 HTTP JSON 传输，把 `wire.js` 的 35 个方法映射成 `fetch` 客户端；React 组件可复用，见 §6。

## 6. 未做（诚实边界）

- **客户端接入壳尚未从 `src/web/client.js` 拆出**：`apply(ctx)`、`slots`、`layout`、`uiSession`、侧栏恢复仍在这一个 6000+ 行的文件里，只能靠 `ALLOWED` 标出它是适配器面，规则 ARCH-11 靠评审。拆分需要改 DSH client 入口与热更新边界，另立任务。
- 第二版正式适配器（独立应用 / 其他 harness）没有做；`host-memory.js` 是契约测试用的最小端口实现，不提供真实 LLM/工具执行。
- `src/storage/store.js` 的 storage port 是宿主既有契约（逐条表 API），未收敛成更小的接口；也没有拆成 monorepo（等端口稳定后再决定）。
