# 全局机器人（bot）

从 `AGENTS.md` 拆出（2026-11-27）。机器人的存储、生效点、工具勾选与预设挂载。

## 全局机器人（bot）

机器人是全局共享的具名定义，不是 DSH 会话；本次集成暂不支持项目级机器人，未来可能考虑支持。机器人含头像 `avatar`、提示词、并发容量 `load`、可选 model 和工具策略。历史内部字段、键与函数仍可保留 `role` 命名，不能擅自改掉兼容字段。

机器人页（面板「机器人」tab）的表单控件全部来自宿主实况，不要手输：

- **工具**是勾选网格：名字来自 `remote.tools()` → 宿主 `ctx.tools.definitions()`；这样勾得到的是宿主报告的工具名。没有 tools 服务（headless/极端裁剪）时返回空数组，页面显示「宿主没有报告可用工具」。新机器人默认全部勾选；编辑历史机器人时保留其原有策略，具体保存边界见下方「机器人页的工具勾选」，不提供白名单/黑名单切换。
- **模型**是下拉：`remote.models()` → `ctx.get('llm')` 的 `listProviders()` + `listModels(provider.id)`；首项「默认模型」= 空串（跟随会话）。`llm` 是可选服务，缺失时只剩默认项。
- **正在进行的需求**：不额外请求，直接用面板已有的 `issues` 按 `assignee === role.id && state === 'in_progress'` 过滤；`ready` 的显示为「排队中」。
- 两个目录都是一次性加载（`state.catalog` 标记），刷新按钮才会重取；工具/模型集合变化不频繁，每次刷新都全量拉会白等两轮 RPC。

- 存储：机器人放 `rules` 表的 `role_<id>` 行；会话绑定放 `meta` 的 `roleOf_<sessionId>`。**键会过 per-record 清洗器**（`:` 变哈希后缀），所以按行内容辨别（`row.role` / `row.value.role`），不能按键前缀。
- 头像 `avatar`：一个 emoji 或一个字，`normalizeAvatar()` 去换行/制表符、trim、截到 16 字符；空串是合法值（表示用名字首字），只有 `undefined` 才被 `seedRoles()` 回填出厂头像（steward `🧭`）。纯函数 `roleAvatarText` / `roleOptionLabel` / `roleCardInfo` 在 `client.js` 并挂在 `core` 上。
- 生效：`agent.ctx.tools.restrict({allow|deny})`，只能在**该 agent 自己的 ctx** 上调，否则抛 `requires a scoped context`。三个重放点：`agent/created` 钩子、每次 `wake()` 前、`baton_bot_bind` 当下。
- 只能减不能加：restrict 是全局工具的黑/白名单；要给机器人加工具必须靠预设 composition（方案 A）或 scoped 注册。
- 工具限制失败时须报告错误，Baton 自己不唤醒该会话；`agent/created` hook 的失败不能证明外部独立调用会话也被阻止，不能宣称全局权限 fail-closed。
- 机器人提示词只在**一条会话的第一次唤醒**注入：新会话（`decision.mode === 'fresh'` 的派单，或 `startIssue()` 建好后用 `wake:{mode:'reuse'}` 发的 `issue.started`），以及会话改绑到另一个机器人（`baton_bot_bind`）后的下一次唤醒。之后只发 `wakeMessageText()` 的「为什么唤醒 / 接下来做什么」。是否注入必须在写 `wake:<messageId>` 意图时算好并记进意图（`{ phase:'intent', rolePrompt, role }`）；重放一律用意图里的决定，**不再读绑定**，否则崩溃重投时正文会变、撞上「wake identity collision」。标记 `meta/rolePrompt_<sessionId> = { role, at }` 只在投递成功时与 `delivered:true` 同一个 `store.flush()` 写入；旧记录没有 `rolePrompt` 字段按 false（已投递过）。机器人没提示词或会话未绑定：行为不变。`wake-prompt-once.test.js` 钉死首次注入、改绑、空提示词与崩溃重放。
- 派单：`baton_task_dispatch` 的 `preset` 可直接填机器人 id——新会话按默认预设（`wakePreset`）打开，机器人的提示词与工具策略绑定到这条会话；填既不是机器人、也不是宿主预设的名字会在写事件前报错（见硬约束 24）。
- 工具：`baton_bot_list` / `baton_bot_save` / `baton_bot_bind`（工具总数 16）。`baton_bot_save` 的 `load` 缺省取**当前设置里的** `agentLoadDefault`（保存时读 `config.agentLoadDefault`；传 0 或留空同样走默认），`avatar` 可选（空 = 名字首字）。面板新建机器人时并发数留空 = 跟随默认。
- 自动派审（[`REVIEW-NOTIFY.md`](REVIEW-NOTIFY.md)）：`autoReviewer` 填机器人 id 时，每次提交为该机器人新开一个审查会话（预先 `bindRole`，首唤醒注入提示词、套工具策略）。机器人的 `model` **只在审查会话上生效**：在 `llm` 的 provider 里解析成 `{provider, model}`，钉到 `meta/sessionModel_<sessionId>`，`agentOptionsFor(sessionId)` 建会话时覆盖默认模型；其余会话仍不读机器人的 `model`。审查会话不计入机器人的并发 `load`，在它自己的结论之后退役。
- 局限：MCP 是全局 fleet + 项目级挂载，技能靠目录扫描，**都不按机器人**；要按机器人分必须改 `dsh-mcp-autoload` 与技能加载层。

### 14. 唤醒会话必须 `select` 预设，`create()` 不会挂载 composition

`ctx.agents.create({ meta: { agentPreset } })` 只把 preset 名写进会话头，**不挂载它的插件组合**。结果唤醒会话只拿到全局注册的工具（`working_directory`、mnemon、acp、`baton_*`），没有 `bash`/`write`/`edit`，模型会如实回「本会话没有写文件能力」并把需求标 blocked。创建后立刻 `ctx.get('agentPresets')?.select(agent, preset)`（会话还空白时必须调用）才会挂上 `tool-bash`/`tool-fs`/… 默认预设 id 为 `standard`（见 `dsh-bundle-web-app` 的 `agent-preset-registry` `config.default`）。

### 15. 泵里绝不等待被唤醒的那个 turn

`wake()` 里 `await agent.whenIdle()` 会等到整轮结束；而这一轮里的任何 `baton_*` 工具都会 `await pumpNow()`，它需要同一个泵把当前事件跑完 —— 两边互等，实例卡死到重启。`wake()` 只做有界等待（`config.wakeFlushTimeoutMs`，默认 2s），只为把唤醒消息落进会话日志。

### 机器人页的工具勾选（2026-11-21 改版）

- UI 只有勾选框及全选/全不选按钮，不提供 allow/deny 模式切换。没有既有策略时默认勾选宿主当前报告的全部工具。
- `selectedTools()` 展示时非空 `role.allow` 优先；否则用当前工具目录减 `role.deny`。新旧 `baton_bot_*` / `baton_bot_*` 名称按别名匹配。
- 未修改工具勾选时，`rolePolicyForSave()` 原样保留原 `allow` 和 `deny`，不能把历史非空 allow 转成 deny，否则可能放权。修改勾选时，原 allow 非空则仍以 allow 保存，保留目录中不可见的历史项及原 deny；若可见项全不选则拒绝保存，因为空 allow 被宿主解释为不限制。
- 原 allow 为空时，修改勾选以 deny 保存，保留目录中不可见的历史 deny；全不选仅禁止当前目录中的工具，未来新工具默认可用。空目录或勾选后工具目录变化时不能安全保存策略更改；未改工具时保留原策略，不因空目录推导出更宽权限。原策略丢失、机器人 ID 与草稿不符或策略已被并发修改时须重新读取，不静默覆盖。
