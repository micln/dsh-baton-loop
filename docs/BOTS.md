# 全局机器人（bot）

从 `AGENTS.md` 拆出（2026-11-27）。机器人的存储、生效点、工具勾选与预设挂载。

## 全局机器人（bot）

机器人是全局共享的具名定义，不是 DSH 会话；本次集成暂不支持项目级机器人，未来可能考虑支持。机器人含头像 `avatar`、提示词（第一行即一句话能力摘要）、并发容量 `load`、可选 model 和工具策略。历史内部字段、键与函数仍可保留 `role` 命名，不能擅自改掉兼容字段。

- **ID 自动生成、不可编辑**：编辑器底部操作条有「新建机器人」按钮（`.wb-role-new`），生成 `bot-` + 8 位随机 base36 的 id（`newRoleId(roles)`，与当前名单去重），空草稿由 `newRoleDraft(roles, tools)` 产出；`RoleBody` 的 id 输入 `readOnly`（`readOnly: true`、无 `onChange`，聚焦全选方便复制）。没有选中角色时（初始、删除后、点新建）草稿都带生成 id；旧本地草稿 id 为空时，启动时会补一个。`baton_bot_save` / `roleSave` RPC 仍要显式 id（agent/MCP 调用方传自己的 id，面板传草稿里的生成值）；`roleSavePolicy` 仍保留「不能用已存在 id 新建」的保护。
- **空草稿不落盘**：`persistRoleDraft` 只在 `name` 非空、或 `prompt` 非空、或 `originalPolicy.id` 非空（选中的已有机器人）时写入；只带生成 id 的全新空草稿不写，避免删除后的空草稿/旧 HMR 副本盖掉存档。

机器人页（面板「机器人」tab）的表单控件全部来自宿主实况，不要手输：

- **工具**是勾选网格：名字来自 `remote.tools()`，客户端在 `refresh()` 里先用 `policyTools()` 过滤掉 `mcp__*`（MCP 管理的工具只由 MCP 服务器勾选控制），再用 `toolGroups()` 分组渲染（工作台 `baton_*` / 文件与命令 / 智能体与消息 / 目标与计划 / 后台任务 / MCP 资源 / 技能与插件 / 其他；未知工具落「其他」保持可选）。卡片上有 `roleToolsMcpNote` 说明 MCP 工具不在此列表。**卡片顺序固定为「基本信息 / 工作容量 / MCP 服务器 / Skills / 工具策略 / 操作」**（`RoleBody` 里 MCP 与 Skills 的 `accessCard` 在工具卡之前；用户偏好把 Skills 放工具前面，多数工具不必禁用）。操作条是 `.wb-actions.wb-role-actions`，在 `.wb-role`（即 `.wb-detail-body` 滚动容器）内 `position:sticky;bottom:-20px;z-index:3;margin:8px -20px -20px;padding:10px 20px 12px` + 不透明背景 `var(--dsw-alias-bg-base,${SURFACE})`，保存/删除按钮始终贴底可见；`bottom:0` 会因容器 20px 底部内边距漏出一条缝，必须是 `-20px`。每个 `.wb-tool-group` 的 `.wb-tool-group-head` 有组级按钮：整组都勾着时显示「全不选」清掉整组，否则显示「全选」把整组勾上，只改这一组。**分组规则**（`toolGroups()`）：内置工具按 `TOOL_GROUP_RULES` 的名字/前缀匹配（`baton_`、`team_task_`、`schedule_`、`job_` 是前缀，其余是整名）进 7 个内置组；剩下认不出的工具再按「名字家族」自动成组——取第一个 `_` 之前的一段（含 `_`）当前缀，至少 2 个工具同前缀才建组（如 `jira_create`/`jira_search` → `family:jira_`，展示 label 为 `jira`）；单独一个未知工具进「其他」。宿主 `getAll()` 的 ToolDefinition 只有 name/description/parameters/output/execute 等，没有分类元数据，所以这是按名字而非语义分类；内置规则优先于自动家族。`state.tools` 存的就是过滤后的非 MCP 目录（头像/行摘要的「工具 x/y」也只看这些）。**DSH 0.3.0 的 `ctx.tools` 没有 `definitions()`/`schemas()`，只能 `getAll(scope)`**；再用 `agentPresets.acquireScope(wakePreset)` 拿预设作用域的 key 读 `getAll(key)`，与全局视图合并。原因是 0.3 的预设把 `tool-bash`/`tool-fs` 等本地工具挂在预设作用域里，只看全局视图虽然不空白（有 `baton_*`、`team_task_*`、全局 MCP），却缺少 `bash`/`edit` 等真正要裁剪的工具。没有 tools 服务（headless/极端裁剪）时返回空数组，页面显示「宿主没有报告可用工具」。新机器人默认全部勾选；编辑历史机器人时保留其原有策略，具体保存边界见下方「机器人页的工具勾选」，不提供白名单/黑名单切换。
- **MCP 服务器**是勾选网格：`remote.mcpServers()` = `ctx.get('mcpManager').list()` 的 name 并上工具名里的 `mcp__<server>__` 命名空间（再用预设作用域的工具列表补齐），所以服务器名可以含单个下划线（解析优先匹配最长已知服务器名）。选择存为 `role.mcp`：`null`/缺省 = 全部，数组（含 `[]`）= 仅这些服务器。**MCP 工具以 MCP 选择为唯一开关，与工具策略无交集/冲突**：`applyRolePolicy` 把 `role.allow` / `role.deny` 里的 `mcp__*` 名字剔除（旧界面写入的历史名字也忽略），在 `role.allow` 非空时把当前 MCP 选择放行的全部 MCP 工具显式并入 `filter.allow`（`[...toolOnly(role.allow), ...allowedMcp]`），否则把未放行的 MCP 工具并入 `filter.deny`（`[...toolOnly(role.deny), ...blocked]`）。不涉及 MCP 时 filter 与原来一致；`role.allow` 非空但剔除 MCP 名后为空时保留 `allow: []`（什么都不放行），不能省略 allow 变成「无限制」。**局限**：只控制宿主全局挂载的 MCP（profile 里的 `mcp-client` 行、connector 行）；`dsh-mcp-autoload` 之类按会话挂到 agent scope 的 MCP 注册属于 scoped tool，宿主 `tools.restrict` 按设计不遮蔽 scoped 注册，本页管不到。
- **Skills** 是勾选网格：`remote.skills()` 经 `acquireScope(wakePreset)` 用 `ctx.get('skills').list({cwd, scope})` 按 `config.cwd`（**未配置时回退 `process.cwd()`**）与已刷新项目路径并集去重（得到 `{name, description}`）。`config.cwd` 的默认值就是 `undefined`，且启动时 `runtime.projects` 还没加载——只用它们做 cwds 会让目录在启动时返回 `[]`（无异常、无提示，真实 web profile 实测过）；不要删掉 `process.cwd()` 兜底。选择存为 `role.skills`：`null`/缺省 = 全部，数组 = 白名单。生效方式：`applyRoleSkills(sessionId)` 用 `skills.list({cwd, scope: agent})` 取出该会话实际能看到的 skill 名，对不在白名单里的每个名字调用 `agent.ctx.get('skills').register({name, description, content:'', invocation:{modelInvocable:false,userInvocable:false}})`；宿主分层注册表按「同名就近覆盖」让 agent 层条目盖住预设/全局层，于是技能目录（`dsh-tool-skill` 的 pre-step 只列 `modelInvocable`）不显示、`skill` 工具与 `/skill` 因 flag 被拒。所有 disposer 存在 `runtime.roleApplies.get(sessionId).skillDisposers`，绑定/改机器人/`agent/created` 时后台重算（每会话串行链），**每次 wake 前 await 重算**，失败按 `failed` 阻断唤醒；`null`（全部）或解绑时 dispose 全部遮蔽条目。skills 服务不存在而机器人又设了白名单时返回 `failed`（fail-closed）。
- **模型**是下拉：`remote.models()` → `ctx.get('llm')` 的 `listProviders()` + `listModels(provider.id)`；首项「默认模型」= 空串（跟随会话）。`llm` 是可选服务，缺失时只剩默认项。
- **正在进行的需求**：不额外请求，直接用面板已有的 `issues` 按 `assignee === role.id && state === 'in_progress'` 过滤；`ready` 的显示为「排队中」。
- 目录都是一次性加载（`state.catalog` 标记），刷新按钮才会重取；工具/模型/MCP/skills 集合变化不频繁，每次刷新都全量拉会白等多轮 RPC。`refresh()` 的 `readCatalog` 对 `mcpServers`/`skills` 用函数存在性检查 + try/catch，旧宿主没有这两个 Remote 方法时降级为空数组，不拖垮整个面板。

- 存储：机器人放 `rules` 表的 `role_<id>` 行；会话绑定放 `meta` 的 `roleOf_<sessionId>`。**键会过 per-record 清洗器**（`:` 变哈希后缀），所以按行内容辨别（`row.role` / `row.value.role`），不能按键前缀。
- 头像 `avatar`：一个 emoji 或一个字，`normalizeAvatar()` 去换行/制表符、trim、截到 16 字符；空串是合法值（表示用名字首字），只有 `undefined` 才被 `seedRoles()` 回填出厂头像（steward `🧭`）。纯函数 `roleAvatarText` / `roleOptionLabel` / `roleCardInfo` 在 `client.js` 并挂在 `core` 上。
- 生效：`agent.ctx.tools.restrict({allow|deny})`，只能在**该 agent 自己的 ctx** 上调，否则抛 `requires a scoped context`。三个重放点：`agent/created` 钩子、每次 `wake()` 前、`baton_bot_bind` 当下。
- 只能减不能加：restrict 是全局工具的黑/白名单；要给机器人加工具必须靠预设 composition（方案 A）或 scoped 注册。
- 工具限制失败时须报告错误，Baton 自己不唤醒该会话；`agent/created` hook 的失败不能证明外部独立调用会话也被阻止，不能宣称全局权限 fail-closed。
- **提示词是 agent 作用域的 system prompt section**（2026-12-19 起，取代旧的首唤醒前缀）：`applyRolePolicy(sessionId)` 在同一次调用里与工具策略一起注册 `workbench:bot-role`（order 450，位于部署 persona prefix 0 与 `PLAN_POLICY` 500 之间），文本为 `role.prompt.trim()` 后面再接一份**其他机器人的精简名册**（见下节），只注册在该会话自己的 agent scope（不影响其他会话）。`bindRole`、`saveRole`（对**所有**已绑定会话）、`deleteRole`、`agent/created`、每次 wake/queue/liveness 前的 `applyRolePolicy` 都会重算；签名包含提示词+名册文本，所以保存新提示词后无需唤醒即对已绑定会话的下一回合生效（旧 section 先释放、再注册新文本）；解绑或删机器人会 dispose 旧 section，提示词清空但名册非空时 section 仍保留（只有名册）。注册/释放失败写入 `runtime.status.lastRoleError` 并返回 `failed`（wake fail-closed），释放失败留 sticky `uncertain`。宿主没有 agent 作用域 system prompt 服务时（旧宿主/缺失能力）`systemPromptAvailable()` 为 false，策略跳过 section 且不失败，回退到旧机制：提示词只在**一条会话的第一次唤醒**以 user 消息前缀注入——新会话（`decision.mode === 'fresh'` 的派单，或 `startIssue()` 建好后用 `wake:{mode:'reuse'}` 发的 `issue.started`），以及会话改绑到另一个机器人（`baton_bot_bind`）后的下一次唤醒；此时前缀**只有自己的提示词，不含名册**（名册只能靠 `baton_bot_list`）。之后只发 `wakeMessageText()` 的「为什么唤醒 / 接下来做什么」。是否注入必须在写 `wake:<messageId>` 意图时算好并记进意图（`{ phase:'intent', rolePrompt, role, rolePromptText }`）；提示词文本随意图一起冻结，重放一律用意图里的决定与文本，**不再读绑定或当前 role**（旧意图没有 `rolePromptText` 时回退现读），否则崩溃重投时正文会变、撞上「wake identity collision」。宿主级能力检测 `agentRuntime.supportsScopedSystemPrompt()` 为真时 `freshPromptRole()` 直接返回 `null`（不注入消息前缀、不写 rolePrompt 意图）。标记 `meta/rolePrompt_<sessionId> = { role, at }` 在 `agent.followup()` 之后立即写入（不再等 settle）：同一批 pump 里紧随其后的第二条唤醒（`issue.assigned` → `issue.started`，或第一次启动期间的评论）之前会在 2s settle 窗口里看不到 marker 而把整段提示词再拼一次；未落盘就崩溃由意图的冻结文本兜底重放。旧记录没有 `rolePrompt` 字段按 false（已投递过）。会话未绑定：行为不变。`wake-prompt-once.test.js` 钉死回退路径的首次注入、改绑、空提示词与崩溃重放；`role-system-prompt.test.js` 钉死 section 注册/替换/解绑/删除与降级。
- 派单：`baton_task_dispatch` 的 `preset` 可直接填机器人 id——新会话按默认预设（`wakePreset`）打开，机器人的提示词与工具策略绑定到这条会话；填既不是机器人、也不是宿主预设的名字会在写事件前报错（见硬约束 24）。
- 工具：`baton_bot_list` / `baton_bot_save` / `baton_bot_bind`（工具总数 19）。`baton_bot_save` 的 `load` 缺省取**当前设置里的** `agentLoadDefault`（保存时读 `config.agentLoadDefault`；传 0 或留空同样走默认），`avatar` 可选（空 = 名字首字）。面板新建机器人时并发数留空 = 跟随默认。`baton_bot_save` 新增可选 `mcp`/`skills` 字符串数组（完整白名单；省略 = 全部，`[]` = 全不允许）。`baton_bot_list` 返回每个机器人的派生 `summary`（提示词第一行）、`mcp`/`skills`（`null|string[]`）、`load` 和 `running`（当前 `in_progress` 需求数，不含排队）。没有 `description` 参数/字段。
- 自动派审（[`REVIEW-NOTIFY.md`](REVIEW-NOTIFY.md)）：`autoReviewer` 填机器人 id 时，每次提交为该机器人新开一个审查会话（预先 `bindRole`，按当前宿主能力套用提示词 section 或旧的首唤醒前缀、套工具策略）。机器人的 `model` **只在审查会话上生效**：在 `llm` 的 provider 里解析成 `{provider, model}`，钉到 `meta/sessionModel_<sessionId>`，`agentOptionsFor(sessionId)` 建会话时覆盖默认模型；其余会话仍不读机器人的 `model`。审查会话不计入机器人的并发 `load`，在它自己的结论之后退役。
- 局限：MCP 现在按机器人收窄的是**宿主全局挂载**的服务器；项目级 `dsh-mcp-autoload` 的会话作用域注册仍不受机器人控制（见上方 MCP 条目）。Skills 已按机器人白名单控制（运行时遮蔽条目，不改技能文件本身）；用户直接手打 `/skill` 也被同一条目拦截。

### 14. 唤醒会话必须 `select` 预设，`create()` 不会挂载 composition

`ctx.agents.create({ meta: { agentPreset } })` 只把 preset 名写进会话头，**不挂载它的插件组合**。结果唤醒会话只拿到全局注册的工具（`working_directory`、mnemon、acp、`baton_*`），没有 `bash`/`write`/`edit`，模型会如实回「本会话没有写文件能力」并把需求标 blocked。创建后立刻 `ctx.get('agentPresets')?.select(agent, preset)`（会话还空白时必须调用）才会挂上 `tool-bash`/`tool-fs`/… 默认预设 id 为 `standard`（见 `dsh-bundle-web-app` 的 `agent-preset-registry` `config.default`）。

### 15. 泵里绝不等待被唤醒的那个 turn

`wake()` 里 `await agent.whenIdle()` 会等到整轮结束；而这一轮里的任何 `baton_*` 工具都会 `await pumpNow()`，它需要同一个泵把当前事件跑完 —— 两边互等，实例卡死到重启。`wake()` 只做有界等待（`config.wakeFlushTimeoutMs`，默认 2s），只为把唤醒消息落进会话日志。

### 机器人页的 MCP / skills 选择（2026-12-19）

- 存储：`role.mcp` 与 `role.skills` 都是 `null | string[]`（`null`/缺省 = 全部，数组 = 白名单，空数组 = 一个都不允许）。`saveRole()` 归一化去重排序；`listRoles()`/`getRole()` 补齐缺省为 `null`，所以历史机器人与新机器人形状一致。
- RPC：`botSave`/`roleSave` 末尾各多两个参数 `mcp`、`skills`（JSON 数组字符串；`''` = 全部）；`service.roleSave` 解析前先校验数组+字符串，非法直接抛错，不会调用 `saveRole`。`wire.js` 与 `client.js` 的 `WORKBENCH_SPEC` 必须同步新增两个参数和 `mcpServers`、`skills` 两个方法（`wire-contract.test.js` 钉死 mirror）。
- 旧宿主降级：热更新后的新 client 可能遇到只有 8 参数旧 `botSave` 的宿主，网关先拒绝（`arguments-invalid` 且消息含 `mcp`/`skills`）。**用户没有改过 MCP/skills 选择**时才用旧 8 参数重试（不会丢信息）；改过则把 `roleAccessNeedsRestart` 显示在抽屉里，不静默丢弃。`draft.originalAccess` 记录加载时的基线用于判断「改过」。
- 目录接口：`tools()`/`mcpServers()`/`skills()` 都是 async（需要 `acquireScope` 的 await），所以 `service.js` 对应方法也必须 `await api.*()`；`api` 的 `index.js` 包装器已经按 Promise 追踪并等关闭时排空。
- 客户端纯函数（挂在 `core` 上可单测）：`selectedAccess(value, catalog)`、`roleAccessNext(draft, key, catalog, selected)`、`roleAccessChanged(draft)`、`sameAccess(a,b)`、`staleAccessSignature(error)`。`roleAccessNext` 在目录外保留历史白名单名；可见项全选且无历史隐藏名时折叠回 `null`（全部，含未来新项）。

### 机器人页的工具勾选（2026-11-21 改版）

- UI 只有勾选框及全选/全不选按钮，不提供 allow/deny 模式切换。没有既有策略时默认勾选宿主当前报告的全部工具。
- `selectedTools()` 展示时非空 `role.allow` 优先；否则用当前工具目录减 `role.deny`。新旧 `wb_role_*` → `baton_bot_*`、`wb_*` → `baton_*` 名称按别名匹配，旧记录不原地重写。
- 未修改工具勾选时，`rolePolicyForSave()` 原样保留原 `allow` 和 `deny`，不能把历史非空 allow 转成 deny，否则可能放权。修改勾选时，原 allow 非空则仍以 allow 保存，保留目录中不可见的历史项及原 deny；若可见项全不选则拒绝保存，因为空 allow 被宿主解释为不限制。
- 原 allow 为空时，修改勾选以 deny 保存，保留目录中不可见的历史 deny；全不选仅禁止当前目录中的工具，未来新工具默认可用。空目录或勾选后工具目录变化时不能安全保存策略更改；未改工具时保留原策略，不因空目录推导出更宽权限。原策略丢失、机器人 ID 与草稿不符或策略已被并发修改时须重新读取，不静默覆盖。

### 提示词第一行即名册摘要（2026-12-19）

- 没有独立的能力说明字段：机器人的提示词承担两件事——**第一行是给其他机器人看的简介**（`roleSummary` 取第一个非空行、trim、超过 80 字截断加 `…`），其余是给本会话的完整指令。`baton_bot_list` 里的 `summary` 也从这个第一行派生（不是存储字段，也不接受 `description` 参数）。写提示词时按「第一行简介 + 换行 + 详细指令」来写；否则名册会取到提示词开头（长的话截 80 字）。
- 名册是纯函数 `botRosterText(roles, selfId)`（`roles.js` 导出）：按 id 排序、**排除自己**，每行 `- id（name）：摘要`；末尾一行指引：调用 `baton_bot_list` 看完整提示词/工具/技能/占用，用 `baton_issue_assign`（assignee=bot id）或 `baton_task_dispatch`（preset=bot id, mode=fresh）派活。没有任何其他机器人时返回 `''`。
- `applyRolePolicy` 把 `role.prompt.trim()` 与名册以 `\n\n` 拼成**同一个** `workbench:bot-role` section 文本，并把它放进 `signature`：任何一个机器人改提示词第一行/名字/增删，都会让下一次对某个已绑定会话的 `applyRolePolicy` 重新注册 section。`saveRole` 本身只重放**绑定该角色**的会话，所以别的机器人的名册要到下一次唤醒/入队/巡检（每次都会 apply）才刷新——不是实时。
- 旧宿主（`systemPromptAvailable()` 为 false）只走 `wake.js` 首唤前缀，`rolePromptText()` 仍只有自己的 prompt；名册只能靠 `baton_bot_list`。这是已知降级。
- 种子：`steward` / `verifier` 的 prompt 第一行是能力摘要，第二行起才是角色指令；`steward` 的 prompt 点名先 `baton_bot_list` 看能力与 `running/load` 再派单。`seedRoles` 不会覆盖已存在机器人的 prompt。`client.js` 的 `ROLE_SEEDS` 兜底同步。
- RPC 保持 10 参（末尾 `mcp`,`skills`）；旧宿主只认 8 参时沿用既有 `staleAccessSignature` / `roleAccessNeedsRestart` 降级，没有第 11 参描述参数。
- `baton_bot_list` 的 `running` 用 `api.listIssues({ state: 'in_progress', limit: 100000 })` 统计（queries 的默认 limit 20 会截断，不能省略）；按 `issue.assignee === role.id` 计数。`mcp`/`skills` 直接回 `null | string[]`。
