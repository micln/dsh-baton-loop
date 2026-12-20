# HANDOFF 2026-12-19 — 上下文简报、按需拉取与 Bot 提示词注入优化

> **状态：历史快照（2026-12-19）。** 本文只保留当时的交接记录，不代表现行行为；现行文档见 [docs/README.md](../README.md)，最新验证见 [VALIDATION.md](../contributing/VALIDATION.md)。

范围：`dsh-baton-loop`（dsh-workbench）。按要求**没有新开分支**，改动在当前 master checkout（工作树；未提交）。
同一工作区里还有其它会话未提交的改动（`index.js`、`dispatch-loop.js`、`liveness.js`、`worktree.js`、`plugin-fixture.js` 等），本工作没有回退或提交它们。

## 做了什么

### 1. 唤醒简报（`wake-message.js` + `wake-brief.test.js`）
- `issue.started` / `issue.recovery` 简报补「先调用 `baton_issue_get`（issueId=…）查看需求正文、验收标准、进度与评论，再动手」；brief 里已有 `baton_issue_get`（阶段 summary 等）时不重复加。`baton_issue_submit` / `baton_issue_block` / `baton_stage_advance` 收尾原文与 `progressReminder` 完整保留。
- `payloadBrief(event)` / `compactPayload(payload)`（导出，`PAYLOAD_BRIEF_LIMIT = 1500`）：
  - 非空 `payload.summary` 仍优先、原文输出；
  - `issue.commented` 用 `评论（actor）：body`；
  - 其它事件用 key 排序的 `key: value` 紧凑行，过滤 `bySessionId`/`labels`/`state`/`phase`/`assignee`/`wake`/`sessionOrigin`/`automated`；
  - 超 1500 截断带 `…[已截断]`，有 issueId 时附 `完整内容用 baton_issue_get(issueId=…) 查看`；不再输出裸 JSON 半截。

### 2. `baton_issue_get` 补字段与评论分页（新文件 `tools-issue.js`、`tools-stages.js`）
- `tools.js` 内联实现拆到 `tools-issue.js`（`issueGetTool(api)`），`tools.js` 约 660 行；`tools-stages.js` 新增与 `service.js` 同形的 `stageDefsView(workspacePath)`。
- 返回 `issue` 新增：`leadSessionId`、`workspaceId`、`workspaceTitle`、`workspacePath`、`worktree`、`stageDefs`（仅 issue.stage 存在时；读不到为 `[]`）。
- 参数新增 `beforeCommentId`（取该评论之前更早的 `commentLimit` 条）与 `afterCommentId`（取之后更新的若干条）；两者同传、空串、非字符串或未知 id 都抛明确错误（`comment cursor not found: …`）。
- 返回新增 `hasMoreComments`（当前翻页方向还有没有更多）、`hasOlderComments`、`hasNewerComments`；`commentCount` 仍是总数；无游标保持「尾部 N 条、oldest→newest」旧行为。默认 `commentLimit` 20。
- `package.json.files` 已加 `tools-issue.js`（`npm pack --dry-run` 65 files）。

### 3. 阶段简报瘦身（`stage-model.js` + `stage-brief-context.test.js`）
- 新增 `upstreamOutputs(issue, stages, stageId)` 与 `olderOutputsSummary(outputs, limit=200)`。
- `stageBrief` 签名不变：
  - 0/1 个上游：与原格式一致（单上游超长时带标记截断）；
  - 多个上游：最近一个有产出的阶段给全文（≤ STAGE_OUTPUT_LIMIT 3000），更早阶段各一行 ≤200 字摘要，放不下则省略并写「另有 N 个更早阶段省略，完整内容用 baton_issue_get 的 stageOutputs 查看」；
  - 收尾两行（submit/stage_advance + block）永远完整且在最后；总长 ≤ `STAGE_BRIEF_LIMIT` 8000；超长时只压上游/摘要/头部行。

### 4. Bot 提示词进入 agent 级 system prompt（宿主端口 + `roles.js`）
- 新增端口能力：
  - `host-dsh.js` AgentHandle：`systemPromptAvailable()`、`applySystemPromptSection(name, text)`；`agentRuntime.supportsScopedSystemPrompt()`。
    - `applySystemPromptSection` 通过 `raw.ctx.get('systemPrompt')`（兼容 `raw.ctx.systemPrompt`）在**该 agent 自己的 scope** 调 `section({ name, order: 450, text })` 并返回 disposer；服务缺失抛 `agent-scoped systemPrompt service unavailable`。
  - `host-memory.js` 同步实现（每会话私有 sections；`options.systemPrompt !== false` 控制开关，默认开；测试探针 `systemPromptSections(sessionId)`）。
  - `port-contract.test.js` 共享契约覆盖两个实现：注册/隔离/释放/缺失能力降级。
  - `plugin-fixture.js`：`boot({ systemPromptService })` / `fakeAgent(..., { systemPromptService })` 的 `.scoped(agent).section(...)` stub（原有行为不变）。
- `roles.js`（`applyRolePolicy`）：
  - 签名 `[roleId, filter, prompt]`，prompt 文本变化会触发重应用；section 名 `workbench:bot-role`，文本 `role.prompt.trim()`，order 450（persona prefix 0 与 PLAN_POLICY 500 之间）。
  - 绑定/保存（对全部已绑定会话）/解绑/删角色/agent created/每次 wake·queue·liveness 前都会跟随重算；旧 section 先 dispose 再注册新段（同名重复注册宿主会抛）；空 prompt/解绑/删角色会 dispose。
  - 注册/释放失败写 `runtime.status.lastRoleError` 并返回 `failed`（wake fail-closed）；释放失败留 sticky `uncertain`；工具策略失败会清理刚注册的新段。
  - 旧宿主（没有 systemPrompt 服务）`systemPromptAvailable()` 为 false：跳过 section、不失败，回退旧「首唤醒前缀」。
- `wake.js`：
  - `freshPromptRole()` 先查 `agentRuntime.supportsScopedSystemPrompt?.()`；为真直接返回 `null`（不往消息拼提示词、不写 `rolePrompt` 意图）。旧宿主保持原逻辑。
  - **重复注入竞态修复**：`markPrompted()` 从 settle 挪到 `agent.followup(message)` 之后立即写（不再等 `whenIdle`/`wakeFlushTimeoutMs`=2s 的窗口；同一批 pump 里 `issue.assigned` → `issue.started` 两条唤醒不会再都带整段提示词）。
  - **意图冻结 prompt 文本**：`wake:<id>` intent 新增 `rolePromptText`（与新 `rolePrompt`/`role` 一起）；重放用冻结文本重建，旧意图无该字段时回退现读当前 role prompt。`rolePrompt_<sessionId>` marker 仍写 `{ role, at }`，只在旧宿主前缀路径使用。
- 文案/描述更新：`tools.js` `baton_bot_save`/`baton_bot_bind`、`wire.js` + `client.js` 镜像的 `botSave`/`roleSave` prompt 描述、`client.dicts.js` 的 en/zh `roleHint`。
- 文档：`docs/contributing/ARCHITECTURE.md` §2/§5、`docs/guides/BOTS.md`（已由子任务改；lead 修正了 marker 时机与冻结文本说明）、`docs/guides/STAGES.md`、`docs/contributing/HARD-CONSTRAINTS.md`（ARCH-5 端口列表 + 六跟进）、`docs/contributing/VALIDATION.md`、README 双语、`AGENTS.md`（handoff 行、结构表、验证条目；65136 字节 < 65536）。

## 测试（2026-12-19 实测）

- 全量 `npm test`：**915 tests / 915 pass / 0 fail**（含其它会话并行改动后的基线）。
- 新增/修改重点：
  - `wake-brief.test.js` 6 例：开工指引、comment 摘要截断与指引、噪音过滤、summary 优先。
  - `issue-get.test.js` 3 例：新字段（worktree/leadSessionId/workspace*/stageDefs 含损坏 stages 降级）、评论双向游标分页与非法游标。
  - `stage-brief-context.test.js` 6 例：多上游分层、预算紧张、单上游兼容、超长截断；另做 500 组随机边界 fuzz（总长 ≤8000，收尾完整）。
  - `role-system-prompt.test.js` 6 例：绑定注册、改 prompt 即时替换、空 prompt 移除、解绑/删 bot 释放、旧宿主回退仍用首唤醒前缀、失败 fail-closed、system prompt 宿主下唤醒消息不拼提示词。
  - `wake-prompt-once.test.js` 7 例：原 5 + 「连续两次唤醒只首条带 prompt」与「意图冻结 prompt 文本，改 prompt 后重放不撞 identity」。
- `npm pack --dry-run`：**65 files**（新增 `tools-issue.js`，已在 `files`）。
- 未验证：真实 DSH 宿主里的 `agent.ctx.get('systemPrompt').section()`（只做了假 DSH / memory 契约与假 service 单测；DSH 源码 scoped 用例说明用法可行）；真实 LLM 行为；`node scripts/host-smoke.mjs` 仍为已知 `/plugins/events` 404 基线；`desktop` profile 未测。

## 维护提醒
- 不要给 wake 消息和 system prompt section 同时注入 bot 提示词：`supportsScopedSystemPrompt()` 为真时 wake 侧必须返回 null；旧宿主靠 `rolePrompt_<sessionId>` marker + 意图冻结。
- 改 `applyRolePolicy` 时别丢掉 prompt 在签名里的比较，也别丢掉 `promptDispose` 的清理/失败语义。
- 新运行时文件（如 `tools-issue.js`）必须进 `package.json.files`。
- `AGENTS.md` 只剩约 400 字节余量（65136/65536），再加验证条目要先删旧的重复条目/拆到 `docs/`。
