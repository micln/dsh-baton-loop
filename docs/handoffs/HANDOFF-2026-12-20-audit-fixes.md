# 交接：Baton 16 项审计修复（2026-12-20，master）

> **状态：历史快照（2026-12-20）。** 本文只保留当时的交接记录，不代表现行行为；现行文档见 [docs/README.md](../README.md)，最新验证见 [VALIDATION.md](../contributing/VALIDATION.md)。

本轮**没有新开分支**，直接在当前 `master` 工作区修复并提交。基线为 `0fee782`。目标是关闭上一轮审计列出的 16 条产品、功能与架构问题；没有新增远程、没有发布 npm。

## 修复清单（按审计编号）

1. **raw 入口不能注入生命周期事件，也不能伪造 human 预算豁免。** 新增 `raw-events.js`：`RAW_EVENT_BLOCKED_TYPES` 取 `EVENT_DEFINITIONS` 中除 `external.received` 外的全部内置类型；`baton_bus_emit` 与 HTTP ingress 在 append 前调用 `assertRawEventType`，拒绝时 `code: 'raw_event_forbidden'`。非内置自定义类型仍然允许。`humanWakeOf` 只看 `HUMAN_WAKE_SOURCES` 白名单 **且** `payload.bySessionId === 'human'`；raw tool 会用自己的调用者 actor 覆盖 `payload.bySessionId`，不再信任 `payload.by` / `payload.comment.actor`。测试：`tool-command.integration.test.js`、`ingress-http.test.js`、`wake-budget.test.js`。
2. **旧 reviewer 迟到裁决不能作用到新提交或已验收需求。** `auto-review.js` 为新审查会话写 `meta/reviewerSession:<sessionId>` 的 `{issueId, submittedEventId}` tombstone（store 的 key 会把 `:` 规整为 `-`，读写都走 `reviewerSessionKey` 即可）。`reviewIssue` 在 stage gate 前比对 tombstone，并且即使旧审查会话没有 tombstone（升级前遗留），当前 `issue.reviewRequest.sessionId` 与调用者不符也会按 `stale reviewer` 拒绝；已 `accepted`/`closed` 的需求上迟到的最终裁决也会被拒绝。`issue.submitted/reviewed/machine_reviewed/closed` 的 fold 清空 `reviewRequest`，`session-retire` 按 `previousReviewerSessionId` 退役旧审查会话。测试：`plugin-auto-review.test.js` 的 superseded、legacy-no-tombstone 与 terminal-state 用例。
3. **Store 失败写入后重启不再复用 seq 或吞事件。** `Bus.repair()` 在 boot 时把 `meta.seq` 抬到现存日志最大 seq，删除没有对应 log 事件的 `dedupe` 行；`append()` 的 duplicate 分支只在命中同 `dedupeKey` 的现存日志时才算重复，否则删掉孤儿 dedupe 继续写；`index.js` boot 调 `repair()` 并 flush。测试：`bus.test.js`、`store-write.test.js`（崩溃后 seq 写失败重试、log 写失败重试）。
4. **畸形项目事件不再永久 quarantine。** `emit-event.js` 在写 `projectWrite` intent/flush 前，用 `project-files.validateRecord` 预检事件、issue 投影与 task 投影（剥离 workspace 路径字段、comments 的 seq）；畸形 `issue.created`（如 `issueId: "../bad"` 或缺 title）在落 intent 前失败，不留 intent。`refreshProjects` 完整干净重读后清除遗留 `projectWrite-<hash>` meta、`partialError`/`error`；boot 不再因为遗留本地 intent 拒绝启动。测试：`project-recovery.test.js`、`plugin-start-rollback.test.js`。
5. **README 的订阅规则字段与实现对齐。** `plugin-config.normalizeConfig` 接入 `config.rules`（非空 `rulesSeed` 优先）；`policy.ruleMatches` 支持 `when.partition`（精确匹配，尾部 `*` 为前缀），`decide` 取 `rule.then ?? rule.wake`；规则只在 stored `rules` 表为空时于首次读取播种。测试：`policy.test.js`、`plugin-roles-wake.test.js`。
6. **bot.model 对普通 worker 会话生效。** 抽出共享 `resolveBotModel(role, models, base, trace)`（`auto-review.js`），`agent-sessions.createAgent` 在创建前按 `roleOf(sessionId)` 或 issue assignee 对应 role 解析 bot 模型并写入 `meta/sessionModel_<id>`；已有 pin 优先。模型目录不可用或未提供该模型时 worker 启动失败但保留可重试错误，不静默退化到默认模型；审查路径仍记录 skip。测试：`role-model.test.js`、`plugin-auto-review.test.js`。
7. **`baton_issue_unblock` 重置预算。** `commands-api` 导出 `resetWakeBudget`，tool 在 emit 前调用；panel 走同一 helper。测试：`tool-command.integration.test.js`。
8. **issue state schema 与查询更新。** `baton_issue_list` / `baton_issue_comment` 的 JSON Schema enum 用 `ISSUE_STATES` + `LEGACY_ISSUE_STATES`（含 `open`/`done` 别名）；`queries.listIssues` 归一化别名；`issue.js` 的 `issue.commented` 折叠也归一化 `payload.state`。测试：`tool-command.integration.test.js`。
9. **设置默认与清空。** `service.roleSave` 空/0 并发传 `undefined` 给 `saveRole`，由 `fleetLoad()` 读当前 Settings 默认，不再写死 3；`settings-api` 在创建时捕获每个 `SETTINGS_FIELDS` 的 profile/default 基线，`applyGlobalSettings` 每次先回基线再叠加已存值，清空输入即时恢复默认（不只是重启后）。测试：`service.test.js`、`plugin-settings-restart.test.js`。
10. **热重载释放 role 副作用，boot 补挂活会话。** `roles.releaseRolePolicies()` 遍历 `roleApplies` 释放 tool/prompt/skill disposer 并清空 map，置于 `finish()` 的 store flush 之后、关闭之前；`released` 标记与 `runtime.disposed` 阻止在途 skill chain 之后重装。boot 注册 `onCreated` 后遍历 `host.agentRuntime.list()` 对已绑定会话重新 `applyRolePolicy` + `applyRoleSkills`。测试：`role-load.test.js`。
11. **面板错误边界。** `WorkbenchPage` 删除 `try { return PageBody(props) } catch { return null }`，直接返回 `PageBody(props)`；`apply()` 的 main slot 在 `React.Component` 可用时注册真实 ErrorBoundary 包装（`getDerivedStateFromError` + `componentDidCatch` 记 `dbg`），test stub 无 `Component` 时保持原来的直挂以不破坏离线测试。
12. **Service 契约测试与端口契约补全。** `service.test.js` 增加全部 41 个 wire 方法在 `Service.prototype` 存在且参数个数相等的测试（当前 41/41）。`port-contract.test.js` 为 memory 与 dsh 两实现补 resume（释放后恢复 preset/新 model options）、`models.providers/list`、preset scope 工具与 skill catalog、`http.register` 成功路径和 `hideSkill`；fake DSH ctx 新增 `agents.resume`、`sessionQuery` 会话记录、`agentPresets.acquireScope`、llm/webServer/skills。`host-memory.js` 同步支持 `presetTools`/`presetSkills`/`skillCatalog(preset)`。
13. **client 体积、chunk 热更新。** 将约 480 行的浏览器 `WORKBENCH_SPEC` 镜像从 `client.js` 搬到纯数据 chunk `client.spec.js`（`loadChunks` 在 `$mount` 前加载并刷新 `WORKBENCH_SPEC/INVOCATIONS/REMOTE` 与 `core` 对应字段；node 测试可给 factory 传第二参数同步预载）。`client.js` 7336 → 6959 行，`size-limit.test.js` LEGACY 同步下调到 6959；`client.dicts.js` 787 行、`client.styles.js` 783 行（仍低于 800）。新增 `scripts/watch-client-chunks.mjs` 与 `npm run watch:client`：监听 `client.*.js` chunk，防抖后 touch `client.js` 使宿主 rev 变化；README 说明改 chunk 后仍需刷新页面。测试：`size-limit.test.js`、`chunk-watch.test.js`、`wire-contract.test.js`。
14. **死信明细与重试。** `queries.deadLetters()` 补齐 subscriptionId/seq/eventId/type/source/partition/subject；`Bus.retryDeadLetter(key)` 删死信行与 claim、清掉该订阅 `completed`、把 cursor 回退到 `seq-1` 并返回 `{retried, subscriptionId, seq}`；`commands-api.retryDeadLetter` flush 后 `pumpNow()`；wire/client 镜像新增 `deadLetters` 与 `retryDeadLetter`（service 同步）；Events 页显示类型/序号/订阅/尝试次数/错误与重试按钮，旧宿主显示重启提示。测试：`bus.test.js`、`dead-letters.test.js`、`events-tab.test.js`、`wire-contract.test.js`、`service.test.js`。
15. **默认路径跨进程 domain 锁。** 默认 `host.storage` 分支在 `openStore` 前 `acquireDomainOwner(config.domainLockPath ?? defaultDomainLockPath())`；`defaultDomainLockPath()` 用 `$DSH_HOME`（未设为 `~/.dsh`）下 `storages` 的规范真实路径，锁文件为 `baton.lock`；第二活实例 boot 失败 `domain already owned`。`Bus` owner 改为 `workbench-<pid>-<randomUUID>` 每实例唯一。严格后端仍用自己的锁。测试：`domain-lock-default.test.js`；`strict-runtime.integration.test.js` 的启动夹具改用临时 `domainLockPath`，避免碰真实用户 home。
16. **打包清理。** `package.json.files` 增加 `raw-events.js`、`client.spec.js`、`migrate-lean.mjs`、`scripts/watch-client-chunks.mjs`；移除只被测试使用的 `migration.js`、`strict-import.js`（源码与历史测试仍保留在仓库）。`strictStoragePath` 继续作为可选实验性后端保留，文档不再宣称默认/已完成；`npm pack --dry-run` 68 files。

## 验证

- `npm test`：**975 tests / 975 pass / 0 skipped / 0 fail**（master，Typert peer 可用）。新增/修改测试文件：`project-recovery.test.js`、`role-model.test.js`、`domain-lock-default.test.js`、`dead-letters.test.js`、`chunk-watch.test.js`，以及 `tool-command.integration.test.js`、`ingress-http.test.js`、`wake-budget.test.js`、`plugin-auto-review.test.js`、`policy.test.js`、`plugin-roles-wake.test.js`、`plugin-settings-restart.test.js`、`service.test.js`、`bus.test.js`、`store-write.test.js` 等既有测试按新行为更新。
- `npm pack --dry-run`：**68 files**；确认含 `raw-events.js`、`client.spec.js`、`migrate-lean.mjs`、`scripts/watch-client-chunks.mjs`，不含 `migration.js` / `strict-import.js`。
- `node --check client.js client.spec.js` 通过；`git diff --check` 无输出。
- 新增/变更主要模块：`raw-events.js`、`bus.js`、`emit-event.js`、`projects.js`、`auto-review.js`、`agent-sessions.js`、`roles.js`、`commands-api.js`、`queries.js`、`service.js`、`wire.js`、`client.js`、`client.spec.js`、`settings-api.js`、`tools.js`、`index.js`、`host-memory.js`。

## 未验证 / 边界

- 真实宿主冒烟 `node scripts/host-smoke.mjs` 本轮**没有重跑**；此前在 DSH 0.3.0-rc.4 上停在宿主侧 `client module /plugins/events` 404（基线已知），不能宣称真实宿主通过。
- 真实 LLM worker 会话实际按 bot.model 运行、真实 webhook、桌面 profile、Windows 严格存储、真实浏览器点击死信重试按钮都没有端到端实测；对应的离线契约/集成/渲染树测试均通过。
- 死信重试是“从该事件起回退该订阅 cursor 重放”，其后的事件可能重放；wake intent/delivered 保证已投递唤醒幂等。旧版 `reviveDeadLetter` 仍不存在。
- `strictStoragePath` 仍是可选实验性路径（需要离线初始化目录与自有 `owner.lock`），不是默认存储的替代验证结论；`migration.js`/`strict-import.js` 仍是不发布、不使用的草稿。
- 旧审查员 tombstone 缺失的历史升级场景有 current `reviewRequest.sessionId` 兜底；若历史数据里既无 tombstone 又没有新的 reviewRequest，独立 agent reviewer 的既有能力仍被保留（不额外强制 human 终审）。
- 规则种子只在 stored `rules` 表为空时播种；之后修改 `config.rules` 不会覆盖已存规则。
- `client.dicts.js` 787 行、`client.styles.js` 783 行仍接近 800 软硬顶，只是低于硬顶；后续新增文案/样式先拆分或替换。`client.js` 仍 >800 行，LEGACY 已从 7336 降到 6959。
