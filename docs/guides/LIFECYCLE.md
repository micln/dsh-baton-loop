# 需求旅程、存活检测与独立验收

从 `AGENTS.md` 拆出（2026-11-27）。状态机、续跑、会话归属、验收证据与独立验收的完整规则。

## 验收证据与独立验收（2026-11-27）


- `issue.criteria` = `[{id,text,command?}]`，`issue.evidence` = 提交时的证据；解析与门禁在 `issue.js` 的 `parseCriteria` / `parseEvidence` / `acceptanceGaps`。
- **只有需求的 lead 会话能提交。** `baton_issue_submit` 在 emit 前比较调用会话与 `issue.leadSessionId`，不同就抛错（不写事件、不改状态；无 lead 会话的需求也不能提交）。`baton_task_dispatch` 派出的子会话完成后用 `baton_task_complete` 回报，不要替 lead 提交——`issue.submitted` 会把需求置为 `awaiting_acceptance` 并退役 lead 会话，子会话提前提交会让「待人验收」与仍在复核/合并的 lead 会话同时出现。
- `baton_issue_submit` 在 emit **之前**校验：带 command 的断言必须有 `exitCode === 0` 的证据，人工断言必须有 `verdict`；不通过就抛错、不写事件。`reviewIssue(accept)` 用同一份 `acceptanceGaps` 复核；开启 `requireCiPass` 时两处再加 `ciGaps`（最新 CI 须为成功，见 [`CI-LINK.md`](CI-LINK.md)）；`override` 只走面板 RPC，**不要**给 agent 工具加。
- 自验收拦截在 `commands-api.reviewIssue`：`bySessionId` 等于 `issue.leadSessionId` 或 `issue.submittedBy` 时拒绝 accept。`acceptedIndependently` / `acceptanceOverride` 由 `issue.reviewed` 折叠。验收的 `note` 随 `issue.reviewed` 走：accept 存 `acceptedNote`（`issueView`、`baton_issue_get` 可读），reject 存 `progress.rejection.note`；**不再**先写一条 `issue.commented`，所以带批注的 accept 不会唤醒/复活跟进会话，reject 只唤醒一次。
- `issue.updated` 带 `criteria` 会清空 `evidence`；`awaiting_acceptance` 阶段禁止改断言。
- 断言编辑走独立 RPC `setCriteria`，**不要**复用 `updateIssue`：`issueView` 把 body 截到 2000 字符，复用会把长正文写短。
- 自动派审 / 机器初审 / 阻塞分级（`needs`）：见 [`REVIEW-NOTIFY.md`](REVIEW-NOTIFY.md)。`humanFinalAcceptance` 为 true 时审查员通过只写 `issue.machine_reviewed`，状态留在 `awaiting_acceptance`。
- 任务侧预算：`config.maxTaskAttempts`（默认 3，1–20，**只在 profile**，不进设置页），达上限发 `task.failed` + 所属需求 `issue.blocked`；静默时段不消耗次数（`liveness.js` 的 `stopTask`）。`reuseAgent` 报 `session not found` 的坏记录不花预算：第一次 sweep 就按 `stopTask` 处置（`task.failed` 写明原会话不存在、需人工重新派发，关联 `in_progress` 需求同时 `issue.blocked`），`meta/relive-task:<id>` 记 `gaveUp`+`stopReason`/`issueReason`，重发用同一稳定 dedupe key。只有「会话确实不存在」才走这条路；能 resume 的会话仍按原逻辑续跑，其他报错（含投递不确定）不改判死。`dispatch-failure.test.js` 钉死。

## 会话结束后的存活检测（liveness）

- `in_progress` 只是工作流状态（占一个并发槽），**不代表会话还活着**。会话跑完/崩掉后必须有人检查，否则需求永远「进行中」且槽位永不释放（用户 2026-11-21 报的「假进行中」）。
- `pump()` 收尾检查停滞的进行中需求和已派发子任务：有可靠会话 ID 时只在原会话续跑，已排队消息优先唤醒；会话或预设不可用、绑定不明时不能猜测或换新会话。按 `reliveCooldownMs` 冷却，受 `reliveLimit` 限制；需求侧的诊断写入 `runtime.status.lastRelive`，子任务侧写 `lastTaskRecovery`，面板目前不显示这两个字段（需求达上限时改由 blocked 状态与原因呈现）。子任务新派发时持久化原会话 ID；旧记录没有可靠关联时需人工处理。待处理消息的唤醒结果不明后，不自动重复尝试，需人工检查。
- **`task.dispatched` 的 wake 启动失败**：`createAgent` 的建会话/挂预设失败（半成品会话已回滚）用 `wakeFailure: 'session_start_failed'` 标记（不覆盖 host 自带的 `code`）；`dispatch()` 对 `task.dispatched` 捕获后发 `task.failed`（summary 带原因、`notify: true` 让派发者收到，稳定 dedupe `task-dispatch-failed:<eventId>`）并 ack 原事件，不再让任务停在 `queued` 或留下死信。报告事件本身写失败则回退原重试；其他 wake 错误（尤其 `delivery uncertain`/记录无法核对）仍走 `bus.fail` 重试，避免误伤可能已运行的会话。
- **心跳**：停滞的需求自己不会产生事件，所以 `apply()` 里按 `config.reliveSweepMs`（默认 30s，0 = 关）起一个 `setInterval` → `pumpNow()`（`unref()`，dispose 时 `clearInterval`）。没有它队列/复活只在「恰好有别的流量」时才动。
- **复活预算**：需求每自动续跑一次就花掉一格预算，**计数由 `reconcileStalledIssues` 自己写**（`meta` 的 `relive:<id>` = `{attempts, at, eventId}`，eventId 是刚发的那条 `issue.recovery`，`dispatch` 的 `mark.eventId !== event.id` 幂等判断因此不会为同一条事件再记一次）。达到 `reliveLimit` 后需求会被**自动改成 `blocked`**：写 `meta` 的 `gaveUp:true` → 发 `issue.blocked`（`payload.automated:true`，reason「自动续跑已达 N 次，需人工处理」）→ `resumeState` 记为 `in_progress`。`policy.js` 对 `automated` 的 blocked 返回 `mode:'none'`，所以这条事件不会反过来唤醒刚判死的那条会话（人手动 block 仍然会唤醒 owner，`baton_issue_block` 的文案依赖它）。
  - 停在 `gaveUp` 期间不再唤醒；只有 `issue.unblocked`（清 `blockedAt` 并顶 `updatedAt`）才会重置预算，判断条件是 `issue.blockedAt == null && issue.updatedAt >= gaveUp 时的 at`。**不要**把重置做成无条件（那正是「每分钟唤醒一次」的循环）。子任务侧（`reconcileStalledTasks`）达上限同样先写 `gaveUp`、再用 `stopTask` 发 `task.failed` + 关联需求 `issue.blocked`（稳定 dedupe key）；会话不存在时第一次就发，不涨 `attempts`。
  - **唤醒预算（`perIssueWakeBudget`）单独成闸**：dispatch 在唤醒前检查 `budget:<id>`，达到上限后所有自动唤醒（含 `issue.recovery`）都会被当作 `budget` 丢弃。sweep 必须自己先查这个预算并**直接自动 blocked**（reason「唤醒预算已用尽（N 次），需人工处理」），否则 recovery 事件只会白花 relive 次数，最后以「自动续跑已达 N 次」掩盖真因（用户看到「进行中 + 会话空闲」，recovery 一条都没投递）。**人类动作不受预算限制也不计预算**：仅 `event.source` 属于本地可信来源 `comment`/`workbench`/`panel`/`tool`/`dispatch`（外部 ingress 的 `github`/`generic`/未知 source 即使 payload 声称 human 也不豁免），且 `payload.by` / `bySessionId` / `comment.actor` 为 `human`、`bySessionId` 不以 `external:` 开头的唤醒，在 `gate` 用 `skipBudget` 跳过预算检查，但仍受 depth/quiet/concurrency/mode 闸门约束；dispatch 只对非人类唤醒计数；`assignIssue` / `unblockIssue` 在发事件前把 `budget:<id>` 清零，否则一条预算耗尽的需求永远救不回来。`wake-budget.test.js` 钉死这四条。
  - **唤醒并发窗口**：`dispatch` 按事件顺序同步完成决定、预算/并发预留与 wake 启动（intent 落盘、session 访问、`followup` 保序），之后的有界 settle（等 turn splice / `wakeFlushTimeoutMs` + session/store flush）最多 `maxConcurrentWakes` 个并发在途；事件在 settle 成功或失败处理并 ack 之前不算完成。Bus cursor 只沿连续完成推进（乱序完成的内存集合重启后丢弃，重放由 wake 幂等兜底）；`pumpNow()` 正常排空时等所有在途 wake settle 与 flush 结束才返回；dispose 时 `cancelWaiters()` 解除槽位等待、`settleInflight()` 不再等待卡死的 settle flush；wake 失败/未真正投递/retry 会释放并发预留且不消耗预算。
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
`open`/`done` 是旧数据的别名。用户视角的完整旅程见 [USER-GUIDE.zh.md](USER-GUIDE.zh.md)。

- **「进行中」是工作流状态，不是存活状态**：会话可能建了没跑、跑完没人提交。面板详情显示跟进会话的存活 pill（靠 `remote.agents()` 的 live 列表判断），也提供「结束这条需求」按钮；停滞时的自动续跑与失败边界见上面的 liveness。
- **并发上限**：机器人自己的 `load` 永远优先；机器人没设（保存时留空/传 0）时取**当前**设置里的 `agentLoadDefault`（`createRoles` 的 `defaultLoad` 是访问器，读 `config.agentLoadDefault`，不是启动时冻结的常量）。设置页改默认只影响之后保存的机器人，已保存的机器人保留自己的值。`pumpQueues()` 的判定是
  `role.load ?? config.agentLoad[owner] ?? knob(issue, 'agentLoadDefault')`：`config.agentLoad` 是 profile 配置里的按机器人覆盖（面板无入口），最后一段只对「assignee 不是一个已存在机器人」的兜底。**并发满了，需求就停在「待开始」，
  这是队列不是丢单**——面板会写明「正在跑 N 个 / 上限 M」。改机器人并发调 `baton_bot_save({load})`，
  保存后会立刻重排队列（`saveRole` 末尾 `schedulePump()`）。
- 老库里的机器人没有 `load` 字段：boot 时 `seedRoles()` 按 id 补齐（缺 load 的按出厂值写回），
  不覆盖用户已设的值。
  种子机器人 `steward` 的出厂 `load: 3` 是**显式值**，不跟随设置页的默认并发（见 `roles.js` 的 `seedRoles()`）。
- **指派**：`api.assignIssue` / `baton_issue_assign` / 面板指派卡 → 发 `issue.assigned`，`pool → ready`。
- **排队与启动**：`pumpQueues()` 在每个 pump 收尾跑一次；owner 当前 `in_progress` 数小于机器人的负载上限时调用 `startIssue()`：**新建该需求专属会话**
  （`createAgent`，预设 = owner）→ 发 `issue.started`（带 `wake: {mode:'reuse', sessionId}`）→ `in_progress`、`phase='dev'`。
- **启动失败按冷却重试，用尽才 blocked**：`startIssue()` 抛错时 `pumpQueues` 让需求留在 `ready`，写 `meta/start:<id> = {attempts, at, error, nextStartAt, assignee}`：同一个 pump 里的后续 pass 由共享的 `attempted` 集合拦住，之后按 `startCooldownMs`（默认 30s，逐次翻倍）到 `startCooldownMaxMs`（默认 300s）封顶；第 `startRetryLimit`（默认 3）次失败写 `gaveUp:true`，再发 `issue.blocked`（`automated:true`，原因含最后一次错误），不再无限建/删会话。换 owner、成功启动、人工 `unblockIssue`（`blockedAt == null && updatedAt >= at`）都会清掉这条 meta 重新给预算。三个旋钮只在 profile `config`（见「设置」）。`plugin-start-retry.test.js` 钉死单次尝试、退避、blocked 与重新给预算。createAgent 成功后若 role bind/applyRolePolicy/项目可用性/`issue.started` emit 失败，会回滚新建会话（显式注入的 `discardAgent` + role/Workspace/retirement 清理）再走退避；若项目写入处于 quarantine 歧义（稳定 `code:'project_write_ambiguous'`，旧消息前缀 fallback 保留），保留会话、记 `gaveUp`「需人工检查」且不自动重试，人工修复项目后 pump 将其 blocked。未覆盖 `wake.js` fresh 路径。
- **提交/验收**：`issue.submitted` → `awaiting_acceptance`（`phase` 清空）；`issue.reviewed` accept → `accepted`
  （记 `acceptedBy/acceptedAt/acceptedNote`），reject → 回 `in_progress`。**accept 不唤醒任何人**：提交时跟进会话已经退休，再唤醒只会把已结束的会话 resume 回来跑一轮空转；reject 仍然唤醒跟进会话继续改（`commands-api.js` 只为 reject 带 `wake`，`policy.js` 对 accept 兜底返回 `mode: none`）。**带批注的 review 也不得先发 comment**：note 只随 verdict 走，否则人类评论会先按 L2 把已退休的 lead 复活（甚至 accept 时复活一次再退役），reject 则被评论和 verdict 各唤醒一次。
- **验收后又有新工作 → 回 `in_progress`**：这是 `accepted` 不是终点的唯一表达，别再让它停在「已验收」上。人类在详情页评论（`addComment` 的 actor 是 human、调用方没显式给 `state`、当前 `accepted`/`done`）时，事件直接带 `state:'in_progress'`；再次派子任务（`dispatchTask`）对同样的状态把 `state:'in_progress'` 写进 `task.dispatched`，由 `foldIssue` 校验迁移合法。两条路径都会清掉 `acceptedBy/acceptedAt`（旧 verdict 作废，事件历史仍在）。**agent 自己的评论不重开**：跟进人验收后的收尾说明（「MR 已合并」）不该把刚做的验收推翻；`baton_issue_review` 的批注随 verdict 走，最终状态仍由 verdict 决定。起因 issue-2c4f93b9：验收后人类要求再开一个部署 MR，看板一直显示已验收，而跟进会话正在干活、随后又在等人回答问题。
- **唤醒目标**：issue 事件优先打 `leadSessionId`（跟进人），没有才退回 `mainSessionId`（建单人）。
- **子任务回执**：`task.completed` / `task.failed` 走 L0 回到派发者，owner 不用轮询。
- **阶段**：`baton_issue_comment({ phase })` 在 `in_progress` 里切 `dev` / `test`，状态不变。
