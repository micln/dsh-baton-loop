# 验证状态（dsh-baton-loop）

> **路径说明（2026-12-20 目录重组）：** 本文保留当时的验证记录；文中不带目录的测试/源码文件名（如 `node --test size-limit.test.js`、`client.js`）是重组前的写法。现在测试在 `test/<group>/*.test.js`，源码在 `src/` 分层目录下；命令一律用 `npm test` 或写完整路径。

从 `AGENTS.md` 拆出（2026-11-22，AGENTS.md 已顶到宿主 65536 字节注入预算）。内容与拆分前逐字一致；
结论的时效性以小节标题里的日期为准，最新一条在最上面。**未验证项不要当成已完成。**

**最新一条（优先看）：2026-12-26 Windows 首次启动 workbench 服务不可用修复**

| 项目 | 结果 |
|---|---|
| 根因复现 | 当前 Windows 主机上 `acquireDomainOwner` 必现 `OWNER_ACQUIRE_FAILED`，cause 为目录 `fsync` 的 `EPERM`，并留下 `$DSH_HOME/storages/baton.lock`；当前 desktop profile 的锁内容为 2026-12-20 的残留（pid 已退出），与安装日志时间吻合。修复前宿主 `Config` 中 `include:workbench` 为 `active` 但 `Service "workbench"` 不在目录，符合 `active Service "workbench" is unavailable`。 |
| 单测（Windows） | 全量 `npm test`（`--test-concurrency=4`）：**972 tests / 908 pass / 0 fail / 64 skipped**；其中 54 条为 POSIX-only 的 strict storage / offline migration 测试（`strict-storage.js` 明确拒绝 Windows），其余 10 条为原有跳过。新增/调整：domain-owner 死锁回收与 host 字段、Windows 目录/文件 fsync 降级、项目备份可写句柄、Windows rename 短暂占用有界重试、settings/project-files 故障注入按平台限定、worktree-merge 测试用 `mkdirSync` 替代 POSIX `mkdir -p`。 |
| 单测（Linux/WSL 复核） | 在 Debian WSL + Node v24.11.1 上从 GitHub clone `v0.1.1` 并跑全量：**976 tests / 966 pass / 0 fail / 10 skipped**（10 条为缺少 Typert peer 的原有 skip）。首次 workflow 失败原因是 domain-owner 测试在 POSIX 把 acquire 阶段的目录 fsync 当成 release 故障注入，已改为只在第 2 次目录 fsync（release）注入。 |
| 静态/打包 | `node --check` 通过（`scripts/host-smoke.mjs`、`src/storage/domain-owner.js`、`src/storage/fsync-directory.js`）；`git diff --check` 无输出；`npm pack --dry-run` **70 files**，包含新文件 `src/storage/fsync-directory.js`，不包含 `migration.js` / `strict-import.js`。 |
| 真实宿主冒烟 | `node scripts/host-smoke.mjs --port 0`：`profile`、`plugin add`、`dump-config`、`host start`、`startup log`、`cleanup` 通过；随后停在已知基线 `client module /plugins/events returned HTTP 404`（DSH 0.3.0-rc.5，非本次回归）。脚本现已兼容 Windows 临时目录、`dsh.cmd` 调用与进程树清理。 |
| 隔离真实宿主 RPC | 自建隔离 `DSH_HOME` + 临时 web profile，先写入 0.1.0 形状的残留 `baton.lock`（无 host、pid 已退出），再启动真实宿主：启动成功并回收锁（新锁含 hostname、token 已变），`workbench/status` 返回 `ready:true`、`workbench/listIssues` 返回 `{total:0, items:[]}`，无 `startup-*.log`。 |
| 发布 v0.1.1 | GitHub Actions [run 52037842168](https://github.com/micln/dsh-baton-loop/actions/runs/52037842168) 在 tag `v0.1.1`（commit `16c3779`）上成功完成测试、Publish 与 GitHub Release。官方 registry 上 `dsh-baton-loop@0.1.1` 与 `latest=0.1.1` 已确认；下载的 tarball 含 `src/storage/fsync-directory.js`；provenance 已签名。发布认证因 GitHub immutable OIDC subject claim 暂改为 package-scoped granular token（仓库 secret `NPM_TOKEN`，2027-03-27 到期），细节见 [RELEASE.md](RELEASE.md)。 |
| 本机更新 | 在 desktop profile 执行 `dsh plugin --profile desktop add dsh-baton-loop@0.1.1`：依赖与 `node_modules/dsh-baton-loop/package.json` 均为 `0.1.1`，新 helper 存在；`plugin_manager list_bundles` 显示 `dsh-baton-loop` version/source 为 `0.1.1`、`enabled:true`、workbench row 存在。当前正在运行的 DSH desktop 进程仍加载着旧代码，需完全退出并重新打开再在真实面板验证。 |
| 未验证 / 边界 | 没有在真实浏览器里点击面板复测；本机 desktop 进程尚未重启加载 0.1.1。POSIX 全量测试已在 Debian WSL + Node v24.11.1 复核通过（976/966/0/10），Windows 全量通过（972/908/0/64）；对 POSIX 新增死锁回收（live/foreign/corrupt 仍拒绝）、备份句柄 `r+` 与 rename 兼容封装（POSIX 不重试）。 |

**最新一条（优先看）：2026-12-20 16 项审计修复（master）**

| 项目 | 结果 |
|---|---|
| 单测 | 全量 `npm test`（master，Typert peer 可用）**975 tests / 975 pass / 0 skipped / 0 fail**（新增 `project-recovery.test.js`、`role-model.test.js`、`domain-lock-default.test.js`、`dead-letters.test.js`、`chunk-watch.test.js`；补强 `plugin-auto-review`、`tool-command.integration`、`ingress-http`、`wake-budget`、`policy`、`plugin-roles-wake`、`plugin-settings-restart`、`service`、`bus`、`store-write`、`port-contract`、`strict-runtime.integration`、`role-load`、`events-tab` 等） |
| 静态/打包 | `node --check client.js`、`node --check client.spec.js` 通过；`git diff --check` 无输出；`npm pack --dry-run` **68 files**，含 `raw-events.js`、`client.spec.js`、`migrate-lean.mjs`、`scripts/watch-client-chunks.mjs`，不含只供测试的 `migration.js` / `strict-import.js`；`client.js` 6959 行（LEGACY 7336→6959）、`client.spec.js` 497 行；`client.dicts.js` 787、`client.styles.js` 783（<800） |
| 已由自动化覆盖 | raw 入口拦内置生命周期与 human 预算伪造；旧审查员 tombstone/current reviewRequest/终态守卫；Bus.seq 修复与孤儿 dedupe；项目事件预检与 clean refresh 清除 quarantine；config.rules/when.partition/wake 与 bot.model worker 应用；issue state schema/别名；unblock 预算重置；roleSave 空并发与全局设置清空；role disposer 释放与 boot 补挂；client ErrorBoundary 包装；死信列表/重试（bus/service/wire/API/Events UI 树）；Service↔wire 41 方法契约；默认路径 domain 锁第二实例拒绝；port-contract resume/models/preset scope/http.register；client.spec chunk watcher |
| 未验证 | `node scripts/host-smoke.mjs` 本轮未重跑（此前 DSH 0.3.0-rc.4 已知 `client module /plugins/events` 404 基线）；真实 LLM worker 按 bot.model 运行、真实 webhook、desktop profile、Windows 严格存储、真实浏览器点击死信重试按钮；`strictStoragePath` 仍是可选实验性后端；死信重试会重放该事件之后的事件（wake intent/delivered 幂等兜底）；规则只在 stored `rules` 表为空时播种 |

**最新一条（优先看）：全页面视觉刷新（2026-12-19，分支 `feat/ui-refresh`）**

| 项目 | 结果 |
|---|---|
| 单测 | 全量 `npm test`（master，Typert peer 可用）**944 tests / 944 pass / 0 skipped / 0 fail**（基线 941/933/8，新增 `ui-refresh.test.js` 3 条：自动选中首个启用 bot、已输入草稿不被覆盖、覆盖层 token/规则；worktree 无 node_modules 时 `service.test.js` 8 条 Typert 用例 skip）。同时修复上一轮遗留的过期断言：`service.test.js` 的 legacy `botSave` 返回期望补上 `disabled:false, scope:'global', workspace:''`；`typography` / `detail-head` / `quiet-panel` / `quiet-row` / `session-jump` / `tool-groups` / `wire-misc` / `size-limit` 全绿；`client.js` 7336（LEGACY 7328→7336，+8 行是 `roleDraftOf` 与自动选中）；`client.styles.js` 780 行（<800）；`npm pack --dry-run` 66 files（无新增发布文件） |
| 视觉 | `client.styles.js` 末尾追加「2026-12-19 visual refresh」覆盖层：头部品牌块 + pill 标签轨道、搜索/分段筛选/统一 focus ring、选中行 accent 左边条、详情 19px 标题 + 76ch 正文 + 白卡验收/评论、事件圆角 ledger、设置 900px 居中卡片（3 列字段）、机器人卡片 + CSS 禁用开关、560px 抽屉 + blur 遮罩 + 圆角提示块、150ms 过渡 + reduced-motion。wash/line 由 `TEXT` ink `color-mix` 派生（浅色宿主 `RAISED` 近乎白，第一版提示框背景不可见）。`roleHint` 双语压短。详见 [`HANDOFF`](../handoffs/HANDOFF-2026-12-19-ui-refresh.md) |
| 渲染核对 | 真实宿主（隔离 `DSH_HOME` + 临时 web profile，`dsh-baton-loop` 来自 `feat/ui-refresh` 工作树）由 **headless Chrome + CDP** 加载并截图（检查时桌面会话已锁，ego-browser 的 `Page.captureScreenshot` 15s 超时，故改用 headless；脚本 `.build/` 未入库）。看过的页面：1512×873 的需求列表、需求详情、事件、关系、机器人（自动选中大总管）、设置、新建需求抽屉；1100×820 / 820×820 / 660×780 的需求详情 `scrollWidth === innerWidth` 无横向溢出。数据经 workbench RPC 种子：7 条需求、评论、6 seed bot。计算样式实测：选中 tab 30px 高白底 + 双层 shadow；选中行 `color(srgb .925 .925 .926)` 底 + `inset 3px 0 0 #0f1115`（该浅色主题 brand primary 近黑）；抽屉提示块 padding 10/12。暗色只做了 `.wb-panel` inline token override 的外观 sanity，不是宿主真实暗色主题 |
| 未验证 | 解锁后的真实浏览器里 hover / focus-visible / 抽屉动画 / 按钮点击保存删除禁用（只有 computed style 与静态截图）；宿主真实暗色主题；`node scripts/host-smoke.mjs`（已知 `/plugins/events` 404 基线）。验证中发现宿主会缓存 client chunk：改 `client.*.js` 后必须重启宿主，浏览器刷新不够（曾把未转义单引号的旧 `client.dicts.js` 发给浏览器导致 SyntaxError，重启即恢复） |

**最新一条（优先看）：新建需求可选 worktree（2026-12-19，分支 `feat/issue-worktree-toggle`）**

| 项目 | 结果 |
|---|---|
| 单测 | 全量 `npm test` **941 tests / 933 pass / 8 skipped / 0 fail**（基线 931/923/8，新增 10 个测试）；`worktree.test.js` +2（`useWorktree:true` 在 mode off 下建、`false` 在 per-issue 下零 git 调用）；`plugin-worktree.test.js` +3（真实 git：工具 `worktree:true` 在设置 off 下建；工具 `worktree:false` 在 per-issue 下不建且留在当前分支；`api.createIssue` 双向选择 + `workspaceOptions` 带 `worktreeMode: 'per-issue'`）；`issue.test.js` +1（`useWorktree` 折叠/缺省不出现键）；`wire-criteria.test.js` 参数表 7 项；`wire-refresh-compose.test.js` +3（helper、7 参传值、旧宿主 stub `arguments-invalid ... useWorktree` 默认值降级 6 参 / 显式偏离 `composeHeldNeedsRestart` 保持抽屉）；`compose-drawer.test.js` +1（复选框显隐/默认勾选/显式切换/旧宿主隐藏）；`wire-panel-state.test.js` 草稿 `worktree` 往返；`size-limit.test.js` 通过（`client.js` 7328，LEGACY 同步）；`npm pack --dry-run` 66 files（无新增运行时文件） |
| 行为 | ① `ComposeCard` 工作区下拉后新增「创建 worktree」复选框；默认取所选工作区有效 `worktreeMode`（`workspaceOptions` 每项带 `worktreeMode`，`queries.js` 注入 `worktreeModeForWorkspace(path)` → `knob`）；切换工作区清掉显式勾选、跟随新默认；显式布尔值存 `state.newWorktree` 和草稿 `COMPOSE_KEY.worktree`；旧宿主无 `worktreeMode` 时不显示复选框、继续 6 参调用。② `issue.created.useWorktree`（boolean）折叠到 issue；`worktree.prepare()` 优先用它，`false` 零 git 调用并留在当前分支，`true` 即使项目设置 off 也建；缺省回退 `knob(issue,'worktreeMode')`。③ `createIssue` RPC 第 7 参 `useWorktree`（wire/client 双写）；旧宿主仅当选择等于工作区默认时退回 6 参，显式偏离则 hold。④ `baton_issue_create` 加可选布尔 `worktree`（MCP 共用），`baton_issue_get` 回显 `useWorktree` |
| 未验证 | 真实宿主浏览器手动勾选复选框并创建（只有 stub React 树 + 离线 RPC 测试）；旧宿主降级仅 stub 模拟 gateway 拒绝，未在真实旧 host 半跑；`node scripts/host-smoke.mjs` 未跑（当前宿主基线 `/plugins/events` 404）。详见 [`docs/handoffs/HANDOFF-2026-12-19-issue-worktree-toggle.md`](../handoffs/HANDOFF-2026-12-19-issue-worktree-toggle.md) |

**最新一条（优先看）：项目级机器人、禁用与研发小队预设（2026-12-19，分支 `feat/project-bots`）**

| 项目 | 结果 |
|---|---|
| 单测 | 全量 `npm test` **931 tests / 923 pass / 8 skipped / 0 fail**（上一版 924/916/8，+7 新测试）；新增 `project-bots.test.js` 4 个（`bot-store` 真实临时目录往返/revision 拒绝/坏文件/重复 id、项目级保存读回删除与跨 scope 冲突、禁用对名册/`baton_bot_list`/`baton_issue_create`/`baton_issue_assign` 的影响与恢复、6 人 seed）；`tool-groups.test.js` +2 并改旧的新建按钮/只读 id 断言；`service.test.js` 增 13 参透传/10 参缺省；`wire-contract.test.js` 增 `staleScopeSignature`/`roleScopeChanged`/草稿 scope 持久化；`wire-panel-state.test.js` 的 `readRoleDraft` 断言加 `scope/workspace/disabled`；`plugin-roles-wake.test.js` fresh roster 改 6 个；`size-limit.test.js` 通过（client.js 7244）；`npm pack --dry-run` 66 files（新增 `bot-store.js`） |
| 行为 | ① 「新建机器人」移到机器人列表列底部（sticky，`.wb-role-new`），`RoleBody` 操作条不再有；ID 变 hero 里紧凑的只读行（`.wb-role-idline`），不再占输入框。② 新草稿有归属下拉（系统全局 / 已注册项目），已有机器人只读显示全局或 `项目 · 名称`；列表每行有归属 pill 和「已禁用」pill / `data-disabled`；草稿持久化带 `scope`/`workspace`/`disabled`。③ 项目级机器人写 `<workspace>/.baton/bots.json`（`{version:1,bots:[…]}`，`bot-store.js` 锁/revision/备份/原子替换/回读；`package.json` files 已加）；`refreshProjects` 读 `project.bots`；`listRoles`/`getRole` 合为全局+项目一个注册表并带 `scope/workspaceId/workspaceTitle/workspacePath`；跨 scope/项目重复 id 拒绝。④ 禁用：`disabled` 字段，名册、`baton_bot_list`、settings 选项、autoAssign、指派/建单/派 task、queue 新会话、stage bot/reviewer、autoReview/MR reviewer 都处理；已在进行会话继续，`baton_bot_bind` 仍可绑。⑤ `botSave`/`roleSave` 追加 `disabled, scope, workspace` 三参（13 参），client 旧宿主降级先看 scope 改动再走 10→8 参，`baton_bot_save` 只加 `disabled`。⑥ 首次安装 seed 6 个全局研发小队：steward/pm/architect/developer/tester/verifier（避开 dev/reviewer 预设名） |
| 未验证 | 真实宿主浏览器完整点击流（新建→选项目→保存→刷新→禁用→再指派），UI 只有 stub React 树测试；`host-smoke` 未跑（已知 `/plugins/events` 404 基线）；外部编辑 `.baton/bots.json` 的即时刷新（无文件 watch）；项目级只提供有注册表 `id` 的工作区（issue-only bucket / headless 兜底不提供）；项目级与全局共用一个注册表，不做项目隔离；桌面 profile、真实 LLM 分工未测 |

**最新一条（优先看）：Bot 新建入口与自动 ID（2026-12-19，分支 `feat/bot-new-entry`）**

| 项目 | 结果 |
|---|---|
| 单测 | 全量 `npm test` **924 tests / 916 pass / 8 skipped / 0 fail**（上一版 922/914/8，新增 2）；`tool-groups.test.js` 追加 `newRoleId` 生成/去重与新按钮/只读 id/新草稿 id 两个用例；`wire-contract.test.js` delayed bot deletion 回归空草稿不落盘；`size-limit.test.js` 通过（client.js 7138）；`npm pack --dry-run` 65 files |
| 行为 | ① `newRoleId(roles)` 生成 `bot-`+8 位 base36，按当前名单去重；`newRoleDraft(roles, tools)` 产出带生成 id 的空草稿，用于初始 state、删除后重置、`RoleBody` 空兜底；旧草稿 id 为空时启动补一个。② `RoleBody` 的 id 输入 `readOnly`，不可编辑；底部操作条最前加「新建机器人」按钮（`.wb-role-new`），点击清 `roleId` 并换新草稿。③ `persistRoleDraft` 闸门改为「`name`、`prompt` 都空且 `originalPolicy.id` 为空才跳过」，只带生成 id 的空草稿不落盘。④ 字典加 `roleNew`/`roleIdHint`；`roleEmpty` 提到新建按钮；`baton_bot_save`/`roleSave` 签名不变仍要显式 id |
| 未验证 | 真实宿主浏览器里「新建机器人」→ 填表 → 保存的完整交互（只有 stub React 树测试）；真实保存后 list/assignee 显示；真实 LLM 分工效果 |

**最新一条（优先看）：Bot 名册摘要并回提示词第一行（2026-12-19，分支 `feat/roster-prompt-only`）**

| 项目 | 结果 |
|---|---|
| 单测 | 全量 `npm test` **922 tests / 914 pass / 8 skipped / 0 fail**（上一版 923/915/8，去掉 1 个 description 专属测试）；`bot-roster.test.js` 改断言 prompt 第一行派生 `summary`；`wire-contract.test.js` 回到 10 参（`slice(-2)`）；`wire-panel-state.test.js` 草稿形状恢复；`service.test.js` 去掉第 11 参断言；`size-limit.test.js` 通过（client.js 回到 7089）；`npm pack --dry-run` 65 files |
| 行为 | 去掉 `role.description` 字段、面板能力说明输入、RPC 第 11 参、`staleDescriptionSignature`/`roleDescriptionChanged`；`roleSummary` 取 prompt 第一个非空行（80 字截断加 `…`），`botRosterText` 注入同一条 `workbench:bot-role` section 且签名含整段；`baton_bot_list` 返回派生 `summary` 以及 `mcp/skills/load/running`（`baton_bot_save` 无 description 参数）；种子 prompt 改为「第一行摘要 + 换行 + 完整指令」；RPC 仍 10 参，旧宿主 8 参降级沿用 `staleAccessSignature`/`roleAccessNeedsRestart` |
| 未验证 | 真实 DSH 宿主浏览器与真实 LLM 读名册后的分工效果；`host-smoke` 仍是已知 `/plugins/events` 404 基线 |

**历史条目：Bot 能力说明与跨机器人名册（2026-12-19，分支 `feat/bot-roster`；同日已按用户意见合并回提示词第一行，见上条）**

| 项目 | 结果 |
|---|---|
| 单测 | 全量 `npm test` **923 tests / 915 pass / 8 skipped / 0 fail**（基线 917/909/8，新增 6）；新增 `bot-roster.test.js`（4：名册纯函数/摘要回退/description 往返/list 的 mcp+skills+running）；`role-system-prompt.test.js` 新增跨机器人名册刷新用例并改 5 处 section 断言；`wire-contract.test.js` 第 11 参 + helper；`service.test.js` description 透传；`npm pack --dry-run` 65 files（无新增运行时文件）；`size-limit.test.js` 通过（client.js 7142） |
| 行为 | ① `role.description`（trim，≤200 字；旧机器人为 ''）；面板基本信息新增单行输入；② 每个机器人的 `workbench:bot-role` section = 自己的 prompt + 其他机器人名册（`id（名称）：说明`，空说明回退 prompt 第一行并截 80 字，按 id 排序，不含自己），签名含整段文本；③ `baton_bot_list` 返回 `description/mcp/skills/load/running`（running 只在 `in_progress` 计数）；④ `baton_bot_save`、`botSave`/`roleSave` 第 11 参 `description`，旧宿主 11→10→8 参降级且改过就报重启；⑤ steward/verifier 种子带说明，steward prompt 点名先 `baton_bot_list` 再按能力和余量派单 |
| 未验证 | 真实 DSH 宿主浏览器里的输入框渲染/保存；真实旧宿主网关对 `description` 的错误文案（按 `arguments-invalid: unexpected "..."` 模式）；真实 LLM 读名册后的分工效果；`host-smoke` 仍是已知 `/plugins/events` 404 基线 |

**最新一条（优先看）：上下文简报与提示词注入优化（2026-12-19，已合并 master）**

| 项目 | 结果 |
|---|---|
| 单测 | 全量 `npm test` **915 tests / 915 pass / 0 fail**（2026-12-19 实测）；新增 `wake-brief.test.js`（6）、`issue-get.test.js`（3）、`stage-brief-context.test.js`（6）、`role-system-prompt.test.js`（6：section 注册/替换/解绑/删除/降级/失败可观测 + system prompt 宿主下唤醒不拼提示词）；`wake-prompt-once.test.js` 增 2 例（同一批 pump 两次唤醒只首条带 prompt；intent 冻结 prompt 文本，编辑后重放不撞 identity）；`port-contract.test.js` 增 systemPrompt section 共享契约；`size-limit.test.js` 通过；`npm pack --dry-run` **65 files**（含 `tools-issue.js`） |
| 行为 | ① `issue.started`/`issue.recovery` 简报加 `baton_issue_get` 指引；`payloadBrief` 按类型（summary 优先 / 评论 actor+body / 其他 key:value）摘要，截断带 `…[已截断]` 与指引（不再裸切 JSON/带 bySessionId 噪音）。② `baton_issue_get` 增 `worktree`、`leadSessionId`、`workspaceId/workspaceTitle/workspacePath`、`stageDefs`（有 stage 时）与 `beforeCommentId`/`afterCommentId` 评论游标分页（返回 `hasOlderComments`/`hasNewerComments`/`hasMoreComments`；无游标兼容尾部 N 条）。③ `stageBrief` 多上游时只给最近一个有产出的上游阶段全文、更早仅摘要/省略并带 `baton_issue_get` 指引；收尾指令完整，长度 ≤8000。④ Bot 提示词改注入 agent 作用域 `systemPrompt` section（`workbench:bot-role`，order 450），绑定/保存/解绑/删 bot/agent created 时随 `applyRolePolicy` 重算——保存新提示词无需唤醒即对已绑定会话下一回合生效；旧宿主 `supportsScopedSystemPrompt() === false` 回退首唤醒 user 前缀。⑤ 修重复注入竞态：`rolePrompt_<sessionId>` marker 在 `agent.followup()` 后立即写（不再等 2s settle）；wake 意图冻结 `rolePromptText`。 |
| 未验证 | **真实 DSH 宿主**上 `agent.ctx.get('systemPrompt').section()` 的注册与每回合组装只做了假 DSH 契约 + 假 systemPrompt service 单测，未在真实会话里实测（宿主源码层面 `scope.ctx.systemPrompt.section` 有 scoped 用例）；真实 LLM 对简报/指引的实际遵从度；`node scripts/host-smoke.mjs` 仍为已知 `/plugins/events` 404 基线，未跑通；`desktop` profile 未测 |

**最新一条（优先看）：提交验收只允许需求 lead 会话（2026-12-19，分支 `fix/submit-lead-only`）**

| 项目 | 结果 |
|---|---|
| 单测 | 全量 `npm test` **890 tests / 882 pass / 8 skipped / 0 fail**（基线 889/881/8 + 新增 1）；`node --test size-limit.test.js` 通过；`npm pack --dry-run` 64 files（无新增发布文件） |
| 行为 | `baton_issue_submit` 在 emit 前比较调用会话与 `issue.leadSessionId`：不匹配（子会话、MCP）抛错，不写事件、不改状态；无 lead 会话的需求拒绝提交；不存在的 issue 明确报 `no such issue`。子会话用 `baton_task_complete` 回报，不再替 lead 提交。 |
| 测试 | `plugin-acceptance.test.js` 新增 delegated 提交被拒用例；`plugin-projects-journey.test.js` 的提交改由 lead 会话调用；`tool-command.integration.test.js` 给测试需求挂 lead 会话后再测 submit 的重放/状态守卫 |
| 文档 | AGENTS.md（硬约束 14 + 验证状态）、README 双语、`docs/guides/LIFECYCLE.md`、`docs/guides/FLOWS.md`、`docs/design/P0-SPEC.md`、`docs/guides/MCP.md`、`docs/contributing/HARD-CONSTRAINTS.md` |
| 未验证 | 真实 DSH 宿主上子会话调用 `baton_issue_submit` 被拒后的模型行为（离线 stub 覆盖）；历史数据不做迁移（`submittedBy` 仍保留原始记录） |

**最新一条（优先看）：派发启动失败投影与坏 task 记录（2026-12-19，工作树）**

| 项目 | 结果 |
|---|---|
| 单测 | `node --test dispatch-failure.test.js` 3/3 通过（新增文件）；相关回归 `plugin-task-budget` / `plugin-compose-tasks` / `plugin-session-rollback` / `plugin-recovery` / `dispatch-preset` 37/37 通过；全量 `npm test` **889 tests / 889 pass / 0 fail**（2026-12-19 实测）；`npm pack --dry-run` 64 files |
| 行为 | `task.dispatched` 的 `createAgent`/挂预设失败（会话已回滚）→ `task.failed`（带原因、`notify:true`、稳定 dedupe）+ 原事件 ack，无 queued 残留/死信/残留会话，派发者收到；delivery uncertain 仍 `bus.fail` 重试且任务保持 queued；坏 task（`resume` 报 `session not found`）第一次 sweep 即 `task.failed` + `issue.blocked`，`maxTaskAttempts` 未消耗，重复 sweep 不重发 |
| 未验证 | 真实宿主上的预设挂载失败链路（离线 stub 覆盖）；真实 LLM 会话；`session not found` 之外的宿主 resume 错误文案差异只按现有 host-dsh/host-memory 契约匹配 |

**上一条：worktree 非 git 检测不依赖英文 git 报错（2026-12-19，zh_CN locale）**

| 项目 | 结果 |
|---|---|
| 单测 | `node --test worktree.test.js` **17/17 pass**、`node --test plugin-worktree.test.js` **9/9 pass**（原「per-issue on a workspace that is not a git repository starts without a worktree」在 `LANG=zh_CN.UTF-8` 下通过）；新增 `worktree.test.js` 2 个用例：中文 stderr「致命错误：不是 Git 仓库…」仍降级为 `not-git`，以及 `LC_ALL=zh_CN` 时 `execGit(['rev-parse','--show-toplevel'])` 的 stderr 仍为英文 `not a git repository`（退出码 128） |
| 全量 | `npm test` 888 tests / 887 pass / 1 fail：唯一失败 `wire-misc.test.js`「a narrow list keeps the role name…」来自其他会话未提交的 `client.styles.js` 改动（新增 `@container (max-width:520px){.wb-detail-project,.wb-detail-sep{display:none}}`，测试期望只隐藏 `.wb-role-pills`），与本次无关；`worktree*.test.js` 共 40/40 pass |
| 修复 | `worktree.js` 的 `execGit` 环境强制 `LANG=C` / `LC_ALL=C` / `LC_MESSAGES=C`（真实 git 报错固定英文）；`notARepository` 同时匹配英文与 zh_CN 文案（覆盖不经 `execGit` 环境的注入 `exec`） |

**上一条（优先看）：worktree 验收后手动合入 + PR/MR 管理（2026-12-19，分支 `feat/worktree-merge-actions`）**

| 项目 | 结果 |
|---|---|
| 单测（本 worktree 实测） | `npm test` **781 tests / 774 pass / 7 skipped / 0 fail**（基线 760 + 新增 21：`worktree-merge.test.js` 6 个真实 git 用例、`worktree-pr.test.js` 8 个注入 CLI 用例、`worktree-panel.test.js` 5 个面板/字典用例、`plugin-worktree.test.js` 增加 2 个端到端用例）；`node --test size-limit.test.js` 通过（`client.js` 5878 → 6134 行，LEGACY 同步上调并写明本轮用在哪里；`client.dicts.js` 695 行只触发 >600 软警告） |
| 发布白名单 | `npm pack --dry-run` **59 files**，含新文件 `worktree-merge.js`、`worktree-pr.js` |
| 本地合并覆盖 | 真实 git 临时仓库：squash 单提交 + `Baton-Loop-Issue/Head` trailer；仓库不允许 squash 时 merge commit 双亲；冲突预检禁用且直接执行失败会 `git merge --abort`/`reset --hard` 回滚；worktree 脏、主工作区脏（忽略未跟踪 `.baton/`）、不在目标分支、未验收、分支缺失、只允许 rebase 等状态；分支新提交后重新可合并并再次 squash 成功；插件级 `api.worktreeAction('merge')` 端到端 |
| PR/MR 覆盖 | `worktree-pr.test.js` 用注入 CLI 断言 gh/glab/gt 的 list/view 解析、GitHub 显示 PR 而 GitLab/Gitea 显示 MR、`prMergeability` 的冲突/BLOCKED/BEHIND/DRAFT/UNKNOWN/CI/审批/草稿等映射、仓库合并方式选择（squash → merge → rebase；GitLab 不允许 squash 时走 default；Gitea 明确报 squash 禁用时回退 default）、remote 识别/探测与多平台歧义、创建与合并的完整参数（`--delete-branch=false`、`--remove-source-branch=false`、`--match-head-commit` 等）。插件级用例走完整 GitHub 流程：push 被注入拦截、`gh pr create` 后 `issue.linked` 变为 open、`gh pr merge` 后 link 变 merged 且需求仍 accepted、不唤醒 |
| 面板覆盖 | `worktree-panel.test.js` 钉死 en/zh 全部新文案、`worktreeView` 全状态映射（ready/conflict/dirty/not-on-target/missing/no-method/merged/not-accepted/PR states）、红色禁用按钮、外链、非 worktree 不渲染、旧宿主显示重启提示、`openIssue` 加载 `worktreeStatus`；`wire-contract.test.js` 验证新增 `worktreeStatus` / `worktreeAction` 两侧 descriptor 一致 |
| 真实 CLI / 宿主 | 本机真实 `gh` 实测 `gh repo view cli/cli --json squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed` 返回三个布尔字段、`gh pr list --state all --json …,mergeable,mergeStateStatus,isDraft` 返回可解析 JSON、`gh pr merge --help` 含 `--merge/--rebase/--squash/--match-head-commit/--delete-branch`；未真实创建或合并远端 PR/MR。`node scripts/host-smoke.mjs` 在当前宿主于 `client module /plugins/events` 404（已知基线失败，与本次无关，未取得通过结果） |
| 未验证 | 真实远端 PR/MR 创建、合并、保护规则/CI 门禁/merge queue 拒绝；真实 `glab` / `gt` 写操作（只有注入 CLI 测试；Gitea `repo view --json allow_*` 字段名按 Gitea CLI 源码写入，未实机验证）；真实宿主里的按钮点击与手工浏览器渲染；无 remote / CLI 不可用时的真实降级体验；旧数据里的分支 head 与 squash 记录匹配之外的手工 squash（可能仍显示可合并）；`.baton/` 被 Git 跟踪时主工作区会显示 dirty 并要求先提交 |
| 文档 | 双语 README 的 worktree 段、`docs/guides/WORKTREE.md`、`docs/guides/PANEL-CLIENT.md`、`docs/contributing/HARD-CONSTRAINTS.md`、`docs/WORKSPACE-DEV.md` §8、`docs/contributing/VALIDATION.md`（本文件）同步 |

**最新一条（优先看）：面板静默化第二批（2026-12-19，分支 `feat/quiet-task-list`）**

| 项目 | 结果 |
|---|---|
| 单测 | `npm test` **770 tests / 763 pass / 7 skipped / 0 fail**（基线 764/757 + 6）；新增 `quiet-panel.test.js`（6 个）：DetailMore 默认隐藏/点击展开、ProgressSection 默认折叠且 blocker/rejection 自动展开、groupActivity 常规折叠/异常常显、ViewMenu 选择/关闭、filterToolNames 与 RoleBody 搜索框过滤 + 无匹配、样式与 `more` glyph；`wire-refresh-compose.test.js` 的旧 groupActivity 断言同步改为新语义 |
| 发布白名单 | `npm pack --dry-run` **57 files**（未新增发布文件）；`client.js` 5937 行（LEGACY 按最终行数上调到 5937 并注明内容）、`client.styles.js` 491 行、`client.dicts.js` 691 行（新增 more/less/viewOptions/roleToolsSearch/roleToolsNoMatch 双语） |
| 静态预览（非宿主） | 真实 `client.styles.js` + 手写结构镜像，1512px 截图核对：详情头部收起的常驻项只有状态/负责人/会话 + 右端「更多」；展开后唤醒次数/阶段/worktree/CI 失败/标签/指派/结束需求都在 `.wb-detail-more` 内换行；活动流被拦截决策与评论常显、`details.wb-event-group` 默认关闭；进度默认折叠、有 blocker 的变体带 `open`；`.wb-role-toolsearch` 搜索框显示在工具网格上方；`.wb-viewmenu` 的 `⋯` summary 与展开的「舒适/紧凑」菜单（当前项打勾） |
| 未验证 | 真实宿主里的面板渲染（静态预览不是宿主；host-smoke 已知 404 未跑通）；暗色主题、触屏、真实 React 下 `details`/backdrop/焦点/键盘（单测与预览用 stub React/静态 HTML）；真实数据量的详情头/活动流；view menu 点击 backdrop 在真实浏览器中的命中（样式声明了 z-index） |

**上一条（优先看）：需求行安静化（2026-12-19，分支 `feat/quiet-task-list`）**

| 项目 | 结果 |
|---|---|
| 单测 | `npm test` **764 tests / 757 pass / 7 skipped / 0 fail**；新增 `quiet-row.test.js`（4 个测试）：标题独占第一行、owner 槽在最左、ID 在第二行末尾、未指派控件同槽、隐藏/展开/高亮的 CSS 规则 |
| 发布白名单 | `npm pack --dry-run` **57 files**（未新增发布文件；`client.js` 5878 行未动 LEGACY，`client.styles.js` 478 行） |
| 预览核对（静态，非宿主） | 用真实 `client.styles.js` 与 `core.IssueRow` 渲染 420px 舒适 / 280px 紧凑预览：标题宽=行内宽（386 / 246px）；idle 列表行 ID 宽 0、opacity 0、`pointer-events:none`，未指派行指派控件 opacity 0；行悬停 ID opacity 1 且边框/底色透明，chip 悬停出现 ACCENT 边框 + SURFACE 底；窄栏无空行（每行 59px）；Tab 进入隐藏的 SELECT / ID chip 时 `:focus-within` 展开。`impeccable detect --json client.styles.js` 返回 `[]` |
| 未验证 | 真实宿主里的面板渲染（静态预览不是宿主；`node scripts/host-smoke.mjs` 当前已知失败未跑通）；暗色主题、真实触屏 `(hover:none)` 只按 CSS 断言；280px 紧凑栏下行悬停显示 ID 可能让行高 +28px，待真机确认 |
| 文档 | `README.md`、`README.zh.md`、`AGENTS.md`、`docs/guides/PANEL-CLIENT.md` 同步 |

**最新一条（优先看）：MCP 端点 `/mcp` + 工具改名 `baton_*`（2026-12-19，分支 `feat/mcp-endpoint`**）

| 项目 | 结果 |
|---|---|
| 单测（本 worktree 实测） | `npm test` **788 tests / 781 pass / 7 skipped / 0 fail**；新增 `mcp-http.test.js` 16 个、`plugin-mcp.test.js` 7 个、`tool-names.test.js` 5 个；`node --test size-limit.test.js` 通过（`client.js` 5877 行，未上调 LEGACY；`mcp-http.js` 314 行、`tool-names.js` 41 行） |
| 发布白名单 | `npm pack --dry-run` **59 files**（新增 `mcp-http.js`、`tool-names.js`；`docs/` 不进包） |
| 覆盖 | **命名**：19 个 DSH 工具 `wb_*` → `baton_*`（`tools.js` + 三个 tools-*.js）；角色 `allow`/`deny` 读取/保存时把旧 `wb_*` → `baton_*`、`wb_role_*` → `baton_bot_*`（`tool-names.test.js`；`plugin-mcp.test.js` 从旧存储 role 读回归一化名，`client.js` 别名同逻辑保留旧草稿兼容）。**MCP**：`/mcp` 无状态 Streamable HTTP JSON-RPC（initialize / notifications→202 / ping / tools/list / tools/call；未知方法 -32601；非法 JSON→400 -32700；非法信封/batch→400 -32600；参数按 JSON-Schema 子集校验→-32602；tool 抛错→result.isError）；Bearer token 常量时间比较、401 + `WWW-Authenticate`、Origin 校验 403、GET/DELETE 405、1 MiB 体限 413；`?cwd=` > `mcp.cwd` > `config.cwd`；`setupMcp` 无 token → `not-configured`、无 webServer → `unavailable`、`env:NAME` 启动时解析。**同源**：`buildTools(api)` 同时供 `registerTools` 与 MCP，MCP 工具名去 `baton_` 前缀（`issue_create` 等 19 个），inputSchema = `parameters`，输出走 `output.render`。**外部 actor**：`exec.external = { actorId: 'mcp', cwd }`，事件 `by/bySessionId='mcp'`、评论 `actor='mcp'`、`mainSessionId` 缺省为 null、不享受 human 唤醒预算豁免、评论不促发 claim（plugin 级真实 boot 覆盖）；`wb_issue_submit` → `wb_issue_review` 的 `submittedBy` 自审规则仍以 `bySessionId` 比较。**真实 HTTP 冒烟（离线本地）**：用 `node:http` + `fetch` 打真实 handler：initialize 200 `application/json`（协议回显）、notification 202 空体、tools/call 返回 `actor:{actorId:'mcp',cwd:'/my/project'}`、GET 405 `Allow: POST`、无 token 401 `WWW-Authenticate: Bearer` |
| 真实宿主冒烟 | `node scripts/host-smoke.mjs`：profile / plugin add / dump-config / host start **PASS**，随后在已知基线失败步 `client module /plugins/events` HTTP 404 失败（与 master 基线一致，不是本次改动引入）。手动在该 smoke 临时 profile 的 workbench 配置里加 `mcp.token` 后重启真实 `dsh 0.3.0-rc.4` web profile 并请求：`POST /mcp` `initialize` → 200（`protocolVersion: 2025-06-18`、`serverInfo: baton-loop/0.1.0`）；`tools/list` → 200，19 个无前缀工具（`issue_create` 等）；`tools/call issue_create` → 200 `isError:false` 返回 `issueId`、`state: in_progress`（该 profile 自动认领开启）；无 token → 401；`GET /mcp` → 405。验证用临时目录已删除。 |
| 未验证 | 真实 Claude Code 客户端端到端 MCP 握手/调用；真实 LLM turn；真实 webhook；`desktop` profile；整进程重启持久性；`strictStoragePath`；`host-smoke.mjs` 404 之后的步骤（live reload / disable / restore）本次未跑到 |
| 文档 | 新增 [`docs/guides/MCP.md`](../guides/MCP.md) 与 `docs/design/specs/2026-12-19-mcp-endpoint-design.md`、`docs/design/plans/2026-12-19-mcp-endpoint.md`；README 双语/MCP 节与配置、`AGENTS.md`、`docs/guides/FLOWS.md`、`docs/guides/BOTS.md`、`docs/handoffs/HANDOFF-2026-11-21.md` 等旧名改 `baton_*`；旧 `wb_*` 仅在迁移/别名/测试保留 |
**最新一条（优先看）：阶段流程可视化与配置（2026-12-19，分支 `feat/stages-editor`）**

| 项目 | 结果 |
|---|---|
| 单测（本 worktree 实测） | `npm test` **777 tests / 770 pass / 7 skipped / 0 fail**；`node --test size-limit.test.js` 通过（`client.js` 6275 行，LEGACY 按最终行数上调并写明买了什么）；新增 `stages-ui.test.js`（6 个渲染树测试），`plugin-stages.test.js` +7（首阶段对齐/相等/缺失阻断、`stages`/`saveStages` 读写/修订/非法、flows stagesError），`loop-panel.test.js` +4（词条、表单转换、加载保存、原文修复） |
| 发布白名单 | `npm pack --dry-run` **58 files**（`package.json` `files` 新增 `stage-store.js`）；`stage-store.js` 206 行；`stages.js` 452 行；`service.js` 489 行 |
| 覆盖 | ① 首阶段 `stages[0].bot` 在 `pumpQueues` 开工前对齐（自动认领/显式指派都覆盖；等于当前负责人不动；无 stages 行为不变）；缺首阶段 bot 自动 `issue.blocked`（automated / needs human，原因含阶段与 bot，不建会话）；② `stageDefsView` 新增 `bot`/`reviewer`/`criteria`；`getIssue` 详情与 `StageSection` 显示当前执行 bot、本阶段标准、下一站（老宿主无 bot 键时 `next.bot=null` 不猜）；③ `queries.flows` 带 `stagesError`、关系页警告；④ 新 RPC `stages(workspace)` / `saveStages(workspace,text,revision)`；`stage-store.js` 的 `writeStagesFile`：锁 + sha256 revision + 备份 + temp rename/link + 读回校验，非法定义不落盘、过期 revision 拒绝、非法现有文件可带原文+revision 覆盖修复、写入后清 stage 读缓存并 `schedulePump()`；⑤ 设置页项目层 `StageEditor`：结构化卡片（id/label/bot/gate/reviewer/maxRounds/timeoutMs + criteria 行）、增删/上下移动、原文回退、旧宿主 `stagesNeedsRestart`；⑥ 关系页 `StateFlowBody` 开头渲染阶段管线 + `STAGE_FLOW` 迁移表（`StageFlowBody`），`flowStageMove_*` / `flowCond_*` 中英词条齐 |
| 未验证 | 真实宿主 / 真实浏览器里的阶段编辑器交互与保存往返（只有离线渲染树与 stub 宿主 API 测试）；`node scripts/host-smoke.mjs` 未通过（当前宿主 `client module /plugins/events` 404 已知基线）；真实 LLM 多阶段闭环；跨进程并发写的真实竞态（只有锁/修订号逻辑与单进程测试） |

**最新一条（优先看）：机器人编辑器重设计——现代设置界面（2026-12-19，未提交工作树）**

| 项目 | 结果 |
|---|---|
| 背景 | 上一轮「紧凑化」把输入压到 200/240px、头像+提示挤一行、所有控件 padding 5px 8px，用户评价「扭在一起、没有设计感」，要求现代设计风格的交互设计。本轮撤销那套挤压规则，按 Operate 模式（设置/编辑器）重做 `RoleBody` 的视觉与交互层次 |
| 改动 | ① 卡片 18px 20px 内边距、14px 圆角、1px BORDER、卡片间距 14px；标题 14px/600；正文 `var(--wb-ui)`，说明 `var(--wb-meta)`。② 基本信息改 profile hero：左列 52px 头像（空态虚线圆）+ 18px 徽标 + 文本按钮「更换头像」；右列竖排 显示名（360px 宽输入）→ id（230px）；头像说明独占一行；提示词 textarea rows=4 / min-height 96px / 可拉伸。③ 工作容量：两列 `minmax(200px,260px)` / `minmax(220px,340px)`（间距 24px），每列 `.wb-role-cap` 自己带说明（并发说明在其控件下、模型说明在模型下拉下），分隔线后才是「正在进行的需求」。④ MCP 服务器 / Skills / 工具策略共用 `.wb-role-sec-head`：标题 + 数量 pill（`.wb-role-count`）在左，批量「全选/全不选」移到标题行右侧；描述 `.wb-role-lead` 限宽 70ch；工具分组标题行保留组级胶囊按钮。⑤ 勾选项变 8px 圆角 hover 行、字号 `var(--wb-ui)`、字重 500；checkbox `accent-color`、输入 `caret-color` 取主题 ACCENT；输入 focus 换成 ACCENT 边框 + 3px 浅色 ring；错误改成淡红提示条；sticky 保存条保留（bottom:-20px）并加顶部软阴影。⑥ 删掉 `field()` helper 与旧的 `wb-role-ident` / `wb-avatar-row` 类名 |
| 单测（本工作树实测） | `npm test` **799 tests / 799 pass / 0 fail**（一次全量曾挂在 `typography.test.js` 的 13px 阶梯检查：把新规则里的字面量 13px 改为 `var(--wb-ui)` 后通过）；`tool-groups.test.js` 仍 6 个（RoleBody：hero 2 input + avatar-pick + 更换头像、两个 `wb-role-cap` 的说明文本 `[roleLoadHint]/[roleModelHint]`、divider、3 个 `wb-role-sec-head`、count pill 文本 `['2','roleToolsNone','20']`、textarea rows=4；stylesheet：18px 20px 卡片/14px 圆角、hero gap 20、hero fields max-width 360、容量列、sec-head、checkbox 圆角、sticky）；`typography.test.js` 通过；`node --test size-limit.test.js` 通过（`client.js` 6175 行，LEGACY 同步 6175；`client.styles.js` 524 行）；`npm pack --dry-run` 59 files |
| 真实渲染（DSH 0.3.0-rc.4，隔离 DSH_HOME fresh smoke profile，当前仓库 checkout，ego-browser） | 编辑区约 840px：卡片 padding 18px 20px、radius 14px、背景 rgb(255,255,255)；hero display flex gap 20px；头像 54px（52+边框）；显示名输入 360×40、id 230×40；并发 260×38、模型 340×35；提示词 815×110、rows=4；`wb-role-sec-head` 高 28px、数量 pill 圆角 999px、背景 rgba(38,49,72,.06)；MCP 卡高 152 / Skills 426 / 工具策略 936（内含独立滚动的勾选列表）；滚动中 sticky bar gap=0；计算字号 标签 12px。截图 `.build/ui-redesign-top.png`、`.build/ui-redesign-mcp.png`、`.build/ui-redesign-tools.png`、`.build/ui-redesign-final.png`（gitignored）人工核对：profile hero、字段各自带说明、卡片标题行数量 pill + 右侧批量操作、勾选项 hover 行样式 |
| 未验证 | 深色主题下的卡片背景/焦点 ring/阴影；窄容器（<520px）下 hero 的换行（未缩窗实测）；真实浏览器点保存/删除/批量按钮（单测覆盖 onClick 与草稿变化；本轮没有在页面里点）；真实用户运行中的 web host 3080 未重启——只改 client，刷新页面加载新 client.js + styles 即可 |

**机器人「基本信息」「工作容量」紧凑化（2026-12-19，未提交工作树；已被同日编辑器重设计取代）**

| 项目 | 结果 |
|---|---|
| 改动 | `RoleBody`：id/显示名网格加 `wb-role-ident`（`minmax(0,200px) minmax(0,240px)`，原来各半屏约 400px）；并发/模型网格加 `wb-role-capacity`（`100px / 260px`）；头像字段加 `wb-avatar-row` 变成一行（label + 头像 + 更换头像 + hint，可换行）；提示词 textarea 默认 `rows: 3`（72px，仍可手动拉伸）。`client.styles.js` 在 `.wb-role-actions` 后加一组 `.wb-role .…` 紧凑规则（卡片 padding 10px 12px / margin 8px 0、title 下边距 4px、卡片内 p 6px、field margin-bottom 6px / gap 4px、输入/下拉/textarea padding 5px 8px）。`.wb-grid` 定义在后面，窄列规则必须带 `.wb-role .wb-grid.wb-role-…` 才盖得住 |
| 单测（本工作树实测） | `npm test` **799 tests / 799 pass / 0 fail**（含另一会话架构端口化后的基线）；`tool-groups.test.js` 增至 **6** 个（新增 RoleBody 的 `wb-role-ident`（2 个 input）/`wb-role-capacity`/`wb-avatar-row`/textarea rows=3 断言 + stylesheet 的固定列宽/头像横排/吸底规则断言）；client 相关 10 个测试文件 75 pass；`node --test size-limit.test.js` 通过（`client.js` 仍 6166 行，LEGACY 不变）；`npm pack --dry-run` 59 files |
| 真实宿主（DSH 0.3.0-rc.4，隔离 DSH_HOME 的 fresh smoke profile，当前仓库 checkout，ego-browser） | 编辑区约 840px 宽：`#` id 输入 **200px**、显示名 **240px**（改动前各约 400px）；并发输入 **100px**、模型下拉 **260px**；基本信息卡 **294px** 高、工作容量卡 **218px** 高；textarea rows=3（72px）；`wb-avatar-row` 存在且头像/更换头像/hint 同一行；标题顺序仍是 基本信息 / 工作容量 / MCP 服务器 · 未勾选 / Skills · 57 / 工具策略 · 54；保存条仍贴底。截图 `.build/ui-compact.png`（gitignored）人工核对 |
| 未验证 | 深色主题下的紧凑卡片/吸底条配色；真实浏览器点保存/删除。本轮先跑的真实 web profile 隔离副本宿主在并发架构重构进行中启动失败（`workbench/status: active Service "workbench" is unavailable`，同时多个插件报 `@deepseek-ai/dsh-*` module not found），改用 fresh smoke profile 验证，未重试真实 web profile 副本 |

**最新一条（优先看）：架构端口化（2026-12-19，未提交工作树）**

| 项目 | 结果 |
|---|---|
| 改动 | 新增 `docs/contributing/ARCHITECTURE.md`、`host-dsh.js`（唯一 DSH 适配器：6 类端口 + raw agent→句柄 + 收件箱消息 ↔ `{id,text}` + DSH 事件/版本兼容）、`tool-catalog.js`、`host-memory.js`（契约测试用内存实现）、`arch-boundary.test.js`、`port-contract.test.js`；`index.js` 变组合根（594 行）；13 个业务模块去 `ctx` 改端口注入；`wake` 消息 `{id,text}`、`agent.status()` 方法 |
| 单测（本工作树实测） | `npm test` **799 tests / 799 pass / 0 fail**（含 `arch-boundary.test.js` 5：内核零宿主标记、`ALLOWED` 棘轮、依赖方向、名单==真实接触面；`port-contract.test.js` 14：同一套语义跑 `host-memory` 与 `host-dsh` 两实现）。`node --test size-limit.test.js` 通过（新文件都 <800 行）；`npm pack --dry-run` **59 files**（含 `host-dsh.js`、`tool-catalog.js`，不含测试用的 `host-memory.js`） |
| 边界 | `arch-boundary.test.js` 的 `ALLOWED` 现在只剩 6 个宿主接触面：`host-dsh.js`、`index.js`、`service.js`、`client.js`、`client.dicts.js`、`client.styles.js`；其余运行时 `.js` 均零宿主标记（剥注释后扫描，状态机支持模板嵌套） |
| 真实宿主冒烟（0.3.0-rc.4，`node scripts/host-smoke.mjs`） | profile / plugin add / dump-config / host start / startup log 全 PASS；在基线已存在的 `client module /plugins/events` 404 处 FAIL（未通过，不是本次回归）；未获得完整 PASS |
| 未验证 | 真实模型会话行为（本次只重构调用方式，未改业务算法）；`client.js` 接入壳未拆（见 `docs/handoffs/HANDOFF-2026-12-19-architecture-ports.md`）；无第二个正式适配器 |

**最新一条（优先看）：Skills 挪到工具前 + 机器人保存条吸底（2026-12-19，未提交工作树）**

| 项目 | 结果 |
|---|---|
| 改动 | 卡片顺序再改为 基本信息 → 工作容量 → MCP 服务器 → **Skills → 工具策略**（多数工具不必禁用）；机器人操作条（保存/删除）加 `wb-role-actions`，`position:sticky;bottom:-20px;z-index:3;margin:8px -20px -20px;padding:10px 20px 12px;border-top;background:var(--dsw-alias-bg-base,${SURFACE})`，在 `.wb-role` 滚动容器里始终贴底，长页面无需滚到底。`bottom:0` 会因滚动容器 20px 底部内边距漏出 20px 内容（实测 gap=20），必须 `bottom:-20px`（gap=0） |
| 单测（本工作树实测） | `npm test` **779 tests / 779 pass / 0 fail**；`tool-groups.test.js` 仍 5 个：顺序断言改为 `roleMcp < roleSkills < roleTools`，并新增 `.wb-actions wb-role-actions` 存在且含按钮的断言；`node --test size-limit.test.js` 通过（`client.js` 6166 行不变——只移动一行并加类名，LEGACY 不变）；`npm pack --dry-run` 57 files |
| 真实宿主（0.3.0-rc.4，隔离 DSH_HOME + 真实 web profile 拷贝，临时脚本/截图 `.build/*` gitignored） | ego-browser 实测 `.wb-card-title` 顺序：基本信息 / 工作容量 / MCP 服务器 · 3 / Skills · 58 / 工具策略 · 59。`.wb-role-actions` 在 `scrollTop=0` 时已可见（barBottom=873=scrollerBottom，gap=0），滚到 55%（scrollTop 1317 / scrollHeight 2394）仍贴底可见；计算背景 `rgb(255,255,255)`（不透明）；浅色主题截图 `.build/ui-real-sticky-top.png`、`.build/ui-real-sticky.png` 人工核对过 |
| 未验证 | 深色主题下的吸底条背景（`--dsw-alias-bg-base` 取自面板作用域，浅色实测不透明白色；深色未测）；真实浏览器点保存/删除按钮（仍只有单测）；真实用户运行中的 web host 3080 刷新后是否拿到新 styles（隔离宿主已实测） |

**机器人页顺序、整组勾选、工具按名家族归类（2026-12-19，未提交工作树）**

| 项目 | 结果 |
|---|---|
| 改动 | 机器人表单卡片顺序改为 基本信息 → 工作容量 → **MCP 服务器 → 工具策略 → Skills**；每个工具分组标题右侧有整组按钮（整组都已勾选时显示「全不选」→ 清本组；否则显示「全选」→ 勾本组，只改本组）；`toolGroups()` 在 7 个内置组之后新增按名字家族自动成组（第一个 `_` 之前的同前缀 ≥2 个工具 → `{id:'family:<prefix>', label:<前缀去 _>}`），单个未知工具进「其他」，内置规则优先（`job_*` 仍归后台任务）。宿主 `getAll()` 的 ToolDefinition 没有分类字段，所以是名字规则不是语义分类 |
| 单测（本工作树实测） | `npm test` **779 tests / 779 pass / 0 fail**；`tool-groups.test.js` 增至 5 个（新增 name-family 分组纯函数测试、RoleBody 卡片顺序 + 组按钮点击后 `panel.roleDraft.allow` 的测试）；`node --test size-limit.test.js` 通过（`client.js` 6166 行，LEGACY 同步 6166）；`npm pack --dry-run` 57 files |
| 真实宿主（DSH 0.3.0-rc.4，隔离 `DSH_HOME` + 拷贝真实 web profile，临时 workbench workspace；`.build/real-prof-hold.mjs`、`.build/ui-real-order.png` 均 gitignored） | ego-browser 打开机器人页，实测 `.wb-card-title` 顺序：`基本信息` / `工作容量` / `MCP 服务器 · 3` / `工具策略 · 59` / `Skills · 58`；7 个 `.wb-tool-group-head` 都带「全不选」按钮（页面加载时默认全选）；分组计数 19/10/11/8/3/3/5。在页面里点了「工作台」组的「全不选」：该组 19 个复选框 19→0、按钮变「全选」，其他组仍全勾（文件与命令 10/10）；再点一次 0→19、按钮变回「全不选」。截图人工核对过布局 |
| 未验证 | 真实浏览器里点组按钮后**再点保存**（点了组按钮验证了复选框与按钮文案变化，但没有点 UI 的保存按钮；单测断言了 `onClick` 对 `panel.roleDraft.allow` 的影响）；用户自定义工具在真实宿主里的自动分组（纯函数单测覆盖，真实 profile 没有自定义工具）；真实用户的 web host 未重启/刷新（本次只改 client，刷新页面即可） |

**按机器人 MCP 优先 + 工具列表分组 + skills 目录修复（2026-12-19，未提交工作树）**

| 项目 | 结果 |
|---|---|
| 语义 | MCP 工具（`mcp__*`）只由机器人的 MCP 服务器勾选控制，工具策略只管非 MCP 工具：`applyRolePolicy` 丢弃历史 `allow`/`deny` 里的 MCP 名，allow 模式把 MCP 选择放行的工具显式并入 `filter.allow`，deny 模式把未放行的并入 `filter.deny`；`allow` 非空但剔除后为空时保留 `allow: []`（全不放行）；界面改工具勾选保存时不再保留 MCP 名。局限不变：只控全局挂载的 MCP，`dsh-mcp-autoload` 的 agent-scoped 注册不受控 |
| UI | 工具网格不列 `mcp__*`，按 8 类分组（工作台 / 文件与命令 / 智能体与消息 / 目标与计划 / 后台任务 / MCP 资源 / 技能与插件 / 其他），卡片新增 `roleToolsMcpNote` 说明；未知新工具落「其他」仍可选 |
| skills 0 的根因 | 真实 web profile 的 workbench 配置没写 `cwd`（`DEFAULTS.cwd = undefined`）且启动初期 `runtime.projects` 为空 → `api.skills()` 的 cwds 为空 → 循环不执行直接返回 `[]`，**不抛错、不写日志**，面板只显示「宿主没有报告可用的 skills」。修复：`config.cwd` 缺失时回退 `process.cwd()` |
| 单测（本工作树实测） | `npm test` **777 tests / 777 pass / 0 fail**（另一会话的 `compose-drawer.test.js` 3 个已计入；本次新增 `tool-groups.test.js` 3 个：分组纯函数、RoleBody 构图不含 `mcp__*`、旧 allow/deny 的 MCP 名保存时丢弃；`bot-access.test.js` 仍 9 个但 MCP 断言改为新语义并扩充）；`node --test size-limit.test.js` 通过（`client.js` 6128 行，LEGACY 同步 6128）；`npm pack --dry-run` 57 files |
| 真实宿主（DSH 0.3.0-rc.4，隔离 `DSH_HOME`，拷贝真实 web profile 的 patch / package.json + node_modules 软链，workbench 用临时 workspace 隔离；临时脚本 `.build/real-prof-probe.mjs`、`.build/real-prof-hold.mjs`、`.build/ui-real-*.png` 均 gitignored，不进仓库） | 修复前该隔离宿主 `workbench/skills` = **0**；修复后 **58**。`workbench/tools` **72**（含 13 个 `mcp__*`，界面工具策略计数 **59**）；`workbench/mcpServers` **3**（`codegraph`、`magpie-artifacts`、`magpie-memory`）。ego-browser 打开隔离宿主的机器人页实测文本：`工具策略 · 59`、8 个分组（工作台 19 / 文件与命令 10 / 智能体与消息 11 / 目标与计划 8 / 后台任务 3 / MCP 资源 3 / 技能与插件 5）、`MCP 服务器 · 3`、`Skills · 58`，无 `mcp__*` 复选框。截图人工核对过分组标题与卡片布局 |
| 未验证 | 真实模型会话中 MCP/skills 限制的实际生效（仍只有 fake registry / filter 单测）；真实用户的 web host（3080）与桌面 app 没有重启/刷新来加载新 host 代码（client 可能已热更）；没有在真实浏览器里点勾选并保存机器人（仅单测覆盖 RoleBody 构图与 `rolePolicyForSave`） |

**新建需求抽屉只在需求页渲染（2026-12-19，未提交工作树）**

| 项目 | 结果 |
|---|---|
| 根因 | `client.js` 的 `PageBody` 把 `state.composing ? h(ComposeCard…) : null` 误放在 `req` tab 非空列表 `.wb-body` 的实参里，不是 `.wb-panel` 的直接子节点。其他 tab 点击后 `composing=true`（按钮置灰、localStorage 落盘）却不渲染抽屉；`req` 空列表的 `EmptyCard` 分支同样没有抽屉 |
| 修复 | 仅调整括号：把该条件移成 `.wb-panel` 与 `HeadBar`、tab 内容并列的子节点；状态与提交流程不变。`core` 新增导出 `WorkbenchPage`/`ComposeCard` 供测试 |
| 单测（本工作树实测） | 新增 `compose-drawer.test.js` 3 个（五个 tab 都开、`req` 空列表仍开、`composing=false` 不开）；`npm test` **774 tests / 774 pass / 0 fail**；`node --test size-limit.test.js` 通过（`client.js` 6069 行不变）；`npm pack --dry-run` 57 files |
| 真实宿主（隔离 `DSH_HOME`，`.build/hold-host.mjs` 链接本 checkout，DSH 0.3.0-rc.4） | 刷新拿到新 bundle 后，在需求 / 事件 / 关系 / 机器人 / 设置五个 tab 逐个点「＋ 新建需求」，`.wb-drawer` 都出现、标题输入框自动聚焦（`activeElement=INPUT`），Escape 关闭后按钮恢复可点。隔离 profile 无账号时宿主自己的「开始使用」登录弹窗会挡住点击，验证前先关闭，与本插件无关 |
| 未验证 | 用户自己的桌面 profile（同一份 `client.js`，刷新页面加载新 bundle 即生效）没有由本次自动化直接覆盖；只验证了抽屉打开/关闭，没有提交新需求 |
| 文档 | `docs/guides/PANEL-CLIENT.md`、`docs/contributing/VALIDATION.md` |

**工具目录空白修复 + 按机器人 MCP/skills（2026-12-19，未提交工作树）**

| 项目 | 结果 |
|---|---|
| 单测（本工作树实测） | `npm test` **771 tests / 771 pass / 0 fail**；新增 `bot-access.test.js`（9 个测试：0.3 `getAll`/旧 `definitions`/`schemas` 兼容、MCP 服务器名最长前缀、MCP/skills 白名单保存与归一化、MCP 白名单与工具 allow/deny 相交、skills 按会话遮蔽与解除/改白名单、skills 服务缺失 fail-closed、wake 前按机器人遮蔽）；`wire-contract.test.js` 新增 1 个（选择辅助函数）；`service.test.js` 新增 1 个（JSON 解析/拒绝非法）；`client.js` 行数 6069（`size-limit.test.js` 的 LEGACY 同步） |
| 真实宿主（本机 DSH 0.3.0-rc.4，隔离 `DSH_HOME` + 临时 web profile，`scripts/host-smoke.mjs` 的临时副本 `.build/live-smoke.mjs`，不进仓库） | `workbench/tools` **54 个工具**（含 `bash`/`edit`/`apply_patch`/`wb_bot_save`；修正前只有全局 23 个且 `bash` 等预设工具缺失；**更早版本是空白**）；`workbench/skills` **57 个 skills**（含 `dsh-doc` 等预设技能）；`workbench/mcpServers` 返回 `[]`（新 profile 未配 MCP，属预期）；`workbench/botSave` 带 `mcp`/`skills` JSON 参数往返成功、空串存为 `null`（=全部）；`hot reload` 通过。`client module`/`disable unload` 两步仍因宿主 `/plugins/events` 404 基线失败，未获得完整冒烟 PASS |
| **未验证** | 真实宿主上模型会话实际按机器人隐藏 skills（目录消息、`skill` 工具拒绝、`/skill`）与 MCP 工具拒绝；仅由 `bot-access.test.js` 的 fake skills registry 与 fake tool registry 覆盖。未跑真实 LLM turn。真实宿主里 `tools.restrict` 对 54 个 preset/global 工具的 allow/deny 未用活会话验证（单测只断言传给 `restrict` 的 filter）。`dsh-mcp-autoload` 的会话级 scoped MCP 不受本功能控制（设计限制） |
| 文档 | 双语 README、`docs/guides/BOTS.md`、`docs/contributing/HARD-CONSTRAINTS.md`、`docs/contributing/VALIDATION.md`、`docs/handoffs/HANDOFF-2026-12-19-bot-mcp-skills.md`、`AGENTS.md` |

**最新一条（优先看）：审计修复第二批 + follow-up 硬化（2026-12-19，分支 `fix/audit-integration`，commit `c76ac65`，范围 `38294f6..c76ac65`）**

| 项目 | 结果 |
|---|---|
| 单测（lead 在集成分支 `c76ac65` 实测） | `npm test` **760 tests / 753 pass / 7 skipped / 0 fail**；`node --test size-limit.test.js` 通过；新增 `wake-concurrency.test.js`（4 个测试，新增 dispose 槽位等待 1s 内退出）与 `plugin-start-rollback.test.js`（5 个测试，新增稳定 code 与 emit-event code/cause）；更新 `wake-budget`（外部伪造 human 被预算拦，4 种外部 source，本地人类仍豁免）、`store-json`（`peek` 不深拷贝）、`bus`（`validatedLogIndexEntries` 外部删行/改 seq 重建）、`queries-events`（预热索引后外部删最新 log 行 total 立即正确）等 |
| 发布白名单 | `npm pack --dry-run` **57 files**（`package.json` 的 `files` 新增 `dispatch-loop.js`）；`index.js` 577 行、`dispatch-loop.js` 499 行 |
| 覆盖 | **① 唤醒预算人工豁免**：`wake-budget.test.js` 钉死本地人类评论/打回不受已耗尽预算拦截且不占额度、agent/`external:*` 仍被拦、`unblock` 清零；仅 `HUMAN_WAKE_SOURCES = comment/workbench/panel/tool/dispatch` 的本地可信 source 可豁免，外部 ingress（`github`/`generic`/未知 source）即使 payload 声称 human 也被预算拦；`policy.test.js` 钉死 `gate` 仅对 human 跳过 budget，depth/quiet/concurrency/mode 仍生效。**② 并发唤醒**：pump/dispatch 拆到 `dispatch-loop.js`（499 行，`index.js` 577 行）；`wake-concurrency.test.js` 钉死 `maxConcurrentWakes` 为 2/3 时 settle 重叠且不超过窗口上限、为 1 时串行、失败 wake 释放槽位且不耗预算、dispose 时卡死 settle flush 也能 1s 内退出（`cancelWaiters()`/`settleInflight()`）；`bus.test.js` 钉死乱序 ack 不越过缺口推进 cursor、迟到 ack 不回退；`pumpNow` 正常排空时等在途 settle 与 flush。**③ Store/Bus 内存**：`store-write.test.js` 钉死成功写后 `confirmWrite` 清 shadow 与 `latestWrites`，失败写/旧 generation 保留；性能（worker 实测，3000 次写）shadow log 3000→0、latestWrites 12001→0；`store-json.test.js` 钉死 `Store.peek` 返回只读实时引用、错误调用方不得 mutate，`get` 仍拷贝；`bus.test.js` 钉死 `logIndex` 只存 `{key,seq}`、`logIndexEntries()` 与版本失效、`validatedLogIndexEntries()` 外部删行/改 seq 后重建；`reviveDeadLetter` 已删。**④ queries**：`queries-events.test.js` 钉死按索引元数据倒序分页、total/projects/workspace 过滤语义不变、只读入页事件的 log payload/decision、预热索引后外部删最新 log 行 total 立即正确；3000 事件 10×`listEvents` 约 63.5ms（旧全表约 146.8ms）、5000 事件约 104.1ms（旧约 235.3ms）；首调用暖索引约 20–25ms；仍每事件一次 `meta/eventProject` 点读，log/dedupe/decisions 仍无 retention。**⑤ `baton_issue_create({assignee})`**：`plugin-projects-journey.test.js` 的「creating a requirement with an assignee leaves the pool and wakes that agent」「an empty or missing assignee on create keeps the old pool behavior」及 trim 后空白不写入；`assignee` 先 trim，空白/缺省不写字段且不追加 `issue.assigned`。**⑥ 验收 command 匹配**：`issue.test.js`（同 command 才算、不同 command 不算失败）、`plugin-acceptance.test.js`（不同 command 的提交被拒且不落盘）；`docs/design/P0-SPEC.md` 已同步。**⑦ 启动失败回滚**：`plugin-start-rollback.test.js` 5 个测试覆盖 role policy 失败回滚、创建期间需求变更回滚、quarantine 歧义保留会话并停止自动重试、稳定 `code:'project_write_ambiguous'` 与 emit-event code/cause；`discardAgent` 改为显式注入；`session-retire.test.js` 覆盖 `untrack` 清 pending requests。**⑧ 文档与契约**：README 双语同步用户可见行为 |
| 未验证 | 真实宿主冒烟（当前宿主 `client module /plugins/events` 404 已知失败，`node scripts/host-smoke.mjs` 未通过，不声称通过）；真实 LLM turn；真实 webhook；多进程重启后乱序完成重放（内存 `completed` 会丢，依赖 wake intent/delivered 幂等，仅有单测模型）；`strictStoragePath`；log/dedupe/decisions 仍无 retention（log 无上限仍成立）；`wake.js` fresh 路径的同类启动失败未覆盖；raw 本地受信 source 仍可伪造（`event.source` 是事件字段而非认证） |
| 文档 | 双语 README、`AGENTS.md`、`docs/contributing/HARD-CONSTRAINTS.md`、`docs/contributing/VALIDATION.md`、`docs/guides/SETTINGS.md`、`docs/guides/LIFECYCLE.md` 同步；`docs/design/P0-SPEC.md` 已与代码一致（未再改） |

**上一条：MR 自动发现加固（2026-12-19，master `4efd9b9`，分支 `feat/mr-watch-docs`）**

| 项目 | 结果 |
|---|---|
| 单测（本 worktree 实测） | `npm test` **725 pass / 0 fail**（`mr-watch.test.js` 26 个 + `mr-watch-hardening.test.js` 15 个 + `plugin-mr-watch.test.js` 9 个 = 50 个；`mr-watch.js` 777 行、`mr-watch.test.js` 796 行，均 >600 软警告、<800 通过） |
| 发布白名单 | `npm pack --dry-run` 56 个文件，含 `mr-watch.js` |
| 加固覆盖 | 首扫评论基线（每 PR meta 键 `mrWatchPr_<sha256(provider|url)>` 记录 `{ids,state,sha,generation}`，首次只建基线、不发历史评论，accepted 首扫不重开不唤醒）；评论 ID 命名空间（gh/gt `comment:`/`review-comment:`/`review:`、glab `note:`，缺 id 用 `h-<sha256(author|body) 前 24 hex>` 兜底）；分页（三类 gh API / glab notes / 三类 gt 命令每类最多 20 页 × 100，<100 停，空类别一页）；任一评论类别/分页失败不推进基线、不发评论，已成功的 PR link 仍保留；PR 去重键加入 `generation`（state/sha 变化 +1 emit，同 sha open→closed→open 重新 emit）；GitHub 任意 http(s) host 解析 + `gh api --hostname <host>`；空 stdout 视为错误、`[]` 才是成功，未知 host probe 不锁死 provider；全部 remote 的 provider 集合（不同已知 provider 歧义跳过、同 provider 继续）；显式模式绕过 auto；dispose 等 `whenIdle()`、stop 后 in-flight 不 emit/不写误报诊断、kick in-flight 合并补跑；remote trace userinfo 脱敏；gh/gt PR 列表 limit 30 |
| 真实 CLI | 真实 `gh` 仅实测过 list 语法：`gh pr list --head <不存在分支> --state all --limit 10 --json number,url,title,headRefName,headRefOid,state` 返回 `[]`（当时命令；现实现 `--limit 30`）；`gh auth status` 已登录。`glab auth status` 有已登录自建 host，但真实 glab/gt 的 MR 读取、评论与真实网络分页未在本仓库验证（全部离线 fake `cliExec` 测试）；`gt`（gitea-cli）本机未安装，未实测（PATH 上同名 `gt` 可能是无关工具，需确认安装来源与 PATH 顺序） |
| 未验证 | 真实 glab / gt MR 读取、评论与真实网络分页、真实 GitHub Enterprise、真实 host 上的自动发现、真实 LLM 审查闭环、真实 GitHub webhook；`node scripts/host-smoke.mjs` 未通过（当前宿主基线在 `client module /plugins/events` 一步 404，已知失败，不声称通过） |
| 文档 | [`docs/guides/MR-LINK.md`](../guides/MR-LINK.md) §13 同步加固实现（命令、基线、命名空间、分页、多 remote、dispose、去重键与限制）；[`docs/guides/SETTINGS.md`](../guides/SETTINGS.md)、`AGENTS.md` 同步 |

**上一条（加固前）：MR 自动发现（2026-12-19，分支 `feat/mr-watch-docs`，基于 master `39f6192`）**

| 项目 | 结果 |
|---|---|
| 单测（本 worktree 实测） | `npm test` **710 pass / 0 fail**（新增 `mr-watch.test.js` 28 个 + `plugin-mr-watch.test.js` 7 个 = 35 个；`mr-watch.test.js` 790 行，>600 软警告、<800 通过） |
| 发布白名单 | `npm pack --dry-run` 56 个文件，含 `mr-watch.js` |
| 覆盖 | 候选需求过滤（非 closed + `workspacePath` + worktree 分支 / `in_progress` / `awaiting_acceptance` / `accepted` 且有 `links.prs`）、`worktree.branch` 优先于 `baton/<id>`、`mrWatch` 设置与 `normalizeConfig` 默认 `off`、remote→CLI（github/gitlab/gitea/codeberg 与未知 host 探测）、gh/glab/gt 列表命令精确参数与 `cwd`、JSON 归一化、空数组 = 成功但没有 MR、每个 workspace 全部候选列表成功前零 emit（remote 检测失败/CLI 缺失或失败/JSON 畸形只写诊断）、显式 provider 不读 remote、评论/评审读取失败不阻断已成功的 PR link/push（gh 的 issue/inline/review 三类、glab 跳过 system 便签、gt 的 comment/review）、评论正文截断 4000 与空正文跳过、PR/评论 payload 与 `mr-watch:*` dedupeKey、`lastMrWatch` / `lastMrWatchError`（成功清空）、emit 失败隔离、扫描并发合并与 stop/kick、设置保存（全局/项目）后 kick 扫描；插件端到端验证 `external.received` → `issue.linked` / `issue.mr_review_requested` / `issue.commented`、`mrReviewer` fresh 只读审查与 owner 跟进唤醒、重复扫描与新 sha 去重 |
| 真实 CLI | 仅在本机跑过 `gh pr list --head <不存在分支> --state all --limit 10 --json number,url,title,headRefName,headRefOid,state` 返回 `[]`（真实 GitHub CLI 读取语法通过）；`gh auth status` 已登录。`glab auth status` 有已登录的自建 host，但真实 glab/gt 的 MR 读取与评论未在本仓库验证（全部离线 fake `cliExec` 测试）；`gt`（gitea-cli）本机未安装，未实测 |
| 未验证 | 真实 glab / gt MR 读取与评论、真实 host 上的自动发现、真实 LLM 审查闭环、真实 GitHub webhook；`node scripts/host-smoke.mjs` 未通过（当前宿主基线在 `client module /plugins/events` 一步 404，已知失败，不声称通过） |
| 文档 | [`docs/guides/MR-LINK.md`](../guides/MR-LINK.md) 新增 §13（MR 自动发现）并更新代码/设置/测试清单与限制；[`docs/guides/SETTINGS.md`](../guides/SETTINGS.md)、[`docs/guides/FLOWS.md`](../guides/FLOWS.md)、双语 README、`AGENTS.md` 同步 |

**上一条：MR 联动（2026-12-19，分支 `feat/mr-docs`，基于 master `86659b6`）**

| 项目 | 结果 |
|---|---|
| 单测（本 worktree 实测） | `npm test` **675 pass / 0 fail**（含新增 `mr-link.test.js` 与 `plugin-mr-link.test.js` 共 23 个；审查修复后新增 stale 请求、审查会话退役、`human` 登录名预算、generic 长正文/无 id 重投边界） |
| 发布白名单 | `npm pack --dry-run` 55 个文件，含 `mr-link.js` |
| 覆盖 | GitHub 评论/审查/PR 载荷瘦身（`issue_comment` 仅 PR、`pull_request_review_comment`、`pull_request_review`）、generic `mr_comment` 与 `pr synchronize`、`matchIssue` 按已关联 PR url 匹配、MR 评论写 `issue.commented`（accepted 带 `state:'in_progress'` 重开、closed 跳过、Bot / `ignoreAuthors` / 空正文 / action 过滤）、`mrReviewer` 对新提交写 `issue.mr_review_requested`（仅 `in_progress` / `awaiting_acceptance`、`opened` / `reopened` / `synchronize`、同 `sha` 幂等、bot 绑定与模型钉/回滚、只读唤醒文案）、真实 HMAC 签名经插件真实路由 handler 的入口测试；审查修复后补：`mrReview` 折叠与 stale 请求丢弃、被新 sha 取代/结论评论/需求结束时的审查会话退役、外部 `human` 登录名仍计入预算、generic 长正文截断与无 id 重投幂等 |
| 未验证 | **真实 GitHub webhook 投递**（样本按 GitHub 文档 schema 手写，离线只验证了签名与路由 handler）；**真实 LLM 审查会话**（派审 → 只读审查 → `baton_issue_comment` 写结论，仅用 stub agent 验证）；**`node scripts/host-smoke.mjs` 未因本改动通过**（当前宿主基线在 `client module /plugins/events` 一步 404 已知失败，未取得通过结果，不声称通过） |
| 文档 | `docs/guides/MR-LINK.md` 新增，FLOWS、SETTINGS、CI-LINK、REVIEW-NOTIFY、双语 README、AGENTS 同步 |

**上一条：审计修复（2026-12-19，master）**

| 项目 | 结果 |
|---|---|
| 单测 | `npm test` **652 pass / 0 fail**（基线 605；新增 47：store-write 14、plugin-review-wake 9、ingress-http 6、stage-review-recovery 5、bus/queries-events 等 13） |
| 覆盖 | 问题 1–9：`Store.flush` 失败生命周期、review 批注不先唤醒/不双唤醒、评论不触发 promotion、ingress 256 KiB 上限 + 413、`wakeCounts` 跳过字符串 suppression、`deadLetters` 只留真死信、`issueView` 透传 `start`、stage reviewer gate 幂等补派、`Bus.since` 索引与 `listEvents` 点查 |
| 性能（worker 实测，5000 事件） | `since` 100 次（limit 50）约 1832ms → 30ms；`listEvents` 5 次约 240ms → 145ms |
| 未验证 | 真实宿主冒烟：当前 `dsh 0.3.0-rc.4` 下 `/plugins/events` 返回 404，基线 `97be4dd` 同样失败（环境/宿主版本问题，非本次回归，未取得通过结果）；真实 LLM / 真实 webhook 未测；未做全表 retention（log/dedupe/decisions 仍无上限，刻意保留，见 AGENTS） |
| 文档 | AGENTS、HARD-CONSTRAINTS、WORKSPACE-DEV 坑库、双语 README、CI-LINK、STAGES、PROGRESS、LIFECYCLE、PANEL-CLIENT、REVIEW-NOTIFY 同步 |

**上一条：面板接入四批能力（2026-11-30，分支 `feat/panel-loop`）**

| 项目 | 结果 |
|---|---|
| 单测 | `npm test` 605 pass / 0 fail（新增 `loop-panel.test.js` 7 个、`plugin-settings-restart.test.js` 1 个；改写 `settings.test.js` 两条「面板不显示」断言） |
| 真实宿主冒烟 | `node scripts/host-smoke.mjs` **PASS 21/21**（冒烟不覆盖面板渲染） |
| 真实浏览器 | 用冒烟 `--keep` 留下的隔离 `DSH_HOME` 起真实宿主，签名 ingress 注入阶段/进度/PR/CI/阻塞/机器初审事件，ego-browser 打开 `?wbdebug=1` 面板截图（`docs/screenshots/panel-*.png`）；设置页保存审查员 + CI 门禁后重新读取一致；human gate 点「阶段放行」后 design → dev。数据不是真实 agent / 真实 webhook 产生的 |
| 未核对 | 暗色主题、窄屏断点、阶段打回按钮、关系页 `stages`/`stageFlow`、真实审查员会话写的 `machineReview` |

**上一条：按项目多阶段流程（2026-11-30，分支 `feat/stages`，已合并 master 的 CI/PR 关联）**

| 项目 | 结果 |
|---|---|
| 单测 | 合并后 `npm test` 597 pass / 0 fail（新增 `stage-model.test.js` 7 个、`plugin-stages.test.js` 13 个；合并前分支单独 571） |
| 真实宿主冒烟 | 合并前后各跑一次 `node scripts/host-smoke.mjs`，均 **PASS 21/21**；合并后 `relation views` 返回 events=28 / triggers=7。冒烟不写 `stages.json`、不跑阶段推进 |
| 发布白名单 | `npm pack --dry-run`（临时 cache）54 个文件，含 `stage-model.js`、`stages.js`、`tools-stages.js` |
| 未验证 | 真实宿主上的阶段推进、换机器人开会话与原会话退役、真实 LLM 多阶段闭环、面板展示阶段（`client.js` 未接入），见 [`STAGES.md`](../guides/STAGES.md) §9 |

**上一条：CI/PR 关联 + CI 门禁（2026-11-30，分支 `feat/ci-link`）**

| 项目 | 结果 |
|---|---|
| 单测 | `npm test` 577 pass / 0 fail（新增 `ci-link.test.js`、`plugin-ci-link.test.js` 等 26 个） |
| 真实宿主冒烟 | `node scripts/host-smoke.mjs` **PASS 21/21**；`relation views` 返回 events=25 / triggers=7。冒烟本身不发 CI / PR 载荷 |
| 新增覆盖 | 五种 GitHub 事件映射、generic 载荷、四条关联规则与歧义/不匹配、按 sha 汇总、CI 失败只唤醒一次而成功不唤醒、门禁开/关/项目层/override、通知订阅、`baton_issue_link`、真实 HMAC 签名经插件路由 handler 的端到端（401/202/重投去重） |
| **未验证** | 真实 GitHub webhook 投递（样本按 GitHub 文档手写）；Codeup / 云效 / Jenkins 真实回调；真实 LLM 收到 CI 失败唤醒后的行为；面板展示 `links` / `ci` |

**P0 验收证据与任务预算（2026-11-27）**

| 项目 | 结果 |
|---|---|
| 单测 | `npm test` 473 个测试 / 469 pass / 4 skip / 0 fail |
| 真实宿主冒烟 | `node scripts/host-smoke.mjs` **PASS 20/20**（装配、client 行、cwd-only ingress、项目落盘、热重载、禁用/恢复） |
| 新增覆盖 | 断言解析/折叠、提交门禁（缺证据、exitCode≠0）、自验收拦截、独立验收标记、面板 override、任务续跑预算（达限 `task.failed` + `issue.blocked`、静默不计数、停意重发） |
| **未验证** | 面板新建抽屉/详情验收标准区块/验收卡的真实浏览器渲染与 CSS；老宿主对 `criteria` 第 6 参、`setCriteria`、`override` 的降级只用 stub 模拟；证据是自我报告，无法证明命令真的执行；`desktop` profile 未跑 |

*以下是先前记录，按日期看。*

**关系模型视图的真实宿主冒烟（2026-11-25，隔离 `DSH_HOME` + 临时 web profile，未碰用户的 `web`/`desktop`）**

`node scripts/host-smoke.mjs` **PASS 21/21**（新增 `relation views`）：`workbench/flows` 返回 **12 个状态（需求 7 + 子任务 5）、19 种事件、5 类触发器、5 类消费方、16 条设计迁移（需求 13 + 子任务 3）**。视图不再读事件日志或项目状态（`queries-flows.test.js` 用一个「一读就抛错」的 store 钉死）。设计迁移逐条由 `flows.test.js` 验证：合法（`ISSUE_TRANSITIONS` / `TASK_TRANSITIONS`）且用 `foldIssue` / `foldTask` 能复现目标状态。面板端两个视图、SVG 图、矩阵、旧宿主降级与过期响应由 `flows-tab.test.js` 覆盖；**没有**在真实浏览器里截图核对排版与窄屏横向滚动，这一项仍未验证。设计原文见 [`FLOWS.md`](../guides/FLOWS.md)。

**真实宿主冒烟（2026-11-22，隔离 `DSH_HOME` + 临时 web profile，未碰用户的 `web`/`desktop`）**

`node scripts/host-smoke.mjs`（20 项检查，零依赖）**PASS 20/20**，另做了一次手工冒烟；`dsh` 0.2.2-rc.5。

| 项目 | 结果 |
|---|---|
| 装配 | trace 走完 `apply → boot:open-store → ingress → tools → service → ready`，`ready:true` / `service:true`，无 `startup-*.log` |
| client 行 | `/plugins/events` 出现 `dsh-baton-loop` 与 rev |
| HTTP 入口 | 正确 HMAC → 202 + eventId；错误签名 → 401 `bad signature`；同 `x-request-id` 重投 → `duplicate:true` |
| 项目落盘 | `<workspace>/.baton/{issues,events,owner.lock}`；issue 文件 `version:1` + 记录，事件带 `dedupeKey` |
| 面板 | 侧栏 `Baton Loop · 工作台` 行 → `main` 整页 `.wb-panel` 渲染，无插件侧报错（手工无头 Chrome/CDP，未进脚本） |
| 热重载 / 禁用 / 恢复 | 改 profile 后 `status.dev` 当场生效、入口仍 202；`disabled:true` 时 SSE 行消失、status 不可用、宿主存活；恢复后回到 ready 并继续落盘。**未出现** `domain 'baton' is already open`、`active Service "workbench" is unavailable` |

冒烟当场发现并修掉的缺陷：全新 web profile 的 `workspaceRegistry.list()` 返回 `[]`，旧代码的 `listed ?? config.cwd` 不回退 → boot 成零项目 → 第一次 ingress 400 `unresolved workspace`（见硬约束 22，单测 + 冒烟 `cwd-only ingress` 双重回归）；宿主不公开 `descriptors` 时 `wire descriptor drift` 每次 boot 都告警，也已改成「空列表 = 无法比较，不告警」。

以下为更早的证据，不能推断新集成或迁移已验证。

已实测（真实宿主，`dsh` 0.2.2-rc.5，profile `wbprobe`，headless）：

- 插件在真实 Cordis 树里 ACTIVE，启动轨迹走完 `apply → store.open → ingress → tools → service → ready`；
- 工具注册成功（旧实现后增至 16 个：需求 create/assign/comment/submit/review/block/unblock/get/list、task dispatch/complete、bus emit/tail 和当时的角色工具；新公开名称为 `baton_bot_*`）；
- headless 下 `ingress.http = "unavailable"`（优雅降级，不是报错）；
- `service = true`：Typert Remote 服务在宿主里挂起来了。

旧实现曾单元测试（历史记录 **170 项全绿**，`npm test`，不代表本次集成已测试）：信封/去重/深度/claim/死信、决策链、闸门、投影、工具契约（16 个）、宿主机集成（stub ctx 驱动整个 apply）、原会话恢复、页面状态与侧栏交互、client 镜像契约、locale 双语对齐。新恢复逻辑和侧栏点击尚未在真实宿主及 GUI 验证。

已实测（真实宿主 + 真实浏览器，scratch profile `wbweb`，未碰用户的 `web` profile）：

- 侧栏 `sidebar.panellist` 出现「工作台」行，点开是 `main` 整页；`listIssues` / `getIssue` / `addComment` / `dispatchTask` 四个 Remote 往返全部成功；
- HTTP 入口 `POST /workbench/ingress/generic` 返回 202 + eventId，同 `x-request-id` 重投返回 `duplicate:true`，事件进入投影与面板决策日志；
- 派发到 fresh 会话真的建出 `session-wb-*` 并把唤醒消息投进 inbox（该 turn 因缺 provider/model 报错，随后改为从 `agentDefaultModel` 取默认模型）。

端到端验证（2026-11-20，scratch profile `wbverify`：`dsh-base` + `dsh-web-app` + `wb-probe`（假 LLM provider）+ `dsh-baton-loop`，模型走 `probe-fake`，无需 key）：

| 阶段 | 结果 |
|---|---|
| 启动 | 实例起在 :<port>，`config.agentDefaults` 生效 |
| GitHub 入口签名 | 正确签名 → 202 + eventId；错误签名 → 401 `bad signature` |
| fresh 派发 | 202 → 建出 `session-wb-*` → 唤醒消息进 inbox → turn 跑完（`turn/end {kind:'completed'}`，模型输出 `pong-from-probe`）|
| 出站通知 | `task.completed` → 本地 sink 收到 1 条 POST |
| 重启持久性 | 重启后 decision 数不变（3→3），历史不被重放成新唤醒 |

真实模型端到端（2026-11-21，用户的 `web` profile，:<port>，真 key、真模型）：

| 阶段 | 证据 |
|---|---|
| 建需求 | `POST /workbench/ingress/generic` `issue.created` → `e…45` |
| 指派 | `issue.assigned` → `e…46`，队列有空位 → `issue.started` `e…47` |
| 开局 | 新建 `session-wb-…<id>`，`preset standard -> …`（`mountPreset` 生效）|
| 干活 | 该会话真实 ReAct：`bash` 写 `/tmp/e2e-live/HELLO.md`（内容 `hello from workbench`）|
| 提交 | `baton_issue_submit` → `issue.submitted` `e…48` → `awaiting_acceptance` |
| 验收 | `issue.reviewed` accept → `e…49` → `accepted`、`acceptedBy=human`、无死信 |

三态建需求端到端（2026-11-21，scratch profile `wbe2e`：`web` profile clonefile 一份 + 隔离 `DSH_HOME`，全新 baton 库，不碰用户的 `web` profile；无头 Chrome + CDP 驱动）：

| 阶段 | 证据 |
|---|---|
| 面板 | 点侧栏行开 `main` 整页，刷新链路 9 个 Remote 全 200 |
| 抽屉 | 智能体下拉恰好三项：`'' 自动分配` / `'@none' 不分配（留在需求池）` / `steward 🧭 大总管` |
| 创建（不分配） | 选 `@none` 后创建成功，notice「需求已创建，留在需求池。」，无 `arguments-invalid`（5 参调用被宿主接受）|
| 落盘 | `listIssues` 返回 `autoAssign:false`、`state:'pool'`、`assignee:null`；同一宿主 `autoAssignRole='auto'`（本会认领给 steward）——说明 `pumpAssignments` 的跳过生效 |
| 详情 | 中性 callout「不自动分配：需求会留在需求池，直到你选一个智能体跟进。」 |

重启按钮端到端（2026-11-21，scratch profile `wbre`，同样隔离 `DSH_HOME`，无头 Chrome + CDP）：

| 阶段 | 证据 |
|---|---|
| 按钮出现 | 入口配置 `devMode: true` → `status.dev === true`，面板头部出现「重启 DSH」（title 写明行为）；未配置时按钮不渲染 |
| 点击 | 旧宿主进程 PID <pid> 退出，垫片等到端口释放后用同一命令行拉起新进程 PID <pid>（PPID 1，detached） |
| 页面自动回来 | 客户端轮询本机同源 `/`，新进程应答后 `location.reload()`；刷新后 `.wb-panel` 正常、头部无错误、`status.dev` 仍是 true |
| 已验证边界 | 新进程不再写原来的终端日志（`stdio: 'ignore'`）；垫片失败的回滚路径没有构造出来（要模拟端口永不被释放） |

**尚未验证（不要当成已完成）**：

- 桌面 App（`desktop` profile）里跑同一条链路：本次只在 `web` profile 验证；App 窗口的宿主如果被重启，会走 App 自己的 `fatal-recovery` 弹窗。
- 真实 GitHub webhook 的签名校验（本机用 generic 入口验证投递链路）。
- `workbench` domain 落盘后的跨重启持久性（本次每个场景都是冷启动一库，重启后没有重复验证）。
- 多实例（desktop + web 同时跑）会双写总线，v1 假定单实例。
- 面板渲染的**自动化**（脚本只覆盖 host 半；面板靠一次手工无头 Chrome）。
- 真实 LLM turn / `baton_issue_submit` → 验收闭环（本次只观察到 `preset standard -> session-wb-*`，没驱动模型）。
- 完整进程重启后的 `baton` 域持久性（冒烟只做插件热重载，不重启进程）。
- `config.strictStoragePath` 替代后端。
