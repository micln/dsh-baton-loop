# 每条需求可选的独立 git worktree（`worktreeMode`）

2026-11-30 新增。来源：Loop Engineering 规划里「每任务独立 worktree，自动清理；禁改主干」。**可选，默认关闭**：`worktreeMode: 'off'` 时不调用任何 git 命令、需求记录不多任何键、唤醒文案逐字节不变（`plugin-worktree.test.js` 第一条用例钉死）。

代码：`worktree.js`（全部逻辑）；接入点只有 `queue.js` 的 `startIssue()`、`wake.js` 的唤醒文案上下文、`index.js` 的四行装配（构造、`createQueue` 传 `prepareWorktree`、dispatch 后 `worktrees.settle(event)`、`onRetire` 里 `worktrees.cleanup(issueId)`）。

## 旋钮

| 键 | 位置 | 默认 | 说明 |
|---|---|---|---|
| `worktreeMode` | 设置字段（全局 + 项目），`knob(issue, 'worktreeMode')` 读取 | `'off'` | `'off'` / `'per-issue'`；`settings.js` 新增 `kind: 'enum'` 校验，非法值丢弃（项目层即继承） |
| `worktreeBase` | 仅 profile `config` | `''`（= HEAD） | 新分支的起点 ref，开工时解析成 commit |
| `worktreeTimeoutMs` | 仅 profile `config` | `30000` | 单条 git 命令超时（`execFile` 的 `timeout`） |

基准 ref 与超时描述「本机怎么跑 git」，和启动重试三个旋钮一样只认 profile。

**UI 待接入**：`client.js` 会按字段表通用渲染出这一项，但只有兜底控件——标签是原始键名 `worktreeMode`、普通文本框、没有说明文案（`SETTINGS_LABELS` / `SETTINGS_HELP` / 下拉都在 `client.js` 里）。本次按约束不改 `client.js`，所以设置页能填 `off` / `per-issue` 并保存，但下拉、中文标签与说明（「加字段必须同时加说明」）留给下一个改 `client.js` 的负责人。

## 开工（`startIssue`）

开启后，`startIssue()` 在 `createAgent()` **之前**调用 `prepare(issue)`：

1. `git rev-parse --show-toplevel`（cwd = `issue.workspacePath`）。
2. `git rev-parse --git-common-dir` → 往 `<common-dir>/info/exclude` 幂等追加 `.baton/worktrees/`（不带前导 `/`，工作区是仓库子目录时也能匹配）。不改任何受版本管理的文件，`git status` 看不到 worktree。
3. 解析基准：`git rev-parse --verify <worktreeBase || HEAD>^{commit}`。
4. `git worktree list --porcelain`：目标路径已登记且分支是 `baton/<issueId>` → 复用；登记在别的分支 → 失败；目录存在但没登记 → 失败（不覆盖手工目录）。
5. 分支 `baton/<issueId>` 已存在（上一次清理保留的、或上次启动建了 worktree 后建会话失败）→ `git worktree add <path> baton/<id>`，`base` 记 `merge-base`；不存在 → `git worktree add -b baton/<id> <path> <baseSha>`。

位置固定为 `<workspace>/.baton/worktrees/<issueId>`，分支固定为 `baton/<issueId>`（需求 id 已受 `[A-Za-z0-9_-]` 约束，是合法分支名）。所有 git 调用走注入的 `exec(args, { cwd, timeoutMs })`，默认实现是 `node:child_process` 的 `execFile('git', …)`，异步、带超时、`GIT_TERMINAL_PROMPT=0`。

### 失败语义（第 2 点的选择）

- **不是 git 仓库**（`rev-parse` 退出码 128 且 stderr 含 `not a git repository`）→ **降级**：照常开工、不建 worktree，诊断写 `runtime.status.lastWorktree = { issueId, status: 'skipped-not-git', reason, at }`。理由：worktree 要保护的是「主干/默认分支」，非 git 目录没有主干可保护；若按启动失败处理，开了全局 `per-issue` 的实例里所有非 git 项目都会在 3 次后被 blocked，这是配置范围问题，不该让需求停摆。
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

## 已知边界 / 未验证

- 退役被取消（期间来了唤醒）或退役时状态已变，`onRetire` 不触发，不会清理；之后没有补扫。留下的 worktree 需人工 `git worktree remove`。
- 验收后人类评论把需求重开回 `in_progress`（LIFECYCLE「验收后又有新工作」）时不会重建 worktree；文案里的恢复命令依赖 agent 执行。
- 多机共享项目时，另一台机器上的 `worktree` 记录在本机路径下可能不存在：清理记 `missing`，唤醒文案按本机工作区解析路径。
- 面板没有显示 `lastWorktree*` 诊断，只在 `status()` 里。
- 只用 `node --test`（假 exec 单测 + 真实 git 的插件级测试）验证；2026-11-30 `node scripts/host-smoke.mjs` PASS 21/21，但冒烟不开 `per-issue`，只说明默认关闭时宿主装配不受影响。真实宿主里开启后的建/删、真实模型 turn 是否会按文案在 worktree 里干活**未验证**。
