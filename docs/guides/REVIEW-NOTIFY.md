# 自动派审、主动通知与阻塞分级

2026-11-30 新增。代码：`auto-review.js`（派审）、`notify.js`（出站通知）、`ingress.js` 的 `resolveSecret`、`issue.js` 的折叠、`session-retire.js` 的审查会话退役。测试：`plugin-auto-review.test.js`、`notify.test.js`、`settings.test.js` 末尾一条。

## 1. 自动派审

**验收批注（2026-12-19）**：审查员或人带 `body`/`note` 的 verdict 只写 `issue.reviewed`/`issue.machine_reviewed` 这一条事件，不再先写一条 `issue.commented`：accept 存 `acceptedNote`（机器初审也存 `machineReview.note`），reject 存 `progress.rejection.note`。因此带批注的 accept 不唤醒已退休的跟进会话，reject 只唤醒一次；`service.reviewIssue` / `baton_issue_review` 都走这一条路径。

### 设置（`settings.js` 两层，`knob()` 读取，项目层优先）

| 字段 | 默认 | 含义 |
|---|---|---|
| `autoReviewer` | `''` | 空串或 `none` = 关（行为与以前完全一致）；机器人 id（如 `verifier`）= 每次提交为它新开一个审查会话 |
| `humanFinalAcceptance` | `true` | `true`：审查员通过只记「机器初审」，需求仍停在 `awaiting_acceptance` 等人终审；`false`：审查员通过直接 `accepted` |
| `reviewerDifferentModel` | `false` | `true`：审查员有效模型与跟进会话相同（或取不到）时不派审，记诊断并通知 |

三个字段都是 `scope: 'both'`，2026-11-30 起在设置页可见（`autoReviewer` 是带「关闭」的机器人下拉，另两个是勾选框，见 [`SETTINGS.md`](SETTINGS.md)）；也可以写 `<workspace>/.baton/settings.json` 或 profile `config`。保存请求里没带的键由 `keepUnlistedSettings()` 保留。

**与 MR 审查的关系**：`mrReviewer`（MR 新提交时开 fresh 只读代码审查会话，结论走 `baton_issue_comment`）是独立设置，与这里的 `autoReviewer` 互不影响；`reviewerDifferentModel` 只约束自动派审，MR 审查不做同模型拦截。细节见 [`MR-LINK.md`](MR-LINK.md)。

### 流程

1. `issue.submitted` 被 dispatch 消费时（在闸门之前），`autoReview.onEvent` 检查：开关开着、需求当前仍是 `awaiting_acceptance`、`reviewRequest.submittedEventId` 不是这次提交。
2. 机器人不存在 → 写 `issue.review_skipped`（`reason: 'reviewer-missing'`）。开了 `reviewerDifferentModel` 且模型相同/取不到 → `issue.review_skipped`（`same-model` / `reviewer-model-unknown` / `follower-model-unknown`）。
3. 否则预先生成 `session-wb-<uuid>`，`bindRole(sessionId, botId)`，必要时写模型钉 `meta/sessionModel_<sessionId>`，然后写 `issue.review_requested`：`payload.wake = { mode: 'fresh' }`、`payload.sessionId`、`payload.summary` = 审查简报（需求、提交说明、逐条验收标准与对应证据）、`submittedEventId`。
4. 这条事件按普通 dispatch 走：L-target fresh → `wake()` 用预定的 session id 建会话、挂 `wakePreset`、按宿主能力套用机器人提示词（agent 作用域 system prompt section；旧宿主回退首唤醒前缀）、套工具策略。唤醒文案（`wake-message.js`）在简报后追加：「逐条复核：有 command 的断言就自己重跑一遍……核完调用 `baton_issue_review`」。
5. `issue.review_requested` / `issue.review_skipped` 都由 `foldIssue` 折叠成 `issue.reviewRequest = { status: 'requested'|'skipped', roleId, sessionId, submittedEventId, reason?, at }`（只在 `awaiting_acceptance` 时生效）。

### 审查员的结论（`commands-api.reviewIssue`）

`machineReviewRoute()` 判定调用方是不是「这次提交请来的审查会话」（`bySessionId === issue.reviewRequest.sessionId` 且 `status === 'requested'`）：

| 结论 | `humanFinalAcceptance` | 写什么 | 状态 |
|---|---|---|---|
| accept | `true` | `issue.machine_reviewed` | 不变（`awaiting_acceptance`），折叠 `machineReview = { verdict, reviewerSessionId, at, note }` |
| accept | `false` | `issue.reviewed`（带 `machine: true`、`note`） | `accepted`，`acceptedIndependently: true`，同时写 `machineReview` |
| reject | 任意 | `issue.reviewed`（带 `machine: true`） | 回 `in_progress`，唤醒跟进会话（原有打回语义），`machineReview.verdict = 'reject'` |

- 「不能自己验收自己」不变：自验收检查在路由之前；审查会话是新会话，不等于 `leadSessionId` / `submittedBy`。
- `issue.machine_reviewed` 在 `policy.js` 的 `NO_WAKE_CASES` 里：机器初审不唤醒任何人（跟进会话已经退役）。
- 审查员 accept 时 `baton_issue_review` 的 `body` 不再写成评论（评论会经 L2 唤醒已退役的跟进会话），而是落在 `machineReview.note` 和事件的 `note`；reject 照旧先写评论。
- 与进度记录（[`PROGRESS.md`](PROGRESS.md)）共存：事件上只有一个 `note`（截断到 `PROGRESS_REJECTION_LIMIT`）。打回时它同时折叠进 `progress.rejection`（人或审查员都一样）；审查员的结论（`machine: true` 或 `issue.machine_reviewed`）再额外记进 `machineReview.note`。审查员通过不写 `progress.rejection`。
- 审查员唤醒文案与 worktree 段落共存：需求有 worktree 时文案里会出现路径，审查员被要求在那个目录里只读复核、不提交。
- 人在面板终审照旧调用 `reviewIssue`；`machineReview` 保留为历史。新提交会清空 `machineReview`。

### 有效模型怎么取（`reviewerDifferentModel`）

宿主事实（只读宿主源码 `packages/core/agent`）：Agent 的 `model.current()` 返回下一步要用的选择——先看会话里记录的 `model/selection` 或最近一次请求头，没有再退回创建时的 `options`。新会话的 `options` 在本插件里来自 `agentOptionsFor()`：宿主 `agentDefaultModel.currentSelection()`，再被 `config.agentDefaults` 覆盖。

- **跟进会话**（`leadSessionId` 与 `submittedBy`，去重）：① 活的或本插件持有的 Agent 句柄上 `agent.model.current()`；② `sessionQuery.readSession()` 的日志里最后一条 `model/selection` 或 `request/header.header.config`；③ 句柄的 `options`。三者都拿不到 = 未知。
- **审查员**：机器人有 `model`（面板存的是裸 model id）时，在 `llm.listProviders()` / `listModels()` 里找提供它的 provider（默认 provider 优先；也接受 `provider/model` 写法）；找到就把 `{provider, model}` 钉到 `meta/sessionModel_<sessionId>`，`agentOptionsFor(sessionId)` 建会话时用它覆盖默认值。机器人没有 `model` → 用 `agentOptionsFor()` 的默认选择。`llm` 不可用或没有 provider 提供该 model → 未知。
- 比较只看 `provider + model`，不看 reasoning effort。
- **取不到就不派**：任一侧未知时写 `issue.review_skipped`（`reviewer-model-unknown` / `follower-model-unknown`），不猜「大概不同」。没开 `reviewerDifferentModel` 时不做比较；但机器人有 `model` 且解析得到时，审查会话仍会用那个模型（这是本插件第一次在新会话上应用机器人的 `model` 字段，且只在审查会话上应用）。
- 局限：会话中途被人改模型时，以检查那一刻的选择为准；之后的改动不再比较。

### 幂等

- 进程内：`reviewRequest.submittedEventId === submitted.id` 直接返回，不预分配会话。
- 跨崩溃：`issue.review_requested` / `issue.review_skipped` 的 `dedupeKey` 是 `review-request:<submittedEventId>` / `review-skip:<submittedEventId>`；重复时 emit 返回 `duplicate`，`auto-review.js` 撤销刚做的绑定与模型钉，不会出第二个会话。
- dispatch 在 `issue.review_requested` 上加了陈旧检查（`reviewStillWanted`）：需求已经不在 `awaiting_acceptance`，或 `reviewRequest.sessionId` 已变，就不唤醒（与 `issue.recovery` 的写法一致）。

### 并发、预算、退役

- **纳入**：`issue.review_requested` 是普通的唤醒事件，所以受 `maxConcurrentWakes`（满了 `retry`）、`perIssueWakeBudget`（它是自动唤醒，计入预算）、静默时段、`maxDepth`（`causationId` 指向提交事件，深度 +1）约束。被预算/静默/深度丢弃时，`reviewRequest` 停在 `requested` 但没有会话；人仍可直接终审。
- **退役**：`session-retire.js` 在审查会话自己的结论（`issue.machine_reviewed` 或 `issue.reviewed`，`bySessionId` 等于 `reviewRequest.sessionId`）之后结束它；只结束本插件建的句柄。
- **不纳入机器人并发 `load`**：`load` 计的是一个机器人同时负责的需求数（`pumpQueues` 按 `assignee` 数 `in_progress`）；审查会话不是需求的负责人，计进去会挤占它的开发槽位。
- **不纳入续跑（liveness）**：续跑只看 `leadSessionId`；审查会话卡住不会被自动复活，需求停在待验收，人可终审或手动唤醒。

## 2. 主动通知（`notify.js`）

`config.notify.outbound` 每一项：

```yaml
notify:
  timeoutMs: 5000          # 单次 POST 超时，可省
  outbound:
    - url: https://example.com/hook        # 省略 events = 只发 task.completed（旧行为）
    - url: https://oapi.dingtalk.com/robot/send?access_token=…
      secret: env:WB_DINGTALK_SECRET       # 也可写字面量
      format: dingtalk                     # generic（默认）| dingtalk
      events: [issue.blocked, issue.submitted, issue.machine_reviewed, issue.review_skipped, task.failed]
```

### 可订阅的通知类型

| 类型 | 来源事件 | 说明 |
|---|---|---|
| `task.completed` | `task.completed` | 旧行为；`notify: false` 仍不发 |
| `task.failed` | `task.failed` | 含任务预算耗尽（`liveness.js` 发的 automated `task.failed`） |
| `issue.blocked` | `issue.blocked` 且 `needs !== 'agent'` | 人工阻塞、自动续跑耗尽、唤醒预算耗尽、启动重试耗尽、任务失败导致的阻塞都在这里 |
| `issue.submitted` | `issue.submitted` | 待验收 |
| `issue.machine_reviewed` | `issue.machine_reviewed`，或带 `machine: true` 的 `issue.reviewed` | 审查员结论（初审通过 / 直接通过 / 打回） |
| `issue.review_skipped` | `issue.review_skipped` | 审查员未派出（模型相同、取不到模型、机器人不存在） |
| `issue.ci` | `issue.ci` 且 `alert: true` | 进行中/待验收的需求某提交第一次 CI 失败（与唤醒同一口径），见 [`CI-LINK.md`](CI-LINK.md) |
| `issue.pr_merged` | `issue.linked` 且 `pr.state === 'merged'` | 关联的 PR 已合并 |

### 格式

- `generic`：`{ eventId, type, payload, notice: { heading, issueId, title, state, project, reason, taskId } }`。前三个字段与旧版逐字一致；配了 `secret` 时加 `x-workbench-signature: sha256=<hex HMAC-SHA256(body)>`（与通用入口同一规则）。
- `dingtalk`：`{ msgtype: 'markdown', markdown: { title, text } }`，正文列出需求标题（id）、状态、原因、所属项目，任务事件另列子任务 id。机器人返回 HTTP 200 但 `errcode !== 0` 时记为失败。

### 钉钉加签

配了 `secret` 时：`timestamp` = 当前毫秒时间戳；`sign = urlEncode(base64(HmacSHA256(key = secret, message = timestamp + "\n" + secret)))`；在 webhook URL 后追加 `&timestamp=<timestamp>&sign=<sign>`（URL 没有 `?` 时用 `?`）。`notify.test.js` 用固定时间戳的向量钉死（向量由 Python `hmac` + `base64` + `urllib.parse.quote_plus` 独立算出）。

出处：钉钉开放平台「自定义机器人安全设置」<https://open.dingtalk.com/document/orgapp/customize-robot-security-settings>。本次核实时该页面正文由前端脚本渲染，抓取工具只拿到了标题，**没有读到正文**；算法按社区广泛使用的 [DingtalkChatbot](https://github.com/zhuifengshen/DingtalkChatbot/blob/master/dingtalkchatbot/chatbot.py) 实现核对（`string_to_sign = '{}\n{}'.format(timestamp, secret)`、`hmac.new(secret, string_to_sign, sha256)`、`quote_plus(base64)`），并与此前已知的官方文档描述一致。真实钉钉机器人**未实测**。时间戳与钉钉服务器相差超过 1 小时会被拒（同出处）。

### `secret` 的 `env:` 写法

宿主不展开插件配置里的 `env:`（源码里找不到这类处理），所以由插件的 `resolveSecret()` 在使用时读 `process.env.NAME`。变量不存在或为空 = 无法解析：出站通知**不发**并记诊断（不会降级成不签名发送）；入口签名校验失败（401）。这同时修正了入口：此前 `ingress.generic.secret: 'env:…'` 会被当成字面密钥。

### 失败隔离

- 挂载点：dispatch 消费方，在唤醒闸门之前调用 `notify.onEvent(event, issue)`；它同步返回、内部 `try/catch`，POST 在后台进行，带超时，失败只写 `runtime.status.lastNotifyError`（只含类型、事件 id、主机名，不含 URL 查询串里的 token），**不重试**。
- 同一进程内同一事件只发一次（dispatch 因并发闸门 `retry` 重入时不重复）；进程重启后的重投可能重发一次——尽力而为，不是恰好一次。
- 入口不变：`handleIngress` 仍只归一化 + append；通知只在总线消费侧发生。

## 3. 阻塞分级

- `baton_issue_block({ needs: 'human' | 'agent' })`，默认 `human`。折叠为 `issue.blockedNeeds`（缺省 `'human'`），解除阻塞时清空。
- `needs: 'agent'`：agent 自己能解决的阻塞（例如在等子任务），不发通知；唤醒行为与以前完全一样（人工阻塞仍唤醒 owner）。
- 自动阻塞（续跑/预算/启动重试/任务失败）没有 `needs`，按 `human` 处理并通知。
- 面板（2026-11-30）：验收卡显示 `machineReview` 的结论与批注（通过时标「机器初审已通过，待你终审」），`reviewRequest` 进行中 / 跳过也有一行；受阻详情显示 `blockedNeeds`，「需要我」只收 `human`（缺省按 human）。读的是已有 `getIssue` / `listIssues`，没加 RPC。

## 4. 事件与消费方变化（同步到 `flows.js` / [`FLOWS.md`](FLOWS.md)）

- 新事件 3 个：`issue.review_requested`、`issue.review_skipped`、`issue.machine_reviewed`（本分支 19 → 22；与 master 的 `issue.progress` 合并后为 23）。都不改工作流状态。
- 新触发器 `review`（自动派审，pump 类）：触发器 5 → 6。消费方仍是 5 类，`notify` 的覆盖范围扩大。
- `task.failed` 的生产者加上 `sweep`（任务预算耗尽本来就会发，之前表里漏了）。

## 5. 未验证

- 真实钉钉 webhook（加签、markdown 渲染、限流）。
- 真实 LLM 审查会话的一轮完整闭环（派审 → 审查员重跑命令 → `baton_issue_review`）；只用 stub agent 验证。
- 真实宿主上 `agent.model.current()` / `sessionQuery.readSession()` 的取值路径；只按宿主源码实现并在 stub 上测。
- 面板展示已接入并在隔离真实宿主 + 浏览器里核对过（见 [`PANEL-CLIENT.md`](PANEL-CLIENT.md)「循环信息」）；真实审查员会话产生的 `machineReview` 未在面板上看过（核对用的是 ingress 注入的事件）。
