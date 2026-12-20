# Baton 文档

第一次使用先从仓库根目录的 [README](../README.md) 装好插件，再看 [使用指南](guides/USER-GUIDE.zh.md)（English: [USER-GUIDE.md](guides/USER-GUIDE.md)）。

## 我要完成一个任务

- [配置 profile、MCP、入口、通知和规则](guides/CONFIGURATION.zh.md) — 修改 `.dsh` profile 或接外部客户端时查；[English](guides/CONFIGURATION.md)。
- [理解并操作面板、需求旅程、验收、机器人和可选工作流](guides/USER-GUIDE.zh.md) — 第一次上手或向用户解释行为时读；[English](guides/USER-GUIDE.md)。
- [配置机器人（提示词、模型、并发、MCP/Skills/工具策略）](guides/BOTS.md) — 改机器人保存/绑定/预设挂载逻辑或排查机器人不生效时读。
- [调整设置（全局/项目两层）](guides/SETTINGS.md) — 加设置字段或排查设置保存/继承/冲突时读。
- [配置多阶段流程](guides/STAGES.md) — 改 `.baton/stages.json`、阶段 gate、轮次升级或阶段编辑器时读。
- [启用每条需求的 git worktree 与手动合入](guides/WORKTREE.md) — 改 worktree 创建/清理、本地合并、PR/MR 操作时读。
- [关联 CI/PR 并配置 CI 门禁](guides/CI-LINK.md) — 改 webhook 匹配、CI 汇总、`requireCiPass` 或 `baton_issue_link` 时读。
- [联动 MR 评论与新提交审查](guides/MR-LINK.md) — 改 GitHub/generic MR 载荷、匹配、`mrReviewer` 或 `mrWatch` 自动发现时读。
- [自动派审、出站通知与阻塞分级](guides/REVIEW-NOTIFY.md) — 改 `autoReviewer`、通知订阅/钉钉发送或 `needs` 语义时读。
- [使用 HTTP MCP 端点（Claude Code 等）](guides/MCP.md) — 改 `/mcp` 鉴权/协议/工具映射或接入外部客户端时读。

## 我要查一个事实

- [需求旅程、存活检测与独立验收](guides/LIFECYCLE.md) — 查状态、验收证据、续跑预算与会话归属时读。
- [状态与事件模型](guides/FLOWS.md) — 改事件/触发器/消费方或面板「关系」tab 时读；这是模型定义的权威来源。
- [项目存储、项目归属与迁移](guides/DATA-MODEL.md) — 查 `.baton/` 文件、项目判定或迁移边界时读。
- [需求进度记录](guides/PROGRESS.md) — 查进度字段、打回批注、唤醒注入时读。
- [验收/独立审查/任务预算的冻结契约](design/P0-SPEC.md) — 改数据形状或门禁规则前读。
- [面板（client 半）结构与 UI 约定](guides/PANEL-CLIENT.md) — 改 `src/web/client*.js`、字号 token、持久化键或排查面板入口前读。

## 我要改代码 / 参与维护

- 仓库根 [AGENTS.md](../AGENTS.md) — 常驻命令、目录地图、硬规则与按需阅读入口。
- [架构：内核 / 端口 / 适配器](contributing/ARCHITECTURE.md) — 改宿主调用、新增端口或调整模块依赖前读。
- [硬约束全文](contributing/HARD-CONSTRAINTS.md) — 改任何行为前先扫一遍踩过的坑。
- [模块地图（按文件）](contributing/MODULES.md) — 不知道某个文件放哪或负责什么时查。
- [验证状态与证据](contributing/VALIDATION.md) — 判断某项能力是否真的验证过、边界在哪时读；最新结论在最上面。
- [发布与已知偏离](contributing/RELEASE.md) — 发版前核对。
- [工作区通用插件开发手册](WORKSPACE-DEV.md) — 改其它插件，或需要通用插件的骨架、调试、测试与发布流程时读（工作区根 `AGENTS.md` 也引用它）。
- 设计稿与计划：[P0 规格](design/P0-SPEC.md)、[项目存储设计](design/specs/2026-11-21-baton-project-storage-design.md)、[MCP 端点设计](design/specs/2026-12-19-mcp-endpoint-design.md)、[MCP 实现计划](design/plans/2026-12-19-mcp-endpoint.md) — 只作设计背景，现行行为以 guides 与代码为准。

## 历史记录

- [交接与验证归档索引](handoffs/README.md) — 最新交接快照、历史验证记录与一次性决策；**只作历史背景**，与现行文档冲突时以现行文档和代码为准。
- [AGENTS.md 验证记录归档](handoffs/VALIDATION-NOTES.md) — 2026-12-20 之前从常驻文件移出的逐条验证记录。
- 面板截图在 [`screenshots/`](screenshots/)，由 2026-11-30 的真实宿主数据注入核对产生。
