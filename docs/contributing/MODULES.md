# 模块地图（按文件）

> 2026-12-20 从 `AGENTS.md` 的「结构」表移出，路径已更新到 `src/` 分层后的位置。目录级说明见 [AGENTS.md](../../AGENTS.md)；架构边界与端口契约见 [ARCHITECTURE.md](ARCHITECTURE.md)。

| 文件 | 职责 | 能否脱离宿主测试 |
|---|---|---|
| `src/index.js` | 宿主插件：Cordis `apply` 装配（把下列模块用 `createXxx({...依赖})` 接起来）、对外 api、boot/dispose | 通过 `plugin-*.test.js` 的 stub ctx（夹具 `test/helpers/plugin-fixture.js`） |
| `src/host/host-dsh.js` | **唯一 DSH 适配器**：`createDshHost(ctx)` → `agentRuntime` / `toolPolicy` / `workspaces` / `sessions` / `teams` / `models` / `http` / `storage` 端口；raw agent → 端口句柄、DSH 收件箱消息 ↔ `{id,text}`、`agent/created\|disposed`、`getAll→schemas→definitions` 等宿主版本兼容都在这里。内核不再出现 `ctx` | 是（`port-contract.test.js` 的假 DSH ctx） |
| `src/tools/tool-catalog.js` | 纯工具目录函数：`toolDefinitions`/`toolNames`/`mcpServerOfTool`/`isMcpToolName`/`mcpServerNames`（0.3 `getAll` 与旧 `schemas`/`definitions` 兼容） | 是（`bot-access.test.js`） |
| `src/host/host-memory.js` | 契约测试用的纯端口内存实现（不 import DSH 与内核）；第二个适配器的基线 | 是（`port-contract.test.js`） |
| `arch-boundary.test.js` / `port-contract.test.js` | 架构边界棘轮（`ALLOWED`、依赖方向）/ 端口共享契约（两个实现） | — |
| `src/runtime/dispatch-loop.js` | 总线推进循环（pump 排空、promotions）与 dispatch：按 seq 顺序同步完成决定/预算与并发预留/wake 启动（intent 落盘、session 获取、followup），settle（等 turn / `wakeFlushTimeoutMs`、sessions/store flush、delivered 落盘）在后台并发，最多 `maxConcurrentWakes` 个在途；事件在 settle 成功 ack 或失败 fail 前不算完成，Bus 连续 ack 配合；dispose 时 `cancelWaiters()` 解除槽位等待、`settleInflight()` 不强等卡死 flush | 是（`wake-concurrency.test.js` 与 `plugin-*.test.js`） |
| `src/host/plugin-config.js` / `src/host/restart.js` | `DEFAULTS` + `normalizeConfig`；面板「重启 DSH」的垫片与 `restartHost` | 是（经 `plugin-*.test.js`） |
| `src/runtime/emit-event.js` | 单事件写入路径：项目文件（intent→事件→issue/task）→本地总线，失败隔离到项目 | 同上 |
| `src/runtime/projects.js` / `src/api/settings-api.js` | 项目归属与 `.baton/` 快照刷新、`projectAvailable` 闸门、`knob()`；设置两层与两个面板 RPC | 同上 |
| `src/runtime/roles.js` / `src/runtime/queue.js` / `src/runtime/liveness.js` | 机器人（角色）与工具策略（含按机器人 MCP 过滤、skills 作用域遮蔽 `applyRoleSkills`；提示词第一行摘要 `roleSummary` 与 `botRosterText` 跨机器人名册；提示词+名册按 agent 作用域 system prompt section 注入、旧宿主回退首唤醒前缀）；自动认领与按并发启动；停滞续跑 | 同上 |
| `src/runtime/agent-sessions.js` / `src/runtime/wake.js` / `src/runtime/wake-message.js` | 会话创建/续接与预设挂载；一次唤醒的投递；唤醒文案 | 同上 |
| `src/api/queries.js` / `src/api/commands-api.js` / `src/integrations/ingress-http.js` | 面板只读查询；写命令（指派/建单/评论…）；HTTP 入口 | 同上 |
| `src/runtime/auto-review.js` / `src/integrations/notify.js` | 提交后自动派审（dispatch 侧生产者）；出站通知（dispatch 消费方，通用 JSON / 钉钉） | 是（`plugin-auto-review.test.js`、`notify.test.js`） |
| `src/runtime/workspace-sync.js` / `src/runtime/session-retire.js` | 会话挂入工作区；需求收尾后退役会话 | 有专属测试 |
| `src/integrations/ci-link.js` / `src/tools/tools-ci.js` | CI/PR 关联：入口瘦身 GitHub 载荷，dispatch 侧把 `external.received` 转成 `issue.linked` / `issue.ci`（折叠、汇总、`alert`、`ciGaps` 门禁）；`baton_issue_link` 在后者 | 是（`ci-link.test.js`、`plugin-ci-link.test.js`） |
| `src/integrations/mr-link.js` | MR 联动：入口瘦身 MR 评论/审查 GitHub 载荷（`mrGithubPayload`），dispatch 侧把 `external.received` 的 `mr_comment` / `pr` 转成 `issue.commented` / `issue.mr_review_requested`（`mrReviewer` fresh 只读审查；`ingress.github.ignoreAuthors` 过滤） | 是（`mr-link.test.js`、`plugin-mr-link.test.js`） |
| `src/integrations/mr-watch.js` | MR 自动发现：按 `mrWatch`（`off`/`auto`/`gh`/`glab`/`gt`）用本机已登录 CLI 轮询 worktree 需求的 MR 与评论，只 emit `external.received`（`pr` / `mr_comment`）；先对每个 workspace 校验全部候选列表命令再 emit；每 PR 用 meta 记评论基线 + `{state,sha,generation}`，首扫只建基线、之后仅新命名空间评论 id emit；分页最多 20×100；auto 读全部 remote（多已知 provider 歧义跳过）；`whenIdle()` 供 dispose 等待；写 `lastMrWatch` 诊断 | 是（`mr-watch.test.js`、`mr-watch-hardening.test.js` 假 `exec`；`plugin-mr-watch.test.js` 端到端） |
| `src/integrations/worktree.js` | 可选的每需求 git worktree（默认关）：开工建、验收/结束后干净才删；`worktreeStatus`/`worktreeAction` 编排：本地合并、PR/MR 状态与动作、串行锁、写诊断；git 经注入的 `exec`、CLI 经 `cliExec` | 是（`worktree.test.js` 假 exec；`plugin-worktree.test.js` 真 git + 注入 CLI） |
| `src/integrations/worktree-merge.js` | 本地主分支解析、冲突/脏状态预检、squash 提交 trailer 与 merge commit 回退、失败回滚；不碰远端 | 是（`worktree-merge.test.js` 真 git） |
| `src/integrations/worktree-pr.js` | `gh`/`glab`/`gt` 的 PR/MR 列表/详情/合并状态、平台合并方式、创建与合并；GitHub 术语 PR、GitLab/Gitea 术语 MR | 是（`worktree-pr.test.js` 注入 CLI） |
| `src/domain/bus.js` | 信封归一化、去重、seq、claim/lease、级联深度；连续 ack（乱序完成存内存 `completed`，重启靠 wake 幂等重放）、`logIndex` 仅 `{key,seq}` 元数据 + `logIndexEntries()`/`validatedLogIndexEntries()` live 校验、死信（`reviveDeadLetter` 已删） | 是（`bus.test.js`） |
| `src/domain/policy.js` | 决策链 L-target/L0/L1/L2/L3/L4 + 闸门顺序 | 是（`policy.test.js`） |
| `src/domain/issue.js` | issue/task 状态机与事件处理辅助函数；共享历史不得回放覆盖状态文件；`acceptanceGaps` 有 command 断言要求同 criterionId + command trim 后相等 + `exitCode===0` | 是（`issue.test.js`） |
| `src/domain/flows.js` | 面板「关系」tab 的状态/事件模型定义：状态含义、13+3 条设计迁移、29 种事件、8 类触发器、5 类消费方。**不读事件日志、不统计历史**；迁移由 `flows.test.js` 逐条对 `foldIssue`/`foldTask` 验证。按项目自定义的接缝在 `buildFlows()`：项目有 `.baton/stages.json` 时带上 `stages`/`stageFlow` 并返回 `source: 'project'`。设计原文 [`docs/guides/FLOWS.md`](../guides/FLOWS.md) | 是（`flows.test.js`） |
| `src/storage/store.js` | storage-domain 表封装 + 同步影子（未落盘的写立刻可读）；`peek` 只读引用不拷贝，落盘成功后 `confirmWrite` 清 shadow 与 `latestWrites`，失败写/旧 generation 保护不变 | 是（plugin-*.test 用内存 stub；`store-write.test.js`） |
| `src/storage/fsync-directory.js` | 跨平台存储兼容：`syncDirectory` 在 POSIX 保留目录项持久化屏障、Windows 跳过不支持的目录 fsync；`replaceFileSync` 在 Windows 对短暂占用的 rename 做有界重试。被 `domain-owner.js`、`project-files.js`、`bot-store.js`、`settings.js`、`stage-store.js`、`strict-import.js` 共用 | 是（`domain-owner.test.js`、`project-files.test.js`、`settings.test.js`） |
| `src/tools/tools.js` / `src/tools/tools-progress.js` / `src/tools/tools-ci.js` / `src/tools/tools-stages.js` / `src/tools/tools-issue.js` | 19 个 agent 工具（手写 ToolDefinition，不 import 宿主）；`baton_bot_list` 返回 `summary`（prompt 第一行派生）/`mcp`/`skills`/`load`/`running`；`baton_progress_update`、`baton_issue_link`、`baton_stage_advance` 在后三者 | 是 |
| `src/domain/stage-model.js` / `src/runtime/stages.js` / `src/storage/stage-store.js` / `src/tools/tools-stages.js` | 多阶段：定义校验与 `foldStage`（`foldIssue` 末尾调用，无阶段时原样返回）、阶段文案；运行时推进/gate/轮次与超时升级（挂在心跳 sweep 与 `beforeRecovery`）、首阶段 `bot` 开工前对齐（`startStage`，缺 bot 自动阻断）；`src/storage/stage-store.js` 是面板编辑器的读写（锁 + sha256 revision + 备份 + 原子替换）；`baton_stage_advance` 与最后阶段提交校验（见 [`docs/guides/STAGES.md`](../guides/STAGES.md)） | 是（`stage-model.test.js`、`plugin-stages.test.js`、`stages-ui.test.js`） |
| `src/integrations/mcp-http.js` / `src/tools/tool-names.js` | `POST /mcp` Streamable HTTP MCP（JSON-RPC initialize/ping/tools list+call；Bearer token、Origin、1 MiB 限制、参数 JSON-Schema 校验；无状态无 SSE）；`buildTools(api)` 同源工具定义；旧 `wb_*`/`wb_role_*` → `baton_*`/`baton_bot_*` 归一化 | 是（`mcp-http.test.js`、`plugin-mcp.test.js`、`tool-names.test.js`） |
| `src/domain/progress.js` | 需求进度记录：截断、patch 校验、折叠、打回批注、唤醒节（见 [`docs/guides/PROGRESS.md`](../guides/PROGRESS.md)） | 是（`progress.test.js`） |
| `src/integrations/ingress.js` | 入口签名规则（GitHub/通用 header、HMAC 常量时间比较），不碰总线 | 是（`ingress.test.js`） |
| `src/domain/commands.js` | comment/dispatch/completion 载荷构造，工具与面板共用 | 是 |
| `src/storage/settings.js` | 设置字段表 + 全局/项目两层归一化 + 项目配置文件读写 | 是（`settings.test.js`） |
| `src/host/wire.js` | Remote 契约（invocation 描述符） | 是（`wire-*.test.js` 与 client 镜像对比，夹具 `test/helpers/wire-fixture.js`） |
| `src/host/typert.js` | 宿主 Typert manifest | 是 |
| `src/host/service.js` | `WorkbenchService extends TypertRemoteService`，动态 import 宿主包 | 否（需要宿主 typert） |
| `src/web/client.js` | 浏览器 bundle：`main` 整页（`sidebar.panellist` 行选中它）；纯数据 chunk `src/web/client.spec.js`（wire 描述符镜像）、`src/web/client.dicts.js`（en/zh 文案）、`src/web/client.styles.js`（CSS + 图标路径 `GLYPHS`）；`npm run watch:client` 监听 chunk 并 touch 主文件 | 是（`wire-*.test.js` 用 `new Function` 加载；`loop-panel.test.js` 钉阶段/进度/CI/机器初审/阻塞分级与设置控件） |
| `scripts/host-smoke.mjs` | 真实宿主冒烟：在系统临时目录下建隔离 `DSH_HOME` + 临时 web profile，Windows 经 `cmd.exe` 调 `dsh.cmd` 并清理进程树；装插件、启动、验装配/入口/项目落盘/热重载/禁用恢复，自清理（**不进发布包**，`files` 只含 `scripts/migrate-lean.mjs` 与 `scripts/watch-client-chunks.mjs`，不含它） | 它自己就是验证器：`node scripts/host-smoke.mjs` |
