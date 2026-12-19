# 每条需求可选的独立 git worktree（`worktreeMode`）

2026-11-30 新增。来源：Loop Engineering 规划里「每任务独立 worktree，自动清理；禁改主干」。**可选，默认关闭**：`worktreeMode: 'off'` 时不调用任何 git 命令、需求记录不多任何键、唤醒文案逐字节不变（`plugin-worktree.test.js` 第一条用例钉死）。

代码：`worktree.js`（生命周期与动作编排）、`worktree-merge.js`（本地 git 合并/冲突预检）、`worktree-pr.js`（`gh` / `glab` / `gt` 的 PR/MR 查询与操作）；接入点在 `queue.js` 的 `startIssue()`、`wake.js` 的唤醒文案上下文、`index.js` 的装配（构造、`createQueue` 传 `prepareWorktree`、dispatch 后 `worktrees.settle(event)`、`onRetire` 里 `worktrees.cleanup(issueId)`、`api.worktreeStatus`/`api.worktreeAction`、service/wire 的两个 RPC），以及面板详情页的代码合入区域。

## 旋钮

| 键 | 位置 | 默认 | 说明 |
|---|---|---|---|
| `worktreeMode` | 设置字段（全局 + 项目），`knob(issue, 'worktreeMode')` 读取 | `'off'` | `'off'` / `'per-issue'`；`settings.js` 新增 `kind: 'enum'` 校验，非法值丢弃（项目层即继承） |
| `worktreeBase` | 仅 profile `config` | `''`（= HEAD） | 新分支的起点 ref，开工时解析成 commit |
| `worktreeTimeoutMs` | 仅 profile `config` | `30000` | 单条 git 命令超时（`execFile` 的 `timeout`） |

基准 ref 与超时描述「本机怎么跑 git」，和启动重试三个旋钮一样只认 profile。

**UI（2026-11-30 接入）**：设置页是下拉（关闭 / 每需求），带中英文标签与说明；选项来自 `settings()` RPC 字段上的 `options`，旧宿主不带时退回文本框。

## 逐需求开关（2026-12-19）

新建需求抽屉在工作区选择下多一个「创建 worktree」复选框，默认值取所选工作区当前生效的 `worktreeMode`（项目层覆盖全局）。勾选 / 取消会覆盖这一条需求的默认行为：

- 勾选：`issue.created` 带 `useWorktree: true`，`foldIssue` 把 `useWorktree` 存进需求量（`project-files.js` 接受该可选布尔字段）。即便项目设置是 `off`，开工也建 worktree。
- 不勾：`useWorktree: false`。`worktree.prepare` 直接返回 `undefined`，不调用任何 git 命令，不写 `issue.worktree`，唤醒文案也不带 worktree 段落——会话就在工作区目录、当前分支上干活。
- 不带 `useWorktree`（旧记录、旧工具调用、未传该参数的 HTTP/面板调用）：仍按 `knob(issue, 'worktreeMode') === 'per-issue'` 决定，行为与之前完全一致。

`worktree.prepare()` 的判定顺序因此是：`typeof issue.useWorktree === 'boolean'` → 用它；否则 → `worktreeMode === 'per-issue'`。失败语义、回收、合入等后续流程不变，仍只认 `issue.worktree` 是否存在。

**入口**：

- 面板：`workspaceOptions` 的每一项带有效 `worktreeMode`（`queries.js` 通过注入的 `worktreeModeForWorkspace(path)` 读 `knob`），`client.js` 的 `composeWorktreeDefault` / `composeWorktreeChoice` 算默认值与最终取值；切换工作区会清掉显式勾选、跟随新工作区默认；草稿把显式布尔值存进 `COMPOSE_KEY` 的 `worktree` 字段（缺省不写）。
- `createIssue` RPC：第 7 个参数 `useWorktree`（boolean），`wire.js` 与 `client.js` 镜像一致，`service.js` 透传给 `commands-api.createIssue`。**旧宿主降级**：客户端在 `workspaceOptions` 没有 `worktreeMode` 时（旧 host 半）隐藏复选框、继续用 6 参调用；如果 7 参被 `arguments-invalid ... useWorktree` 拒绝，只有选择等于当前工作区默认值时才退回旧的 6 参调用（旧宿主本来就按项目设置走），显式偏离默认时保持抽屉打开并提示 `composeHeldNeedsRestart`，不静默丢选择。
- `baton_issue_create`：可选布尔参数 `worktree`，写入 `issue.created.payload.useWorktree`；MCP 的 `issue_create` 共用同一份 schema。`baton_issue_get` 回显 `useWorktree`（未记录为 `null`）。

未验证边界：只做了离线单测 + 真实 git 的插件级测试，没有在真实宿主面板里手动点复选框；旧宿主（未重启）降级路径是客户端模拟（stub `arguments-invalid`），没有在真实旧宿主上跑过。

## 开工（`startIssue`）

开启后，`startIssue()` 在 `createAgent()` **之前**调用 `prepare(issue)`：

1. `git rev-parse --show-toplevel`（cwd = `issue.workspacePath`）。
2. `git rev-parse --git-common-dir` → 往 `<common-dir>/info/exclude` 幂等追加 `.baton/worktrees/`（不带前导 `/`，工作区是仓库子目录时也能匹配）。不改任何受版本管理的文件，`git status` 看不到 worktree。
3. 解析基准：`git rev-parse --verify <worktreeBase || HEAD>^{commit}`。
4. `git worktree list --porcelain`：目标路径已登记且分支是 `baton/<issueId>` → 复用；登记在别的分支 → 失败；目录存在但没登记 → 失败（不覆盖手工目录）。
5. 分支 `baton/<issueId>` 已存在（上一次清理保留的、或上次启动建了 worktree 后建会话失败）→ `git worktree add <path> baton/<id>`，`base` 记 `merge-base`；不存在 → `git worktree add -b baton/<id> <path> <baseSha>`。

位置固定为 `<workspace>/.baton/worktrees/<issueId>`，分支固定为 `baton/<issueId>`（需求 id 已受 `[A-Za-z0-9_-]` 约束，是合法分支名）。所有 git 调用走注入的 `exec(args, { cwd, timeoutMs })`，默认实现是 `node:child_process` 的 `execFile('git', …)`，异步、带超时、`GIT_TERMINAL_PROMPT=0`，并强制 `LC_ALL=C` / `LANG=C` / `LC_MESSAGES=C`（git 报错固定英文，不随本机 locale 变化）。

### 失败语义（第 2 点的选择）

- **不是 git 仓库**（`rev-parse` 退出码 128，且 stderr 是英文 `not a git repository` 或 zh_CN 的 `不是 Git 仓库`）→ **降级**：照常开工、不建 worktree，诊断写 `runtime.status.lastWorktree = { issueId, status: 'skipped-not-git', reason, at }`。默认 `execGit` 强制 C locale，所以真实 git 始终输出英文；中文匹配是为了不经过 `execGit` 环境、直接注入 `exec` 的调用方。理由：worktree 要保护的是「主干/默认分支」，非 git 目录没有主干可保护；若按启动失败处理，开了全局 `per-issue` 的实例里所有非 git 项目都会在 3 次后被 blocked，这是配置范围问题，不该让需求停摆。
- **git 不可用或任一步失败**（git 不在 PATH、超时、`worktree add` 报错、目录被占用…）→ **抛错，走现有启动失败/退避语义**（LIFECYCLE「启动失败按冷却重试，用尽才 blocked」）：不建会话、需求留在 `ready`、`meta/start:<id>` 计次退避，用尽后自动 blocked 并带上 git 的 stderr。理由：用户明确要求隔离而仓库确实存在，静默退回到在工作区里干活正是「禁改主干」要防的事。
- 建了 worktree 但后面 `createAgent()` 失败：worktree 留着，下次重试按第 4/5 步复用，不会重复建。

## 持久化

`{ path, branch, base }` 作为 `issue.started` 的可选 payload 字段 `worktree` 写入（只在开启且建成时出现），由 `foldIssue` 折叠进需求的 `worktree` 字段（`issue.js` 的 `parseWorktree` 校验三项都是非空字符串）；`project-files.js` 的记录校验接受可选 `worktree` 对象。不新增事件类型；`flows.js` 在 `issue.started` 定义上加 `optionalPayload: ['worktree']`，`flows.test.js` 验证折叠结果和「不带字段时记录不多键」。

- `path` 存**相对工作区**的 `.baton/worktrees/<issueId>`，不是绝对路径：`.baton/issues/*.json` 可能随 git 共享，不应写入本机绝对路径（DATA-MODEL 的隐私边界）。用到时按 `issue.workspacePath` 解析。
- `base` 是 commit sha（复用已有分支时是与基准的 merge-base）。
- 清理后字段保留，作为「这条需求的分支是哪个」的记录；清理结果只记在运行时诊断里，不发事件。

## 会话在哪干活（第 4 点的选择）

**选择：会话 cwd 仍是工作区目录，唤醒文案告诉 agent 去 worktree 路径和分支上工作。**

调研：宿主 `WorkspaceEntity.attachSession()`（`deepseek-harness-src/packages/workspace/workspace/src/entity.ts`）要求会话 header 的 `cwd` realpath 后与工作区路径**完全相等**，否则抛 `its cwd resolves to …`；插件 `workspace-sync.js` 也禁止把子目录注册成工作区。若把 cwd 设成 worktree，会话在侧栏落到「未分组」，而补救办法（注册子目录为工作区）被明令禁止。

权衡：

- cwd = worktree：agent 的相对路径、`bash` 默认目录天然正确；代价是侧栏归组失效、`createAgent` 回退逻辑与 `workspaceSync` 都要特判，且宿主每个 worktree 会被当作独立目录。
- cwd = 工作区（选用）：侧栏归组、预设挂载、存活检测全部不变；worktree 在工作区目录之下，文件沙箱的 workspace-write 范围天然覆盖它。代价是靠文案约束：agent 需要 `cd` 进 worktree 或用 `git -C`，且技术上仍可能改到工作区文件——这是指令层约束，不是强制隔离。

唤醒文案（`wake-message.js` 的 `worktreeLines`）：凡是该需求带 `worktree` 字段的唤醒（开工、续跑、打回、评论…）都追加两行——worktree 的绝对路径、分支、基准短 sha，「所有改动在该目录里做、提交到该分支，禁止直接修改主干/默认分支或会话启动目录里的文件」，以及「目录不存在时先 `git worktree add <path> <branch>` 恢复」。没有 worktree 的需求文案不变。文案在写唤醒意图时由当前需求快照生成，回放比对按字节，所以只在 `issue.started` 改写 `worktree` 时才会变化。

## 清理（第 5 点）

- 触发：dispatch 订阅确认一条 `issue.closed` 或 `issue.reviewed(accept)` 后调用 `worktrees.settle(event)`。若该需求的跟进会话仍被 `session-retire.js` 跟踪（还在跑，会先退役），交给退役完成后的 `onRetire` → `cleanup(issueId)`；否则（提交时已退役、或重启后已无句柄）立即 `cleanup`。
- `cleanup` 只在需求状态是 `accepted` / `closed` 且带 `worktree` 时动手：目录不存在 → `missing`；`git status --porcelain`（含未跟踪文件）非空 → `dirty`，**保留**；干净 → `git worktree remove <path>`（**不加 `--force`**）→ `removed`。分支从不删除。结果写 `runtime.status.lastWorktreeCleanup = { issueId, status, detail?, path, branch, at }`。
- `awaiting_acceptance` 不清理：打回后还要在同一个 worktree 继续改。
- 永不抛出：`settle`/`cleanup` 全部 try/catch，失败写 `runtime.status.lastWorktreeError` + trace（硬约束：宿主不替插件兜异常）。同一需求并发清理用内存集合去重。

## 基础 worktree 生命周期：已知边界 / 未验证

- 退役被取消（期间来了唤醒）或退役时状态已变，`onRetire` 不触发，不会清理；之后没有补扫。留下的 worktree 需人工 `git worktree remove`。
- 验收后人类评论把需求重开回 `in_progress`（LIFECYCLE「验收后又有新工作」）时不会重建 worktree；文案里的恢复命令依赖 agent 执行。
- 多机共享项目时，另一台机器上的 `worktree` 记录在本机路径下可能不存在：清理记 `missing`，唤醒文案按本机工作区解析路径。
- 面板（2026-11-30）在详情头部显示 `worktree.branch`，点击复制相对路径（不做打开目录）。`lastWorktree*` 诊断仍只在 `status()` 里，面板不显示；设置页的 `worktreeMode` 已是下拉。
- 只用 `node --test`（假 exec 单测 + 真实 git 的插件级测试）验证；2026-11-30 `node scripts/host-smoke.mjs` PASS 21/21，但冒烟不开 `per-issue`，只说明默认关闭时宿主装配不受影响。真实宿主里开启后的建/删、真实模型 turn 是否会按文案在 worktree 里干活**未验证**。

## 验收后的手动合入（2026-12-19）

**不做自动合并。** 需求详情页只在带 `worktree` 的需求上显示「代码合入」区域，两个按钮按实时状态启用/禁用：

1. **合并到主分支**：本地把 `baton/<id>` 合入主工作区当前默认分支；默认 squash，仓库不允许 squash 时用 merge commit。冲突、主工作区/worktree 有未提交改动、主工作区不在目标分支、分支不存在、仓库两种方式都不允许，都让按钮变红且禁用，原因是可见文本。
2. **PR/MR 管理**：没有就「创建 PR/MR」——先 `git push --set-upstream <remote> baton/<id>` 再调用平台 CLI；已打开且可合并就「合并 PR/MR」；冲突、CI/评审未满足、草稿、落后主分支、平台未确认可合并，都禁用并显示原因；已合并显示绿色；已关闭未合并可重新创建。GitHub 的 `term` 是 **PR**，GitLab / Gitea 是 **MR**，按钮、链接和提示都使用同一个 `term`，不硬编码 MR。

**状态与 RPC**：`workbench.worktreeStatus(issueId)` 返回 `{ available, accepted, branch, path, local, pr }`；`workbench.worktreeAction(issueId, action)` 的 `action` 是 `merge | create-pr | merge-pr`，返回动作后的同一状态。面板在 `openIssue()` 时加载状态，区域里有「刷新状态」按钮；旧宿主没有这两个 Remote 方法时显示「重启 DSH」，不是空白。

### 目标分支与本地合并

- 目标分支依次解析：`refs/remotes/origin/HEAD`（该本地分支存在时）、本地 `master`、本地 `main`、主工作区当前分支。两个按钮都会显示真实目标分支名。
- 本地合并要求需求状态是 `accepted`（未验收时两个按钮都禁用，文案「验收后可用」）；主工作区必须在目标分支上，且没有已跟踪的未提交改动。未跟踪的 `.baton/` 项目数据不计为 dirty；已跟踪的 `.baton/` 改动仍算 dirty（先提交）。
- 已合并判断：`git merge-base --is-ancestor`（merge commit / 已快进），或目标分支日志里带 `Baton-Loop-Issue: <id>` 且 `Baton-Loop-Head: <当前分支 head>` 的 squash 提交。因此 squash 后不会误报未合并；分支上再来新提交时按钮重新变为可合并。PR/MR 已合并且其 head 与本地分支一致时，本地按钮也显示已合并（原因里提示本地主分支可能需要 pull）。
- 冲突预检用只读的 `git merge-tree --write-tree <target> <branch>`（退出码 1 = 冲突）；失败时才去动工作区。实际执行：
  - squash：`git merge --squash <head>` + 一次 `git commit`，提交信息带 `Baton-Loop-Issue / Head / Branch / Method` trailer；
  - merge commit：`git merge --no-ff --no-edit -m <同 trailer 信息> <head>`。
- 仓库设置通过 `gh repo view --json squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed` / `glab api projects/:id` / `gt repo view --json` 读取：默认 squash；不允许时优先 merge commit；只有 rebase 允许时本地按钮禁用，走 PR/MR。读不到设置时本地默认 squash（无法知道远端规则）。GitHub 的 PR 合并也按 squash → merge → rebase 选；GitLab 在 squash 不允许时省略 `--squash` 走仓库默认；Gitea 设置读不到时先 `--squash`，CLI 明确报 squash 被禁用再退回仓库默认。
- 合并失败（执行期冲突、hook/commit 失败等）会 `git merge --abort` 后 `git reset --hard <原目标 sha>`，把主工作区恢复；因为执行前已要求已跟踪文件干净，不会用 reset 吞掉用户改动。合并成功保留分支，并补跑一次 `cleanup(issueId)`（之前验收时 worktree 脏而留下的 clean 现场会被删掉）。
- `git status --porcelain --untracked-files=all` 的未跟踪 `.baton/` 行被忽略，避免项目存储让按钮永远变红；其他未跟踪文件仍算 dirty。

### PR / MR 发现与操作

- 平台识别：若 `mrWatch` 是 `gh` / `glab` / `gt` 则用它，否则按 git remote 的主机识别；未知自助托管主机按 `gh → glab → gt` 顺序探测列表命令；多个 remote 指向不同已知平台时显示不可用（不猜）。与 MR 自动发现共用 CLI 和 `providerFromRemote` 约定。
- 列表/详情：`gh pr list --head … --state all --json …,mergeable,mergeStateStatus,isDraft` + `gh pr view`；`glab mr list --source-branch … --all --output json` + `glab mr view … --output json`；`gt pr list --head … --json …` + `gt pr view … --json …`。只读列表优先选打开的 PR/MR；没有打开时，已合并的必须 head 匹配当前分支，否则当作新工作可重新创建；再退到已关闭。
- 可合并判断按平台字段保守映射：GitHub `mergeable` + `mergeStateStatus`（CONFLICTING/DIRTY、BLOCKED、BEHIND、DRAFT、UNKNOWN 都会禁用并给原因）；GitLab `detailed_merge_status`/`has_conflicts`；Gitea `mergeable`/`mergeable_state`。`mergeable` 未被平台确认时不启用按钮。
- 打开中的 PR/MR 的 head 与本地 `baton/<id>` head 不一致（有新提交未 push）时禁用，并提示先 push 或 pull，避免合并旧提交。创建前 `git push --set-upstream <origin 或第一个 remote> <branch>`；标题取需求标题，正文带需求 id 和标题；创建/合并成功后通过现有 `issue.linked` 记录更新 `issue.links.prs`（`linkIssue`，`suppressPromotions` + `pumpNow({promote:false})`，不唤醒会话，不改需求状态）。
- 合并 CLI：GitHub `gh pr merge <url> --squash|--merge|--rebase --delete-branch=false --match-head-commit <sha>`；GitLab `glab mr merge <iid> --yes --remove-source-branch=false [--squash] --sha <sha>`；Gitea `gt pr merge <n> --yes --delete-branch=false --squash|--merge|--rebase --match-head-commit <sha>`。`--delete-branch=false` / `--remove-source-branch=false` 保证 `baton/<id>` 记录的分支还在。
- 所有动作有每需求内存串行锁，防止双击并发合并；诊断写 `runtime.status.lastWorktreeAction`，链接更新失败写 `runtime.status.lastWorktreeLinkError`。

### 已知边界 / 未验证（2026-12-19 新增）

- 本地 git 合并（squash、merge commit 回退、冲突、脏工作区、重复 squash、执行失败回滚）用真实 git 测试仓库验证；`gh` / `glab` / `gt` 的创建、合并命令只做了注入 CLI 的离线测试，**没有对真实远端仓库创建或合并过 PR/MR**。`gh` 的 `pr list --json mergeable,mergeStateStatus` 字段与 `gh repo view --json squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed` 已在本机真实 `gh` 上验证可读；Gitea CLI 的 `gt repo view --json allow_*` 字段按 Gitea CLI 源码字段名写入，未装真实 CLI 验证。
- 平台保护规则/CI 门禁/merge queue 等会在点击合并时由平台拒绝，错误直接显示；当前状态查询只映射合并状态字段，不保证覆盖所有远端规则。
- 本地合并的仓库规则读取依赖 provider CLI 可用；没有 remote、未登录或 CLI 缺失时无法知道远端限制，本地合并按 squash 默认执行（PR/MR 按钮显示不可用原因）。
- 真实宿主里的面板操作（按钮点击、旧宿主冷降级）只有客户端单测 + 组件渲染测试；隔离真实宿主冒烟及手工浏览器核对未做。
- 之前的清理边界仍然成立：验收后重开不重建 worktree，多机/删除分支等异常仍按原诊断显示。
