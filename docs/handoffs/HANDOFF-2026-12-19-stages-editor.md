# 交接：阶段流程可视化与配置（2026-12-19，分支 `feat/stages-editor`）

> **状态：历史快照（2026-12-19）。** 本文只保留当时的交接记录，不代表现行行为；现行文档见 [docs/README.md](../README.md)，最新验证见 [VALIDATION.md](../contributing/VALIDATION.md)。

## 做了什么

1. **首阶段 bot 开工前生效**：`stages.startStage(issue)` 在 `queue.js` 的 `pumpQueues` 循环开头判断——需求 `ready`、还没进入任何 `stage`、`stages[0].bot` 有写且不等于当前 `assignee` 时，先发 `source: 'workbench'` 的 `issue.assigned` 对齐负责人，再继续普通队列开工；bot 等于当前负责人不动；bot 不存在时不建会话，直接 `issue.blocked`（`automated: true`、`needs: 'human'`、原因含阶段与 bot，`runtime.status.lastStagesError` 同步）。已进入过阶段的需求（包括 handoff 回 `ready`）不做这个对齐。
2. **面板阶段信息补全**：`stageDefsView` 加 `bot` / `reviewer` / `criteria`；`stageInfo(issue)` 加 `current` / `next`（`next.bot === null` 表示老宿主的 stageDefs 没有 bot 字段，只显示“下一站：<阶段名>”不猜 handoff）；`StageSection` 显示执行 bot、gate、标准、下一站。
3. **阶段流程编辑器**：设置 tab → 项目层 → `StageEditor`。结构化阶段卡片（id / label / bot / gate / reviewer / maxRounds / timeoutMs + criteria 行），增删、上移/下移；保存时客户端用 `toStageDrafts` / `stagesFromDrafts` / `stagesFileText` 生成完整 `.baton/stages.json`，宿主 `parseStagesFile` 校验。非法文件在编辑器里退回原文 `<textarea>`（`state.stagesRaw`），保存成功后恢复表单；旧宿主缺少 `stages`/`saveStages` 时显示 `stagesNeedsRestart`。
4. **新 RPC 与写入**：`stages(workspace)` / `saveStages(workspace, text, revision)`（`wire.js` + `client.js` 镜像 + `service.js`）；`stages.api.stagesFile` / `saveStages`。写入在新模块 `stage-store.js`：per-file lock、sha256 内容 revision、旧文件备份、临时文件 + rename/link、读回校验；非法定义不落盘、过期 revision 拒绝；成功后 `clearStagesCache()` + `schedulePump()`。`queries.flows` 加 `stagesError`。
5. **关系页**：`StateFlowBody` 开头渲染 `StageFlowBody`（阶段卡片 + `STAGE_FLOW` 迁移表）；`FlowsBody` 对 `data.stagesError` 警告。文案加在 `client.dicts.js`（中英），样式在 `client.styles.js`。

## 修改文件

- 宿主：`stage-model.js`、`stage-store.js`（新）、`stages.js`、`queue.js`、`index.js`、`queries.js`、`service.js`、`wire.js`、`package.json`（files 加 `stage-store.js`）
- 客户端：`client.js`、`client.dicts.js`、`client.styles.js`
- 测试：`plugin-stages.test.js`（+7）、`loop-panel.test.js`（+4）、`stages-ui.test.js`（新，6）、`size-limit.test.js`（LEGACY 按最终行数）
- 文档：`README.md`、`README.zh.md`、`docs/guides/STAGES.md`（§4 首阶段 / §8 编辑器与关系视图 / §9 边界）、`docs/guides/PANEL-CLIENT.md`、`docs/contributing/VALIDATION.md`、`AGENTS.md`

## 验证（本 worktree 实测）

- `npm test`：**777 tests / 770 pass / 7 skipped / 0 fail**；`node --test size-limit.test.js` 通过（`client.js` 最终行数写进 `size-limit.test.js` 的 LEGACY，注释说明买到了什么）。
- `npm pack --dry-run`：**58 files**，包含 `stage-store.js`。
- `node scripts/host-smoke.mjs`：**未通过**，在已知基线 `client module /plugins/events returned HTTP 404` 处失败（与本改动无关的当前宿主问题，`/tmp/dsh-host-smoke-*` 现场保留）。
- **未验证**：真实宿主/真实浏览器中的阶段编辑器点击与保存往返、真实 LLM 多阶段闭环；只有离线渲染树（`stages-ui.test.js`）与 stub 宿主 API 测试（`plugin-stages.test.js`）。

## 维护提示

- **首阶段对齐的位置**：`pumpQueues` 在 `attempted` 和并发槽判断之前调用 `stageFirst`；移动这段代码时要保持“先对齐再算负载/开工”，否则会开错会话或占错槽。
- **写入不要绕过 `stage-store.js`**：编辑器保存必须走 revision 校验与 lock；`writeStagesFile` 允许覆盖一个已非法但仍带 revision 的旧文件（修复路径），但对新写入的定义用 `parseStagesFile` 严格校验。
- **读缓存**：运行时 `readProjectStages` 按 mtime+size 缓存；面板保存后由 `clearStagesCache()` 清空。外部改文件由 mtime+size 触发重读；同一毫秒同大小重写可能命中旧缓存（现有读缓存语义，面板写入路径已清缓存）。
- **client.js 行数**：本轮最后一次上调 LEGACY 到最终行数；后续再加 UI 前先考虑把纯数据/纯组件挪到 chunk，不要预留额度。
- **合并**：分支基于 master `b520c19`；工作区 master 当时有别的会话未提交的 bot MCP/skills 改动，未合并、未触碰。合并时注意 `client.js`、`wire.js`、`service.js`、`README*`、`AGENTS.md` 可能与其他分支冲突。
