# 交接：worktree 验收后手动合入 + PR/MR 管理（2026-12-19）

> **状态：历史快照（2026-12-19）。** 本文只保留当时的交接记录，不代表现行行为；现行文档见 [docs/README.md](../README.md)，最新验证见 [VALIDATION.md](../contributing/VALIDATION.md)。

分支 `feat/worktree-merge-actions`。基线 `b520c19`。

## 做了什么

用户报：worktree 需求验收通过后，代码好像没有合并到 master。根因：原实现只有开工建 worktree、验收/结束干净时删 worktree（分支 `baton/<id>` 保留），**没有任何合并逻辑**，验收只改需求状态。

按确认后的设计实现「不自动合并，详情页手动两个按钮」：

1. **合并到主分支**（仅 `accepted` 可用）：本地主工作区 merge `baton/<id>`；默认 squash，仓库不允许 squash 时 merge commit；冲突、主工作区/worktree 脏、主工作区不在目标分支、分支缺失、仓库只允许 rebase 等状态红色禁用并显示原因；失败回滚主工作区；成功后保留分支并补跑 worktree cleanup。
2. **PR/MR 管理**：GitHub 显示 **PR**，GitLab/Gitea 显示 **MR**。无 PR/MR 时「创建」（先 push 分支，再调用 `gh`/`glab`/`gt` CLI）；打开且平台确认可合并时「合并」；冲突/CI/评审/草稿/落后主分支等禁用并给原因 + 查看链接；已合并、已关闭、平台/CLI 不可用都有状态。合并后更新已有 `issue.linked`（不唤醒、不改需求状态）。

## 文件与接缝

- `worktree-merge.js`（293 行）：`resolveTargetBranch`、`inspectLocalMerge`、`mergeLocally`；目标分支解析、冲突预检（`git merge-tree --write-tree`，退出码 1 = 冲突）、dirty 检查（忽略未跟踪 `.baton/`）、squash/merge commit、commit trailer `Baton-Loop-Issue/Head/Branch/Method`、失败 `merge --abort` + `reset --hard` 回滚、已合并判断（祖先关系或带匹配 head 的 squash 提交）。
- `worktree-pr.js`（~480 行）：`prTerm`（gh → PR，glab/gt → MR）、`termForUrl`、`resolveProvider`、`listBranchPrs`、`readPrView`、`inspectProviderPr`、`prMergeability`、`readAllowedMethods`、`choosePrMethod`、`createProviderPr`、`mergeProviderPr`。复用 `mr-watch.js` 的 `providerFromRemote` / `execCli`；不新增 CLI 依赖。
- `worktree.js`：`createWorktrees` 新增依赖 `cliExec`（测试注入）与 `linkIssue`（写 `issue.linked`），新增 `status(issueId)` 与 `action(issueId, name)`；`name` 为 `merge` / `create-pr` / `merge-pr`；每需求内存串行锁；写 `runtime.status.lastWorktreeAction` / `lastWorktreeLinkError`。原 `prepare` / `cleanup` / `settle` 行为未改（本地合并成功后会补调 `cleanup(issueId)`）。
- `index.js`：装配上述依赖，`api.worktreeStatus` / `api.worktreeAction`（在 API wrapper 里被跟踪 in-flight）。
- `service.js`：Typert Remote `worktreeStatus(issueId)` / `worktreeAction(issueId, action)`，参数校验，返回状态对象（全 await）。
- `wire.js` + `client.js` 的 `WORKBENCH_SPEC`：新增两个 RPC descriptor（`result: RECORD`），两侧逐字段一致。
- `client.js`：新增 state 字段 `worktreeStatus` / `worktreeStatusFor` / `worktreeStatusLoading` / `worktreeStatusError` / `worktreeUnsupported` / `worktreeBusy`；`openIssue` 加载状态（独立 `worktreeStatusGeneration` 防过期），`loadWorktreeStatus` 可手动刷新；`worktreeView(status,t)` 纯状态映射；`WorktreeMergeSection` 渲染两行按钮/原因/外链/刷新，旧宿主显示「重启 DSH」；`runWorktreeAction` 调 RPC、刷新、设置 notice/error，切需求也重置 `worktreeBusy`。
- `client.dicts.js`：en/zh 全部新 key（`worktreeMergeTitle`、`worktreeMergeLocal`、`worktreeCreatePr` / `worktreeMergePr` 等 `{term}` 模板）；`client.styles.js`：`.wb-merge*` 与 danger/success 按钮 tone。
- `size-limit.test.js`：`client.js` LEGACY 5878 → 6134（+256），注释写明只是本次状态/按钮；`client.dicts.js` 695 行软警告。

## 测试与验证（2026-12-19 本 worktree 实测）

- `npm test` **781 tests / 774 pass / 7 skipped / 0 fail**。
- 新增：`worktree-merge.test.js`（6，真实 git）、`worktree-pr.test.js`（8，注入 CLI）、`worktree-panel.test.js`（5，客户端/字典/渲染/旧宿主）；`plugin-worktree.test.js` 9（原 7 + 本地合并端到端 + GitHub PR 创建/合并端到端）。
- `npm pack --dry-run` **59 files**（含两个新模块）。`node --test size-limit.test.js` 通过。
- 真实 `gh` 只验证过：`gh repo view cli/cli --json squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed` 返回字段、`gh pr list -R cli/cli --state all --limit 1 --json …,mergeable,mergeStateStatus,isDraft` 可解析、`gh pr merge --help` 参数存在。**没有真实创建或合并过远端 PR/MR**。
- `node scripts/host-smoke.mjs`：在当前宿主于 `client module /plugins/events` 返回 HTTP 404，已知基线失败，未取得通过结果；不能声称真实宿主已验证。
- 未验证：真实 `glab`/`gt` 写操作、真实远端保护规则/CI 门禁/merge queue 拒绝、真实浏览器手动点击、真实面板渲染。详见 `docs/contributing/VALIDATION.md` 最新条目与 `docs/guides/WORKTREE.md`「已知边界」。

## 维护注意

- 旧宿主（没有两个新 Remote 方法）**必须**显示「重启 DSH」，不要 catch 泛化错误。
- GitHub 术语是 PR；以后新增文案用 `{term}`，后端原因也拼同一个 `term`，别硬编码 MR。
- 判断已合并不能只用 `merge-base --is-ancestor`：squash 提交后分支 head 不是祖先；依赖我们写的 commit trailer，或链接 PR 已 merged 且 head 匹配。分支有新提交会自然重新可合并。
- 本地合并失败回滚 `reset --hard` 的前提是预检已保证已跟踪文件干净；忽略未跟踪 `.baton/` 但已跟踪 `.baton/` 改动仍算 dirty，别为了省事把 reset 当成无条件的。
- 改 `wire.js` RPC 必须同步 `client.js` 镜像与 `wire-contract.test.js`；`client.js` 行数增长要按实际最终行数更新 `size-limit.test.js` LEGACY，不许预留。
- 当前任务的 worktree（临时开发目录）清理与提交状态见最终回复/分支；勿与主工作区其他会话未提交改动混在一起。
