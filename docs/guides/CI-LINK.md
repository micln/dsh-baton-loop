# CI / PR 关联与验收前 CI 门禁（`ci-link.js`）

2026-11-30 新增（分支 `feat/ci-link`）。目的：让「测试/类型/lint 全绿」「PR 已合并」由 CI 机器判定，而不是只靠 agent 自报证据。

代码：`ci-link.js`（归一化、关联、折叠、门禁、dispatch 侧生产者）、`tools-ci.js`（`baton_issue_link`）、`commands-api.js`（`linkIssue` / `ciGapsFor` / `reviewIssue` 门禁）、`ingress-http.js`（GitHub 载荷瘦身）、`policy.js`（`linked` / `ci_quiet` 不唤醒）、`notify.js`（`issue.ci` / `issue.pr_merged`）。测试：`ci-link.test.js`（纯函数）、`plugin-ci-link.test.js`（插件端到端，含真实 HMAC 签名的入口请求）。

## 1. 两段式（不破坏「入口永不唤醒」）

1. **入口只归一化**：`POST /workbench/ingress/github` 收到 `x-github-event` 为 `pull_request` / `check_suite` / `check_run` / `workflow_run` / `status` 的请求时，把正文瘦身成下文的扁平载荷（GitHub 原始正文常超过总线 16 KiB 内联上限），照旧 append 为 `external.received`。其它 GitHub 事件与 `/generic` 的正文照旧原样存。签名校验、幂等键（`x-github-delivery` / `x-request-id`）不变。入口不读需求、不唤醒。
   请求体有硬上限 **256 KiB**（`ingress-http.js` 的 `MAX_INGRESS_BODY_BYTES`）：`content-length` 已超限时直接 413 不读流，流式实际字节超限时立即清空缓存并 413，均不 emit；按字节数（不是字符数）计，超限请求不再无上限占用内存。该上限是常量，不是配置项。
   MR 评论/审查事件（`issue_comment` 仅 PR、`pull_request_review_comment`、`pull_request_review`）由 `mrGithubPayload` 瘦身成 `kind: 'mr_comment'`，见 [`MR-LINK.md`](MR-LINK.md)。
2. **dispatch 侧生产者**：`createCiLink().onEvent` 在 dispatch 里读到 `external.received`，找到所属需求后写一条需求事件：
   - PR → `issue.linked`（`payload.pr = { url, number?, state, branch?, sha? }`）
   - 一次 CI 结果 → `issue.ci`（`payload.run = { name, conclusion, sha?, url? }`，`payload.alert` 见 §5）

   两者都带 `source: 'workbench'`、`causationId` = 外部事件（级联深度 1）、`dedupeKey: ci-link:<外部事件 id>`（重投只写一次）、`bySessionId: 'external:<github|generic>'`、`by: 'ci'`、`via`（命中的关联规则）。都经 `foldIssue` → `foldCiLink` 折叠。关联不上只写诊断 `status.lastCiLink = { linked: false, reason }`，生产失败写 `status.lastCiLinkError`，都不阻塞总线。

## 2. GitHub webhook 要勾选的事件

仓库 Settings → Webhooks：Payload URL 指向 `https://<host>/workbench/ingress/github`，Content type 选 `application/json`，Secret 与插件 `ingress.github.secret` 一致（支持 `env:NAME`）。勾选「Let me select individual events」：

| GitHub 事件 | 映射 | 说明 |
|---|---|---|
| Pull requests | `issue.linked`（另有 MR 新提交审查） | `opened` / `reopened` / `synchronize` / `edited` / `ready_for_review` / `closed`（`merged: true` 记为 `merged`，否则 `closed`）；`synchronize` 带新 head sha，会让 CI 重新从这个提交算起；同一载荷也会被 `mr-link.js` 读取，`opened` / `reopened` / `synchronize` 按 `mrReviewer` 开只读审查会话（独立于 `autoReviewer`），见 [`MR-LINK.md`](MR-LINK.md) |
| Check runs | `issue.ci` | 每个 check 一条；`status != completed` 记为 `pending` |
| Check suites | `issue.ci` | 名称取 `app.name`，链接为提交的 checks 页 |
| Workflow runs | `issue.ci` | GitHub Actions 工作流级结果 |
| Statuses | `issue.ci` | 旧式 commit status（`context` 作名称，`target_url` 作链接） |

结论归一化：`success` / `neutral` / `skipped` / `passed` → success；`failure` / `error` / `timed_out` / `cancelled` / `action_required` / `startup_failure` / `unstable` … → failure；`queued` / `in_progress` / `pending` / `running` … → pending；其它词不认，只记诊断。

## 3. generic 载荷（Codeup、云效、Jenkins 等非 GitHub CI）

`POST /workbench/ingress/generic`（可选 `x-workbench-signature: sha256=<hex HMAC>`），正文直接就是载荷（类型默认 `external.received`）：

```json
{ "kind": "ci", "issueId": "issue-…", "branch": "feature/login", "sha": "9f1c…",
  "conclusion": "failure", "url": "https://ci.example/build/42", "name": "unit-test" }
```

```json
{ "kind": "pr", "branch": "baton/issue-…", "url": "https://codeup.example/mr/7",
  "number": 7, "state": "merged" }
```

- `kind`：`ci` 或 `pr`；其它（或没有）则不是 CI 信号，事件照旧只是 `external.received`。
- `ci`：`conclusion` 必填（词表同 §2），`name` 缺省 `ci`；`issueId` / `branch`（或 `branches: []`）/ `sha` / `url` 可选。
- `pr`：`url` 必填，`state` 为 `open` / `merged` / `closed`（也认 `opened` / `reopened`）；可带 `title` / `body` 供 §4 第 4 条匹配。
- 建议带 `x-request-id` 作幂等键。

## 4. 关联规则（先命中者生效）

1. 载荷显式 `issueId`（generic）；不存在的 id 不关联。
2. 分支名 `baton/<issueId>`（与可选 worktree 的分支约定一致，见 [`WORKTREE.md`](WORKTREE.md)）。GitHub 的分支来自 PR `head.ref`、check 的 `head_branch` 及其 `pull_requests[].head.ref`、status 的 `branches[]`。
3. 已有关联：某个未关闭需求的 `links.prs[]` 里有相同分支 / 相同 head sha / 相同 PR url，或 `ci.sha` 等于这次的 sha。所以 `baton_issue_link` 登记过的分支，后续 CI 自动归到那条需求。2026-12-19 起 url 匹配对任意信号生效（不只 `kind: 'pr'`），因此只带 PR url 的 MR 评论也能匹配到已登记的 PR（见 [`MR-LINK.md`](MR-LINK.md)）。
4. PR 标题、正文或分支名里出现需求 id：完整 id（`issue-<uuid>`，按整词匹配，`baton/issue-…-retry` 这种后缀单词也算）或面板显示的短 id `issue-<前 8 位 hex>`（必须唯一）。已关闭的需求不参与。

同一步命中多条需求视为「有歧义」、都对不上视为「不关联」，两者都只写诊断。

## 5. 需求上的字段（只记账，不改状态、不改 `updatedAt`）

- `links.prs = [{ url, number?, state, branch?, sha?, at }]`：按 url 去重（后到的字段覆盖、缺的保留），最新在后，最多 10 条；`merged` 是终态，不会被后来的 `open` 改回。
- `ci = { sha, conclusion, name, url?, at, runs: [{ name, conclusion, url?, at }], previous: [sha…] }`：
  - 按 sha 汇总：同一提交里同名 check 以最后一次为准；**任一失败 → failure，全部成功 → success，否则 pending**；`name` / `url` 指向第一个失败的 check（没有失败则是最新一条）。
  - 新 sha（新的 CI 结果，或 PR `synchronize` 带来的新 head）开一轮新的 `runs`，旧 sha 进 `previous`（保留 5 个）；之后迟到的旧提交结果直接忽略。不带 sha 的结果并入当前提交。
  - 每轮最多 20 个 check。

## 6. CI 失败的反应：只唤醒一次，从不改状态

- 生产者在写 `issue.ci` 前用 `ciAlert()` 算 `payload.alert`：需求处于 `in_progress` 或 `awaiting_acceptance`，且这次结果让**该提交的汇总第一次变成 failure** 时才是 `true`。同一提交的第二个失败 check、重投、成功、pending、其它状态（池中、待开始、受阻、已验收、已关闭）都是 `false`。
- `policy.js` 的 `NO_WAKE_CASES`：`issue.linked` 一律不唤醒（`link recorded`）；`issue.ci` 除非 `alert: true` 否则不唤醒（`ci_quiet`，用新加的 `unless` 条件表达）。`alert: true` 走 L2 唤醒需求跟进会话（`leadSessionId`，否则创建者）；事件的 `bySessionId` 是 `external:*`，不会被误判成自触发。
- 唤醒文案（`wake-message.js`）带失败的 check 名、短 sha 和链接，并写明「状态不会自动改变，CI 转绿前验收会被门禁拦下」。
- 与既有闸门的关系：唤醒照常经过级联深度（`issue.ci` 深度 1）、静默时段、`perIssueWakeBudget`（计入自动唤醒预算）、并发上限。预算/静默时段拦下就是拦下，不会补发；并发满时同一事件重试，唤醒消息 id 由事件 seq 决定，生产者按外部事件 id 去重，所以**一次失败最多一次唤醒**。被唤醒的会话推送修复后产生的是新的外部事件，不形成总线内循环。
- 已验收 / 已关闭的需求不会因 CI 失败被重新打开。

## 7. 验收前 CI 门禁（`requireCiPass`）

- 设置项 `requireCiPass`：布尔，**默认 `false`**，全局 + 项目两层（`.baton/settings.json` 或 profile `config`），设置页是勾选框（2026-11-30 起；保存请求没带它时 `keepUnlistedSettings` 保留已存值）。关闭时行为与以前完全一致。
- 开启后 `ciGaps(issue, true)`（与 `acceptanceGaps` 并列）在两处生效：
  - `baton_issue_submit`：emit 之前校验，不通过就抛错、不写事件。
  - `reviewIssue(accept)`（工具与面板共用）：同样的缺口。
- 缺口文案：没有任何 check 结果（包括只登记了 PR head）→ `未收到 CI 结果`；汇总 pending → `CI 尚未完成（提交 xxxxxxx）`；failure → `CI 未通过（提交 xxxxxxx）：<check> 失败 <链接>`。
- **面板人工 override 仍可放行**（`reviewIssue(..., override=true)`，记 `acceptanceOverride: true`）；agent 工具不暴露 override。
- 门禁只拦验收，不改状态：提交后 CI 转红，需求停在待验收，人点「通过」会被拦下。

## 8. 手动关联：`baton_issue_link`

`baton_issue_link({ issueId, kind: 'pr', url, branch?, number?, state? })`：agent 开完 PR 后登记（分支不是 `baton/<issueId>` 时尤其需要）。写 `issue.linked`（`source: 'tool'`，`bySessionId` = 调用会话，`via: 'tool'`），像进度记录一样以 `promote: false` 排空、不唤醒任何人。url 必须是 http(s)，`state` 缺省 `open`。

## 9. 通知

`notify.outbound[].events` 可订阅：

- `issue.ci`：只发 `alert: true` 的那条（与唤醒同一口径，一个提交一次），正文是「CI 失败：检查「…」未通过，提交 …：链接」。
- `issue.pr_merged`：`issue.linked` 且 `pr.state === 'merged'` 时发，原因是 PR 链接。（总线事件仍是 `issue.linked`，`issue.pr_merged` 只是通知类型名。）

## 10. 关系模型

`flows.js` 新增触发器 `ci`（CI 关联，pump 类）与事件 `issue.linked`（生产者 `ci` / `agent`）、`issue.ci`（生产者 `ci`），消费方都是状态 / 唤醒 / 通知，均无设计迁移。当次规模变为事件 25、触发器 7；当前总数以 [`FLOWS.md`](FLOWS.md) 为准（现为 29 事件 / 8 触发器，含 MR 联动的 `mr` 触发器）。

## 11. 已验证 / 未验证

- 已验证（离线）：`npm test` 覆盖 §2 每种 GitHub 事件映射、§3 generic 载荷、§4 四条规则与歧义/不匹配、§5 汇总与旧 sha、§6 只唤醒一次与成功不唤醒、§7 门禁开/关/项目层/override、§8 工具、§9 订阅，以及一条用真实 HMAC-SHA256 签名、经插件真实路由 handler 的端到端入口测试（401 / 202 / 重投去重）。
- **未验证**：真实 GitHub webhook 投递（正文字段以 GitHub 文档为准，按其 schema 手写的样本测试）、Codeup / 云效 / Jenkins 的真实回调（需用户在对方流水线里按 §3 拼载荷）、真实 LLM 会话收到 CI 失败唤醒后的行为。面板展示 `links` / `ci`（2026-11-30）已在隔离真实宿主 + 浏览器里用 ingress 注入的 `issue.linked` / `issue.ci` 核对过，见 [`PANEL-CLIENT.md`](PANEL-CLIENT.md)「循环信息」。
