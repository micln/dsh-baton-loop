# MR 联动（`mr-link.js` / `mr-watch.js`）

2026-12-19 新增。目的：把 MR 评论与 MR 新提交接回需求——评论唤醒跟进会话，新提交为 `mrReviewer` 机器人开一个 **fresh 只读代码审查（CR）会话**。同日新增本机 CLI 自动发现（§13）：不配 webhook 时由 `mr-watch.js` 轮询本机已登录的 `gh` / `glab` / `gt`，把发现的 PR 与评论写成同样的 `external.received`。

代码：`mr-link.js`（GitHub 载荷瘦身 `mrGithubPayload`、匹配、`createMrLink` 生产者）、`mr-watch.js`（本机 CLI 轮询自动发现：候选需求、remote→CLI、列表前置校验、评论读取 / 基线 / 分页 / 命名空间、事件 emit 与 `lastMrWatch` 诊断）、`ingress-http.js`（入口调用 `mrGithubPayload`）、`index.js`（dispatch 挂点、装配、boot 启动 / dispose 停止 watcher 并等 `whenIdle()`）、`settings-api.js`（保存设置后 kick 扫描）、`ci-link.js`（复用 `matchIssue` / `signalOf` / `githubPayload`）、`auto-review.js`（复用 `reviewerModel` / `sessionModelKey`）、`wake-message.js`（只读审查收尾指令）、`settings.js` / `plugin-config.js` / `client.js` / `client.dicts.js`（`mrReviewer` / `mrWatch` 设置与面板）。测试：`mr-link.test.js`（纯函数与生产者）、`plugin-mr-link.test.js`（插件端到端，含真实 HMAC 签名的入口请求）、`mr-watch.test.js`（自动发现纯函数、CLI 参数/归一化、前置校验、去重与诊断）、`mr-watch-hardening.test.js`（首扫基线、评论 ID 命名空间、分页、自定义 GitHub host、多 remote 歧义、dispose/`whenIdle()` 等加固）、`plugin-mr-watch.test.js`（自动发现插件端到端、基线、设置保存 kick 与 dispose）。

## 1. 两段式：入口只 append，dispatch 侧生产

与 CI/PR 关联相同，遵守「入口永不直接唤醒」：

1. **入口瘦身**：`POST /workbench/ingress/github` 对 `issue_comment` / `pull_request_review_comment` / `pull_request_review` 调 `mrGithubPayload`，把正文裁成下文扁平的 `mr_comment` 载荷；`pull_request` 仍由 `ci-link.js` 的 `githubPayload` 瘦成 `kind: 'pr'`。两者都只 append 为 `external.received`，入口不读需求、不唤醒。其它 GitHub 事件与非 GitHub 来源照旧原样存。
2. **dispatch 侧生产者**：`index.js` 在普通 dispatch 的闸门之前调用 `mrLink.onEvent(event)`（与 `notify` / `autoReview` / `ciLink` 并列）。它只读 `external.received`：
   - `payload.kind === 'mr_comment'` → 写 `issue.commented`；
   - `payload.kind === 'pr'` 且 action 为 `opened` / `reopened` / `synchronize` → 写 `issue.mr_review_requested`。

   两条都带 `source: 'workbench'`、`causationId` = 外部事件（级联深度 1）、`partition: issue:<id>`、`subject: { kind: 'issue', id }`、`by: 'mr'`、`via: 'mr'`、`automated: true`、`externalEventId`、`bySessionId: 'external:<source>'`（`<source>` 为入口来源，如 `external:github` / `external:generic`）。生产者不抛异常，任何拒绝/失败只写诊断。

   另一条外部事件来源是 `mr-watch.js`（§13）：它只往总线 emit `external.received`（`source: 'mr-watch'`、`partition: 'external:mr-watch'`、`payload.kind` 为 `pr` 或 `mr_comment`），不读需求、不写需求事件、不直接唤醒；下游生产者同样按 `external:<source>` 得到 `bySessionId: 'external:mr-watch'`。

## 2. GitHub webhook 事件映射

仓库 Settings → Webhooks：Payload URL 指向 `https://<host>/workbench/ingress/github`，Content type 选 `application/json`，Secret 与插件 `ingress.github.secret` 一致（支持 `env:NAME`）。勾选「Let me select individual events」：

| GitHub 事件 | 入口产物 | 条件 / 处理的 action | 说明 |
|---|---|---|---|
| `issue_comment` | `kind: 'mr_comment'` | 仅 PR 评论（`issue.pull_request != null`）；action 只接受 `created` / `submitted`（缺省按 `created`） | 评论在 `body.comment`，PR 的 `url` / `number` 取自 `body.issue`；该事件没有 `branch` / `sha` |
| `pull_request_review_comment` | `kind: 'mr_comment'` | action 只接受 `created` / `submitted`（缺省按 `created`） | PR 字段取自 `body.pull_request`（含 `head.ref` / `head.sha`），评论取自 `body.comment` |
| `pull_request_review` | `kind: 'mr_comment'` | action 只接受 `created` / `submitted`（GitHub 发 `submitted`；缺省按 `created`） | PR 字段取自 `body.pull_request`，评论取自 `body.review`；空正文在 dispatch 被跳过 |
| `pull_request` | `kind: 'pr'`（由 `ci-link.githubPayload` 瘦身） | `opened` / `reopened` / `synchronize` 触发审查；`edited` / `ready_for_review` / `closed` 不触发 | 新 head `sha` 来自 `pull_request.head.sha`；`closed` / `merged` 不走 MR 审查 |

action 过滤（dispatch 侧）：

- 评论类只接受 `created` / `submitted`（`COMMENT_ACTIONS`）；`payload.action` 缺失或为空串时按 `created` 处理，其它 action 记诊断 `unsupported-action`。
- 新提交只接受 `opened` / `reopened` / `synchronize`（`PUSH_ACTIONS`）；其它 action 记诊断 `unsupported-action`。
- 新提交还要求 PR 状态为 `open`（`githubPayload` 与 `signalOf` 会把 `opened` / `reopened` 归一成 `open`），否则记 `pr-state`；缺 `sha` 记 `missing-sha`。

瘦身字段（`mrGithubPayload`）：`{ kind: 'mr_comment', githubEvent, action, repository, url?, number?, branch?, sha?, comment }`。`comment = { id?, body?, author?, authorType?, url? }`：正文去掉首尾空白后最多 4000 字符，`author` 取 `user.login`（≤200）、`authorType` 取 `user.type`（≤64）、`url` 取 `html_url`（≤1000）、`id` 数字或字符串（字符串 ≤200）；其余字段各自截断（`repository` 255、`url` 1000、`branch` 255、`sha` 64、`action` 64）。完整 GitHub 正文不落总线。

## 3. generic 载荷

`POST /workbench/ingress/generic`（可选 `x-workbench-signature: sha256=<hex HMAC>`；建议带 `x-request-id` 作幂等键）。`mr_comment` 示例：

```json
{
  "kind": "mr_comment",
  "issueId": "issue-…",
  "url": "https://codeup.example/mr/7",
  "branch": "feat/login",
  "sha": "9f1c…",
  "action": "created",
  "comment": {
    "id": "c-1",
    "body": "请修一下 lint",
    "author": "alice",
    "authorType": "User",
    "url": "https://codeup.example/mr/7#note-1"
  }
}
```

- `issueId` / `url` / `branch`（或 `branches: []`）/ `sha` 均可选，用于 §4 匹配。
- `comment.body` 必填（空串跳过；生产者再截断到 4000 字符）；`comment.id` 可省（缺省用 `url|author|body` 的 SHA-256 前缀 `h-<24 hex>` 作幂等键的一部分与评论 id）；`comment.author` 缺省时 `actor` 记为 `unknown`；`comment.authorType` 为 `Bot` 时跳过；`action` 缺省按 `created`。
- generic 载荷不做入口瘦身，必须自己控制在总线的 16 KiB payload 内联上限内（见 §10）。

`pr` 新提交示例（`synchronize`）：

```json
{
  "kind": "pr",
  "action": "synchronize",
  "issueId": "issue-…",
  "url": "https://codeup.example/mr/7",
  "number": 7,
  "state": "open",
  "branch": "baton/issue-…",
  "sha": "9f1c…",
  "title": "Add login"
}
```

- `action` 必填且为 `opened` / `reopened` / `synchronize`；`url` 必填；`state` 必填且为 `open`（`opened` / `reopened` 也归一成 `open`；`merged` / `closed` 记 `pr-state`）；`sha` 必填。
- `issueId`、`branch` / `branches`、`title`、`body`、`number` 可选；`title` / `body`（截断 4000）参与 §4 第 4 条文本提及匹配。

## 4. 匹配规则（复用 `ci-link.matchIssue`）

按以下顺序先命中者生效：

1. 载荷显式 `issueId`（generic）；
2. 分支名 `baton/<issueId>`（`branch` 或 `branches[]`）；
3. 已关联：某个未关闭需求的 `links.prs[]` 里有相同 `url` / `branch` / `sha`，或 `ci.sha` 等于这次 `sha`。2026-12-19 起 `matchIssue` 的 url 匹配对所有信号生效（此前只认 `kind: 'pr'`），因此只有 MR url 的评论也能匹配到 `issue.linked` 登记过的 PR；
4. 文本里出现需求 id：完整 id（`issue-<uuid>`，整词匹配）或面板短 id `issue-<前 8 位 hex>`（必须唯一）。`mr_comment` 的瘦身载荷没有 `title` / `body`，这一条实际只能来自分支名；`pr` 新提交还会扫 `title` / `body`。

已关闭需求不参与第 3、4 条；第 1 条命中已关闭需求时在后续步骤记 `closed` 跳过。同一步命中多条视为有歧义、都对不上视为不匹配，两者都只写诊断（`no-match`）。注意 GitHub `issue_comment` 不带分支与 sha，若该 PR 从未通过 `pull_request` webhook 或 `baton_issue_link` 关联，评论只靠 url 对不上，会停在 `no-match`。

## 5. MR 评论行为

对 `payload.kind === 'mr_comment'` 的外部事件依次过滤：

1. action 不在 `created` / `submitted` → `unsupported-action`；
2. `comment.authorType === 'Bot'` → `bot-author`；
3. `comment.author` 命中 `ingress.github.ignoreAuthors`（trim 后不区分大小写）→ `ignored-author`；
4. 正文为空 → `empty-body`；
5. 按 §4 匹配不到 / 歧义 → `no-match`；
6. 需求 `closed` → `closed`；
7. 去重键已存在 → `duplicate`。

通过后写 `issue.commented`：

- `payload.issueId`、`payload.comment = { id, actor, body }`（id 转成字符串并截断到 200 字符以符合需求评论的 schema，缺省用内容哈希 `h-<24 hex>`；actor 截断到 200 字符，缺省 `unknown`）、`summary = "MR 评论（评论人：<actor>，MR 链接：<url 或（无）>）：<正文摘录，≤1000 字符>"`，以及 `via: 'mr'`、`externalEventId`、`automated: true`、`by: 'mr'`、`bySessionId: 'external:<source>'`。
- **唤醒**：沿用 `issue.commented` 的 L2 路由，唤醒需求跟进会话（`leadSessionId`，否则 `mainSessionId`）；`bySessionId` 是 `external:*`，不会误判成自触发。GitHub 同一 delivery 重投由入口幂等键拦下；换 delivery id 的同一评论由生产者去重键拦下。
- **accepted 重开**：需求当前为 `accepted` 时，事件额外带 `state: 'in_progress'`，沿用人工评论的 `accepted` → `in_progress` 迁移（`foldIssue`），并再次唤醒跟进会话；其它状态不带 `state`，不改状态。
- **closed 跳过**：已关闭需求不写评论、不写事件、不唤醒。

## 6. MR 新提交行为

对 `payload.kind === 'pr'` 的外部事件：

1. action 必须为 `opened` / `reopened` / `synchronize`，三者都算一次新提交事件；
2. `signalOf` 解析 PR 信号（必须 `state` 为 `open` 且有 `url`，否则 `invalid-pr` / `pr-state`）；`sha` 必须存在（`missing-sha`）；
3. 匹配需求（§4）；未匹配 / 歧义 → `no-match`，已关闭 → `closed`；
4. **只有 `in_progress` / `awaiting_acceptance` 的需求才会派审**，其它状态（`pool` / `ready` / `blocked` / `accepted`）记 `state`；`accepted` 不会因新提交重开或派审；
5. `knob(issue, 'mrReviewer')` 为空串或 `none`（trim 后不区分大小写）→ `disabled`；机器人不存在（`getRole` 找不到）→ `reviewer-missing`，不写事件、不建会话；
6. 幂等键为 `mr-review:<issueId>:<prUrl>:<sha>`：同一 `issueId` + `prUrl` + `sha` 只审一次（预检查 + emit 的 `dedupeKey` 双重保证），换 action 或 delivery id 都不会重复；新的 `sha` 才会再派一次。

通过后的流程：

- 预先生成 `sessionId = session-wb-<uuid>`，先 `bindRole(sessionId, roleId)`（唤醒时据此套机器人提示词与工具策略），再解析模型：复用 `auto-review.js` 的 `reviewerModel(role)`；机器人填了 `model` 且宿主 provider 提供时得到 `selection`（`pinned: true`），写 `meta/sessionModel_<sessionId> = { value: selection }` 把模型钉在该会话上；`selection` 非空时事件 payload 也带 `model`，为空则不带。模型解析抛错记 `reviewer-model` 并回滚绑定/钉模型；`reviewerModel` 返回的 `error`（如 llm 不可用、没有 provider 提供该模型）只写 `runtime.status.lastMrLinkError` 诊断，不阻断建会话，也不钉模型。
- 写 `issue.mr_review_requested`：`payload = { issueId, roleId, sessionId, headSha, prUrl, summary, wake: { mode: 'fresh' }, automated: true, by: 'mr', bySessionId: 'external:<source>', via: 'mr', externalEventId, previousSessionId?, model? }`；`previousSessionId` 是这份需求上一个 `mrReview.sessionId`（新 `sha` 取代旧审查会话时由退役逻辑使用）；`summary` 写明需求 `id`/标题、MR 链接与编号、PR 标题、`sha`、分支，并带只读审查要求。
- **走 fresh wake**：`policy.js` 的 L-target fresh 用预分配的 `sessionId` 新建会话，挂 `wakePreset`、套机器人绑定与模型钉；唤醒文案（`wake-message.js`）在 `summary` 后追加收尾指令：「这是 MR 新提交触发的代码审查，不是验收提交：只读审查；把结论用 `baton_issue_comment`（`issueId=…`，`body=审查结论`）发到需求；不要改代码、不要改状态、不要调用 `baton_issue_review`；不要提交。」
- **记 `mrReview` 但不改状态**：`issue.mr_review_requested` 在 `flows.js` 里只有 `wake` 消费方；`issue.js` 的折叠把 `mrReview = { status: 'requested', roleId, sessionId, headSha, at }` 记在需求快照上（只在 `in_progress` / `awaiting_acceptance` 时生效，**不改 state、不改 `updatedAt`**）。它不是验收提交，也不写 `reviewRequest` / `machineReview`，不调用 `baton_issue_review`，结论只作为需求评论回来。
- **陈旧请求丢弃**：`mrReviewStillWanted(issue, event)` 要求需求仍在 `in_progress` / `awaiting_acceptance` 且 `issue.mrReview.sessionId` / `headSha` 与事件一致；`dispatch` 在决策前、`wake.js` 的 `stillValid` 在创建/复用会话前都会检查，被新 `sha` 取代或需求已 accepted / blocked / closed 的排队请求/重试不会开新会话。
- **审查会话退役**：`session-retire.js` 在新 `issue.mr_review_requested` 落地时退役 `previousSessionId`；审查会话自己发 `issue.commented`（`bySessionId` 等于 `issue.mrReview.sessionId`）后退役；需求 accepted / closed 时也退役当前 MR 审查会话。`issue.submitted`（awaiting_acceptance）不退役它。退役时一并清掉 `meta/sessionModel_<sessionId>` 模型钉。
- emit 返回 `duplicate` / `skipped` / 抛出失败时：回滚 `bindRole(sessionId, null)` 与模型钉 `meta/sessionModel_<sessionId>`，只记诊断（不抛穿 dispatch）。

## 7. 设置 `mrReviewer`

- `settings.js` 的 `SETTINGS_FIELDS`：`key: 'mrReviewer'`、`scope: 'both'`（全局 + 项目，项目层优先）、`kind: 'text'`；`plugin-config.js` 的 `DEFAULTS.mrReviewer = ''`（默认关）。读取统一走 `knob(issue, 'mrReviewer')`：`''` / `none` = 关；否则为机器人 id。可在 `<workspace>/.baton/settings.json` 或 profile `config` 覆盖，面板「设置」页可编辑。
- **面板下拉**：`client.js` 的 `settingsControlKind(field)` 对 `mrReviewer` 返回 `'reviewer'`，与 `autoReviewer` 一样是机器人下拉（第一项「关闭」写 `none`，已不存在的机器人 id 作为额外选项保留），文案在 `client.dicts.js` 的 en/zh 字典。
- **独立于 `autoReviewer`**：`autoReviewer` 管「提交验收后的自动派审」（`issue.review_requested`，结论走 `baton_issue_review`），`mrReviewer` 只管「MR 新提交的只读代码审查」（`issue.mr_review_requested`，结论走 `baton_issue_comment`）。两者互不影响，可填同一或不同机器人；`reviewerDifferentModel` 不参与 MR 审查（MR 审查不做同模型拦截，但机器人有模型时仍会钉模型）。
- **`ingress.github.ignoreAuthors`**：评论作者过滤名单（字符串数组，trim 后不区分大小写）。**只认 profile `config`**（`index.js` 装配时从 `config.ingress.github.ignoreAuthors` 传入），不是 `SETTINGS_FIELDS` 字段、不走 `knob()`、不能写项目 `.baton/settings.json`、也不在面板设置页显示。`user.type === 'Bot'` 的作者无论名单如何都跳过。

```yaml
workbench:
  mrReviewer: verifier            # 机器人 id；'' / none = 关
  ingress:
    github:
      secret: env:WB_GITHUB_SECRET
      ignoreAuthors: [dependabot] # 仅 profile config；不区分大小写
```

## 8. 去重键

| 层 | 键 | 说明 |
|---|---|---|
| 入口 `external.received` | `dedupeKey` 取正文 `dedupeKey`，否则 `x-github-delivery` / `x-request-id` | 同一 delivery 重投由总线判重（`duplicate: true`） |
| MR 评论 → `issue.commented` | `mr-comment:<signal.url ?? issueId>:<commentId>` | `commentId` 为字符串形式的评论 id；generic 无 id 时用 `url|author|body` 的内容哈希 `h-<24 hex>`（换 delivery id 重投仍幂等）。生产者预检查 `dedupe` 表，emit 也带同一键 |
| MR 新提交 → `issue.mr_review_requested` | `mr-review:<issueId>:<prUrl>:<sha>` | 预检查在分配会话前；同一 `sha` 只审一次，新 `sha` 才再派 |
| MR 自动发现 → `external.received`（PR） | `mr-watch:pr:<provider>:<url>:<sha>:<state>:<generation>` | `generation` 在首次发现为 1；`state` / `sha` 变化时 +1 并 emit 一次（同一 sha 的 `open` → `closed` → `open` 也会重新 emit）。同一 provider / URL / sha / state / generation 重投由总线去重 |
| MR 自动发现 → `external.received`（评论） | `mr-watch:comment:<provider>:<url>:<namespaced-id>` | `namespaced-id` 带类别前缀（见 §13.4），避免 Gitea 等平台不同类别的数字 id 冲突；同一评论重投由总线去重；下游仍按自己的 `mr-comment` / `mr-review` 键幂等 |

去重表目前无 retention（与本地总线其它 `dedupe` 记录一样，见 `HARD-CONSTRAINTS.md`），删除会破坏幂等。

`mr-watch` 在 emit 前也会先查 `dedupe` 表并在单轮扫描内去重；相同 sha / 评论的重投再被总线去重与下游生产者去重拦截。

## 9. 诊断

每次 `onEvent` 处理结果写 `runtime.status.lastMrLink`：

- 成功：`{ eventId, at, ok: true, kind: 'mr_comment', outcome: 'commented', issueId, via, commentId, dedupeKey }`，或 `{ …, kind: 'mr_review', outcome: 'review-requested', issueId, via, roleId, sessionId, headSha, prUrl, dedupeKey }`。
- 跳过/失败：`{ eventId, at, ok: false, kind?, reason, detail?, issueId?, dedupeKey? }`。常见 `reason`：`unsupported-action`、`bot-author`、`ignored-author`、`empty-body`、`no-match`、`closed`、`duplicate`、`skipped`、`emit-failed`、`not-a-pr-signal`、`invalid-pr`、`pr-state`、`missing-sha`、`state`、`disabled`、`reviewer-missing`、`reviewer-model`、`error`。
- emit 失败、模型解析失败或顶层异常写 `runtime.status.lastMrLinkError = "<eventId>: <message>"`。
- 生产者的任何失败都不阻塞总线；未匹配、已关闭、被过滤都只是诊断。
- MR 自动发现自己的诊断在 `runtime.status.lastMrWatch` / `lastMrWatchError`，见 §13.7。

## 10. 闸门与预算

- 生产者本身在普通 dispatch 的闸门之前调用；写出的 `issue.commented` / `issue.mr_review_requested` 是普通事件，走之后的 dispatch 与闸门：
  - 级联深度：`causationId` 指向外部事件，深度 +1（默认 `maxDepth` 内）；
  - 静默时段、`perIssueWakeBudget`：按普通唤醒拦截；`bySessionId: 'external:*'` 的唤醒一律不算 `humanWake`（即使评论作者 login 恰为 `human`），`by: 'mr'` 同样不计入人工；成功唤醒后 `budget:<issueId>` +1（被拦下的静默/预算唤醒不计数也不补发）；外部 MR 评论同样消耗自动唤醒预算；
  - `maxConcurrentWakes`：并发满时按普通 dispatch 重试（`retry`），成功后再计预算；唤醒消息 id 仍由事件 seq 决定，生产者幂等键保证不重复派审/评论；
  - 静默/预算拦下就是拦下，**不会补发**，也不会自动重试。
- 审查会话不占机器人并发 `load`，也不进续跑（liveness）；被拦后需求停在原状态，人仍可手动处理。

## 11. 安全

- 入口路由注册为 `auth: 'anonymous'`（不依赖宿主登录态），靠 HMAC 验签：GitHub 用 `x-hub-signature-256`，generic 用 `x-workbench-signature`，对原始请求体做 HMAC-SHA256 常量时间比较；`secret` 支持 `env:NAME`，在调用时解析，解析不到即验签失败（401）。未配置 `secret` 时不验签（既有入口行为）。
- **请求体上限 256 KiB**（`ingress-http.js` 的 `MAX_INGRESS_BODY_BYTES`）：`content-length` 超限直接 413 不读流；流式累计按字节超限立即清空缓存并 413，不 emit。
- **总线 payload 内联上限 16 KiB**（`bus.js` 的 `MAX_PAYLOAD_INLINE = 16 * 1024`，按 JSON 序列化后的字符数）：GitHub 原始大正文在入口瘦身（评论正文 ≤4000，摘要摘录 ≤1000，其余字段截断），单测断言瘦身后的 `mr_comment` / `mr_review_requested` 载荷 < 16 KiB；generic 入口载荷不做入口瘦身，仍受同一上限约束（入口 emit 时超限返回 400 拒绝）；生产者写 `issue.commented` 前会把 generic 评论正文截断到 4000、作者/id 截断到 200，生成的 `issue.mr_review_requested` / `issue.commented` 载荷也受该上限约束。
- 评论正文作为普通文本进入需求评论与唤醒文案，没有额外内容审查；只做类型与长度约束。

## 12. 关系模型

`flows.js`（与 [`FLOWS.md`](FLOWS.md) 同步）：

- 新事件 `issue.mr_review_requested`（生产者 `mr`，消费方只有 `wake`，唤醒 `fresh_reviewer`，无设计迁移、不改状态）；
- `issue.commented` 的生产者加 `mr`（直发列加 MR 联动）；
- 新触发器 `mr`（MR 联动，pump 类）：读落地的 MR 评论或新提交事件，匹配需求后写 `issue.commented` 或 `issue.mr_review_requested`。

规模：事件 28 → 29，触发器 7 → 8。`mr-watch.js`（§13）只产生既有事件类型 `external.received`，不新增事件、触发器或消费方，因此总数不变。

## 13. MR 自动发现（gh/glab/gt）

2026-12-19 新增 `mr-watch.js`。不想配 webhook 时，用本机已登录的 `gh` / `glab` / `gt` CLI 轮询 worktree 需求的 MR，复用既有 `external.received` → `ci-link` / `mr-link` 链路，不需要改 profile 配置，也不需要 webhook 或公网入口。

### 13.1 启用与设置

- 面板「设置」页选择「自动发现关联 MR」（字段 `mrWatch`）：关闭 / 自动（按仓库 remote）/ GitHub（gh）/ GitLab（glab）/ Gitea（gt）。面板保存即写入全局或项目设置层，无需改 profile 配置。
- `mrWatch` 在 `settings.js` 的 `SETTINGS_FIELDS`：`scope: 'both'`（全局 + 项目，项目层优先）、`kind: 'enum'`、`options: ['off', 'auto', 'gh', 'glab', 'gt']`，默认 `off`（`plugin-config.js` 的 `DEFAULTS.mrWatch = 'off'`）。读取统一走 `knob(issue, 'mrWatch')`；profile 的 `config.mrWatch` 也可作为默认值。
- `mrWatchIntervalMs` 是 profile `config`（`DEFAULTS.mrWatchIntervalMs = 60000`，下限 5000ms；非正数/非法值回退 60000），**不是** `SETTINGS_FIELDS`，面板不显示；`mr-watch.js` 启动时按 `Math.max(5000, mrWatchIntervalMs)` 定 `setInterval`。
- 本机需已安装并登录对应 CLI：`gh auth login` / `glab auth login` / `gt auth login`；workspace 需是带对应 remote 的 git 仓库（`auto` 模式靠 remote 选 CLI；显式 `gh` / `glab` / `gt` 直接用对应 CLI，不读 remote）。
- `mrReviewer` 仍是独立的 CR 机器人开关（空 / `none` = 关），与 `mrWatch` 互不影响；自动发现只负责把 MR / 评论事件送进既有链路，是否派审仍由 `mrReviewer` 和需求状态决定。
- webhook 入口仍是可选高级路径（`ingress.github.*` / `ingress.generic.*` 只认 profile config）；不开自动发现时行为完全不变。

```yaml
workbench:
  mrWatch: auto              # off | auto | gh | glab | gt
  mrWatchIntervalMs: 60000   # 仅 profile config；默认 60000，最小 5000
  mrReviewer: verifier       # 关联 MR 新提交的只读审查机器人；'' / none = 关
```

**面板或 profile 均可设置 `mrWatch`；保存过的面板设置（全局 / 项目层）优先于 profile。**

### 13.2 参与扫描的需求与分支

满足以下全部条件的需求参与扫描：

- `state !== 'closed'`；
- `workspacePath` 非空；
- 满足其一：`worktree.branch` 非空；`state` 为 `in_progress` / `awaiting_acceptance`；`state` 为 `accepted` 且 `links.prs` 非空。

分支优先取 `issue.worktree.branch`，否则用 `baton/<issueId>`。所有 git/CLI 命令都以需求所属的 `workspacePath` 为 `cwd`（不是 worktree 目录）。

### 13.3 remote → CLI

`auto` 模式先用 git 读 workspace 的所有 remote，依次尝试：

1. `git remote -v`
2. `git remote get-url origin`
3. `git remote get-url`
4. `git config --get remote.origin.url`

对所有读到的 remote URL 计算 provider 集合（host 规则，小写匹配）：

| remote host | provider |
|---|---|
| `github.com` 或 host 含 `github` | `gh` |
| `gitlab.com` 或 host 含 `gitlab` | `glab` |
| `gitea.com` / `codeberg.org` 或 host 含 `gitea` / `codeberg` | `gt` |
| 其它自建未知 host | 按 `gh` → `glab` → `gt` 顺序探测，第一个列表命令成功且 JSON 可解析的 provider 生效 |

- 出现多个不同已知 provider（如 `origin` 指向 GitHub、`upstream` 指向 Gitea）→ 记录 `ambiguous remotes: conflicting providers …` 诊断并跳过该 workspace（本轮零 emit）。
- 同一 provider 有多个 remote 继续，按该 provider 扫描。
- 没有任何已知 provider（都是未知自建 host）→ 按 `gh` → `glab` → `gt` 探测；前一个 CLI 返回空 stdout 视为失败，不锁死 provider（见 §13.4）。
- 显式设为 `gh` / `glab` / `gt` 时绕过 auto 检测、直接使用对应 CLI，不读 remote。

`gt` 是 `gitea.com/gitea/cli` 的官方新 CLI，旧 `tea` 已被替换；`gt` 的 `head` 字段是分支字符串，`head_sha` 是 head commit。trace 日志里的 remote URL 会做 userinfo 脱敏（`//user:pass@` → `//***@`）。

### 13.4 CLI 命令与字段

列表（每个候选需求一条，cwd = `workspacePath`）：

| provider | 列表命令 |
|---|---|
| `gh` | `gh pr list --head <branch> --state all --limit 30 --json number,url,title,headRefName,headRefOid,state` |
| `glab` | `glab mr list --source-branch <branch> --all --output json` |
| `gt` | `gt pr list --head <branch> --state all -L 30 --no-input --json number,url,title,state,head,head_sha` |

- 归一化字段：`number`、`url`、`state`（`open` / `merged` / `closed`）、`branch`、`sha`、`title`；无 `url` 的行丢弃。
- `state` 归一化：`open` / `opened`（glab 另认 `reopened`）→ `open`，`merged` → `merged`，其它 → `closed`。
- 列表命令的输出必须是 JSON 数组；空 stdout 视为错误（`expected JSON array, got empty output`），只有合法 `[]` 才是成功空列表。未知 host probe 时前一个 CLI 的空 stdout 不再锁死 provider。
- PR 列表 `gh` / `gt` 的 limit 为 30；`glab mr list` 保持 CLI 默认。PR 列表本身不做额外翻页。

评论 / 评审（对每个列表返回的 PR，cwd = `workspacePath`；按 `per_page=100&page=N` / `-L 100 --page N` 从第 1 页起循环，返回少于 100 条即停止，最多 20 页；空类别只请求一页）：

| provider | 读取 |
|---|---|
| `gh` | `gh api repos/<owner>/<repo>/issues/<n>/comments?per_page=100&page=N --hostname <host>`；`.../pulls/<n>/comments?...`；`.../pulls/<n>/reviews?...`（PR URL 解析任意 http(s) host 的 `/<owner>/<repo>/pull/<n>` 或 `/pull/<n>`；短路径的 owner/repo 从 workspace 的 git remote 推导；host 传给 `--hostname`，自建 GitHub Enterprise 也可读评论） |
| `glab` | `glab api projects/:id/merge_requests/<iid>/notes?per_page=100&page=N`（跳过 `system: true` 的便签） |
| `gt` | `gt pr comment list <n> -L 100 --no-input --page N --json id,author,body,created_at`；`gt pr review comments <n> -L 100 --no-input --page N --json id,path,line,body,author`；`gt pr review list <n> -L 100 --no-input --page N --json id,author,state,body` |

- 评论正文统一截断到 4000 字符；去空白后为空的正文跳过。作者字段：gh 取 `user.login` / `user.type`（`authorType`），glab 取 `author`（字符串或对象的 `login` / `username` / `name`），gt 取 `author`。
- **评论 ID 命名空间**：gh / gt 按类别加前缀 `comment:<id>` / `review-comment:<id>` / `review:<id>`，glab 为 `note:<id>`；缺 id 时用 `h-<sha256(author|body) 前 24 hex>` 兜底（同样带类别前缀，如 `comment:h-…`），总长截断到 200 字符。`payload.comment.id` 与 `dedupeKey` 都用带前缀字符串，避免 Gitea review / comment 数字 id 冲突。
- 命令默认 15s 超时、4 MiB 输出缓冲，注入 `GH_PROMPT_DISABLED=1`、`GIT_TERMINAL_PROMPT=0`、`NO_COLOR=1`。

### 13.5 读取前置校验、评论基线与失败语义

- 候选需求按 `workspacePath` + `mrWatch` 模式分组。
- **先列表、后 emit**：进入 emit 之前，先对每个候选需求执行其列表命令；该组所有候选的列表命令都必须成功且输出可解析为 JSON 数组（合法 `[]` = 成功但没有 MR；空 stdout 是错误）。任何一条 remote 检测失败 / 多 provider 歧义 / CLI 不存在 / 未登录 / 命令失败 / 超时 / JSON 畸形 → 该 workspace 本轮零 emit，只写诊断。显式 provider 的命令失败同样整组跳过。
- **评论基线（meta 表）**：每个 PR 用 meta 键 `mrWatchPr_<sha256(provider|url)>` 记录 `{ ids, state, sha, generation }`（path-safe，无冒号）。首次成功读到评论时**只建基线**（记录当前全部评论 id），**不发历史评论事件**（不会唤醒跟进会话或重开 accepted 需求）；之后只有新的评论 id 才 emit。已 accepted 的需求启用自动发现后首扫不重开、不唤醒，新评论到来才唤醒。
- **评论读取失败不推进基线**：任一评论类别或分页失败时，本轮不推进该 PR 的评论基线、也不发任何评论事件（已成功 emit 的 PR link 事件仍保留）；基线维持上一次成功读到的 ids。空正文的新评论记入基线但不 emit。
- 同一 provider + PR URL 的评论在一次扫描内缓存，不重复请求。
- emit 失败只记错误并继续其余工作；`duplicate` / `skipped` 不计入 `links` / `comments`。

### 13.6 轮询与事件流

- watcher 在 boot ready 后 `start()`；dispose 时 `index.js` 先 `stop()`，finish 在关闭 store 前 `await runtime.mrWatch?.whenIdle?.()`（`whenIdle()` 返回当前 in-flight 扫描的 promise）。`stop()` 后 in-flight 不再 emit，也不再记录错误诊断（不产生误报）。
- 默认每 60s 扫描一次，启动时先 kick 一次（`setTimeout 0`）。设置保存（全局或项目）后 `settings-api.js` 可选调用 `kick()` 立即触发扫描（调用失败只写 trace，不影响保存）；kick 遇到 in-flight 时标记 pending，当前扫描结束后补跑一次。
- 扫描只 emit `external.received`，不直接唤醒、不写需求事件：
  - `source: 'mr-watch'`、`type: 'external.received'`、`partition: 'external:mr-watch'`；
  - 下游生产者（`ci-link.js` / `mr-link.js`）把 `external:<source>` 作为 `bySessionId`，因此为 `external:mr-watch`。
- PR 事件：
  - `payload = { kind: 'pr', action: state === 'open' ? 'synchronize' : 'closed', state, url, number, branch, sha, title, issueId }`；
  - `branch` 取自 PR 的 head 分支（缺省回退到扫描分支）；
  - `dedupeKey = mr-watch:pr:<provider>:<url>:<sha>:<state>:<generation>`；首次发现 `generation = 1`；`state` / `sha` 变化时 generation + 1 并 emit 一次（同一 `sha` 的 `open` → `closed` → `open` 也会重新 emit）；
  - open 状态统一写成 `action: 'synchronize'`，首次发现即会被 `ci-link` 登记为 `issue.linked`，并在需求为 `in_progress` / `awaiting_acceptance`、`mrReviewer` 已配置时走 `issue.mr_review_requested` 派一次 fresh 只读审查；`closed` / `merged` 只由 `ci-link` 记录 PR 状态（`mr-link` 不把 `closed` 当新提交审查）。同一 `sha` 的重复扫描由 meta 观测 + 去重键拦下；`state` 变化（如 `open` → `merged`）是新事件。
- 评论事件：
  - `payload = { kind: 'mr_comment', action: 'created', url, branch, sha, issueId, number, comment: { id, body, author?, authorType? } }`（`authorType` 仅在存在时带；`comment.id` 是带命名空间的字符串）；
  - `dedupeKey = mr-watch:comment:<provider>:<url>:<namespaced-id>`；
  - 只有基线之后的新评论 id 才会 emit；由既有 `mr-link` 写 `issue.commented`（唤醒 owner 的跟进会话；需求为 `accepted` 时带 `state: 'in_progress'` 重开；`closed` 跳过；Bot / `ingress.github.ignoreAuthors` 过滤照旧）。
- 相同 `sha` / 评论重投由三重幂等拦截：watcher 的 meta 基线 / `dedupe` 预检查、总线 `dedupeKey`、下游生产者去重（`ci-link:<外部事件 id>`、`mr-comment:<url|issueId>:<commentId>`、`mr-review:<issueId>:<prUrl>:<sha>`）。
- 既有事件与触发器不变：仍是 29 种事件 / 8 类触发器；watcher 只产生 `external.received`，由既有 `ci` / `mr` 触发器消费。

### 13.7 诊断

每次扫描写 `runtime.status.lastMrWatch`：

```json
{ "at": 0, "ok": true, "provider": "gh", "issues": 1, "links": 1, "comments": 2, "errors": [] }
```

- `provider`：本轮最后使用的 provider（未使用 / 失败时为 `null`）；`issues`：参与扫描的需求数；`links` / `comments`：本轮实际被 emit 接收的 PR / 评论数；`errors`：本轮错误列表（每条截断 300 字符）。
- `ok` 仅在 `errors` 为空时为 `true`；评论读取失败也会让 `ok` 为 `false`，即使 PR 事件已经 emit。
- `runtime.status.lastMrWatchError` 记录本条错误；全部成功后清空（`delete`）。`status()` RPC 返回 `runtime.status`，`lastMrWatch` 随之可见；面板没有专门的展示区。

### 13.8 限制与未验证

- **未实测 glab / gt**：真实 glab/gt 的 MR 读取、评论与真实网络分页在本仓库未验证（全部离线 fake `cliExec` 测试）；`gt`（gitea-cli）本机未安装，未实测；PATH 上同名的 `gt` 可能是无关工具，使用前确认安装的是 gitea-cli 的 `gt` 且 PATH 顺序正确。真实 `gh` 仅实测过 list 语法：`gh pr list --head <不存在分支> --state all --limit 10 --json number,url,title,headRefName,headRefOid,state` 返回 `[]`（当时的命令；现实现列表 `--limit 30`），`gh auth status` 已登录；`glab auth status` 显示有已登录的自建 host，但真实 glab MR 读取 / 评论未验证；真实 GitHub MR 列表有结果、评论 / 评审读取与自建 GitHub Enterprise 均未实测。
- **真实宿主未验证**：`node scripts/host-smoke.mjs` 未因本改动通过（当前宿主基线在 `client module /plugins/events` 一步 404 是已知失败，不声称通过）；真实 LLM 审查与真实 webhook 也未验证。
- **分页上限**：评论 / 评审按每类 100 条一页、最多 20 页循环（gh 三类、glab notes、gt comment / review-comment / review 均翻页，空类别只请求一页）；每类最多读取 2000 条，超过 20 页的部分不会读取。PR 列表 `gh` / `gt` 限制 30 条、`glab mr list` 用默认值，PR 列表本身不翻页。每次扫描都会为列表返回的 PR 读取评论（即使 PR 事件本身已去重）。
- **不回写 MR**：只读取 MR 标题、状态、分支、sha 与评论；不调用平台 API 回写评论、审批、标签或状态。审查结论仍只作为需求评论（`baton_issue_comment`）。
- **只读靠提示词 + role 策略**：`mrReviewer` 的只读要求来自 `wake-message.js` 提示词与机器人自身的 `allow` / `deny` 工具策略；插件不额外做工具级只读强制（不 `tools.restrict` 写工具；`bash` 仍可执行）。
- **后台轮询与外部命令**：watcher 的定时器与 `child_process.execFile` 运行在宿主进程内（`unref()` 定时器，dispose 时 `stop()` 清 timer 并等 `whenIdle()`；进行中的子进程不中断），每个命令默认 15s 超时、4 MiB 缓冲；未登录 / 未安装 CLI 会体现为诊断错误而不是崩溃。
- **模式与 host 探测**：`auto` 依赖可读的 git remote；remote 不可读时整组跳过；所有 remote 里出现多个不同已知 provider 时按 ambiguous 诊断跳过（零 emit），同一 provider 的多个 remote 继续。显式模式不校验 remote，命令失败即整组零 emit。未知自建 host 的探测顺序固定为 `gh` → `glab` → `gt`，以第一个列表成功（合法 JSON 数组，空 stdout 不算成功）的 provider 为准（不校验该 PR 是否属于对应平台）。

## 14. 已知限制与未验证

- **MR 审查会话的退役**：按 §6 的三条路径（被新 `sha` 取代、审查会话自己发结论评论、需求 accepted/closed）自动退役；但需求因预算/静默/并发或机器人缺失而没有真正开到会话时没有可退役对象；`issue.blocked` 不主动退役审查会话；`mrReview` 只记最近一次请求，不保留历史审查会话。
- **不写回 MR 平台**：审查结论只作为需求评论（`baton_issue_comment`），没有调用 GitHub / Codeup 等平台 API 回写评论、审批或状态（自动发现也只读，见 §13.8）。
- **webhook 仅 GitHub；其它平台用 generic 或 `gh` / `glab` / `gt` CLI 自动发现**：webhook 没有其它平台专用适配；Codeup / 云效等需按 §3 自行拼 generic 载荷，或按 §13 用本机 CLI 自动发现（`gh` / `glab` / `gt`）。
- **GitHub `issue_comment` 不带 branch / sha**：只能靠已关联 PR 的 url（或 generic 载荷里的 `issueId` / 分支）匹配；PR 未先登记时会 `no-match`。
- **外部评论不算 `humanWake`**：`bySessionId: 'external:*'` 的唤醒不算人工（`payload.comment.actor === 'human'` 也必须 `bySessionId` 不是 `external:*` 才成立），会消耗自动唤醒预算；预算/静默拦下的评论或审查不会补发。
- **只读没有工具级强制**：`issue.mr_review_requested` 的“只读”靠 `wake-message.js` 提示词 + `mrReviewer` 机器人自身的 `allow` / `deny` 工具策略；插件不会替审查会话额外 `tools.restrict` 掉写工具（`bash` 仍可用于 `git diff` / 跑只读检查）。把 `mrReviewer` 指向一个配置了只读策略的机器人更稳妥。
- **审查请求只记 `mrReview`**：不改状态，不设置 `reviewRequest` / `machineReview`，也不触发 `notify` 出站通知；不存在 `/api` 面板单独展示 `mrReview`。
- **未验证**：真实 GitHub webhook 投递（样本与测试按 GitHub schema 手写，仅离线用真实 HMAC 签名经插件路由 handler 验证）、真实 LLM 审查会话（派审 → 重跑/读代码 → `baton_issue_comment` 写结论，仅用 stub agent 验证）、真实宿主上的模型钉/机器人绑定路径；真实 glab / gt 的 MR 读取与评论、真实网络分页、真实 GitHub MR 评论读取未实测（见 §13.8）；`node scripts/host-smoke.mjs` 未因本改动通过（当前宿主基线在 `client module /plugins/events` 一步 404，已知失败，不声称通过）。
- 离线仅实测 `npm test`（725 pass / 0 fail，见 [`VALIDATION.md`](../contributing/VALIDATION.md) 最新条目）。
