# 需求进度记录（状态脊柱）

来源：Loop Engineering 规划的「任务状态文件：试过什么、卡在哪、下一步」。目的是让续跑、打回、解除阻塞后被唤醒的 agent 接上一轮的经验，不从零开始。代码在 `progress.js`（纯函数）、`tools-progress.js`（工具定义）、`commands-api.js` 的 `updateProgress`、`wake-message.js` / `wake.js`（唤醒注入）。

## 数据形状

每条需求最多一份 `progress`，存在需求状态文件 `<workspace>/.baton/issues/<id>.json` 的 `record.progress`：

```json
{
  "tried": "试过什么",
  "blocker": "卡在哪",
  "next": "下一步",
  "notes": "可选自由 Markdown",
  "updatedAt": 1764490000000,
  "bySessionId": "session-…",
  "rejection": { "note": "最近一次打回批注", "by": "human", "at": 1764490000000 }
}
```

- 没有记录时字段不存在；读取统一走 `readProgress(issue)`，返回规范化对象或 `null`。手改出来的坏形状（非对象、非字符串字段）按缺失处理，**不**让整份状态文件变成无效（`project-files.js` 的校验未加这一项，故意的）。
- 长度上限（`progress.js` 常量）：`tried` / `blocker` / `next` 各 2000 字符，`notes` 4000，打回批注 2000；超出截断并以 `…[已截断]` 结尾（截断后总长恰好等于上限）。唤醒里的「上次进度」一节整体上限 3000。
- 写入语义：省略 = 保留原值；字符串 = 覆盖（先 trim）；空字符串 = 清空（存 `null`）。至少给一个字段，否则拒绝、不写事件。

## 为什么是 issue 字段 + 事件折叠，而不是独立文件

- **状态文件是事实源**（`DATA-MODEL.md`）：`.baton/issues/<id>.json` 本来就是需求的版本化业务状态，进度是需求状态的一部分。放进同一文件，写入天然复用 `emit-event.js` 的单一路径（intent → 事件文件 → 折叠状态文件 → 本地总线），共享事件、owner 锁、备份与失败隔离全部现成；独立文件要再造一套 kind、校验、外部编辑重读和跨文件一致性，而它们不是跨文件事务。
- 新事件 `issue.progress`（payload 带 `bySessionId`，硬约束 2），由 `issue.js` 的 `foldIssue` 调 `foldProgress` 折叠。事件文件留历史，状态文件是当前值，符合「共享历史不回放成状态」。
- 代价：状态文件变大，上限约 1 万字符量级；面板列表读 `issueView` 不带 `progress`，只有详情（`getIssue`，与 `evidence` 同一开关）带。

## 不推进、不唤醒、不复活

- `policy.js` 的 `NO_WAKE_CASES` 有 `progress`（`issue.progress` → `mode: none`，reason `progress record update`）。`updateProgress` 自己构造 payload，不带 `wake`，所以不会走 L-target。`baton_bus_emit` 不能注入内置的 `issue.progress`（只接受 `external.received` 或自定义类型），所以不能借通用入口绕过这个 no-wake 规则。
- `updateProgress` 照 `addComment`：emit 前 `runtime.suppressPromotions += 1`，之后 `pumpNow({ promote: false })`，所以这次写入触发的泵不会自动认领、按队列启动或续跑停滞需求（硬约束 6 的同一机制）。
- **折叠不改 `state`，也不改需求的 `updatedAt`**（只改 `progress.updatedAt`）。原因：`liveness.js` 用 `issue.blockedAt == null && issue.updatedAt >= gaveUp.at` 判断「人已解除阻塞、可以重新给续跑预算」，`queue.js` 的启动重试同理；进度写入若顶 `updatedAt`，一条已判死但 blocked 还没落地的需求会被当成已解除而复活。停滞冷却也读 `updatedAt`，进度不该推迟或提前续跑。

## 打回批注

决定：**单独记录在 `progress.rejection`，只保留最近一次**，不追加进 `blocker`。

- 不丢信息：`commands-api.reviewIssue` 新增可选 `note`，随 `issue.reviewed` 的 `note` 走：reject 时由 `foldIssue` 用 `rejectionProgress` 存为 `rejection`，accept 时存为需求的 `acceptedNote`（`issueView` / `baton_issue_get` 可读，面板显示「验收批注」）。面板（`service.reviewIssue` 的 `body`）与 `baton_issue_review` 的 `body` 都传 `note`；**不再**先发一条 `issue.commented`，避免在验收前唤醒会话或打回时双唤醒。
- 不重复堆积：每次打回覆盖上一条 `rejection`；`blocker` 是 agent 自己的话，不被验收人改写，也不会每轮叠一段「打回：…」。验收通过不动 `progress`。

## 工具

`baton_progress_update({ issueId, tried?, blocker?, next?, notes? })`，定义在 `tools-progress.js`，由 `tools.js` 末尾注册。返回 `{ issueId, eventId, progress }`。读取走 `baton_issue_get`：返回的 `issue.progress` 是 `readProgress()` 的结果（无记录为 `null`）。

## 唤醒注入

- 带「上次进度」一节的唤醒：`issue.recovery`、`issue.reviewed`（仅打回）、`task.recovery`（取子任务所属需求）、`issue.unblocked`，以及 `issue.started`（重新开工时同样有用）。没有记录（或只有空批注的打回）时不加这一节（`wakeMessageText(event, decision, '')` 与不传第三参数逐字相同）。
- 该节放在 payload 摘要之后、收尾指令之前；内容：试过 / 卡在 / 下一步 / 最近一次打回批注 / 备注，带记录时间与写入会话。
- **冻结**：`wake.js` 在写唤醒 intent 时算出该节并存进 `meta` 的 `wake:<id>.progressNote`，重放时用记录值而不是现算——与机器人提示词同一套规则（`wake-prompt-once.test.js`），否则进度在重放前被改，队列里的消息与重建内容不一致会报 `wake identity collision`。旧 intent 没有该字段，按空串处理。
- 提醒：`issue.started` / `issue.recovery` 与打回文案末尾加一行，要求在关键节点调用 `baton_progress_update`（`progressReminder()`）。

## 测试

`progress.test.js`（截断、patch 校验、折叠不动状态与 `updatedAt`、打回批注只留最新、policy 不唤醒、唤醒节有/无记录与上限、提醒），`plugin-progress.test.js`（落盘到状态文件与事件带 `bySessionId`、`baton_issue_get` 读回、工具校验不写事件、不唤醒、不认领/启动/复活、打回唤醒带进度与批注且冻结进 wake 记录、面板/工具打回路径、解除阻塞有/无记录）。

## 已知边界

- 面板（2026-11-30）在正文下方显示「进度」块（试过 / 卡在 / 下一步 / 备注 + 最近一次打回批注，可折叠），**只读**。不做人工编辑的理由：进度是给被唤醒的 agent 接手用的「状态脊柱」，写入路径是 `issue.progress` 事件（带 `bySessionId`，落项目状态文件，见上文存储决策）；面板写入要么新加一个 RPC + 一个 human 作者语义（谁的「试过」？下次唤醒注入的是人写的还是 agent 写的？），要么借本地存储域——而本地存储域不在这条写入路径上，写进去的东西不会进状态文件、不会进唤醒注入。人要补充信息就写评论，评论会唤醒 agent，由它用 `baton_progress_update` 改进度。`client.dicts.js` 是 chunk，改它不触发热更新，需 `touch client.js`。
- 升级瞬间若有「已写 intent、未确认投递」的 `issue.started` / `issue.recovery` / 打回唤醒，新文案多了提醒行，重放比对会报 identity collision、需人工确认（与任何唤醒文案改动相同的一次性风险）。
