# HANDOFF 2026-12-19 — Bot 能力说明与跨机器人名册

让每个 BOT 默认知道还有哪些 BOT、各自擅长什么，并能按能力和余量派活：
`role.description`（一句话能力说明）+ `baton_bot_list` 扩充 + 名册注入每个机器人的 system prompt section。

## 做了什么

1. **`role.description`**：机器人新增 `description`（trim，最多 200 字，`DESCRIPTION_MAX`）；缺省为 `''`，旧数据由 `normalizeRole` 补齐。面板「基本信息」在头像提示和提示词之间多一个单行输入 `wb-role-description`（maxLength 200）；草稿带 `description` 和 `originalDescription`。
2. **名册**：`roles.js` 导出 `botRosterText(roles, selfId)`（纯函数，按 id 排序、排除自己、摘要 = `description`，为空时取 prompt 第一行、超过 80 字加 `…`），附一行指引：`baton_bot_list` 看完整资料、`baton_issue_assign` / `baton_task_dispatch` 派活。
   `applyRolePolicy` 把「自己的 prompt + 名册」以 `\n\n` 拼成同一个 `workbench:bot-role` section 文本，**并把这个文本纳入签名**——任何机器人的说明/提示词变化，下一次 apply（每次唤醒/入队/存活巡检都会调）会替换 section。
3. **`baton_bot_list`** 返回每个机器人：`id/name/avatar/description/model/prompt/allow/deny/mcp/skills/load/running`。
   `running` = 当前 `state === 'in_progress'` 且 assignee 为该 bot 的需求数（用 `api.listIssues({state:'in_progress', limit:100000})` 取全量，不走默认 20 条分页）。不返回排队数。
4. **`baton_bot_save`** 接受可选 `description`；`botSave`/`roleSave` RPC 末尾追加第 11 个参数 `description`（`wire.js` 与 `client.js` 的 `WORKBENCH_SPEC` 镜像同步）。旧宿主降级：错误带 `arguments-invalid`+`description` 时，说明没改过就退到 10 参重试；10 参仍被拒（8 参旧宿主）或直接报 mcp/skills 时，access 没改过再退到 8 参；改过就显示 `roleDescriptionNeedsRestart` / `roleAccessNeedsRestart`，不静默丢。
5. **种子**：steward/verifier 加了 description；steward prompt 加了「先 `baton_bot_list` 看能力、工具/技能与 running/load，再按能力和余量派单」。已有机器人的 prompt 不会被 seed 覆盖；它们 description 为空时名册回退到 prompt 第一行。`client.js` 的 `ROLE_SEEDS` 兜底同步。

## 关键位置

- `roles.js`：`DESCRIPTION_MAX` / `normalizeDescription` / `roleSummary` / `botRosterText` / `normalizeRole` / `saveRole` / `seedRoles` / `applyRolePolicy`（`sectionText` + `signature`）
- `tools.js`：`baton_bot_list` / `baton_bot_save`
- `wire.js` + `client.js`（`WORKBENCH_SPEC` 镜像、`RoleBody` 的 `wb-role-description`、`save()` 降级链、`staleDescriptionSignature` / `roleDescriptionChanged` 导出）、`service.js`（`botSave`/`roleSave` 第 11 参透传）
- `client.dicts.js`：`roleDescription` / `roleDescriptionPlaceholder` / `roleDescriptionNeedsRestart`，`roleHint` 提到名册
- 测试：`bot-roster.test.js`（4 个：名册/摘要/description 往返/running 计数）、`role-system-prompt.test.js`（改 5 处断言 + 新增 1 个跨机器人名册刷新用例）、`wire-contract.test.js`（第 11 参 + 新 helper 断言）、`service.test.js`（description 透传）
- `size-limit.test.js`：`client.js` 额度 7089 → **7142**（本改动新增 53 行，无预留）

## 行为变化 / 注意

- **空提示词 + 有名册时仍会注册 section**（旧行为是空提示词删除 section）；只删自己的文字不会丢名册。没有其他机器人时名册为空，才回到不注册。
- **跨机器人名册不是即时的**：`saveRole` 只重放绑定该角色的会话；别的机器人的名册在下一次 `applyRolePolicy`（下一次唤醒/入队/巡检）才刷新。这是预期，别宣称实时。
- **旧宿主（无 agent 作用域 system prompt）** 的首唤前缀仍只有自己的 prompt（`wake.js` 没改）；名册只能靠 `baton_bot_list`。这是明确降级。
- `baton_bot_list` 返回的 `mcp`/`skills` 是 `null | string[]`（null=全部）；`running` 只数 `in_progress`，不包含 ready 排队。
- 没有做语义路由：分工仍靠人/调度者读名册与 `baton_bot_list` 后显式 `baton_issue_assign` / `baton_task_dispatch`，或按项目 `.baton/stages.json` 固定阶段 bot。

## 验证（2026-12-19 实测）

- 全量 `npm test`：**923 tests / 915 pass / 8 skipped / 0 fail**（基线 917/909/8，新增 6 个）。
- `npm pack --dry-run`：见提交前记录（未新增运行时文件，仍 65 files）。
- **未验证**：真实 DSH 宿主浏览器里的输入框渲染与保存；真实宿主旧网关对 `description` 的实际错误文案（按现有 `arguments-invalid: unexpected "..."` 模式匹配）；真实 LLM 读名册后的分工效果；`node scripts/host-smoke.mjs` 仍是已知 `/plugins/events` 404 基线，未跑通。
