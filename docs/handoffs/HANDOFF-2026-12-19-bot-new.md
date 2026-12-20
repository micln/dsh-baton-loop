# HANDOFF 2026-12-19 — Bot 新建入口与自动 ID

> **状态：历史快照（2026-12-19）。** 本文只保留当时的交接记录，不代表现行行为；现行文档见 [docs/README.md](../README.md)，最新验证见 [VALIDATION.md](../contributing/VALIDATION.md)。

面板原来没有「新建机器人」入口：有角色时点哪一行都是编辑它，只能清空已有角色来凑合；id 还要手输。
这次：id 自动生成且只读；编辑器底部加「新建机器人」按钮；空草稿也带生成 id。

> 后续变更：同日的 [`HANDOFF-2026-12-19-project-bots.md`](HANDOFF-2026-12-19-project-bots.md) 已把新建按钮挪到机器人列表底部、把 ID 改成紧凑只读行，并加了项目级机器人、禁用与研发小队预设。本文的按钮位置/ID 输入框描述只代表当时。

## 做了什么

1. **`newRoleId(roles, random = Math.random)`**（client.js，`core` 导出）：`bot-` + 8 位随机 base36，重掷直到不在当前 `roles` 的 id 里（1000 次兜底 `bot-<时间戳>`）；`random` 可注入供测试。
2. **`newRoleDraft(roles, tools)`**：`{ id: newRoleId(roles), name: '', avatar: '', prompt: '', ...roleDraftPolicy(null, tools), model: '', load: '' }`。初始 state（无本地草稿时）、`removeRoleDraft` 删除后的重置、`RoleBody` 的 `empty` 兜底全部改用它；`readRoleDraft` 读出的旧草稿 id 为空时，state 初始化补一个生成 id。
3. **ID 只读**：`RoleBody` 的 id 输入加 `readOnly: true` / `aria-readonly` / `title: t('roleIdHint')`，聚焦全选，无 `onChange`。需求、派单、stage 都按 id 引用机器人，改名会留下悬挂引用，所以不再可编辑。
4. **新建按钮**：`RoleBody` 底部 `.wb-actions.wb-role-actions` 最前加 `.wb-btn.wb-role-new`（文案 `roleNew`，`disabled: state.busy`）；`onClick` 设 `roleId: ''`、`roleDraft: newRoleDraft(panel.get().roles, panel.get().tools)`、清 `roleError`/`notice`。列表为空时右侧仍渲染 `RoleBody`，空态也能新建。
5. **持久化闸门**：`persistRoleDraft` 原来跳过 `id/name/prompt` 全空的草稿；空草稿现在有生成 id，故改成「`name === '' && prompt === '' && textOf(draft.originalPolicy?.id) === ''` 才跳过」。只带生成 id 的全新空草稿不落盘（不覆盖存档 / 不触发 delayed-deletion 用例失败）；选中的已有机器人（有 `originalPolicy.id`）或输入了 name/prompt 的照常持久化。
6. **字典**：新增 `roleNew`、`roleIdHint`（en/zh）；`roleId` 改成「自动生成」；`roleEmpty` 提到「新建机器人」按钮。

## 关键位置

- `client.js`：`newRoleId` / `newRoleDraft`（`roleDraftPolicy` 之后）、state 初始化、`removeRoleDraft`、`persistRoleDraft`、`RoleBody`（id 输入、底部按钮）、`core` 导出 `newRoleId`/`newRoleDraft`
- `client.dicts.js`：`roleNew` / `roleIdHint` / `roleId` / `roleEmpty`
- 测试：`tool-groups.test.js` 追加 2 个（`newRoleId` 生成/去重，New bot 按钮 + 只读 id + 新草稿 id 已生成）；`wire-contract.test.js` 的 delayed bot deletion 用例回归了空草稿不落盘
- `size-limit.test.js`：`client.js` 7089 → **7138**（本改动 +49 行，无预留）

## 注意

- `baton_bot_save` / `roleSave` RPC 的签名没变：仍要显式 id（agent/MCP 调用方传自己的 id，面板传草稿里的生成值）。`roleSavePolicy` 的「不能用已有 id 新建」保护还在。
- `baton_bot_save` 的参数 `id` 仍是必填；自动生成只发生在面板（`newRoleDraft`）。如果以后想让 agent 也能不传 id，需要另改 schema/RPC，不在本次范围。
- 生成 id 只和当前 `roles` 名单去重；多标签页同时新建的极端碰撞未处理（8 位 base36 约 2.8e12 种）。
- 空草稿的「工具勾选」如果没填 name/prompt 不会被持久化（`persistRoleDraft` 闸门按 name/prompt/originalPolicy.id 判断）；HMR 期间这类未命名草稿的勾选会丢，这是为不覆盖存档做的取舍。

## 验证（2026-12-19 实测）

- 全量 `npm test`：**924 tests / 916 pass / 8 skipped / 0 fail**（上一版 922/914/8，新增 2）。
- `node --test tool-groups.test.js`：8/8；`npm pack --dry-run`：65 files（无新增运行时文件）。
- **未验证**：真实宿主浏览器里点「新建机器人」→ 填表 → 保存的完整交互（只有 stub React 的树测试）；真实保存后 list/assignee 显示；真实 LLM 分工效果（沿上一条未验证）。
