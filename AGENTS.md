# dsh-baton-loop（Baton Loop）— agent notes

包名 `dsh-baton-loop`，显示名 **Baton Loop**；界面标签补上「工作台」这两个字的语义（侧栏行与面板标题都是 `Baton Loop · 工作台`，英文 `Baton Loop · Workbench`），因为只写 Baton Loop 用户看不出这是干什么的。改标签要同时改 `client.js` 的 `title` **与** `entry`（侧栏行读 `entry`）以及两份 `locale/*.json` 的 `meta.title`。
Cordis entry id、Typert 服务/Remote 面和 `main` panel key 仍是 `workbench`，工具前缀是 `wb_*`，本地存储域为 `baton`。项目存储和机器人术语集成仍在进行；不得把旧实现的验证或迁移结果当成新实现已验证。

面向后续维护者（人和 agent）。用户文档在 `README.md` / `README.zh.md`，本文件只写结构、命令、硬约束、已验证/未验证的边界。

设计方案原文：`../docs/workbench-bus-design.md`（v1.2）。这份 AGENTS.md 记录**实现偏离设计的地方**和**验证到哪一步**。

## 交接与进度（先读这里找到「现在到哪」）

| 文件 | 内容 |
|---|---|
| [`docs/HANDOFF-2026-11-27-p0.md`](docs/HANDOFF-2026-11-27-p0.md) | P0 落地：验收标准/证据、独立验收、任务预算；合并注意、未做项与维护提示 |
| [`docs/HANDOFF-2026-11-21-file-size-split.md`](docs/HANDOFF-2026-11-21-file-size-split.md) | 最新：单文件行数限制、测试文件与 `index.js` 拆分结果；**跟进记录**（2026-11-22）：chunk 热更新实测结论（逻辑块不拆）、纯数据块拆到 `client.dicts.js`/`client.styles.js`（4792 行）、`AGENTS.md` 瘦身、git 基线、`dispatch`/`pump` 不抽的理由 |
| [`docs/HANDOFF-2026-11-21-project-storage.md`](docs/HANDOFF-2026-11-21-project-storage.md) | 项目存储交接（§3–§5 的“尚未迁移/不可默认启动”已过时：见上文「存储位置与改名」的 2026-11-21 迁移与默认启动说明）：项目级存储需求、方案、未完成代码、迁移阻点及验证状态 |
| [`docs/HANDOFF-2026-11-21.md`](docs/HANDOFF-2026-11-21.md) | 较早的插件开发和历史验证记录；与最新交接冲突时以后者为准 |

专题文档（不属于交接，长期有效）：

| 文件 | 内容 |
|---|---|
| [`docs/FLOWS.md`](docs/FLOWS.md) | 状态与事件模型：7+5 个状态的含义、16 条设计迁移、19 种事件、触发器、消费方、Mermaid 关系图；面板「关系」tab 的权威定义 |
| [`docs/PANEL-CLIENT.md`](docs/PANEL-CLIENT.md) | 面板（`client.js`）的结构与 UI 约定：布局、CSS 类、字号 token、持久化键、Markdown 渲染器、项目切换、搜索与快捷键。改 UI 前必读 |
| [`docs/VALIDATION.md`](docs/VALIDATION.md) | 验证状态与证据（真实宿主冒烟、真实模型端到端、三态建需求、重启按钮）；结论按日期看，未验证项在文末 |
| [`docs/P0-SPEC.md`](docs/P0-SPEC.md) | P0 冻结契约：验收标准/证据/独立验收/任务预算的数据形状与门禁规则（2026-11-27） |

规则：交接文档一律放本目录 `docs/`，命名 `HANDOFF-<YYYY-MM-DD>.md`，并在上表加一行索引；**不要写进 `/tmp`**（下次找不到）。进度类和一次性结论写这里，稳定约定写下面的「硬约束」与「需求旅程」。**本文件必须留在 65536 字节以内**：它是每次会话的注入预算，超了尾部会被静默截断（2026-11-21 实测 68345 字节被截到 65135，`命令` 之后的章节全丢）。体积大的专题拆到 `docs/` 并在上面两张表建索引。

## 存储位置与改名（2026-11-21）

项目存储设计见 `docs/superpowers/specs/2026-11-21-baton-project-storage-design.md`；集成仍在进行，以下是目标和维护边界，不是已完成验证的承诺。

- `<workspace>/.baton/issues/<id>.json`、`<workspace>/.baton/tasks/<id>.json` 是版本化业务状态事实源；`<workspace>/.baton/events/<id>.json` 是历史，不得回放成状态或唤醒。共享事件标识不能依赖本机 seq。`.baton/settings.json` 是项目设置覆盖层。
- 全局机器人和全局设置保留在本机 `baton` storage domain；完整宿主会话、游标、租约、去重、决策及其他运行态不随项目共享。浏览器偏好和草稿在本机 localStorage。
- 运行中重读外部新增、修改和删除；按状态规则处理，不补造事件。删除停止跟踪及安排新工作，不终止已有会话。无效 JSON 或冲突标记应报告并保留最后有效快照；不能确认有效状态时停止执行。Git 冲突由用户处理。
- 同级临时文件、锁、备份、原子替换与回读只作用于相应单文件，不是跨文件事务；锁只协调合作写入者，外部编辑器或 Git 可能在检查与 rename 之间竞态。手工编辑和 Git 操作期间暂停项目写入；失败要报告可能的局部提交，供人工检查恢复。项目设置 RPC 使用包含项目文件 revision 和全局设置摘要的 revision 检测陈旧表单，发生冲突应重新读取；它不能排除不遵守协议的外部写入者竞态。
- 项目文件更新可能在 `.baton/` 内留下包含旧敏感内容的备份，也可能出现锁和临时文件。迁移后的历史事件可能在 payload 或 subject 中保留旧机器路径；通过 Git 共享前审查项目文件的隐私内容，按需忽略备份、锁及临时文件，不要删除恢复所需数据。
- 会话来源可用 `user@hostname#agentName` 标记，可能随 Git 公开，不是安全身份；旧来源未知。不可用时提示并沿用原会话恢复策略，不自动创建替代会话。
- 默认启动：未配置 `config.strictStoragePath` 时用宿主 `ctx.storageDomain`（`inject` 含 `storageDomain`）打开 `baton` 域，不再需要 `domainLockPath`（无域级文件锁，宿主域本身单次打开）；项目目录仍有 `.baton/owner.lock`。`strictStoragePath` 是可选、未完成的替代后端，`strict-storage.js`/`domain-owner.js` 仅它使用。Git 部分同步相关状态/事件不安全；手工编辑或同步期间应停写。
- 迁移（2026-11-21 二八原则）：`migrate-lean.mjs` 离线导入指定项目（见 README），不能归属的记录跳过；`migration.js` / `strict-import.js` 是未完成严格草稿，不使用。已迁移 `dsh-suite` 项目（31 issue / 7 task / 279 event），旧域已备份为 `<域>.pre-project-<时间戳>`，`baton` 域写入了 `meta/projectStorageV1` 切换标记。其他项目（`data/automation`、`dsh-mcp-autoload`）、4 条无 issue 的 task、1 条死信 `dispatch-209`、无法归属的事件未迁移，保留在旧域备份中。真实宿主联调尚未做。

## 结构

| 文件 | 职责 | 能否脱离宿主测试 |
|---|---|---|
| `index.js` | 宿主插件：Cordis `apply` 装配（把下列模块用 `createXxx({...依赖})` 接起来）、总线推进循环、dispatch、对外 api、boot/dispose | 通过 `plugin-*.test.js` 的 stub ctx（夹具 `plugin-fixture.js`） |
| `plugin-config.js` / `restart.js` | `DEFAULTS` + `normalizeConfig`；面板「重启 DSH」的垫片与 `restartHost` | 是（经 `plugin-*.test.js`） |
| `emit-event.js` | 单事件写入路径：项目文件（intent→事件→issue/task）→本地总线，失败隔离到项目 | 同上 |
| `projects.js` / `settings-api.js` | 项目归属与 `.baton/` 快照刷新、`projectAvailable` 闸门、`knob()`；设置两层与两个面板 RPC | 同上 |
| `roles.js` / `queue.js` / `liveness.js` | 机器人（角色）与工具策略；自动认领与按并发启动；停滞续跑 | 同上 |
| `agent-sessions.js` / `wake.js` / `wake-message.js` | 会话创建/续接与预设挂载；一次唤醒的投递；唤醒文案 | 同上 |
| `queries.js` / `commands-api.js` / `ingress-http.js` | 面板只读查询；写命令（指派/建单/评论…）；HTTP 入口与出站通知 | 同上 |
| `workspace-sync.js` / `session-retire.js` | 会话挂入工作区；需求收尾后退役会话 | 有专属测试 |
| `bus.js` | 信封归一化、去重、seq、claim/lease、游标、死信、级联深度 | 是（`bus.test.js`） |
| `policy.js` | 决策链 L-target/L0/L1/L2/L3/L4 + 闸门顺序 | 是（`policy.test.js`） |
| `issue.js` | issue/task 状态机与事件处理辅助函数；共享历史不得回放覆盖状态文件 | 是（`issue.test.js`） |
| `flows.js` | 面板「关系」tab 的状态/事件模型定义：状态含义、13+3 条设计迁移、19 种事件、5 类触发器、5 类消费方。**不读事件日志、不统计历史**；迁移由 `flows.test.js` 逐条对 `foldIssue`/`foldTask` 验证。**未来按项目自定义的接缝在 `buildFlows()`**（合并项目定义并把 `source` 改为 `'project'`）。设计原文 [`docs/FLOWS.md`](docs/FLOWS.md) | 是（`flows.test.js`） |
| `store.js` | storage-domain 表封装 + 同步影子（未落盘的写立刻可读） | 是（plugin-*.test 用内存 stub） |
| `tools.js` | 16 个 agent 工具（手写 ToolDefinition，不 import 宿主） | 是 |
| `ingress.js` | 入口签名规则（GitHub/通用 header、HMAC 常量时间比较），不碰总线 | 是（`ingress.test.js`） |
| `commands.js` | comment/dispatch/completion 载荷构造，工具与面板共用 | 是 |
| `settings.js` | 设置字段表 + 全局/项目两层归一化 + 项目配置文件读写 | 是（`settings.test.js`） |
| `wire.js` | Remote 契约（invocation 描述符） | 是（`wire-*.test.js` 与 client 镜像对比，夹具 `wire-fixture.js`） |
| `typert.js` | 宿主 Typert manifest | 是 |
| `service.js` | `WorkbenchService extends TypertRemoteService`，动态 import 宿主包 | 否（需要宿主 typert） |
| `client.js` | 浏览器 bundle：`main` 整页（`sidebar.panellist` 行选中它） | 是（`wire-*.test.js` 用 `new Function` 加载） |
| `scripts/host-smoke.mjs` | 真实宿主冒烟：隔离 `DSH_HOME` + 临时 web profile，装插件、启动、验装配/入口/项目落盘/热重载/禁用恢复，自清理（**不进发布包**，`files` 不含 `scripts/`） | 它自己就是验证器：`node scripts/host-smoke.mjs` |

## 硬约束（踩过就知道）

0. **单文件行数限制**：>600 行警告，>800 行失败（`size-limit.test.js`，随 `npm test` 运行）。历史超标文件（目前只剩 `client.js`）登记在该测试的 `LEGACY` 里。`LEGACY` 是**一次性的额度**而不是永久的宽容：它只在**当次改动的负责人收尾时**、按工作区的最终行数上调一次，并在 `size-limit.test.js` 的注释里写清这次增长买到了什么；不许为了「以后可能要用」预留，也不要替别的会话上调（并行会话各自的增量由各自负责）。文件降到 800 以内必须从 `LEGACY` 删除。**多人并行同一文件时**，`LEGACY` 与实际行数的差额会被后一个人再冲破，所以收尾前先 `wc -l client.js` 对齐、只由最后一个改动者定值。新逻辑放新模块，不要往大文件里堆。**纯数据块可放包内 chunk（2026-11-22 起）**：`client.dicts.js`（en/zh 字典）与 `client.styles.js`（CSS）已用 `require.async('./client.<名>.js')` 移出主 bundle，`client.js` 从 5418 降到 4792 行。热更新代价不变：宿主只按主文件 `{mtimeMs,ctimeMs,size}` 算 rev，**只改 chunk 不触发 rebuilt、同 rev 的 chunk 字节还会被服务端冻结**，必须 `touch client.js` 才生效（代价 = 该插件前端状态重置）。因此 chunk 只放纯数据（无 React、无状态、不进 `core`）；`core` 必须保持同步可构造，chunk 导出不得挂到 `core` 上，测试直接读 chunk（`client-chunks.mjs`）。chunk 加载失败只 `ctx.logger?.warn` 并降级（空字典 / 无样式），不许抛穿 `apply`；每个 chunk 都要进 `files`——路由按主文件同目录读盘，不需要 `exports` 条目。证据见 `docs/HANDOFF-2026-11-21-file-size-split.md` 的「跟进记录」3 与「跟进记录」6。
1. **入口永不直接唤醒。** `handleIngress` 只归一化成事件并 append；唤醒只发生在 `dispatch` 里。
2. **每次写事件都带 `bySessionId`。** 少了它，自触发闸门（`event.sourceSessionId ?? payload.bySessionId`）认不出「自己发的」，issue 创建会唤醒创建者自己。这是实际踩到的 bug。**按会话调用的命令 API（`addComment` / `reviewIssue` / `dispatchTask` / `completeTask`）要把它透传下去，不能只在工具里手写 `emit` 时记得**：`wb_issue_review` 曾漏传，会话打回自己时被自己的批注和验收各唤醒一轮（`plugin-roles-wake.test.js` 的「a review written by the owning session does not wake itself」钉死；面板路径不带 session，继续唤醒 lead 是预期）。
3. **读取状态前确保在途写入完成。** 旧实现曾以 `await runtime.store.flush()` 等待异步投影写入；项目存储集成须以状态文件为事实源，不得回放共享事件重建状态。
4. **`pumpNow()` 是排空循环**，不能只 await 一次 `pumpPromise`：boot 阶段可能残留旧 promise，导致新事件永不被处理。
5. **去重用预检查，不用 catch。** `inbox` 对重复 id 是抛错（`message "<id>" is already pending`），抛错会污染失败计数；唤醒前先用 `wake:<messageId>` 元数据判重。
6. **唤醒用 `agent.followup`**（会置 running），不是 `inbox.append`（已实测不唤醒空闲 agent）。唤醒后立刻拿 `whenIdle()`，再 `sessions.flush`（快 agent 可能先跑完）。
7. **可选服务一律 `ctx.get()`，绝不进 `inject`。** `inject` 是硬依赖，缺一个整个插件停在 PENDING。
8. **对外提供服务必须先 `ctx.provide(name)` 再 `ctx.set(name, …)`**：Cordis 会抛 `cannot set property "workbenchStatus" without provide`。这是实际踩到的启动失败。
9. **wire 契约双写**：`wire.js` 与 `client.js` 里的镜像必须逐字段一致，`wire-contract.test.js` 用 deepEqual 钉死。改一边必须改另一边。
10. **路由 handler 必须整体 try/catch。** 宿主不为插件的 HTTP handler 兜异常，一次未捕获异常直接把整个进程干掉（实测：`dsh: fatal load failure: ReferenceError: ...`，进程退出、后续请求 `Connection refused`）。`handleIngress` 现在包一层，失败回 500 并记 `status.lastIngressError`。
11. **不要 resume 自己刚 create 的会话。** 宿主对 `agents.create()` 出来的会话仍持有写句柄，此时 `agents.resume({resumeSessionId})` 抛 `session "…" is already owned by an active write handle`；`ctx.agents.get()` 又看不到它。早先 `startIssue` 发 `issue.started` 带 `wake:{mode:'reuse'}`,于是每次开局都死信，需求照样被投影成 `in_progress` —— 就是用户问的「假进行中」。`runtime.ownedAgents` 记住自建句柄，`reuseAgent` 先查它；启动恢复必须以当前状态和可靠的本机会话关联为依据，不得回放共享历史触发唤醒。
12. **人在详情页写评论，绝不能顺带开工或复活塞。** `addComment` 在 emit 之前把 `runtime.suppressPromotions` 加一，`pumpNow({ promote: false })` 期间 `pump()` 跳过 `pumpAssignments()` / `pumpQueues()` / `reconcileStalledIssues()`。否则评论触发的泵会把池中需求自动认领、把排队需求启动、把停滞需求换新会话——用户看到的现象就是「点发送，起了一个新会话」。评论本身仍按 L2 唤醒已绑定的跟进会话，`mode: reuse`；没有绑定时只记录。`plugin-compose-tasks.test.js` 的「a comment never starts or revives a session as a side effect」钉死。加评论相关逻辑时别把 promotion 放回来。
13. **pump 必须排空本机新产生的待处理事件。** 旧实现中 `startIssue()` 在 pump 尾部发 `issue.started`；`schedulePump()` 在 `pumpPromise` 未清空时直接 return，单遍 pump 会遗漏后续处理。旧 `pump()` 用 `PUMP_PASSES=6` 和 `hasUnprocessedEvents()` 排空；集成后仍需验证排空机制，且不得把共享历史当作待派发事件回放。
14. **唤醒文案是闭环的一部分。** `wakeMessageText()` 对 `issue.started` 必须写明「做完调用 `wb_issue_submit`、卡住调用 `wb_issue_block`」——不写，agent 做完就停在那儿，需求永远停在「进行中」，`issue.submitted` 永远不会出现。改唤醒逻辑时别把这句删掉。
15. **续跑必须保留原会话。** `agentPresets.select()` 对已开始的会话抛 `This session has already started`；恢复时从 session 日志重建实际 preset，并在 `agents.resume({ setup })` 的 setup 中调用 `agentPresets.mount()`，不要新建替代会话。宿主消息与工作台记录无法原子提交，不得宣称恰好执行一次；持久化或关联不明时保守停止并提示人工处理。
16. **人的命令不要靠 payload 哈希去重。** 总线默认用 `fallbackDedupeKey(source, type, payload)`，同一条命令重复发（同一个需求再被阻塞后再次解除、指派给同一个机器人）payload 一样 → 哈希一样 → **第二次被当成重复事件吞掉**，面板还显示成功。所以 `assignIssue` / `closeIssue` / `unblockIssue` / `reviewIssue` 都带 `dedupeKey: commandKey(type, issueId)`（`c:<type>:<id>:<uuid>`）：命令的身份是「这一次调用」，不是它的内容。只有外部入口（HTTP）才用 `x-request-id` 之类的调用方幂等键。
17. **重复阻塞不能覆盖真实恢复点。** `issue.blocked` 折叠时 `resumeState` 只在第一次（`issue.state !== 'blocked'`）写入原状态；已经在 blocked 时再阻塞一次要保留旧 `resumeState`，否则 `resumeState` 变成 `'blocked'`，解除后需求被送回队列而不是回到在做的那一步。
18. **通知出站与唤醒闸门解耦。** `task.completed` 的 outbound 通知在闸门之前发：unrouted / 预算 / 静默时段拦的是唤醒，不是通知。
19. **HMR 换包时旧模块副本还在跑，草稿不能靠「空表单就删键」清理。** 宿主每 500ms 轮询 client bundle 的 `{mtimeMs,ctimeMs,size}`，任何 agent 改 `client.js` 都会热替换 bundle；替换后的几毫秒里旧副本自己的 `set()` 仍会执行。它把「新建需求表单是空的」理解成「没有草稿」去 `removeItem`，正好擦掉新副本刚存下的那句话——用户报的就是「打一半字不见了」。**清除必须是显式的**（`persistCompose(storage, state, clear=true)` 只在关闭/创建成功后调用），空表单只跳过写入，绝不删键。三个持久化键：`dsh-baton-loop:compose:v1` / `:selection:v1` / `:role-draft:v1`。

20. **client 热更新会跑在旧宿主上，RPC 加参数要先假设宿主还是旧签名。** `wire.js`（含 `typert.js` 里的 manifest）是 host 半，只有重启宿主才重新加载；`client.js` 却会当场热替换。于是「客户端已经是 5 参数 `createIssue`、宿主还是 4 参数 descriptor」是常态，网关 `assertExactArguments()` 直接拒绝多出来的字段：`gateway/arguments-invalid: ... args fields do not match the descriptor: unexpected "autoAssign"`（2026-11-21 用户建需求时实测）。规则：**给 RPC 加参数时，客户端要能被旧宿主拒绝后降级**——`submitCompose` 先按新签名调用，捕获到 `staleCreateSignature(error)`（消息里同时有 `arguments-invalid` 与参数名）时改用旧签名重试；`autoAssign:false` 这种**旧签名表达不出来**的选项不许静默降级，必须留在抽屉里报错（`composeHeldNeedsRestart`）。网关的参数校验发生在执行之前，所以重试不会建出两条需求。此外：`scope.remote.<ns>` 是 `RemoteNamespaceService`，**没有公开 `descriptors`**（`apply` 里的 `core.descriptorDrift(remote.descriptors ?? [])` 因此永远不会命中，只能当兜底占位），别用 deserialized spec 猜能力。抽屉里的错误必须自己渲染一行 `state.error`（页面头的错误条被 backdrop 盖住，用户看不到）。

21. **「重启 DSH」按钮是显式开关，不能按路径猜「开发模式」。** host 半（`wire.js` / `index.js`）改完不重启就不生效，终端起的 `dsh web` 又没有守护进程，所以面板可以自己重启进程。**但开启条件必须是配置项 `devMode: true`**（工作台 entry 的 `config`），不能用「模块路径不含 `/node_modules/`」推断：本地 `link:` 安装是常态，路径推断把按钮塞给了普通实例，用户当场质疑「这个需求是别的工作台提的，也不是开发模式，为什么会有按钮？」。所以 `devInstall()` 已删，`dev` 只等于 `config.devMode === true`（`DEFAULTS.devMode = false`）。

    **开关同时是设置项**（2026-11-21 追加）：`devMode` 也是 `SETTINGS_FIELDS` 里的全局布尔（`kind: 'bool'`，`scope: 'global'`），所以在面板「设置 → 开发模式」勾选即可，`applyGlobalSettings()` 会把值写进 `config.devMode`，`status().dev` 当场变、按钮立刻出现/消失，**不需要重启**。多会话并行时，用这个入口比手改 profile 更安全（见本条第 4 段的插件重载说明）。项目层不允许覆盖它（`projectFields()` 只收 `scope: 'both'`）。

    机制：`restartHost(port)` 由宿主 `spawn` 一个 detached `node -e` 垫片（`RESTART_WAITER`），垫片轮询「端口不再应答」后再用**同一条命令行**（`process.execArgv + process.argv.slice(1)`）拉起新进程，旧进程 400ms 后 `process.exit(0)`。为什么不能先起新进程：监听 socket 要等旧进程退出才释放，先起只会 `EADDRINUSE`。两个拒绝原因各有文案：`not-dev` → `restartDenied`、`already-restarting` 与异常走 RPC 报错。**不要用 `process.versions.electron` 判「在桌面 App 里」**：本机的 `dsh` 是 `/usr/local/bin/dsh` 壳脚本，最终 exec 的是 `/Applications/DeepSeek Harness.app/…/MacOS/DeepSeek Harness`（`ELECTRON_RUN_AS_NODE=1`），所以终端起的实例也带着 electron 版本号——按它拒绝会让按钮在所有实例上都点不动（2026-11-21 19:50 实测：`restartHost` 直接回 `desktop-app`，PID 不变）。两个已知边界：新进程 `stdio: 'ignore'`（原来的终端输出接不上，管道的另一端可能已经关了，继承会 EPIPE），以及垫片失败时**不会**回滚——旧进程已经退出，只能人工重启。重启按钮的端到端见下方「重启按钮端到端」。

    **插件重载要释放存储域。** 运行中修改 profile 曾触发 `gateway/service-unavailable: ... active Service "workbench" is unavailable`；旧实现卸载时没有关闭 `baton` 域，隔离复现二次加载报 `domain 'baton' is already open`。现在 `openStore()` 持有域句柄，卸载先停止新操作、等待启动和在途操作及写入，再关闭域；启动失败也清理。真实 Cordis + DomainFacility 的隔离测试验证了两次加载、服务注册与域释放，尚未验证完整 Gateway 热重载；原故障日志也未确认，不能断言它是唯一原因。推荐通过设置页改开发模式，不要为了调试修改运行中的 profile。

22. **空数组不是「未知」，`??` 挡不住它。** `projects.js` 的 `refreshProjects()` 曾写 `list ?? config.cwd 兜底`，但全新 web profile 的 `workspaceRegistry.list()` 返回 `[]`（不是 `undefined`），于是插件 boot 成「零项目」，第一次 ingress 直接 400 `project unavailable or invalid: unresolved workspace`（2026-11-22 真实宿主冒烟发现，单测没覆盖因为 stub 默认不给 registry）。规则：区分「没有注册表（`undefined`）」与「注册表是空的（`[]`）」，空列表必须走 `config.cwd` 兜底；这类回退用 `Array.isArray(x) && x.length > 0` 判断，别用 `??`/`||` 想当然。`plugin-projects-journey.test.js` 的「an empty workspace registry keeps config.cwd as a project」与 `scripts/host-smoke.mjs` 的「cwd-only ingress」双重钉死。

23. **验收通过不唤醒会话。** `reviewIssue(accept)` 曾给事件带 `wake: {mode:'reuse', sessionId: leadSessionId}`：dispatch 先按 L-target resume 起已退休的跟进会话，紧接着 `retirement.settle` 又把它 dispose——用户看到的就是「验收通过后会话又跑起来了」，实际那一轮被中途掐掉、没有任何可做的事（没有 `wb_issue_close`，结束需求只能由人操作）。现在 `commands-api.js` 只为 reject 带 `wake`，`policy.js` 对 `issue.reviewed` + `accept` 兜底返回 `mode: none`（`reason: 'acceptance ends the work'`）。**reject 必须继续唤醒**，那是继续改的唯一入口。`plugin-retire.test.js` 的「accepting a requirement ends its follow-up session」断言 `lastWake` 不变。

24. **`preset` 是「宿主预设 id 或机器人 id」，校验必须在写事件之前。** `wb_task_dispatch({preset})` 曾只当宿主预设：填成机器人 id（`dev`）时 `mountPreset` 报 `Unknown agent preset: dev`，会话照样建出来——没有 `bash`/`write`、没有工作区归属，还留下一条死信，`task.recovery` 接着反复唤醒这个残废会话。现在 `commands-api.js` 的 `dispatchTask`：机器人 id 优先于同名 preset（同 `startIssue`）；机器人分支把 `preset` 换成 `undefined`（会话走 `knob(issue,'wakePreset') ?? config.wakePreset`），并对新建的 `session-wb-*` 调 `bindRole`，让提示词与 allow/deny 生效；既不是机器人、也不在 `agentPresets.list()` 里时**在 `emit` 之前抛错**（不建会话、不发事件、不留死信），错误里列出可用 preset 与机器人 id；`agentPresets.list()` 不可用（headless/裁剪，`index.js` 的 `hostPresetIds()` 返回 `null`）时跳过校验，别让能力探测失败变成新故障。`mode:'reuse'` 不看也不改 `preset`：那是别人已经开着的会话，不改它的工具面。`wake.js` 用 `roleOf(sessionId)` 取绑定（不是 `roleOf('')`），fresh 会话的 id 必须在构造唤醒消息**之前**算出来，机器人的提示词才会拼进消息里（去重按消息内容逐字比较）。`dispatch-preset.test.js` 钉死这四条。

25. **Remote 方法返回的对象里不许有未 await 的 Promise**（网关只解顶层，其余序列化成 `{}`）：`closeIssue` 曾因此让「结束需求」后列表行不消失（面板在 `.baton/issues/<id>.json` 落盘前重扫）；照 `unblockIssue` 写，`service.test.js` 钉死。
26. **启动失败不能每轮重建会话。** `pumpQueues()` 曾无条件 `await startIssue()`：一次 pump 的多个 pass（`PUMP_PASSES`）加每 30s 心跳都重试，预设写错时每一轮都「建会话→挂预设失败→回滚 dispose」，工作区与日志被刷满，而用户只看到一行全局错误（2026-11-22 issue-9c19bd3c 记录）。规则：失败写 `meta/start:<id>`（attempts/nextStartAt），重试有指数退避，预算用尽自动 blocked 并写明原因；`attempted` 集合必须在 `pump()` 里创建并传给每个 pass，别用默认参数（每个调用点会各拿一个空 Set）。`plugin-start-retry.test.js` 钉死。
## 验收证据与独立验收（2026-11-27）

- `issue.criteria` = `[{id,text,command?}]`，`issue.evidence` = 提交时的证据；解析与门禁在 `issue.js` 的 `parseCriteria` / `parseEvidence` / `acceptanceGaps`。
- `wb_issue_submit` 在 emit **之前**校验：带 command 的断言必须有 `exitCode === 0` 的证据，人工断言必须有 `verdict`；不通过就抛错、不写事件。`reviewIssue(accept)` 用同一份 `acceptanceGaps` 复核；`override` 只走面板 RPC，**不要**给 agent 工具加。
- 自验收拦截在 `commands-api.reviewIssue`：`bySessionId` 等于 `issue.leadSessionId` 或 `issue.submittedBy` 时拒绝 accept。`acceptedIndependently` / `acceptanceOverride` 由 `issue.reviewed` 折叠。
- `issue.updated` 带 `criteria` 会清空 `evidence`；`awaiting_acceptance` 阶段禁止改断言。
- 断言编辑走独立 RPC `setCriteria`，**不要**复用 `updateIssue`：`issueView` 把 body 截到 2000 字符，复用会把长正文写短。
- 任务侧预算：`config.maxTaskAttempts`（默认 3，1–20，**只在 profile**，不进设置页），达上限发 `task.failed` + 所属需求 `issue.blocked`；静默时段不消耗次数（`liveness.js` 的 `stopTask`）。

## 会话结束后的存活检测（liveness）

- `in_progress` 只是工作流状态（占一个并发槽），**不代表会话还活着**。会话跑完/崩掉后必须有人检查，否则需求永远「进行中」且槽位永不释放（用户 2026-11-21 报的「假进行中」）。
- `pump()` 收尾检查停滞的进行中需求和已派发子任务：有可靠会话 ID 时只在原会话续跑，已排队消息优先唤醒；会话或预设不可用、绑定不明时不能猜测或换新会话。按 `reliveCooldownMs` 冷却，受 `reliveLimit` 限制；需求侧的诊断写入 `runtime.status.lastRelive`，子任务侧写 `lastTaskRecovery`，面板目前不显示这两个字段（需求达上限时改由 blocked 状态与原因呈现）。子任务新派发时持久化原会话 ID；旧记录没有可靠关联时需人工处理。待处理消息的唤醒结果不明后，不自动重复尝试，需人工检查。
- **心跳**：停滞的需求自己不会产生事件，所以 `apply()` 里按 `config.reliveSweepMs`（默认 30s，0 = 关）起一个 `setInterval` → `pumpNow()`（`unref()`，dispose 时 `clearInterval`）。没有它队列/复活只在「恰好有别的流量」时才动。
- **复活预算**：需求每自动续跑一次就花掉一格预算，**计数由 `reconcileStalledIssues` 自己写**（`meta` 的 `relive:<id>` = `{attempts, at, eventId}`，eventId 是刚发的那条 `issue.recovery`，`dispatch` 的 `mark.eventId !== event.id` 幂等判断因此不会为同一条事件再记一次）。达到 `reliveLimit` 后需求会被**自动改成 `blocked`**：写 `meta` 的 `gaveUp:true` → 发 `issue.blocked`（`payload.automated:true`，reason「自动续跑已达 N 次，需人工处理」）→ `resumeState` 记为 `in_progress`。`policy.js` 对 `automated` 的 blocked 返回 `mode:'none'`，所以这条事件不会反过来唤醒刚判死的那条会话（人手动 block 仍然会唤醒 owner，`wb_issue_block` 的文案依赖它）。
  - 停在 `gaveUp` 期间不再唤醒；只有 `issue.unblocked`（清 `blockedAt` 并顶 `updatedAt`）才会重置预算，判断条件是 `issue.blockedAt == null && issue.updatedAt >= gaveUp 时的 at`。**不要**把重置做成无条件（那正是「每分钟唤醒一次」的循环）。子任务侧（`reconcileStalledTasks`）保持旧语义：达上限只记诊断、不改 state。
  - **唤醒预算（`perIssueWakeBudget`）单独成闸**：dispatch 在唤醒前检查 `budget:<id>`，达到上限后所有自动唤醒（含 `issue.recovery`）都会被当作 `budget` 丢弃。sweep 必须自己先查这个预算并**直接自动 blocked**（reason「唤醒预算已用尽（N 次），需人工处理」），否则 recovery 事件只会白花 relive 次数，最后以「自动续跑已达 N 次」掩盖真因（用户看到「进行中 + 会话空闲」，recovery 一条都没投递）。**人类动作不计预算**：dispatch 只对 `payload.by` / `bySessionId` / `comment.actor` 不是 `human` 的唤醒计数；`assignIssue` / `unblockIssue` 在发事件前把 `budget:<id>` 清零，否则一条预算耗尽的需求永远救不回来。`wake-budget.test.js` 钉死这四条。
  - **静默时段整段跳过**：`reconcileStalledIssues` 开头用 `inQuietHours(Date.now(), quietRanges)`（`quietRanges` 是 `apply()` 里按 `config.quietHours` 解析好的全局值，不是项目旋钮）直接 return，不 `reuseAgent`、不发 `issue.recovery`、不计数。**不要在静默时段让 sweep 照常发事件、指望 `dispatch` 的闸门去拦**：那样事件仍会按 `attempts` 计数（计数在 sweep 侧），配了 `quietHours` 的实例里一条空闲需求几分钟就会被判「已达 N 次」blocked，而实际一次唤醒都没发生。
  - **先记停意、再发停止事件**：`gaveUp` 与 `at` 先落盘，然后才 `issue.blocked`；`issue.blocked` 的 `dedupeKey` 是稳定键 `relive-gaveup:<id>:<at>`（不是 `commandKey` 的随机 uuid），所以 emit 失败后下一轮重发会被总线当成重复事件吞掉、不会追加第二条。`gaveUp` 分支在「未 unblocked 且 `issue.blockedAt == null`」时重发停止——否则停在 `in_progress` 既不 block 也不再续跑，正是本需求要消灭的静默卡死。
  - 回归测试在 `plugin-recovery.test.js`：`the relive budget bounds how often a stuck requirement is woken`（次数上限 + attempts 恰好等于唤醒次数 + blocked 原因 + 自动停止不唤醒）、`quiet hours suspend automatic recovery instead of spending the budget`（静默 3 轮零事件、零计数，窗口关闭后预算完整可用）、`a recorded stop that never reached the bus is sent again instead of stalling`（gaveUp 已记但 block 未落地时重发且只一条）、`unblocking a requirement that spent its relive budget gives it a fresh budget`。写这类用例时**只推进被 mock 的 `Date.now()`，不要去改项目文件里的 `updatedAt`**：`refreshProjects()` 会从磁盘重读并覆盖内存快照，改文件与 sweep 的先后顺序不定，测试会时红时绿。
- 面板按 `remote.agents()` 的 live 列表显示 `会话在运行` / `会话空闲` / `会话已结束 …<short>`（见 `sessionStatus()`），并提供「结束这条需求」（`closeIssue`）。
- 教训：`liveSessionIds()` 要同时看 `ctx.agents.list()` 与 `runtime.ownedAgents` 的键——本插件刚 create 的会话在 `list()` 里出现有时间差。

## 会话归属工作区（Workspace）

唤醒建出来的会话必须挂到需求所属 Workspace，否则侧栏把它归到「未分组」。**根因在宿主**：`WorkspaceRegistry.create(path)` 给目录建的是**空**工作区，不扫描已有会话；`bootstrap()` 只把「首次使用时已存在」的会话分组写入；会话控制器只在建会话请求**带 `workspaceId`** 时才 `attachSession()`。所以插件自己建、或在别处新建的会话，不主动挂就永远不进分组。

实现全在 `workspace-sync.js`（`index.js` 只留 `createWorkspaceSync(...)` + `workspaceSync.start()/stop()`）：

- 注册表读法：先 `ctx.get('workspaceRegistry')`（有 `list`），再退回 `ctx.inject` 缓存的 `runtime.workspaceRegistry`；读到 `is closed` 就清缓存重来（scope 会在 app 重新组合时关闭）。
- `owningWorkspacePath(cwd)`：`realpathSync(cwd)` 与注册表里 `workspace.path` **完全相等**才算归属。**不要顺手把子目录注册成新工作区**：宿主 `attachSession()` 本来就会拒绝（`cannot attach session '…': its cwd resolves to '…'`），而静默扩充用户的工作区列表更糟。
- `attach(sessionId, cwd)` 幂等：`create` → `sessionIds.includes` → `attachSession`，成功 trace `workspace:attach <id> -> <path>`；失败写 `runtime.status.lastWorkspaceError` + trace，**不再静默 return**。`runtime.disposed` 时不续写（卸载途中的 `create` 返回 `'aborted'`）。
- `detach(sessionId)` 是回滚用的反向操作：先清 `present` 缓存，再用 `list()` 找 `sessionIds` 含该 id 的工作区（`Array.isArray(item?.sessionIds)` 判断，别用 `??`/真值），有 `detachSession` 才调用；返回 `detached` / `absent` / `unavailable` / `failed`，异常只写 `lastWorkspaceError`，**绝不抛**。
- **先归组，再挂预设**：`createAgent()` 的顺序是 create → `workspaceSync.attach(sessionId, cwd)` → `mountPreset()`。预设挂载失败时 `discardSession()` 回滚：`ownedAgents.delete` + `retirement.untrack` + `workspaceSync.detach` + `handle.dispose()`（dispose 失败只记 `status.lastError` + trace，不覆盖原始错误），然后**重新抛出 preset 错误**，需求留在 `ready`，不会出现指向死会话的「进行中」。
- 失败原因写 `runtime.status.lastPresetError`（有需求时带 `(issue-…)`），面板错误条显示；挂载成功会清空它，避免旧错误一直挂着。测试：`plugin-session-rollback.test.js`。

- 三轮来源：活会话（`ctx.get('sessions').list()`）→ 需求 lead 会话（`issues()` + `issueEligible`，用 `issue.workspacePath ?? issue.cwd ?? config.cwd`）→ 磁盘存量（`ctx.get('sessionPersistence').list()`，按 `header.createdAt` 新→旧，只读首帧 header）。存量整轮 0 新挂才置 `storedDone`，否则每分钟继续补。
- 预算与节流：`config.workspaceSyncBatch`（默认 40）/轮、`config.workspaceSyncMs`（默认 60s，0 = 只跑启动那一轮）。一次挂几百条会给侧栏和存储带来大量写事件，所以必须分批；启动那一轮由 `config.workspaceReconcileDelayMs` 延时（0 = 立刻，`plugin-dispose.test.js` 依赖这个语义）。
- `sweep()` 把 pass 赋给 `runtime.reconcilePromise`：`finish()` 会等它再释放 project owner，所以卸载与同步不会互相踩。
- 诊断：`runtime.status.lastWorkspaceSync = { live, leads, stored, at }`，失败在 `lastWorkspaceError`。测试在 `workspace-sync.test.js`（只挂一次、子目录不挂、批量、存量排空、失败重试、无注册表降级、start/stop、非规范路径 realpath）。

## 需求旅程（状态机）

`pool → ready → in_progress → awaiting_acceptance → accepted`（`blocked` / `closed` 旁支），
`open`/`done` 是旧数据的别名。完整旅程文档：`../docs/workbench-user-journey.md`。

- **「进行中」是工作流状态，不是存活状态**：会话可能建了没跑、跑完没人提交。面板详情显示跟进会话的存活 pill（靠 `remote.agents()` 的 live 列表判断），也提供「结束这条需求」按钮；停滞时的自动续跑与失败边界见上面的 liveness。
- **并发上限**：机器人自己的 `load` 永远优先；机器人没设（保存时留空/传 0）时取**当前**设置里的 `agentLoadDefault`（`createRoles` 的 `defaultLoad` 是访问器，读 `config.agentLoadDefault`，不是启动时冻结的常量）。设置页改默认只影响之后保存的机器人，已保存的机器人保留自己的值。`pumpQueues()` 的判定是
  `role.load ?? config.agentLoad[owner] ?? knob(issue, 'agentLoadDefault')`：`config.agentLoad` 是 profile 配置里的按机器人覆盖（面板无入口），最后一段只对「assignee 不是一个已存在机器人」的兜底。**并发满了，需求就停在「待开始」，
  这是队列不是丢单**——面板会写明「正在跑 N 个 / 上限 M」。改机器人并发调 `wb_bot_save({load})`，
  保存后会立刻重排队列（`saveRole` 末尾 `schedulePump()`）。
- 老库里的机器人没有 `load` 字段：boot 时 `seedRoles()` 按 id 补齐（缺 load 的按出厂值写回），
  不覆盖用户已设的值。
  种子机器人 `steward` 的出厂 `load: 3` 是**显式值**，不跟随设置页的默认并发（见 `roles.js` 的 `seedRoles()`）。
- **指派**：`api.assignIssue` / `wb_issue_assign` / 面板指派卡 → 发 `issue.assigned`，`pool → ready`。
- **排队与启动**：`pumpQueues()` 在每个 pump 收尾跑一次；owner 当前 `in_progress` 数小于机器人的负载上限时调用 `startIssue()`：**新建该需求专属会话**
  （`createAgent`，预设 = owner）→ 发 `issue.started`（带 `wake: {mode:'reuse', sessionId}`）→ `in_progress`、`phase='dev'`。
- **启动失败按冷却重试，用尽才 blocked**：`startIssue()` 抛错时 `pumpQueues` 让需求留在 `ready`，写 `meta/start:<id> = {attempts, at, error, nextStartAt, assignee}`：同一个 pump 里的后续 pass 由共享的 `attempted` 集合拦住，之后按 `startCooldownMs`（默认 30s，逐次翻倍）到 `startCooldownMaxMs`（默认 300s）封顶；第 `startRetryLimit`（默认 3）次失败写 `gaveUp:true`，再发 `issue.blocked`（`automated:true`，原因含最后一次错误），不再无限建/删会话。换 owner、成功启动、人工 `unblockIssue`（`blockedAt == null && updatedAt >= at`）都会清掉这条 meta 重新给预算。三个旋钮只在 profile `config`（见「设置」）。`plugin-start-retry.test.js` 钉死单次尝试、退避、blocked 与重新给预算。
- **提交/验收**：`issue.submitted` → `awaiting_acceptance`（`phase` 清空）；`issue.reviewed` accept → `accepted`
  （记 `acceptedBy/acceptedAt`），reject → 回 `in_progress`。**accept 不唤醒任何人**：提交时跟进会话已经退休，再唤醒只会把已结束的会话 resume 回来跑一轮空转；reject 仍然唤醒跟进会话继续改（`commands-api.js` 只为 reject 带 `wake`，`policy.js` 对 accept 兜底返回 `mode: none`）。
- **验收后又有新工作 → 回 `in_progress`**：这是 `accepted` 不是终点的唯一表达，别再让它停在「已验收」上。人类在详情页评论（`addComment` 的 actor 是 human、调用方没显式给 `state`、当前 `accepted`/`done`）时，事件直接带 `state:'in_progress'`；再次派子任务（`dispatchTask`）对同样的状态把 `state:'in_progress'` 写进 `task.dispatched`，由 `foldIssue` 校验迁移合法。两条路径都会清掉 `acceptedBy/acceptedAt`（旧 verdict 作废，事件历史仍在）。**agent 自己的评论不重开**：跟进人验收后的收尾说明（「MR 已合并」）不该把刚做的验收推翻；`wb_issue_review` 的批注写在 verdict 之前，最终状态仍由 verdict 决定。起因 issue-2c4f93b9：验收后人类要求再开一个部署 MR，看板一直显示已验收，而跟进会话正在干活、随后又在等人回答问题。
- **唤醒目标**：issue 事件优先打 `leadSessionId`（跟进人），没有才退回 `mainSessionId`（建单人）。
- **子任务回执**：`task.completed` / `task.failed` 走 L0 回到派发者，owner 不用轮询。
- **阶段**：`wb_issue_comment({ phase })` 在 `in_progress` 里切 `dev` / `test`，状态不变。


## 全局机器人（bot）

机器人是全局共享的具名定义，不是 DSH 会话；本次集成暂不支持项目级机器人，未来可能考虑支持。机器人含头像 `avatar`、提示词、并发容量 `load`、可选 model 和工具策略。历史内部字段、键与函数仍可保留 `role` 命名，不能擅自改掉兼容字段。

机器人页（面板「机器人」tab）的表单控件全部来自宿主实况，不要手输：

- **工具**是勾选网格：名字来自 `remote.tools()` → 宿主 `ctx.tools.definitions()`；这样勾得到的是宿主报告的工具名。没有 tools 服务（headless/极端裁剪）时返回空数组，页面显示「宿主没有报告可用工具」。新机器人默认全部勾选；编辑历史机器人时保留其原有策略，具体保存边界见下方「机器人页的工具勾选」，不提供白名单/黑名单切换。
- **模型**是下拉：`remote.models()` → `ctx.get('llm')` 的 `listProviders()` + `listModels(provider.id)`；首项「默认模型」= 空串（跟随会话）。`llm` 是可选服务，缺失时只剩默认项。
- **正在进行的需求**：不额外请求，直接用面板已有的 `issues` 按 `assignee === role.id && state === 'in_progress'` 过滤；`ready` 的显示为「排队中」。
- 两个目录都是一次性加载（`state.catalog` 标记），刷新按钮才会重取；工具/模型集合变化不频繁，每次刷新都全量拉会白等两轮 RPC。

- 存储：机器人放 `rules` 表的 `role_<id>` 行；会话绑定放 `meta` 的 `roleOf_<sessionId>`。**键会过 per-record 清洗器**（`:` 变哈希后缀），所以按行内容辨别（`row.role` / `row.value.role`），不能按键前缀。
- 头像 `avatar`：一个 emoji 或一个字，`normalizeAvatar()` 去换行/制表符、trim、截到 16 字符；空串是合法值（表示用名字首字），只有 `undefined` 才被 `seedRoles()` 回填出厂头像（steward `🧭`）。纯函数 `roleAvatarText` / `roleOptionLabel` / `roleCardInfo` 在 `client.js` 并挂在 `core` 上。
- 生效：`agent.ctx.tools.restrict({allow|deny})`，只能在**该 agent 自己的 ctx** 上调，否则抛 `requires a scoped context`。三个重放点：`agent/created` 钩子、每次 `wake()` 前、`wb_bot_bind` 当下。
- 只能减不能加：restrict 是全局工具的黑/白名单；要给机器人加工具必须靠预设 composition（方案 A）或 scoped 注册。
- 工具限制失败时须报告错误，Baton 自己不唤醒该会话；`agent/created` hook 的失败不能证明外部独立调用会话也被阻止，不能宣称全局权限 fail-closed。
- 机器人提示词只在**一条会话的第一次唤醒**注入：新会话（`decision.mode === 'fresh'` 的派单，或 `startIssue()` 建好后用 `wake:{mode:'reuse'}` 发的 `issue.started`），以及会话改绑到另一个机器人（`wb_bot_bind`）后的下一次唤醒。之后只发 `wakeMessageText()` 的「为什么唤醒 / 接下来做什么」。是否注入必须在写 `wake:<messageId>` 意图时算好并记进意图（`{ phase:'intent', rolePrompt, role }`）；重放一律用意图里的决定，**不再读绑定**，否则崩溃重投时正文会变、撞上「wake identity collision」。标记 `meta/rolePrompt_<sessionId> = { role, at }` 只在投递成功时与 `delivered:true` 同一个 `store.flush()` 写入；旧记录没有 `rolePrompt` 字段按 false（已投递过）。机器人没提示词或会话未绑定：行为不变。`wake-prompt-once.test.js` 钉死首次注入、改绑、空提示词与崩溃重放。
- 派单：`wb_task_dispatch` 的 `preset` 可直接填机器人 id——新会话按默认预设（`wakePreset`）打开，机器人的提示词与工具策略绑定到这条会话；填既不是机器人、也不是宿主预设的名字会在写事件前报错（见硬约束 24）。
- 工具：`wb_bot_list` / `wb_bot_save` / `wb_bot_bind`（工具总数 16）。`wb_bot_save` 的 `load` 缺省取**当前设置里的** `agentLoadDefault`（保存时读 `config.agentLoadDefault`；传 0 或留空同样走默认），`avatar` 可选（空 = 名字首字）。面板新建机器人时并发数留空 = 跟随默认。
- 局限：MCP 是全局 fleet + 项目级挂载，技能靠目录扫描，**都不按机器人**；要按机器人分必须改 `dsh-mcp-autoload` 与技能加载层。

### 14. 唤醒会话必须 `select` 预设，`create()` 不会挂载 composition

`ctx.agents.create({ meta: { agentPreset } })` 只把 preset 名写进会话头，**不挂载它的插件组合**。结果唤醒会话只拿到全局注册的工具（`working_directory`、mnemon、acp、`wb_*`），没有 `bash`/`write`/`edit`，模型会如实回「本会话没有写文件能力」并把需求标 blocked。创建后立刻 `ctx.get('agentPresets')?.select(agent, preset)`（会话还空白时必须调用）才会挂上 `tool-bash`/`tool-fs`/… 默认预设 id 为 `standard`（见 `dsh-bundle-web-app` 的 `agent-preset-registry` `config.default`）。

### 15. 泵里绝不等待被唤醒的那个 turn

`wake()` 里 `await agent.whenIdle()` 会等到整轮结束；而这一轮里的任何 `wb_*` 工具都会 `await pumpNow()`，它需要同一个泵把当前事件跑完 —— 两边互等，实例卡死到重启。`wake()` 只做有界等待（`config.wakeFlushTimeoutMs`，默认 2s），只为把唤醒消息落进会话日志。

### 机器人页的工具勾选（2026-11-21 改版）

- UI 只有勾选框及全选/全不选按钮，不提供 allow/deny 模式切换。没有既有策略时默认勾选宿主当前报告的全部工具。
- `selectedTools()` 展示时非空 `role.allow` 优先；否则用当前工具目录减 `role.deny`。新旧 `wb_role_*` / `wb_bot_*` 名称按别名匹配。
- 未修改工具勾选时，`rolePolicyForSave()` 原样保留原 `allow` 和 `deny`，不能把历史非空 allow 转成 deny，否则可能放权。修改勾选时，原 allow 非空则仍以 allow 保存，保留目录中不可见的历史项及原 deny；若可见项全不选则拒绝保存，因为空 allow 被宿主解释为不限制。
- 原 allow 为空时，修改勾选以 deny 保存，保留目录中不可见的历史 deny；全不选仅禁止当前目录中的工具，未来新工具默认可用。空目录或勾选后工具目录变化时不能安全保存策略更改；未改工具时保留原策略，不因空目录推导出更宽权限。原策略丢失、机器人 ID 与草稿不符或策略已被并发修改时须重新读取，不静默覆盖。

## 验证状态

完整记录（最新一条在最上面，含真实宿主冒烟、真实模型端到端、三态建需求、重启按钮）见 [`docs/VALIDATION.md`](docs/VALIDATION.md)。

- **最新：2026-11-25 真实宿主冒烟**（隔离 `DSH_HOME` + 临时 web profile）`node scripts/host-smoke.mjs` PASS 21/21，新增 `relation views` 检查：`workbench/flows` 返回 12 个状态、19 种事件、5 类触发器、5 类消费方、16 条设计迁移。关系视图的面板渲染只有单测，真实浏览器截图核对未做。
- **2026-11-22 真实宿主冒烟** PASS 20/20；当场修掉「空 `workspaceRegistry.list()` 不回退」与「descriptor 漂移误报」两个缺陷（硬约束 22）。
- **尚未验证**：`desktop` profile、真实 GitHub webhook、真实 LLM turn 与验收闭环、整进程重启后的域持久性、多实例双写、面板渲染自动化、`config.strictStoragePath`。
- 改 host 半或入口逻辑后**先跑 `node scripts/host-smoke.mjs`**，再叫人验证；它不覆盖面板渲染与真实模型 turn。

## 设置（全局 / 项目，2026-11-21）

面板第三个 tab「设置」编辑同一组旋钮，分两层：

- **全局**：`meta` 表的 `settingsGlobal` 键（键名不能带冒号——per-record 清洗器会把非法字符换成哈希后缀，读的时候按键前缀找不到）。启动时 `applyGlobalSettings()` 把它折进 `config`，所以预算/队列/心跳的读取点不用关心来源。
- **项目**：`<workspace>/.baton/settings.json`，保存项目覆盖字段，其余继承全局。旧 `.agents/baton-loop.json` 只作为离线迁移来源，不是新存储的实时备份或并行事实源。
- 外部更改、冲突与单文件写入边界见上面的「存储位置与改名」；设置集成仍在进行，错误处理和并发保障应以最终实现及验证为准。

字段与 scope（`settings.js` 的 `SETTINGS_FIELDS` 是唯一事实源）：

| 字段 | scope | 范围 |
|---|---|---|
| `autoAssignRole` | 全局 + 项目 | `auto`（第一个机器人）/ `none`（不认领）/ 机器人 id |
| `agentLoadDefault` | 全局 + 项目 | 1–20；新机器人保存时的默认并发（已保存的机器人以自己的 `load` 为准；兜底只对非机器人 assignee 生效） |
| `wakePreset` | 全局 + 项目 | 文本，≤200 |
| `reliveLimit` | 全局 + 项目 | 1–50 |
| `reliveCooldownMs` | 全局 + 项目 | 0–86400000 |
| `perIssueWakeBudget` | 全局 + 项目 | 1–1000；只统计自动唤醒（人工评论/验收/指派不计），人工指派或解除阻塞会清零 |
| `maxDepth` | 仅全局 | 1–32 |
| `maxConcurrentWakes` | 仅全局 | 1–64 |
| `reliveSweepMs` | 仅全局 | 0–86400000，0 = 关心跳 |
| `devMode` | 仅全局 | 布尔；`true` 时面板头部出现「重启 DSH」（设置页可勾，profile 的 `config.devMode` 也认） |

消费点统一走 `knob(issue, key)`（项目层优先、否则 `config`）：`dispatch()` 的 `maxDepth`/`perIssueWakeBudget`、`pumpQueues()` 的 `agentLoadDefault`、`createAgent()` 的 `wakePreset`、`reconcileStalled*()` 的 `reliveCooldownMs`/`reliveLimit`、`pumpAssignments()` 的 `autoAssignTarget(issue)`。**加新的按项目旋钮时把读取点改成 `knob()`，不要直接读 `config`。**

启动失败重试的三个旋钮（`startRetryLimit` / `startCooldownMs` / `startCooldownMaxMs`）**不在 `SETTINGS_FIELDS` 里**：它们描述本机怎么处理一次失败启动，不是需求的业务偏好，只认 profile `config`。

- `reliveSweepMs` 默认 30s（`DEFAULTS` 里新增）；改成 0 时 `restartSweep()` 清掉 interval 不再起。心跳只在 `applyGlobalSettings()` 之后启动，否则存下来的间隔不会生效。
- `autoAssignRole` 的三态：`undefined` = 第一个机器人，`null` = 关闭，字符串 = 指定机器人 id。`normalizeSettings`/`applyGlobalSettings` 负责在 `'auto'`/`'none'` 与 `undefined`/`null` 之间翻译，别在别处再写一份。
- 契约：`settings(workspace)` 与 `saveSettings(scope, workspace, values, revision)` 两个 RPC；`values` 是 JSON 字符串，项目保存使用读取结果中的 revision，全局保存传空串。`wire.js` 与 `client.js` 镜像须逐字段一致；以集成后的 `wire.test.js` 验证，不以旧结果代替。
- 面板（2026-11-21 用户改版后）：作用域是**一层平铺的 tab**——第一个是「全局」，后面每个工作区一个 tab（`.wb-seg` 行，点哪个就 `loadSettings(remote,t,key)` 拉哪层），**不要再退回「两个按钮 + 项目下拉」**（用户原话：直接展开成一层 tab 页）。`state.settingsWorkspace` 是唯一的作用域来源（空串 = 全局），`settingsLayer` 字段已删。
- 表单每一项 = 标题 + 控件 + 一句说明（`SETTINGS_HELP` → `settingsHelp*` 文案，en/zh 两套）。**加字段必须同时加说明**：用户报过「除了标题什么都没有，看不懂」。
- `wakePreset` 是**原生单选框**（`<select>` 下拉，**不要用 radio / checkbox**——用户明确说「原生的 check box 太难用了」），选项来自宿主 `agentPresets.list()`（`settings()` 返回 `presets: [{id,name,description,broken}]`）；宿主没报告预设或值不在列表里时退回文本框/额外选项，不要当能力探测失败就报错。用户明确否掉了手填文本框。
- 项目层里被覆盖的字段显示「已覆盖」pill + ↺ 重置按钮：`settingsOverridden(global, project, key, draft)`（`core` 导出）判定「文件里有这个键 且 表单值仍与全局不同」；点 ↺ 把表单值写成全局值，保存时 diff 自然把该键从文件删掉，等于恢复继承。用户把值改回全局值时标记会自动消失，这是预期行为，不是没生效。
- 纯函数 `settingsFormValues(global, project, layer)` 与 `settingsWorkspaceKey(item)` 也挂在 `core` 上；`tabOf()` 是五个 tab（需求/事件/关系/机器人/设置）的唯一归一化入口（`readSelection`/`persistSelection`/`draftSignature` 都用它）。
- 旧实现的设置测试曾覆盖归一化、作用域、差异、损坏文件及项目自动认领；新路径和错误处理须随本次集成重新核验。空覆盖写入空 settings 对象，不删除文件；无法读取有效基线或遇到不支持字段时不得覆盖。

## 面板（client 半）结构

**改 `client.js` 的 UI 之前必读 [`docs/PANEL-CLIENT.md`](docs/PANEL-CLIENT.md)**：组件布局、CSS 类名、字号 token、持久化键、Markdown 渲染器、项目切换菜单、搜索与快捷键等完整约定都在那里（2026-11-21 从本文件移出，因为 AGENTS.md 超过宿主 65536 字节注入预算会被截断）。这里只留最容易踩死的硬点：

- **整页走 `main` 槽**：`slots.register({ name: 'main', key: PANEL_ID })` + `sidebar.panellist` 同一 id；**不要注册 `sidebar` 本座**（会替换整个导航列），也不要拿 `shell.overlay` 装整页（用户明确否掉）。
- **`layout` 是可选服务**：用 `scope.inject(['layout'], …)`，不进硬 `inject`；`remote.workbench` 只能在 `ctx.inject(['remote.workbench'], …)` 里读，且 `inject` 列表必须含 `remote`。
- **会话「等你决策」直接从宿主读，不自己猜**：宿主把待处理交互挂在 `uiSession` 上——**已安装的 web 客户端是 `uiSession.sessionStatus` 的每行 `pendingInteraction`**，源码 checkout 是旧的 `uiSession.pendingInteractions` map（两者都是 `HostObservable<ReadonlyMap>`，`pendingFeed` 两种都认，别只按其中一种写）。交互 kind 是 `question` / `plan-review` / `approval`，问题带 `questions`、审批带 `toolName`/`reason`。它同样是可选服务：`ctx.inject(['uiSession'], …)`，不进硬 `inject`；client 半只把它压成 `state.pending`（`pendingSummary` / `pendingDecisions`），按 `leadSessionId` 再退 `mainSessionId` 关联到需求（`pendingDecision`）。`needsMeReason(issue, agents, now, pending)` 多一个 `decision` 原因：**任何非 closed 的需求只要会话在等回答/授权都算「需要我」**，包括 `accepted`（issue-2c4f93b9 的误解来源就是「已验收 + 会话还在问」）；「需要我」筛选与 chip 计数沿用同一函数，行内 pill 写「等你决策」、行内动作是「去会话处理」（`shell.open`），详情页多一个 callout 写清问题/授权并用同一个跳转。**不要在面板里自己答题/授权**：答案所有权在宿主的 composer/waterfall（审批还有 live root 约束），工作台只负责看见和送人过去。`wire-misc.test.js` / `pending-decision.test.js` 钉死。
- **样式只引宿主主题 token**（`--dsw-alias-*` / `--dsw-specific-*`；`--dsh-color-*` 是旧名取不到值）并带 fallback；`<style>` 注入做引用计数（`liveInstalls`），归零才 remove。
- **字号只允许 10/12/14/16/18/19**（`typography.test.js` 钉死），正文与输入框跟随 `--dsh-content-font-size`；曾把 71 处字号整体 +1，被用户当场否掉。
- **token 规则必须列出所有 portal 根**：`.wb-panel, .wb-backdrop, .wb-avatar-pop, .wb-avatar-card`，漏一个那个浮层的字号就回落成 14px。
- **页脚同时只有一个输入框**：`showsCommentBox(issue)` 判定，`awaiting_acceptance` 只显示验收卡；验收默认只有「通过验收」，写批注后才出现「打回」（`reviewButtons(note)`）。
- **设置项用原生 `<select>`**：用户明确嫌 checkbox/radio 难用（`wakePreset`）；项目切换与头像预设是另一套交互，见 docs。
- **`projectKey()` 顺序必须是 `workspaceId → workspacePath → id → path`**：先取 `path` 会让所有项目 chip 点不出内容。
- **草稿清除必须显式**：空表单只跳过写入，绝不 `removeItem`（硬约束 19）。
- **正文阅读态不要边框**：用户要求「像文档、不像输入框」；点开才切 `textarea`，`⌘/Ctrl+Enter` 保存。
- **「事件」tab 列出总线历史，右上角的数字只是摘要**：`remote.listEvents(limit, workspace, before)`（`queries.js` 的 `listEvents`）按 seq 降序、`before` 游标分页，每行带 `by`/`byRole`/`project`/`decision`，面板按表格渲染（表头 + 每行 `<details>`，共用同一条 grid 模板，窄屏横向滚动）；项目归属只读发射时写的 `eventProject:<id>` meta，没记录就归 `(none)`。不要用 `busTail`（固定最近 200 条）替代，也不要按 partition 猜项目。细节见 [`docs/PANEL-CLIENT.md`](docs/PANEL-CLIENT.md)「事件 tab」。
- **文案走 `DICTS` en/zh 两套**，标签用 `tokenLabel(t, prefix, value)` 拼键，不要手写 `${prefix}${value}`（`L-target` 会错拼成 `levelL-target`）。
- **「关系」tab 不能自己写死一套策略或状态机，也不能拿事件日志做统计**：视图数据全部来自宿主 `flows` RPC（`queries.flows` 只调用 `buildFlows`，不读 store）。状态含义、事件、触发器、消费方、设计迁移都定义在 `flows.js`；`flows.test.js` 逐条验证设计迁移合法且能被 `foldIssue`/`foldTask` 复现。两个前端视图（状态模型 / 事件模型）用固定 viewBox 的 SVG 画生命周期与事件全景，矩阵按「事件 × 触发器/消费方」渲染；窄屏横向滚动。旧宿主没有 `flows` 方法时显示「重启 DSH」，不要展示空态。详见 [`docs/FLOWS.md`](docs/FLOWS.md) 与 [`docs/PANEL-CLIENT.md`](docs/PANEL-CLIENT.md)「关系 tab」。
- **待开始的 callout 先看 `issue.start`**：`listIssues()` 每行带 `start`（`queue.js` 的 `startStatus`，没有失败为 `null`），非空时用 `core.startRetryText(start, t)` 显示「上次启动失败（第 N 次）：错误 + 下次重试倒计时」，否则才回落到 `queueWaiting` / `queueHint`；只写「等待槽位」会让写错的预设看起来像正常排队。

## 命令

```sh
npm test                          # node --test，离线
npm pack --dry-run                # 发布白名单核对
WB_DEBUG=1 dsh --profile <p> ...  # 启动轨迹写 /tmp/wb-workbench-debug.log
```

`node scripts/host-smoke.mjs` 是**真实宿主冒烟**（零参数、零依赖）：自建临时 `DSH_HOME` + web 模板 profile，`dsh plugin add` 本仓库、启动、验装配/client 行/入口签名与幂等/首投（未注册 workspace 也可）/项目 `.baton` 落盘/热重载/禁用卸载/恢复，最后自清理。`--keep` 保留现场，`--port` 指定端口。**改 host 半或入口逻辑后先跑它**，再叫人验证；它不覆盖面板渲染、真实 LLM turn、`desktop` profile、真实 GitHub webhook、进程重启持久性。

临时验证 profile `wbprobe`（`$DSH_HOME/profiles/wbprobe`）曾用来跑真实启动，`bundles` 里同时装了 `dsh-baton-loop`、`wb-probe` 和 `dsh-headless`。注意 `dsh plugin add` 会**整体重写** `dsh.profile.bundles`，手工加过的 bundle 会被冲掉。

## 面板入口与诊断

- **UI 是 `main` 整页，不是浮层抽屉**：`slots.register({ name: 'main', key: PANEL_ID })` 注册页面本体，`slots.register({ name: 'sidebar.panellist', id: PANEL_ID })` 注册选它的侧栏行；行和页面用同一个 id，点击由 shell 自己派发 `layout.selectPanel(id)`。这是宿主「插件」「插件市场」页的同一套做法（见 `ui-plugin-manager` / `dsh-market`），页面因此长在 shell 自己的分栏里，而不是盖在会话上的一整块自造深色区域。
- **侧栏行图标是手绘的「桌面 + 显示器」工作台字形**：`PanelIcon` 直接返回内联 `<svg viewBox="0 0 16 16">`（1px `currentColor` 描边、圆角连接），尺寸跟 shell 传的 16（展开）/18（窄栏）走；**不要把图标包在自己的 wrapper 里**，宿主按行内直接子元素对齐。不依赖 primitives：宿主图标集没有工作台语义的字形（checklist 像待办、四宫格像应用、gauge 像仪表盘），用户明确说看不出是工作台。`sidebar.test.js` 钉死 svg 结构、viewBox、尺寸透传与默认 16。
- **不要注册 `sidebar` 本座**：它是 `single` + `replaceRisk: shadows-shipped-ui`，注册即替换整个导航列（工作区/会话列表一起消失）。
- **不要自己画全屏浮层当页面**：`shell.overlay` 只能做浮层（toast、浮窗），拿它装整页会得到「另一个 app」的观感——用户明确否掉过这版。整页一律走 `main`。
- 会话 UI 的座位在会话挂载后才声明，所以用 `slots.inject(seat, register)` 等声明；直接 `register` 会抛 `slot "<name>" is not declared`。
- `remote.workbench` 只能在 `ctx.inject(['remote.workbench'], scope => …)` 里读，在插件 ctx 上直接读会抛 `cannot get property "remote" without inject`；`inject` 列表还必须包含 `remote`。
- Typert 服务类必须自己写 `constructor(ctx) { super(ctx, 'workbench') }`：Cordis 以 `(ctx, config)` 实例化，基类会把 config 当成服务名，面板就会报 `active Service "workbench" is unavailable`。
- 存储 per-record 键必须匹配 `/^[a-zA-Z0-9_-]+$/`：`decisions`/`claims`/`dedupe`/`meta` 的键里带冒号会让整次 flush 失败且错误被吞掉（`store.lastWriteError`）。`store.js` 的 `toPathKey` 统一做可读前缀 + sha1 后缀转换，**不要绕过 Store 直接写 host 表**。
- 面板入口不可见时用 `?wbdebug=1` 打开页面，诊断信息会以 `[data-wb-debug]` 节点显示在左下角（平时不产生任何节点）。
- fresh 会话需要 provider/model：`agentOptionsFor()` 先读 `ctx.get('agentDefaultModel').currentSelection()`，再被 `config.agentDefaults` 覆盖；两者都没有就抛 `no provider/model`。

## 已知偏离设计文档的地方

- 设计里的「L-judge 批量裁判」与「审计视图」属于 M5/M6，本次没做（只留了 `rules` 播种位）。
- 设计里的通知三选项，实现了 (a) 写回发起者会话 + (b) `notify.outbound` HTTP POST；(c) macOS osascript 没做。
- schedule 桥接没有做独立模块：定时触发走 `POST /workbench/ingress/generic`（launchd/cron 自己 curl），因为 DSH 自带 schedule 已经能直接投递会话，再包一层只会增加耦合。

## 发布注意事项

- `repository.url` 里的 owner 仍是占位（`micln`），发版前要确认。
- 不本地 `npm publish`（token 被 2FA 策略禁用），走 CI 的 Trusted Publishing。
- `@deepseek-ai/dsh-typert-protocol` 是 optional peer：本仓库为本地开发用 `npm i --no-save` 装过一份，不要提交 `node_modules`。

## 项目归属（分项目）

issue 的「项目」= DSH 工作区（`workspaceRegistry`），不是自造的目录字段：

- 建 issue 时把 `payload.cwd`（建单会话的 cwd）经 `describeWorkspace()` 解析成
  `{workspaceId, workspaceTitle, workspacePath}` 供当前运行时使用；共享状态不得把旧机器绝对路径作为项目归属；**取最深匹配**（子目录
  里的工作区不能被父工作区抢走，`/code/suite/plugin` 归 `plugin` 而不是 `suite`）。
- `workspaceRegistry` 是可选服务（`ctx.get`）：headless 没有它时退化为
  `{workspaceId: null, workspaceTitle: 目录名, workspacePath: cwd}`，仍然可分项目，只是没 id。
- 旧数据迁移须离线明确归属；不得依赖回放历史事件猜测归属。
- 面板：`listIssues(limit, workspace)` + `workspaces()`（`{id,title,path,count}`）；项目切换在工具栏右端
  （最近 3 个项目按钮 + 悬停菜单），`全部项目` 的 key 是空串（网关注解要求每个声明参数都传值）。
- **`projectTitle()` 不能读 `entry.title`**：issue 自己的 title 就是需求标题，读了会把 issue
  标题当项目名渲染（已踩过）。项目名只读 `workspaceTitle`，再退回 `workspacePath` 的末段。
