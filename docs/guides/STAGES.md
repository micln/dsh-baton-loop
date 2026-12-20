# 按项目定义的多阶段流程（stages）

2026-11-30 落地。把一条需求拆成若干阶段（例如需求评审 → 技术设计 → 技术开发 → 功能测试），每个阶段有自己的执行机器人、验收标准、放行方式（gate）、轮次上限与超时；阶段之间自动接力，上游产出交给下游。

代码：`stage-model.js`（定义校验、折叠、唤醒文案，纯函数）、`stages.js`（运行时：推进、gate、轮次/超时升级）、`stage-store.js`（面板编辑器的读写、锁与修订号）、`tools-stages.js`（`baton_stage_advance` 与最后阶段提交校验）。测试：`stage-model.test.js`、`plugin-stages.test.js`、`stages-ui.test.js`、`loop-panel.test.js`。

## 1. 存储：`.baton/stages.json`（不放进 `settings.json`）

```json
{
  "version": 1,
  "stages": [
    { "id": "review", "label": "需求评审", "gate": "reviewer", "reviewer": "verifier", "maxRounds": 3,
      "criteria": [{ "text": "范围、验收标准和不做什么都写清楚" }] },
    { "id": "design", "label": "技术设计", "gate": "human", "maxRounds": 2, "timeoutMs": 86400000,
      "criteria": [{ "text": "设计文档覆盖数据模型与回滚方案" }] },
    { "id": "dev", "label": "技术开发", "bot": "coder", "maxRounds": 5,
      "criteria": [{ "text": "单测全绿", "command": "npm test" }] },
    { "id": "qa", "label": "功能测试", "bot": "tester", "maxRounds": 5,
      "criteria": [{ "text": "端到端用例通过", "command": "npm run e2e" }] }
  ]
}
```

为什么单独一个文件：

- `settings.json` 是**扁平标量旋钮**，有面板编辑、全局/项目两层合并、`keepUnlistedSettings` 和严格的「不认识的键就拒绝整个文件」。把数组塞进去，要么让旧版本插件读到它直接判整个设置文件非法（项目变不可用），要么要改面板的 diff/继承逻辑。
- 阶段是**项目自己的流程定义**，只有项目层、没有全局层；2026-12-19 起面板「设置 → 项目层 → 阶段流程」可以结构化编辑它（§8），但存储仍是独立文件：单独文件坏了只影响阶段，不影响设置。

字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | `[A-Za-z0-9][A-Za-z0-9_-]{0,31}`，项目内唯一 |
| `label` | 是 | 1–80 字符，出现在唤醒文案与原因里 |
| `bot` | 否 | 本阶段的执行机器人 id；与当前负责人不同就换机器人（§4） |
| `reviewer` | 否 | `gate: reviewer` 用的审查机器人；不写就用设置 `autoReviewer` |
| `gate` | 否 | `none`（默认）/ `reviewer` / `human` |
| `maxRounds` | 否 | 1–50；不写不限 |
| `timeoutMs` | 否 | 1000 – 30 天；不写不超时 |
| `criteria` | 否 | ≤20 条 `{ text, command? }`；id 自动编为 `<stageId>.<序号>`（如 `dev.1`） |

校验（`parseStages`）是严格的：多余字段（如拼错的 `maxRound`）、重复 id、越界数字、未知 gate 都判整个文件非法。**非法 = 无阶段**：需求按原有流程跑，原因写进 `runtime.status.lastStagesError`（`workbenchStatus` 可见），插件不崩、项目不会因此变不可用。空列表也等于无阶段。文件按 mtime+size 缓存，改了下次读取就生效。

**没有 `stages.json` 时行为逐字节不变**：`foldStage` 对没有 `stage` 字段的需求原样返回；`issue.started` 不带 `stage`、唤醒文案不变、`baton_issue_get` 与 `issueView` 不多出键（`plugin-stages.test.js` 第一条和现有全部测试钉死）。

## 2. 需求上的阶段状态

全部由事件 → `foldIssue`（→ `foldStage`）折叠，事件都带 `bySessionId`：

| 字段 | 含义 |
|---|---|
| `stage` | 当前阶段 id；开工（`issue.started` 带 `stage`）时进入第一个阶段 |
| `stageRounds[stageId]` | 该阶段已开始的轮次：进入 = 1，每次 gate 打回、自动续跑（`issue.recovery`）、最终验收打回各 +1；人工解除阻塞重置为 1 |
| `stageStartedAt` | 进入本阶段（或人工解除阻塞）的时间，超时从这里算 |
| `stageOutputs[stageId]` | `{ text, at, bySessionId }`，`text` ≤ 3000 字符（截断带标记）；最后阶段取 `baton_issue_submit` 的 `summary` |
| `stageGate` | 正在等放行：`{ stage, gate, next, eventId, requestedBy, at }`；放行或打回后清空 |

开工时如果需求已经有一个仍然定义着的 `stage`（换机器人的接力开工），就继续该阶段、不重置计数。

**与 `phase`（dev/test）的关系**：定义了阶段的需求开工时 `phase` 置 `null`，之后评论或 `issue.phase` 里带的 `phase` 都不生效——阶段就是唯一的进度轴，不会出现「阶段=设计、phase=test」的矛盾。`issue.started` / `issue.recovery` 的 payload 仍带 `phase: 'dev'`（字段兼容），但没有语义。无阶段的需求 `phase` 规则不变。

## 3. 推进：`baton_stage_advance({ issueId, output, summary?, evidence? })`

前提：需求 `in_progress`、有 `stage`、当前不是最后一个阶段（最后阶段用 `baton_issue_submit`）。写任何事件**之前**校验：

- `output` 非空（下游读的就是它）；
- **阶段 criteria 只在本阶段推进时校验**，规则与需求级相同（`acceptanceGaps`）：有 `command` 的要 `exitCode === 0` 的证据，没有的要 `verdict`；
- `gate: reviewer` 时必须解析出审查机器人且存在；下一阶段换机器人时该机器人必须存在。

然后按当前阶段的 gate：

| gate | 事件 | 结果 |
|---|---|---|
| `none` | `issue.stage_advanced` | 直接进入下一阶段，产出写入 `stageOutputs`。原会话自己调的工具，不再唤醒它；工具返回值里的 `brief` 就是下一阶段文案 |
| `reviewer` | `issue.stage_gate` → `issue.review_requested` | 需求进 `awaiting_acceptance`，复用自动派审：新会话、绑审查机器人、`wake: fresh`，`dedupeKey = stage-review:<gate 事件 id>`，派审过期检查沿用 `reviewStillWanted`。审查员 `baton_issue_review` accept → 进下一阶段；reject → `issue.stage_rejected` 回本阶段、计一轮、按原会话唤醒并带批注 |
| `human` | `issue.stage_gate` | 需求进 `awaiting_acceptance`，不派审查员。面板的「通过 / 打回」（`reviewIssue`）放行；会话（包括其他 agent）调用 `baton_issue_review` 会被拒绝 |

**reviewer gate 的派审可恢复（2026-12-19）**：`issue.stage_gate` 先落盘，`issue.review_requested` 是由 `stages.sweep()` 幂等重试的派生动作。sweep 扫 `awaiting_acceptance` + `stageGate.gate='reviewer'` + `stageGate.stage===issue.stage` 的需求；若 `reviewRequest` 已指向该 `submittedEventId` 就跳过，否则从本地 log 读回 gate 事件重建 output/evidence，用原 `dedupeKey = stage-review:<gate 事件 id>` 补发请求。`requestReviewer`/补派失败只写 `runtime.status.lastStageReviewError`（带 issueId），不阻塞其它需求；静默时段 sweep 不跑，结束后再补。被预算/静默/深度闸门压掉的 `review_requested` 仍会投影为 `status:'requested'`，sweep 不会重复派审（人仍可终审）。`advanceStage` 的 best-effort 派审失败不再把已提交的 gate 抛成不可恢复错误。

**human gate 为什么复用 `awaiting_acceptance` 而不加子状态**：它本来就表示「这条需求的执行会话做完了，等人/审查员判」，面板已有通过/打回按钮、并发槽释放、通知；加新状态要改 `ISSUE_TRANSITIONS`、`flows`、`wire`/`client` 的状态枚举，且违背「不改 client/wire」。区分靠 `stageGate`：`commands-api.reviewIssue` 先问 `stages.gated(issue)`，是阶段 gate 就交给 `stages.decide()`，不是就走原验收路径——所以 gate 放行**不是**验收：不写 `acceptedBy`、不跑需求级证据门禁、不退役会话。自己放行自己被拒（`leadSessionId` / 发起推进的会话）。

阶段 gate 等待期间，执行会话不会被退役（`issue.stage_gate` 不在退役触发里），打回时在原会话继续。

## 4. 换机器人

### 首阶段 bot 也生效（2026-12-19）

需求第一次开工前（`ready` 且还没进入任何 `stage`）读 `stages[0].bot`：

- 写了且不是当前 `assignee`：先发一条 `source: 'workbench'` 的 `issue.assigned` 把负责人对齐到该 bot（`bySessionId: 'workbench'`，summary 指明第一阶段），下一次泵按普通队列路径为该 bot 开唯一一个会话；自动认领到的大总管/手工指派都会被阶段定义覆盖（阶段定义优先）。`stages[0].bot` 等于当前负责人且该 bot 存在时什么都不做。
- `stages[0].bot` 不存在：`pumpQueues` 不创建任何会话，直接发 `issue.blocked`（`automated: true`、`needs: 'human'`、`bySessionId: 'workbench'`，原因 `第一阶段「label」（id）指定的机器人「bot」不存在，需人工处理`；写入 `runtime.status.lastStagesError`），人修好后解除阻塞重新对齐。防重沿用 `blockIssue` 的 `start-gaveup:<issueId>:<at>` 键。
- 已经进入过阶段的需求（包括 handoff 回 `ready` 的）不做首阶段对齐，因为 `issue.stage_advanced` 已经把 assignee 改成下一阶段的 bot。
- 判断在 `stages.startStage(issue)`，唯一调用点是 `queue.js` 的 `pumpQueues` 循环开头（在 `attempted` 和负载判断之前，所以不会开错会话或占错并发槽）。

### 下一阶段

下一阶段写了 `bot` 且与当前 `assignee` 不同：`issue.stage_advanced` 带 `handoff: true, assignee, previousSessionId`，折叠把需求放回 `ready`、改 `assignee`、清 `leadSessionId`。之后就是普通的开工路径：

- `queue.js` 的 `pumpQueues` 按新机器人的并发容量开新会话、绑定机器人（提示词与工具策略）、复用 worktree（`worktreeMode`）、走启动重试/退避；
- `issue.started` 带 `stage` 与 `summary = stageBrief(...)`，所以唤醒文案里有阶段名、本阶段标准、**最近一个有产出的上游阶段全文 + 更早阶段的摘要/省略提示**（完整上游产出用 `baton_issue_get` 的 `stageOutputs` 查看）；收尾指令始终完整，总长 ≤ STAGE_BRIEF_LIMIT；
- 唤醒受 `maxConcurrentWakes`、`perIssueWakeBudget`、静默时段等原有闸门约束；
- 原会话：`session-retire.js` 对 `handoff` 的 `issue.stage_advanced` 请求退役 `previousSessionId`，等它当前 turn 结束、且需求确实不再指向它时才 dispose。

没写 `bot`（或与当前负责人相同）就在原会话继续。

## 5. 最后一个阶段 → 验收

最后阶段做完调用 **`baton_issue_submit`**（不是 `baton_stage_advance`，它会报错指路）。提交校验 = 需求级 criteria **加上**最后阶段的 criteria（证据 id 用 `qa.1` 这种），任一缺证据都拒绝、不写事件。非最后阶段调用 `baton_issue_submit` 被拒绝。之后完全是原验收流程：`awaiting_acceptance`、自动派审（`autoReviewer`）、独立验收、`humanFinalAcceptance`；验收打回回到最后阶段并计一轮。

CI 门禁（`requireCiPass`，见 [`CI-LINK.md`](CI-LINK.md)）同样只在最终提交与验收时生效；阶段 gate 的放行不看 CI。需求级 criteria 只在最终提交与验收时校验；阶段 criteria 只在该阶段推进时校验（最后阶段的在提交时）。两套 id 不冲突（`crit-N` 与 `<stage>.N`）。

## 6. 轮次上限与超时升级

升级 = `issue.blocked`（`automated: true`、`needs: 'human'`、`bySessionId: 'workbench'`、`stage`），reason 写明阶段与轮次/时长。`automated` 的 blocked 不唤醒（`policy`），`needs: human` 触发现有出站通知。

| 触发 | 检查点 | reason |
|---|---|---|
| gate 打回后轮次 > `maxRounds` | `stages.decide()`；打回事件带 `exhausted: true` 且不唤醒（`policy` 的 `stage_exhausted`） | `阶段「X」（id）已用 N 轮，上限 M 轮，本阶段再次被打回，需人工处理` |
| 自动续跑会超过 `maxRounds` | `liveness.reconcileStalledIssues` 在 `issue.recovery` **之前**调 `stages.beforeRecovery()` | `…自动续跑被拦下…` |
| 轮次已经 > `maxRounds`（例如验收打回） | 心跳 sweep `stages.sweep()` | `…超出轮次上限…` |
| 停留 ≥ `timeoutMs` | 心跳 sweep（挂在 `pumpNow` 收尾的 `reconcileStalledIssues` 之后，跟随 `reliveSweepMs`） | `阶段「X」（id）停留超过 N 分钟（timeoutMs=…）` |

- **静默时段**：`stages.sweep()` 开头 `inQuietHours` 直接 return；`beforeRecovery` 在 `reconcileStalledIssues` 的静默判断之后，所以静默时段不续跑、不计数、不升级（与 LIFECYCLE 的 relive 规则一致）。
- **幂等**：`dedupeKey = stage-rounds|stage-timeout:<issueId>:<stage>:<stageStartedAt>`，同一阶段窗口重发会被总线吞掉；人工解除阻塞重置 `stageStartedAt` 与轮次，开新的窗口。
- 只检查 `in_progress` 的需求：等 gate、等验收、已阻塞的不计超时。

## 7. 事件（3 个新类型）

| 事件 | 生产 | 唤醒 | 状态 |
|---|---|---|---|
| `issue.stage_gate` | 工具 | 不唤醒（`policy` 的 `stage_gate`） | `in_progress` → `awaiting_acceptance`，记 `stageGate` 与产出 |
| `issue.stage_advanced` | 工具 / 面板 | gate 放行时唤醒原会话（`wake: reuse`）；`handoff` 不唤醒（队列开新会话）；自己推进不唤醒 | 进入下一阶段；`handoff` 时 → `ready` |
| `issue.stage_rejected` | 工具 / 面板 | 原会话（带批注与本阶段文案）；`exhausted` 不唤醒 | `awaiting_acceptance` → `in_progress`，轮次 +1，批注进 `progress.rejection` |

另外：`issue.started` 可选 `stage`，`issue.recovery` 可选 `stage` 且多了 `state` 消费方（它会给阶段轮次 +1）。排队中的阶段唤醒若需求已变化则作废（`stageWakeStillWanted`，wake 与 dispatch 两处检查）。

## 8. 面板编辑与关系视图（2026-12-19 更新）

### 阶段流程编辑器（设置 tab → 项目层）

- 结构化的阶段卡片，不是裸 JSON：每段可编辑 `id / label / bot / gate / reviewer / maxRounds / timeoutMs`，criteria 按行增删（`text` + 可选 `command`）；上移/下移/删除/添加阶段。`bot` / `reviewer` 用机器人下拉，空值分别表示“沿用当前负责人”和“沿用 `autoReviewer`”。`bot`/`reviewer` 暂时不存在时显示警告但允许保存（运行时缺 bot 会阻断/跳过，见 §4 与审查员的既有行为）。
- 保存时客户端把卡片转成完整 `.baton/stages.json` 文本，宿主用 `parseStagesFile` 严格校验（与运行时同一套）。文件当前非法时编辑区回退为原文 `<textarea>` 并显示 parser 错误；修好保存成功后恢复表单。空 `stages: []` 合法，等于无阶段。
- 旧宿主没有新 RPC：编辑器显示 `stagesNeedsRestart`（“重启 DSH 后再打开这个面板”），不画空表单。
- 需求详情（`getIssue` 详情，列表行不带）的阶段区块现在还会显示：当前阶段执行 bot（没写就是当前负责人）、本阶段标准（含 command）、下一站是否换 bot/新会话还是原会话继续。`stageDefsView` 因此新增 `bot` / `reviewer` / `criteria`（criteria 仍是 `{id,text,command?}`）。老宿主的 `stageDefs` 没有 `bot` 键时详情只说“下一站：<阶段名>”，不猜会不会换会话。

### RPC 与写入

- `stages(workspace)`：读一个项目的阶段文件，返回 `{ workspace, id, title, path, file, exists, text, stages, error, revision }`。文件不存在时 `exists:false, stages:[], revision:'missing'`；文件非法时仍返回 `text` 与 `revision`（`error` 非空，`stages: []`），面板据此进入原文修复模式。
- `saveStages(workspace, text, revision)`：写入前用 `parseStagesFile` 校验（非法直接抛错、不落盘），revision 必须是读到原文件时的那一个；返回形状同上并多一个 `backup`。
- 写盘在 `stage-store.js`（`writeStagesFile`）：per-file `.lock`、内容 sha256 revision 乐观并发、旧文件 `.backup-<uuid>`、临时文件 + `rename`（首次写入用 `link` 防止覆盖别人刚写的文件）、读回比对；成功后 `clearStagesCache()` 清 `stage-model` 的 mtime+size 缓存并 `schedulePump()`，所以保存完立刻生效。项目写保护沿用 `prepareProjectWrite` + `verifyProjectOwner`，与 `saveSettings` 同级。
- 缓存说明：编辑器读 `readStagesDetail`（每次都读盘）；运行时读 `readProjectStages`（mtime+size 缓存，保存后由上面的清理失效）。

### 关系视图

`queries.flows({ workspace })` 读该工作区的 `stages.json`：有阶段时 `buildFlows` 返回 `source: 'project'`、`stages`（校验后的定义）与 `stageFlow`（阶段迁移表，见 `flows.js` 的 `STAGE_FLOW`）；否则与原来一样 `source: 'builtin'`。非法文件时额外带上 `stagesError`（此时 `source` 仍是 `builtin`），关系页用警告条显示。

关系页的状态模型视图现在在开头渲染「项目阶段流程」：阶段卡片（执行 bot / gate / reviewer / 轮次 / 超时 / 标准）+ `STAGE_FLOW` 迁移表（事件 / 阶段动作 / from / to / condition）。文案 key：`flowStages*`、`flowStage*`、`flowStageMove_<code>`、`flowCond_<condition>`；`client.dicts.js` 中英都有。事件模型视图不重复渲染阶段管线（阶段事件仍在事件定义/矩阵中）。

## 9. 未做 / 已知边界

- 面板（2026-12-19 更新）：详情头部显示「阶段 第几/共几 · 名称 · 第 n/上限 轮 · 已停留」，正文下方是阶段轨道、当前阶段执行 bot / 本阶段标准 / 下一站、与上游产出（折叠；停 gate 时连同待放行的本阶段产出）；停 gate 时验收卡改成「阶段放行 / 打回本阶段」，文案写明「阶段放行，不是需求验收」，不显示需求级标准与「仍要通过」，仍走 `remote.reviewIssue`。关系页已渲染阶段管线与 `stageFlow`，设置页项目层可编辑阶段流程（§8）。2026-11-30 只在隔离真实宿主 + 浏览器里点过一次 human gate 放行（design → dev），用的是 ingress 注入事件；**新编辑器、阶段详情补充、关系页阶段渲染还没有真实浏览器 / 真实宿主验证**（只有 `stages-ui.test.js`、`loop-panel.test.js`、`plugin-stages.test.js` 的离线测试）。
- 需求进行中修改 `stages.json`：当前阶段 id 被删掉时 `baton_stage_advance` 报错指路，需求仍可用 `baton_issue_submit` 收尾；阶段顺序改变按新文件计算「下一个」。
- 阶段 gate 的审查员不受 `reviewerDifferentModel` 约束（那是最终验收派审的规则）。
- 换机器人后原会话的退役依赖 `retirement` 跟踪到该会话的 handle（本插件开的会话都会跟踪）。
- 真实 LLM 多阶段闭环、真实宿主上的换机器人开会话未验证（只有 stub 宿主测试与 `host-smoke`）。
