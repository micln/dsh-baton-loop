# HANDOFF 2026-12-19 — Bot 名册：提示词第一行即能力摘要

> **状态：历史快照（2026-12-19）。** 本文只保留当时的交接记录，不代表现行行为；现行文档见 [docs/README.md](../README.md)，最新验证见 [VALIDATION.md](../contributing/VALIDATION.md)。

让每个 BOT 默认知道还有哪些 BOT、各自擅长什么，并能按能力和余量派活。
**不设独立的能力说明字段**：机器人的提示词第一行就是名册里的一句话摘要，其余行是给本会话的详细指令。

> 同日中间版本曾加过 `role.description` 字段、RPC 第 11 参和面板输入；按用户意见「能力说明和提示词合成一个」已删除，改为提示词第一行。

## 做了什么

1. **摘要 = 提示词第一行**：`roles.js` 导出 `roleSummary(role)`（取第一个非空行、trim、超过 80 字截断加 `…`）和 `botRosterText(roles, selfId)`（按 id 排序、排除自己，每行 `- id（name）：摘要`，末尾一行指引 `baton_bot_list` / `baton_issue_assign` / `baton_task_dispatch`，没有任何其他机器人时返回 `''`）。没有 `description` 存储字段，`normalizeRole`/`saveRole` 不管它。
2. **名册注入**：`applyRolePolicy` 把 `prompt.trim()` 与名册用 `\n\n` 拼成同一个 `workbench:bot-role` system prompt section 文本，**整段 `sectionText` 进签名**——任何机器人的提示词/名字变化都会在下一次 apply 时替换 section。`saveRole` 只重放绑定该角色的会话，别的机器人要到下一次唤醒/入队/巡检（都会 apply）才刷新，不是实时。空提示词但名册非空仍注册 section。旧宿主（无 agent 作用域 system prompt）只走首唤前缀（自己的 prompt），名册只能靠 `baton_bot_list`。
3. **`baton_bot_list`** 返回每个机器人：`id/name/avatar/summary`（派生自 prompt 第一行）`/model/prompt/allow/deny/mcp/skills/load/running`。`running` = 当前 `state === 'in_progress'` 且 assignee 为该 bot 的需求数，用 `api.listIssues({ state: 'in_progress', limit: 100000 })` 取全量（默认 limit 20 会截断）；不返回排队数。`baton_bot_save` 没有 `description` 参数（schema 仍 `additionalProperties: false`）。
4. **种子**：`steward` / `verifier` 的 prompt 第一行是能力摘要，第二行起才是角色指令；`steward` prompt 要求先 `baton_bot_list` 看能力、工具/技能与 `running/load` 再按能力和余量派单。`seedRoles` 不会覆盖已有机器人的 prompt——旧机器人的名册摘要就是它现有 prompt 的第一行（长则截 80 字）。`client.js` 的 `ROLE_SEEDS` 兜底同步。
5. **面板 / RPC 不变**：`RoleBody` 不加能力说明输入；提示词 textarea 是第一个 textarea（rows=4），草稿/readRoleDraft/persistRoleDraft 不变。`botSave`/`roleSave` 仍 10 参（末尾 `mcp`,`skills`），旧宿主 8 参降级沿用 `staleAccessSignature` / `roleAccessNeedsRestart`。`wire-contract.test.js` 重新钉 `slice(-2) = ['mcp','skills']`。

## 关键位置

- `roles.js`：`roleSummary` / `botRosterText` / `applyRolePolicy`（`sectionText` + `signature`）/ `seedRoles`（第一行摘要）
- `tools.js`：`baton_bot_list`（`summary` + `mcp`/`skills`/`load`/`running`）
- `client.js`：`ROLE_SEEDS` 提示词；无 description 输入、无第 11 参
- `client.dicts.js`：`roleHint` 说明「提示词第一行进入名册」
- 测试：`bot-roster.test.js`（4 个：名册/摘要截断/save+list 派生摘要/access+running）、`role-system-prompt.test.js`（跨机器人提示词刷新名册用例）、`wire-contract.test.js`（10 参）、`wire-panel-state.test.js`（草稿形状恢复）、`service.test.js`
- `client.js` 行数回到 7089（与改动前一致），`size-limit.test.js` LEGACY 保持 7089

## 行为变化 / 注意

- **名册摘要就是提示词第一行**：写提示词按「第一行简介 + 换行 + 详细指令」；没有换行时取开头（截 80 字加 `…`）。没有单独字段可改摘要。
- **跨机器人名册不是即时的**：见上；测试里要显式 `api.applyRolePolicy(sessionId)`。
- **没有做语义路由**：分工仍靠人/调度者读名册与 `baton_bot_list` 后显式 `baton_issue_assign` / `baton_task_dispatch`，或按项目 `.baton/stages.json` 固定阶段 bot。

## 验证（2026-12-19 实测）

- 全量 `npm test`：**922 tests / 914 pass / 8 skipped / 0 fail**（上一版 923/915/8，去掉 1 个已不再存在的 description 测试）。
- `npm pack --dry-run`：65 files（无新增运行时文件）。
- **未验证**：真实 DSH 宿主浏览器里的界面渲染与保存（本次没改 UI 结构）；真实 LLM 读名册后的分工效果；`node scripts/host-smoke.mjs` 仍是已知 `/plugins/events` 404 基线，未跑通。
