# 状态与事件模型（当前实现）

面板「关系」tab 的权威定义。这里描述**机器长什么样**，不是某个项目跑出了多少条事件。代码事实源：

- 状态与状态迁移：`issue.js` 的 `ISSUE_STATES` / `TASK_STATES` / `ISSUE_TRANSITIONS` / `foldIssue` / `foldTask`
- 事件、触发器、消费方、设计迁移：`flows.js`（`EVENT_DEFINITIONS` / `TRIGGERS` / `CONSUMERS` / `ISSUE_FLOW` / `TASK_FLOW`）
- 唤醒分支：`policy.js` 的 `SUBSCRIPTION_CHAIN` / `NO_WAKE_CASES` / `decide`

规模：**状态 12（需求 7 + 子任务 5）· 事件 29 · 触发器 8 · 消费方 5（另有死信兜底）· 设计迁移 16（需求 13 + 子任务 3）**。自动派审与通知的细节见 [`REVIEW-NOTIFY.md`](REVIEW-NOTIFY.md)；CI / PR 关联见 [`CI-LINK.md`](CI-LINK.md)；MR 评论与新提交联动见 [`MR-LINK.md`](MR-LINK.md)。

> 状态文件为容错还接受更多合法迁移（例如 `issue.started` 从 `accepted` 也能落到 `in_progress`），那是重放容错，不是设计流程；本文件与面板只列设计流程。完整合法表见 `ISSUE_TRANSITIONS`。

## 1. 需求状态（7）

| 状态 | 含义 | 标记 |
|---|---|---|
| `pool` 需求池 | 已创建但还没有负责人；自动认领会来认领，创建时选「不分配」则一直停在这里 | 初始；旧名 `open` |
| `ready` 待开始 | 已指派给某个机器人，按该机器人的并发容量排队 | |
| `in_progress` 进行中 | 专属会话正在做；`dev` / `test` 是它内部的阶段，不是独立状态 | 可切阶段 |
| `awaiting_acceptance` 待人验收 | 跟进人（lead 会话）已提交，等待人验收；跟进会话已经结束（只有 `leadSessionId` 能提交） | |
| `accepted` 已验收 | 人已通过验收。**不是终点**：人的新评论、MR 评论或新派单会重新打开 | 可重开 |
| `blocked` 受阻 | 暂停推进，等待人工处理；记录解除后回到哪一步（`resumeState`） | |
| `closed` 已关闭 | 已结束，释放并发槽 | 终态 |

旧数据：`open` 归入 `pool`，`done` 归入 `accepted`（`LEGACY_STATE_ALIASES`）。

## 2. 需求流转（13 条设计迁移）

编号与面板图上的连线编号一致。

| # | 事件 | 从 | 到 | 条件 |
|---|---|---|---|---|
| 1 | `issue.created` | 新建 | `pool` | 创建 |
| 2 | `issue.assigned` | `pool` | `ready` | 指派 |
| 3 | `issue.started` | `ready` | `in_progress` | 队列启动 |
| 4 | `issue.submitted` | `in_progress` | `awaiting_acceptance` | 提交验收 |
| 5 | `issue.reviewed` | `awaiting_acceptance` | `accepted` | 验收通过 |
| 6 | `issue.reviewed` | `awaiting_acceptance` | `in_progress` | 验收打回 |
| 7 | `issue.commented` | `accepted` | `in_progress` | 验收后人工评论 |
| 8 | `task.dispatched` | `accepted` | `in_progress` | 验收后派新任务 |
| 9 | `issue.blocked` | `pool` / `ready` / `in_progress` | `blocked` | 人工阻塞或自动停止 |
| 10 | `issue.unblocked` | `blocked` | `in_progress` | 解除阻塞：回到原步骤 |
| 11 | `issue.unblocked` | `blocked` | `ready` | 解除阻塞：从未开工，回待开始 |
| 12 | `issue.closed` | 任意未关闭状态 | `closed` | 结束需求 |
| 13 | `task.dispatched` | `pool` / `ready` | `in_progress` | 派单即开工 |

```mermaid
stateDiagram-v2
    [*] --> pool: 1 issue.created
    pool --> ready: 2 issue.assigned
    ready --> in_progress: 3 issue.started
    in_progress --> awaiting_acceptance: 4 issue.submitted
    awaiting_acceptance --> accepted: 5 issue.reviewed (accept)
    awaiting_acceptance --> in_progress: 6 issue.reviewed (reject)
    accepted --> in_progress: 7 issue.commented (human / MR) / 8 task.dispatched
    pool --> blocked: 9 issue.blocked
    ready --> blocked: 9 issue.blocked
    in_progress --> blocked: 9 issue.blocked
    blocked --> in_progress: 10 issue.unblocked (resume)
    blocked --> ready: 11 issue.unblocked
    pool --> closed: 12 issue.closed
    ready --> closed: 12
    in_progress --> closed: 12
    blocked --> closed: 12
    awaiting_acceptance --> closed: 12
    accepted --> closed: 12
    pool --> in_progress: 13 task.dispatched
    ready --> in_progress: 13 task.dispatched
    closed --> [*]
```

## 3. 子任务状态（5）

| 状态 | 含义 | 标记 |
|---|---|---|
| `queued` 排队中 | 已派发，等待会话接手 | 初始 |
| `running` 运行中 | 保留；当前没有事件会把子任务推进到这里 | 保留 |
| `done` 已完成 | 完成回执 | 终态 |
| `failed` 失败 | 失败回执 | 终态 |
| `cancelled` 已取消 | 保留；当前没有事件会产生它 | 保留、终态 |

### 子任务流转（3 条）

| # | 事件 | 从 | 到 | 条件 |
|---|---|---|---|---|
| 1 | `task.dispatched` | 新建 | `queued` | 派生子任务 |
| 2 | `task.completed` | `queued` | `done` | 完成回执 |
| 3 | `task.failed` | `queued` | `failed` | 失败回执 |

## 4. 触发器（8）

| id | 名称 | 说明 |
|---|---|---|
| `panel` | 面板 | 人的操作：建单、指派、评论、验收、解除阻塞、结束、改正文 |
| `agent` | Agent 工具 | `baton_*` 工具调用；`baton_bus_emit` 只接受 `external.received` 或自定义（非内置）事件类型，内置生命周期事件必须走对应业务工具 |
| `queue` | 队列泵 | 自动认领、按容量启动、启动重试耗尽后转受阻 |
| `sweep` | 存活巡检 | 心跳巡检：停滞需求 / 子任务在原会话续跑，达上限自动停止 |
| `ingress` | HTTP 入口 | 带签名的 webhook 或脚本；默认类型 `external.received` |
| `review` | 自动派审 | `issue.submitted` 落地后，按 `autoReviewer` 为审查机器人新开会话（`issue.review_requested`）或记录没派出的原因（`issue.review_skipped`） |
| `ci` | CI 关联 | `external.received` 落地后，按 `baton/<id>` 分支、已关联 PR、文中需求 id 找到需求，写 `issue.linked` / `issue.ci`；对不上只记诊断（`ci-link.js`） |
| `mr` | MR 联动 | `external.received` 落地后，MR 评论写 `issue.commented`，关联 MR 的新提交（`opened` / `reopened` / `synchronize`）按 `mrReviewer` 写 `issue.mr_review_requested` 开只读审查会话；对不上或过滤只记诊断（`mr-link.js`） |

## 5. 消费方（5 + 死信）

| id | 名称 | 说明 |
|---|---|---|
| `state` | 状态投影 | **在写入阶段同步执行**：`foldIssue` / `foldTask` 更新 issue 与 task 状态文件 |
| `wake` | 唤醒路由 | `L-target → L0 → L1 → L2 → L3 → L4` 先命中者生效；闸门决定是否真的唤醒 |
| `retire` | 会话退役 | 提交、验收通过或关闭后，结束本插件创建的跟进会话 |
| `notify` | 出站通知 | 按 `notify.outbound[].events` 订阅（缺省只发 `task.completed`）POST 通用 JSON 或钉钉 markdown；`needs: 'agent'` 的阻塞不发；失败只记诊断、不重试、不阻塞总线 |
| `recovery` | 续跑记账 | 记录 `issue.recovery` / `task.recovery` 的尝试次数，供限次与自动停止使用 |
| `dead` | 死信（兜底） | 任一消费连续失败 3 次进入死信，不阻塞后续事件；不算业务消费方 |

```mermaid
flowchart LR
  P[面板] --> W[写入<br/>事件文件 + 状态投影]
  A[Agent 工具] --> W
  Q[队列泵] --> W
  S[存活巡检] --> W
  I[HTTP 入口] --> W
  RV[自动派审] --> W
  CI[CI 关联] --> W
  MR[MR 联动] --> W
  W --> B[本地总线<br/>去重 · 排序 · 游标]
  B --> K[唤醒路由]
  B --> R[会话退役]
  B --> N[出站通知]
  B --> V[续跑记账]
  B -. 3 次失败 .-> D[死信]
```

## 6. 事件（29）

「直发」列只列会**主动**产生该类型的触发点。内置生命周期事件只能由对应业务入口产生；`baton_bus_emit` 与 HTTP ingress 只允许 `external.received` 和自定义（非内置）类型，尝试注入内置事件会被拒绝。

| 事件 | 含义 | 直发 | 消费方 | 唤醒去向 | 状态影响 |
|---|---|---|---|---|---|
| `issue.created` | 建立需求卡，初始进需求池 | 面板 / 工具 / 入口 | 状态 / 唤醒 | 需求跟进会话（创建者不唤醒） | 新建 → `pool` |
| `issue.assigned` | 指派负责人，需求进待开始 | 面板 / 工具 / 队列 | 状态 / 唤醒 | 需求跟进会话 | `pool` → `ready` |
| `issue.started` | 队列为需求创建专属会话并开工（可选 `worktree`、`stage`） | 队列 | 状态 / 唤醒 | 生产者指定的会话 | `ready` → `in_progress`；有阶段时进入第一个阶段 |
| `issue.submitted` | 需求 lead 会话提交验收，跟进会话随后结束（只有 `leadSessionId` 能调用提交工具） | 工具 | 状态 / 唤醒 / 退役 / 通知 | 需求跟进会话（提交者不唤醒） | `in_progress` → `awaiting_acceptance` |
| `issue.reviewed` | 人对已提交需求给出验收结论 | 面板 / 工具 | 状态 / 唤醒 / 退役 / 通知（审查员结论） | 生产者指定的会话（通过不唤醒） | 通过 → `accepted`；打回 → `in_progress`，批注记入 `progress.rejection`（审查员结论另记 `machineReview`） |
| `issue.blocked` | 需求被暂停（人工或自动停止）；`needs` = `human`（默认）/ `agent` | 工具 / 队列 / 巡检 | 状态 / 唤醒 / 通知（`needs: agent` 不发） | 需求跟进会话（自动停不唤醒） | `pool`/`ready`/`in_progress` → `blocked` |
| `issue.unblocked` | 解除阻塞，回到阻塞前的位置 | 面板 / 工具 | 状态 / 唤醒 | 需求跟进会话 | `blocked` → `ready` 或 `in_progress` |
| `issue.recovery` | 巡检发现需求停滞，在原会话继续 | 巡检 | 状态 / 唤醒 / 续跑 | 生产者指定的会话 | 不改状态（有阶段时本阶段轮次 +1） |
| `issue.updated` | 修改标题或正文 | 面板 | 状态 / 唤醒 | 不唤醒 | 不改状态 |
| `issue.progress` | 更新进度记录（试过 / 卡在 / 下一步，见 [`PROGRESS.md`](PROGRESS.md)） | 工具 | 状态 / 唤醒 | 不唤醒 | 不改状态（也不改 `updatedAt`） |
| `issue.relocated` | 迁移需求所属项目（协议事件） | 无 | 状态 / 唤醒 | 不唤醒 | 不改状态 |
| `issue.phase` | 切换开发 / 测试阶段（协议事件） | 无 | 状态 / 唤醒 | 需求跟进会话 | 不改工作流状态 |
| `issue.state_changed` | 外部直接指定一个合法状态（协议事件） | 无 | 状态 / 唤醒 | 需求跟进会话 | 任意合法迁移 |
| `issue.closed` | 结束需求，释放并发槽 | 面板 | 状态 / 唤醒 / 退役 | 不唤醒（需求已关闭） | 任意未关闭 → `closed` |
| `issue.commented` | 追加评论；验收后人工评论或 MR 评论会重开需求 | 面板 / 工具 / MR 联动 | 状态 / 唤醒 | 需求跟进会话（L2：`leadSessionId` / `mainSessionId`） | `accepted` → `in_progress`（人工 / MR 评论带 `state`） |
| `task.dispatched` | 把子任务派给会话 | 工具 | 状态 / 唤醒 | 生产者指定的会话 | 需求 `accepted`/`pool`/`ready` → `in_progress`；子任务 新建 → `queued` |
| `task.completed` | 子任务完成回执 | 工具 | 状态 / 唤醒 / 通知 | 派发者会话 | 子任务 `queued` → `done` |
| `task.failed` | 子任务失败回执 | 工具 / 巡检 | 状态 / 唤醒 / 通知 | 派发者会话 | 子任务 `queued` → `failed` |
| `task.recovery` | 巡检唤醒停滞子任务的原会话 | 巡检 | 唤醒 / 续跑 | 生产者指定的会话 | 不改状态 |
| `issue.review_requested` | 自动派审：为审查机器人新开会话 | 自动派审 | 状态 / 唤醒 | 新开的审查会话 | 不改状态（记 `reviewRequest`） |
| `issue.review_skipped` | 审查员未派出（模型相同 / 取不到 / 机器人不存在） | 自动派审 | 状态 / 唤醒 / 通知 | 不唤醒 | 不改状态（记 `reviewRequest`） |
| `issue.mr_review_requested` | MR 新提交：为 `mrReviewer` 机器人新开只读代码审查会话 | MR 联动 | 唤醒 | 新开的审查会话（fresh） | 不改状态 |
| `issue.machine_reviewed` | 审查员通过，只记机器初审，等人终审 | 工具 | 状态 / 唤醒 / 退役 / 通知 | 不唤醒 | 不改状态（记 `machineReview`） |
| `issue.stage_gate` | 阶段做完，等审查员或人放行（见 [`STAGES.md`](STAGES.md)） | 工具 | 状态 / 唤醒 | 不唤醒 | `in_progress` → `awaiting_acceptance`（记 `stageGate`） |
| `issue.stage_advanced` | 进入下一阶段，带上游产出；换机器人时交给队列 | 工具 / 面板 | 状态 / 唤醒 / 退役 | 放行时唤醒原会话；换机器人不唤醒 | 下一阶段；换机器人 → `ready` |
| `issue.stage_rejected` | 阶段 gate 打回，本阶段计一轮 | 工具 / 面板 | 状态 / 唤醒 / 退役 | 原会话；超过轮次上限不唤醒 | `awaiting_acceptance` → `in_progress` |
| `issue.linked` | 关联 PR（webhook 或 `baton_issue_link`），记 `links.prs` | CI 关联 / 工具 | 状态 / 唤醒 / 通知（`merged` 时发 `issue.pr_merged`） | 不唤醒 | 不改状态（也不改 `updatedAt`） |
| `issue.ci` | 一条 CI 结果，按提交汇总进 `ci` | CI 关联 | 状态 / 唤醒 / 通知（仅 `alert`） | 需求跟进会话，**仅 `alert: true`**（进行中/待验收时某提交第一次失败）；其余不唤醒 | 不改状态（也不改 `updatedAt`） |
| `external.received` | 任意外部事件进入总线（默认类型）；CI / PR 载荷再由 CI 关联转成上面两种 | 入口 | 唤醒 | 命中规则的会话（否则不唤醒） | 不改状态 |

说明：

- **协议事件**：`issue.relocated` / `issue.phase` / `issue.state_changed` 当前没有主动生产者，只由通用入口注入。阶段切换实际由 `issue.commented` 的 `phase` 字段完成。
- **总线保留类型**：`agent.idle` / `wake.decided` / `wake.suppressed` 登记在 `bus.js`，当前没有生产者或消费者，不计入 29。
- **MR 联动不改需求状态**：`issue.mr_review_requested` 只触发 fresh 只读审查，不记 `reviewRequest` / `machineReview`；`issue.commented` 只在需求为 `accepted` 时由 `mr-link.js` 带 `state: 'in_progress'`，沿用人工评论的重开语义，其余状态不变（见 [`MR-LINK.md`](MR-LINK.md)）。
- **MR 自动发现不进关系模型**：`mr-watch.js`（本机 `gh` / `glab` / `gt` CLI 轮询，可选）只 emit 既有 `external.received`（`source: 'mr-watch'`），再由既有 `ci` / `mr` 触发器消费；不新增事件、触发器或消费方，计数仍 **29 事件 / 8 触发器**（见 [`MR-LINK.md`](MR-LINK.md) §13）。
- **状态投影不是总线订阅**：`index.js` 的 `projection` 订阅是兼容占位；真正的投影在 `emit-event.js` 写入项目文件时同步完成。

## 7. 按项目自定义：阶段（2026-11-30）

`flows.js` 的 `buildFlows({ workspace, stages })` 是唯一接缝。项目有 `.baton/stages.json`（见 [`STAGES.md`](STAGES.md)）时，`queries.flows` 把校验后的阶段传进来，返回 `source: 'project'`、`stages` 与 `stageFlow`（`STAGE_FLOW`：阶段在内置状态机上怎么走）；没有或非法时与原来一样 `source: 'builtin'`。阶段迁移不进 `ISSUE_FLOW`（不是所有项目都有），三个阶段事件因此在事件表里没有设计迁移编号。面板已按 `source` 显示「内置 / 项目覆盖」，`stages` / `stageFlow` 的渲染待 `client.js` 接入。仍然没有编辑入口。
