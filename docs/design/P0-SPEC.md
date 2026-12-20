# P0 落地规格（验收断言 / 独立验证 / 任务预算）

本文件是三个 worker 共用的**冻结契约**。实现与它冲突时，先按本文件走，把冲突报告给 lead。
分支：`p0-acceptance`（W1）、`p0-task-budget`（W2）、`p0-panel`（W3，在 `p0-loop` 上做）。
所有分支都从 master 起，整合到 `p0-loop`。

硬约束（每个 worker 都适用）：

- 只在**自己的 worktree**里改文件；不碰主工作区 `dsh-suite/dsh-workbench`；不 `git commit`、不 `git add`（lead 统一收尾）。
- 不新增宿主依赖；全 ESM、2 空格、单引号；无构建步骤。
- `npm test` 必须整仓绿；`size-limit.test.js` 的 600/800 行限制对非 LEGACY 文件生效。
- 不写绝对路径/用户名进代码或文档（仓库内只用相对路径）。
- 可选宿主服务一律 `ctx.get()`，绝不进 `inject`。

---

## 1. 数据模型（issue.js）

需求快照新增字段，全部由事件折叠得出：

| 字段 | 类型 | 来源 |
|---|---|---|
| `criteria` | `{ id, text, command? }[]` | `issue.created` / `issue.updated` 的 `payload.criteria` |
| `evidence` | `Evidence[]` | `issue.submitted` 的 `payload.evidence` |
| `submittedBy` | `string \| null` | `issue.submitted` 的 `payload.by` |
| `acceptedIndependently` | `boolean \| null` | `issue.reviewed` 接受时的 `payload.independent` |
| `acceptanceOverride` | `boolean` | `issue.reviewed` 接受时的 `payload.override` |

```js
// 自动判定：command 跑完的退出码即结论
{ criterionId: 'crit-1', command: 'npm test', exitCode: 0, digest?: 'sha256:…', excerpt?: '…' }
// 人工判定：没有 command 的断言
{ criterionId: 'crit-2', verdict: 'pass' | 'fail', note?: '…' }
```

### 导出函数（issue.js）

- `parseCriteria(input, previous = [])` — 宽容解析，永不抛。
  - `undefined` → 返回 copy of `previous`（无 previous 时 `[]`）。
  - 兼容 `string[]`（每项 = text）。
  - 对象项：`text` 必须非空字符串，`command` 可省略/空串（空串视为无 command）；
    `id` 优先沿用 `previous[i]?.id`，否则 `crit-${i+1}`；最多 20 条，text ≤ 2000，command ≤ 2000，超出截断/丢弃。
  - 返回新数组，不共享引用。
- `parseEvidence(input)` — 宽容解析数组；每项取 `criterionId`（非空字符串）、`command`、整数 `exitCode`、`verdict`（`pass`/`fail`）、`digest`（≤128）、`excerpt`（≤500）、`note`（≤1000）。非法项丢弃。
- `acceptanceGaps(criteria, evidence)` — 返回 `string[]`，空数组 = 可验收：
  - 逐条断言：有 `command` 的，必须有一条 `criterionId` 相同、`command`（trim 后）与断言 `command`（trim 后）相同、`exitCode === 0` 的证据；
    缺失匹配证据 → `missing evidence for ${id}`；匹配证据 `exitCode !== 0` → `criterion ${id} failed (exitCode=N)`。
    不同 `command` 的证据行既不算通过，也不算该断言失败。
  - 无 `command` 的，必须有 `verdict === 'pass'` 的证据；缺失 → `missing verdict for ${id}`；
    `verdict === 'fail'` → `criterion ${id} marked failed`。
  - `criteria` 为空 → `[]`（**向后兼容：老需求没有验收标准时不设门禁**）。
- `emptyIssue` 新字段初始值：`criteria: []`、`evidence: []`、`submittedBy: null`、
  `acceptedIndependently: null`、`acceptanceOverride: false`。

### 折叠规则（foldIssue）

- `issue.created`：`criteria = parseCriteria(payload.criteria)`。
- `issue.updated`：`payload.criteria !== undefined` 时 `criteria = parseCriteria(payload.criteria, issue.criteria)`；
  同时把 `evidence` 清空（旧证据对新断言无效）。state/assignee/评论流不动，不唤醒任何人（现状保持）。
- `issue.submitted`：`evidence = parseEvidence(payload.evidence)`、`submittedBy = payload.by ?? null`，状态照旧。
- `issue.reviewed`：
  - accept → `acceptedBy`、`acceptedAt` 照旧，另记 `acceptedIndependently = payload.independent === true`、
    `acceptanceOverride = payload.override === true`。
  - reject → `acceptedIndependently = null`、`acceptanceOverride = false`（`submittedBy` 保留作历史）。

## 2. 写入路径

### tools.js（W1）

- `baton_issue_create` 新增可选 `criteria`：数组，项 `{ text, command? }`。
  经 `parseCriteria` 后放进 `issue.created` 的 payload；描述里写明「每条验收标准有 command 就可自动判定」。
- `baton_issue_submit` 只接受需求的 `leadSessionId` 调用：其他会话（子任务、MCP）在 emit 前被拒，不写事件、不改状态；子会话用 `baton_task_complete` 回报。
- `baton_issue_submit` 新增可选 `evidence`（见上 shape），并且**提交前校验**：
  ```js
  const gaps = acceptanceGaps(issue.criteria ?? [], parseEvidence(args.evidence))
  if (gaps.length > 0) throw new Error(`cannot submit: ${gaps.join('; ')}`)
  ```
  校验失败：不 emit、不改状态、不留半截数据。校验通过：`issue.submitted` payload 加 `evidence`。
  `issue` 从 `api.getIssue(issueId)` 取；不存在时按现有 `requireString` + 后续错误路径处理。
- `baton_issue_review`：**不暴露 override**（agent 不能跳过校验）；照旧传 `bySessionId`。
- `wake-message.js`：`issue.started` / `issue.recovery` 的文案追加一句：
  「需求若有验收标准，提交时用 baton_issue_submit 的 evidence 逐条给证据（有 command 的写 command + exitCode=0，没有 command 的写 verdict）；缺证据会被拒绝。」

### commands-api.js（W1）

- `createIssue({ …, criteria })`：`parseCriteria(criteria)` 放进 `issue.created`。空数组不写。
- `updateIssue({ issueId, title, body, criteria })`：
  - 现有「title 与 body 都为空 → nothing to update」的判断要把 criteria 算进去。
  - 状态限制：需求处于 `awaiting_acceptance` 时改断言 → 抛 `criteria are frozen while the requirement waits for acceptance; reject it first`；
    `closed` 照旧拒绝。
  - payload 带 `criteria`（仅当传入）→ fold 清空 evidence。
- `reviewIssue({ issueId, verdict, by, bySessionId, override })`：
  - `selfReview = bySessionId 非空 && (bySessionId === issue.leadSessionId || bySessionId === issue.submittedBy)`。
  - accept 且 `selfReview` → 抛 `owning session cannot accept its own requirement; ask another agent or accept it from the panel`（**在 emit 之前**）。
  - accept 且 `acceptanceGaps(issue.criteria, issue.evidence).length > 0` 且 `override !== true` →
    抛 `cannot accept: ${gaps.join('; ')}`。
  - payload 增加 `reviewerSessionId`、`independent: !selfReview`、`override: override === true`。
  - reject 分支保持「带 wake」不变。

### service.js（W1）

- `issueView(issue, wakeCount, withEvidence = false)`：始终带 `criteria`、`submittedBy`、`acceptedIndependently`、`acceptanceOverride`；
  `withEvidence === true` 时带 `evidence`（`listIssues` 传 false 控制体积，`getIssue` 传 true）。
- `reviewIssue(issueId, verdict, body, override)`：第 4 参透传（`override === true`）。
- `updateIssue(issueId, title, body, criteriaJson)`：第 4 参是 JSON 字符串；解析失败抛 `criteria must be a JSON array`；
  解析成功传数组。

### roles.js（W1）

追加种子机器人（`seedRoles` 的 `seeds` 数组末尾，steward 必须仍在第一个）：

```js
{ id: 'verifier', name: '审查员', avatar: '🔍', load: 2,
  prompt: '你是审查员：独立核对需求与验收标准。先读需求与证据，逐条核对；有 command 的断言要自己重跑一遍，结果不符就打回并写明哪条不符。不要替提交者改代码，也不要接受没有证据的提交。' }
```

## 3. 任务预算（W2，只认 profile config）

`config.maxTaskAttempts`（默认 3，整数 1–20，`plugin-config.js` 的 DEFAULTS + normalizeConfig 夹紧）。
**不进 SETTINGS_FIELDS，不做面板设置项**——它是本机怎么处理一次失败任务，和 `startRetryLimit` 同类。

`liveness.js` 的 `reconcileStalledTasks`：

- 每次真正安排 `task.recovery` 时 attempts +1（现在只在 catch 里加，成功路径永远不计数，这是 bug）。
- 达到 `maxTaskAttempts` 时（先写 `gaveUp` 再发事件，照 `reconcileStalledIssues` 的写法）：
  1. `emit task.failed`：`source:'workbench'`、`dedupeKey: task-gaveup:<taskId>:<at>`、
     payload `{ taskId, issueId, summary: '自动续跑已达 N 次，需人工处理', automated: true, by: 'workbench', bySessionId: 'workbench' }`。
  2. 若该 task 有 `issueId` 且需求仍是 `in_progress`：`emit issue.blocked`，
     `dedupeKey: task-gaveup-issue:<taskId>:<at>`，
     payload `{ issueId, reason: '子任务 <taskId> 自动续跑已达 N 次，需人工处理', automated: true, by: 'workbench', bySessionId: 'workbench' }`。
  3. `runtime.status.lastTaskRecovery = { taskId, action: 'stopped', error: reason }`。
- 已 `gaveUp` 且任务仍是 `queued`（事件没落地）→ 下一轮重发同一 dedupeKey；任务已 `failed` → 自然跳过。
- 静默时段沿用现状（事务级别的 sweep 已处理）；不改 issue 侧预算逻辑。

## 4. 面板与契约（W3）

### wire.js / client.js 镜像（逐字段一致，`wire-contract.test.js` 钉死）

- `createIssue` 增加第 6 参 `arg('criteria', STRING, '验收标准 JSON 数组；空串表示没有。')`。
- `updateIssue` 增加第 4 参 `arg('criteria', STRING, '验收标准 JSON 数组；空串表示不变。')`。
- `reviewIssue` 增加第 4 参 `arg('override', BOOLEAN, '为 true 时跳过证据校验（仅面板人工覆盖）。')`。

### client.js

- **新建抽屉**：新增「验收标准」文本域，一行一条；`说明 :: 命令` 表示可自动判定（`::` 之后是命令）。
  序列化成 `[{text, command?}]` 传给 `createIssue`。
  老宿主兜底：`staleCreateSignature` 命中且 criteria 非空时，**不静默丢字段**，显示 composeHeldNeedsRestart 同款错误。
- **详情页**：新增「验收标准」区块，逐条显示 `text` + 自动/人工标记 + 当前证据结论（通过/失败/缺证据，用 `core.criteriaState(issue)` 计算）。
  编辑入口：区块右上一个「编辑」，展开 textarea（同 `说明 :: 命令` 语法），保存走 `updateIssue(issueId, '', body, criteriaJson)`；
  收到 `arguments-invalid` 且消息含 `criteria` → 回退三参调用并把错误显示成「需要重启 DSH 才能编辑验收标准」。
- **验收卡**：有待验收需求时，卡片内先列证据摘要（每条断言一行：通过/失败/无证据）；
  存在未通过/缺证据的断言时，「通过验收」按钮禁用，旁给一个次要按钮「仍要通过（跳过校验）」→ `reviewIssue(issueId,'accept','',true)`。
- `core` 新增纯函数：`criteriaState(issue)`（返回 `[{id,text,command,status}]`，status ∈ `pass|fail|missing|manual`）、
  `criteriaText(criteria)`（面板文本域 ↔ 数组的序列化/反序列化，坏行丢弃）。挂 `core` 供 node 测试。
- i18n：`client.dicts.js` en/zh 各补齐新键（`criteria`、`criteriaEdit`、`criteriaEmpty`、`criteriaAuto`、`criteriaManual`、
  `evidenceMissing`、`evidenceFailed`、`evidencePass`、`acceptAnyway`、`criteriaFrozen`、`criteriaRestart` 等）。
- 字号只能用 10/12/14/16/18/19（`typography.test.js`）；样式只引宿主主题 token。
- `client.js` 行数预算：当前 5017，LEGACY 5418，**不要上调**；不够就先抽纯数据块。

## 5. 测试清单（每个 worker 自己加）

W1：

- `issue.test.js`：criteria 解析/折叠、evidence 折叠、updated 清证据、reviewed 的 independent/override、空 criteria 不设门禁。
- 新 `plugin-acceptance.test.js`：
  - 缺证据提交被拒（事件与状态不变）；
  - 证据齐全提交成功，`evidence` 落盘；
  - 提交会话自己 accept 被拒；
  - 另一会话 accept 成功且 `acceptedIndependently === true`；
  - 无 criteria 的老需求仍可 accept（兼容）；
  - 面板 override 可接受缺证据需求并记录 `acceptanceOverride`。
- `service.test.js`：`reviewIssue` 第 4 参、`updateIssue` JSON 解析、`issueView` 的 withEvidence 区分。
- 更新 `plugin-roles-wake.test.js` 里「只有 steward」的断言（现在是 steward + verifier）。

W2：

- 新 `plugin-task-budget.test.js`：连续恢复 attempts 递增；达上限 → task.failed + issue.blocked + status 记录；
  事件不落地时下一轮重发且不重复；未达上限不改状态。

W3：

- `wire-*.test.js` 契约镜像 + client `core` 新函数单测 + `criteriaText` 坏行/空行/超长边界；
- 抽屉与验收卡的渲染冒烟（沿用现有 client 测试的 stub 方式，拿不到就只测纯函数并说明）。

## 6. 文档（lead 收尾时统一）

验收标准与证据的用户说明见 [`../guides/USER-GUIDE.zh.md`](../guides/USER-GUIDE.zh.md)，`maxTaskAttempts` 的 profile 字段见 [`../guides/CONFIGURATION.zh.md`](../guides/CONFIGURATION.zh.md)。本文件是冻结契约；文档目录见 [`../README.md`](../README.md)。
