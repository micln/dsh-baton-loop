# 交接与验证归档

这里放带日期的一次性交接与验证快照：只作历史背景，**不是现行规范**；与当前实现冲突时以代码、专题文档和 [`../contributing/VALIDATION.md`](../contributing/VALIDATION.md) 为准。

## 交接快照（最新在前）

| 文件 | 内容 |
|---|---|
| [`HANDOFF-2026-12-26-windows-workbench-service.md`](HANDOFF-2026-12-26-windows-workbench-service.md) | 2026-12-26 Windows 首次启动 `active Service "workbench" is unavailable`：目录 fsync `EPERM` 根因、跨平台目录屏障、只读备份句柄、domain 锁死进程回收、测试与真实宿主 RPC 验证 |
| [`HANDOFF-2026-12-20-audit-fixes.md`](HANDOFF-2026-12-20-audit-fixes.md) | 2026-12-20 16 项审计修复：raw 入口/人工预算、旧审查员、seq 崩溃修复、项目事件预检、规则与模型接线、schema/设置、role 生命周期与 ErrorBoundary、死信 UI/重试、Service/端口契约、默认域锁、client.spec chunk 与 watcher、打包白名单 |
| [`HANDOFF-2026-12-19-ui-refresh.md`](HANDOFF-2026-12-19-ui-refresh.md) | 全页面视觉刷新：`client.styles.js` 末尾的覆盖层（pill tab、品牌块、ink 派生 wash/line、圆角卡片、focus ring、禁用开关、reduced-motion）、`roleHint` 文案缩短、机器人页首次自动选中第一个启用 bot、`ui-refresh.test.js` |
| [`HANDOFF-2026-12-19-issue-worktree-toggle.md`](HANDOFF-2026-12-19-issue-worktree-toggle.md) | 新建需求抽屉「创建 worktree」复选框：逐需求 `useWorktree` 覆盖 `worktreeMode` 默认，不勾选留在当前分支；`createIssue` 第 7 参 / `baton_issue_create({worktree})`、`workspaceOptions.worktreeMode`、旧宿主降级 |
| [`HANDOFF-2026-12-19-project-bots.md`](HANDOFF-2026-12-19-project-bots.md) | 项目级机器人（`.baton/bots.json` + `bot-store.js`）、每机器人 `disabled`、首次安装 6 人研发小队 seed、新建按钮移到列表底部与紧凑 ID、归属选择/列表标识、`botSave`/`roleSave` 13 参及旧宿主降级 |
| [`HANDOFF-2026-12-19-bot-new.md`](HANDOFF-2026-12-19-bot-new.md) | Bot 新建入口（`RoleBody` 底部「新建机器人」按钮）、id 自动生成且只读（`newRoleId`/`newRoleDraft`）、空草稿持久化闸门 |
| [`HANDOFF-2026-12-19-bot-roster.md`](HANDOFF-2026-12-19-bot-roster.md) | Bot 名册：提示词第一行即能力摘要、跨机器人名册注入 system prompt section、`baton_bot_list` 的 `summary`/`mcp`/`skills`/`running`、种子提示词第一行约定 |
| [`HANDOFF-2026-12-19-context-prompt.md`](HANDOFF-2026-12-19-context-prompt.md) | 唤醒简报与 Bot 提示词注入：issue_get 补字段/评论游标、stageBrief 瘦身、payload 摘要、agent 作用域 system prompt section 与旧宿主回退、重复注入竞态与意图冻结 |
| [`HANDOFF-2026-12-19-architecture-ports.md`](HANDOFF-2026-12-19-architecture-ports.md) | 架构端口化：`host-dsh.js` 适配器 / 端口契约 / 边界棘轮 / 模块去 ctx；端口语义、行为变化、未做的 client 拆分与加宿主调用的流程 |
| [`HANDOFF-2026-12-19-bot-mcp-skills.md`](HANDOFF-2026-12-19-bot-mcp-skills.md) | 工具目录空白修复（0.3 `getAll(scope)` + preset scope）；按机器人 MCP/skills 白名单的数据模型、生效机制、被遮蔽机制、旧宿主降级与未验证边界 |
| [`HANDOFF-2026-12-19-stages-editor.md`](HANDOFF-2026-12-19-stages-editor.md) | 阶段流程可视化与配置：首阶段 bot 对齐、stageDefs 补全、阶段编辑器、`stages`/`saveStages` RPC 与 `stage-store.js`、关系页阶段管线；验证/合并注意 |
| [`HANDOFF-2026-12-19-worktree-merge.md`](HANDOFF-2026-12-19-worktree-merge.md) | worktree 验收后手动合入（本地 squash/merge commit）+ PR/MR 两个按钮；状态 RPC、provider 选择、测试与未验证边界 |
| [`HANDOFF-2026-11-27-p0.md`](HANDOFF-2026-11-27-p0.md) | P0 落地：验收标准/证据、独立验收、任务预算；合并注意、未做项与维护提示 |
| [`HANDOFF-2026-11-21-file-size-split.md`](HANDOFF-2026-11-21-file-size-split.md) | 单文件行数限制、测试文件与 `index.js` 拆分结果；**跟进记录**（2026-11-22）：chunk 热更新实测结论（逻辑块不拆）、纯数据块拆到 `client.dicts.js`/`client.styles.js`、`AGENTS.md` 瘦身、git 基线 |
| [`HANDOFF-2026-11-21-project-storage.md`](HANDOFF-2026-11-21-project-storage.md) | 项目存储交接（§3–§5 的「尚未迁移/不可默认启动」已过时，见 [`DATA-MODEL.md`](../guides/DATA-MODEL.md)）：需求、方案、未完成代码、迁移阻点 |
| [`HANDOFF-2026-11-21.md`](HANDOFF-2026-11-21.md) | 较早的插件开发和历史验证记录；与最新交接冲突时以后者为准 |

规则：新的交接文档放 `docs/handoffs/HANDOFF-<YYYY-MM-DD>.md`，并在上表加一行；**不要写进 `/tmp`**。进度与一次性结论写这里，稳定约定写专题文档。

## 其它归档

- [VALIDATION-NOTES.md](VALIDATION-NOTES.md) — 2026-12-20 之前 AGENTS.md 里的逐条验证记录（已从常驻文件移出，保留作历史证据）。
