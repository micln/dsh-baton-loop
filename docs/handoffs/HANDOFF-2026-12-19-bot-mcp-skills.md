# 交接：工具目录空白修复 + 按机器人 MCP/skills（2026-12-19）

> **状态：历史快照（2026-12-19）。** 本文只保留当时的交接记录，不代表现行行为；现行文档见 [docs/README.md](../README.md)，最新验证见 [VALIDATION.md](../contributing/VALIDATION.md)。

## 问题与结论

1. **机器人页工具勾选空白**：`index.js` 的 `api.tools()` 读 `ctx.tools.definitions()`，DSH 0.3.0-rc.4 的 `ToolsService` 已没有该方法，只剩 `getAll(scope)`，于是永远返回 `[]`。修复为 `hostToolNames(ctx)`（`getAll` → `schemas` → `definitions` 兼容），并用 `agentPresets.acquireScope(wakePreset)` 读预设作用域的工具：0.3 的 `tool-bash`/`tool-fs` 等挂在 preset scope，只读全局会用 23 个而不是 54 个，缺 `bash`/`edit`。`mcpServers()` 与 `skills()` 同样用 preset scope，并保留旧宿主降级。
2. **按机器人配置 MCP**：`role.mcp: null | string[]`（null=全部，数组=白名单）。生效：未选中服务器的全局 `mcp__<server>__*` 工具并入 `tools.restrict` 的 deny；若角色有非空 `allow` 则从 allow 中剔除，剔空则改用 deny 全部全局工具。只控制宿主全局挂载的 MCP；`dsh-mcp-autoload` 的会话级 scoped 注册不受 `restrict` 影响，是已知限制。
3. **按机器人配置 skills**：`role.skills: null | string[]`。生效：`applyRoleSkills(sessionId)` 用 `skills.list({cwd, scope: agent})` 枚举，未允许的名字用 `agent.ctx.get('skills').register(...)` 在 agent 作用域注册同名、`modelInvocable:false, userInvocable:false` 的遮蔽条目（宿主技能注册表同名就近覆盖，目录/`skill` 工具/`/skill` 一起失效）。绑定/保存/删除/`agent/created` 后台串行 kick；`wake.js`/`liveness.js`/`queue.js` 在唤醒前 `await` 并 fail-closed。`agent/disposed` 只删 `roleApplies` 记录（scope 销毁自动清理遮蔽）；解绑/改白名单时 dispose 旧 `skillDisposers`。

## 数据与 RPC

- 角色行仍是 `rules/role_<id>`；新增 `mcp`/`skills`（归一化去重排序，历史缺省补 `null`）。`listRoles()`/`getRole()` 返回补齐后的对象。`wb_bot_save` 新增可选 `mcp`/`skills` 数组。
- `botSave`/`roleSave` 末尾新增 `mcp`、`skills`（JSON 数组字符串；`''`=全部；`service.roleSave` 校验后调 `saveRole`）。`wire.js` 与 `client.js` 的 `WORKBENCH_SPEC` 同步新增参数，以及 `mcpServers()`、`skills()` 两个返回 `{items}` 的方法。
- 旧宿主降级：client 捕获 `arguments-invalid` 且消息含 `mcp`/`skills`，仅在 `roleAccessChanged(draft)===false` 时用旧 8 参数重试；改过选择则抽屉里报 `roleAccessNeedsRestart`。`refresh()` 对 `mcpServers`/`skills` 用 `typeof remote[method] === 'function'` 守卫并 catch。
- `api.tools/mcpServers/skills` 均为 async（要 `await acquireScope`），`service.js` 对应方法也改为 async。

## 验证

- `npm test`：**771 pass / 0 fail**（含新 `bot-access.test.js` 9 个）。
- 真实宿主 0.3.0-rc.4 隔离冒烟（`.build/live-smoke.mjs` 是 `scripts/host-smoke.mjs` 的临时副本，gitignored）：`workbench/tools` 54 个（含 `bash`），`workbench/skills` 57 个，`botSave` 的 mcp/skills JSON 参数往返成功，`hot reload` 通过。`client module` / `disable unload` 仍是已知宿主 `/plugins/events` 404 基线失败，因此不算完整冒烟 PASS。
- **未验证**：真实模型会话里的技能/ MCP 实际不可见与拒绝（只有 fake registry / filter 断言）；`tools.restrict` 对 preset 工具在活会话上的生效未实测；真实 MCP 服务器（新 profile 无 MCP，`mcpServers` 返回 `[]`）。

## 维护提示

- `client.js` 行数 6069（LEGACY 已按最终行数上调并写注释）；后续再加 UI 前先考虑拆 chunk 或减代码。
- 真实宿主冒烟要看到新的 `tools()` 还需要重启宿主进程（host 半）；client 热更新会自动生效，但在旧宿主上工具目录仍为空、新字段保存会提示重启。
- 若以后要支持项目级 MCP：需要让 `dsh-mcp-autoload` 暴露工具/服务器清单或在挂载时读取机器人选择，当前宿主 `restrict` 无法遮蔽 scoped 注册。

## 跟进（同日）：MCP 优先于工具策略、工具列表分组、skills cwd 兜底

用户反馈两点：MCP 与工具勾选有重叠、冲突时以谁为准；工具列表太长求分组。另发现真实 web profile 下 `workbench/skills` 返回 0 个（无异常）。

1. **MCP 优先**：`role.allow`/`role.deny` 只作用于非 MCP 工具；`isMcpToolName`（`roles.js`）/ `isMcpTool`（client）按 `mcp__` 前缀识别。`applyRolePolicy`：`allTools = hostToolNames(ctx)`（全局 `getAll()` 含全局 mcp 工具），`mcpTools = allTools.filter(isMcpToolName)`，`allowedMcp = mcpTools.filter(name => !Array.isArray(role.mcp) || role.mcp.includes(mcpServerOfTool(name, knownServers)))`；`role.allow.length > 0` → `filter.allow = union(toolOnly(role.allow), allowedMcp)`；否则 `filter.deny = union(toolOnly(role.deny), blocked mcp)`（都为空则无 filter）。历史 allow/deny 里的 `mcp__*` 被 `toolOnly` 丢弃。`role.allow` 非空但剔除 MCP 名后为空 → 保留 `allow: []`（= 什么都不放行），不删 allow。
2. **前端**：`refresh()` 存 `state.tools = policyTools(await readCatalog('tools'))`（非 MCP）；`RoleBody` 用 `toolGroups(names)` 分组渲染（工作台 `wb_*`、文件与命令、智能体与消息、目标与计划、后台任务、MCP 资源、技能与插件、其他），新增 `roleToolsMcpNote` 与 8 个 `toolsGroup*` 文案；`rolePolicyForSave`/`deniedTools` 不再把 `mcp__*` 当 unknown 保留。`core` 导出 `isMcpTool`/`policyTools`/`toolGroups`/`RoleBody`。
3. **skills 0 的根因（真实 web profile 隔离回放才暴露出来）**：`api.skills()` 的 cwds 只取 `config.cwd` + `runtime.projects` 的键；真实 web profile 的 workbench 配置没写 `cwd`（`DEFAULTS.cwd = undefined`），启动初期 `runtime.projects` 也是空 → `for (const cwd of cwds)` 一次不跑，返回 `[]`，**无异常、无日志、面板只显示「宿主没有报告可用的 skills」**。修复：`configuredCwd = config.cwd || process.cwd()`。真实 profile 回放 0 → 58；tools 72（含 13 个 mcp__ 工具 → 工具网格 59 个），mcpServers 3，界面显示分组 + MCP 3 + Skills 58。
4. **测试**：新增 `tool-groups.test.js` 3 个（纯函数/分组、RoleBody 构图不出现 mcp__ checkbox、旧 allow/deny 的 MCP 名保存时被丢弃）；`bot-access.test.js` 的 MCP 测试改新语义并扩展（allow 并入 allowedMcp、deny 合并、MCP-only deny 不再安装 filter、`allow: []` 保留）。全量 **777 pass / 0 fail** = 接手时的 774 个（含另一会话的 compose-drawer 3 个与本交接前已完成的 771 个）+ 本次新增的 `tool-groups.test.js` 3 个；`bot-access.test.js` 仍是 9 个（其中 MCP 语义断言更新）。`npm pack --dry-run` 57 files。`client.js` 6128 行（LEGACY 同步）。
5. **未验证**：真实模型会话里限制生效（仍只有 fake registry/filter 断言）；真实用户 web host 3080 是否已加载新代码（需重启/刷新——client 可能已热更）；用户桌面 profile 没有 workbench 插件，实际用的是 web profile（3080）。

## 再跟进（同日）：卡片顺序、整组勾选、用户工具自动成组

- **顺序**：机器人表单的卡片改为 基本信息 → 工作容量 → **MCP 服务器** → **工具策略** → **Skills** → 操作按钮（`RoleBody` 里 MCP 的 `accessCard` 挪到工具卡前；解释 `roleToolsMcpNote` 的「上面的 MCP 服务器」对应此顺序）。
- **组级勾选**：每个 `.wb-tool-group` 的 `.wb-tool-group-head` 里除标题外有 `wb-btn`：整组都勾 → 显示「全不选」并清空整组；否则显示「全选」并勾上整组；`toggleToolGroup(group)` 只改该组，仍走 `changeTools` → `rolePolicyForSave` 路径。
- **自定义工具分类**：宿主 `getAll()` 的 ToolDefinition 没有分类字段（只有 name/description/parameters/output/execute 等），只能在客户端按名字：内置 `TOOL_GROUP_RULES`（7 类，按整名或前缀）之后，剩余未知工具取第一个 `_` 前缀，同前缀 ≥2 个自动建组 `{id:'family:<prefix>', label:<前缀去 _>, tools}`（如 `jira_create`+`jira_search` → 显示 `jira` 组）；单个别名/无前缀的进「其他」，仍可选。内置规则优先（`job_*` 一律「后台任务」）。不是语义分类。
- **测试/验证**：`tool-groups.test.js` 增至 5 个（新增 name-family 分组、RoleBody 卡片顺序 & 组按钮点击后 `panel.roleDraft.allow` 断言）；`npm test` **779 pass / 0 fail**；`client.js` **6166** 行（LEGACY 同步）；`client.styles.js` 增加 `.wb-tool-group-head`。真实 web profile 隔离宿主 + ego-browser 再验：标题顺序 MCP 3 → 工具 59 → Skills 58；点「工作台」组按钮 19 个复选框 19→0→19、文案在「全不选/全选」切换、其他组不变。**未验证**：点组按钮后再点保存（单测断言 onClick 改 `panel.roleDraft.allow`）；详见 `docs/contributing/VALIDATION.md` 最新条目。

## 三跟进（同日）：Skills 挪到工具前、保存条吸底

- **顺序**：`RoleBody` 现在是 基本信息 → 工作容量 → MCP 服务器 → **Skills → 工具策略** → 操作条（用户觉得大部分工具没必要禁用）。`tool-groups.test.js` 顺序断言改为 `roleMcp < roleSkills < roleTools`。
- **保存条吸底**：操作条加 `wb-role-actions`，样式 `position:sticky;bottom:-20px;z-index:3;margin:8px -20px -20px;padding:10px 20px 12px;border-top:1px solid ${BORDER};background:var(--dsw-alias-bg-base,${SURFACE})`。`.wb-role` 本身就是 `.wb-detail-body` 滚动容器（`padding:14px 20px 20px`），`bottom:0` 会留下 20px 的缝，`bottom:-20px` 才贴齐；`scrollTop=0` 与滚动中都始终可见（不用滚到底）。深色主题背景未实测。
- **验证**：`npm test` **779 pass / 0 fail**（`tool-groups.test.js` 仍 5 个，断言更新 + 新增 `.wb-actions wb-role-actions` 存在/含按钮）；`client.js` 行数不变仍 6166（只移动一行 + 加一个类名，LEGACY 不变）；`npm pack --dry-run` 57 files。隔离真实 web profile + ego-browser：标题顺序 基本信息 / 工作容量 / MCP 服务器 · 3 / Skills · 58 / 工具策略 · 59；保存条在 scrollTop=0 与 55% 滚动位置都贴底（gap 0，barBottom = scrollerBottom = 873），背景计算值 rgb(255,255,255)。

## 四跟进（同日）：基本信息与工作容量紧凑化

- 用户反馈 BOT 名字输入框半屏宽。`client.js`：id/name 网格加 `wb-role-ident`，并发/模型网格加 `wb-role-capacity`，头像字段加 `wb-avatar-row`（一行），提示词 textarea 默认 `rows: 5 → 3`；`client.styles.js` 在 `.wb-role-actions` 后追加一组 `.wb-role .…` 紧凑规则（卡片 padding/margin、title 4px、hint p 6px、field margin 6px/gap 4px、输入 padding 5px 8px、两个固定列宽 grid、头像横排）。`.wb-grid` 定义在样式表更后面，所以窄列规则写成 `.wb-role .wb-grid.wb-role-ident` / `.wb-role .wb-grid.wb-role-capacity` 才盖得住。
- 实测（隔离 DSH_HOME + 当前仓库 `dsh web`、fresh smoke profile，ego-browser）：id 200 / 显示名 240 / 并发 100 / 模型 260；基本信息卡 294px 高、工作容量卡 218px 高；textarea rows=3（72px）；头像与 hint 同一行；卡片标题顺序仍是 基本信息 / 工作容量 / MCP 服务器 · 未勾选 / Skills · 57 / 工具策略 · 54；保存条仍贴底。截图 `.build/ui-compact.png`（gitignored）。
- 测试：`tool-groups.test.js` 增至 **6** 个（新增 RoleBody 的 `wb-role-ident`/`wb-role-capacity`/`wb-avatar-row`/rows=3 断言与 stylesheet 规则断言）；全量 `npm test` **799 tests / 799 pass / 0 fail**（含另一会话架构端口化的 799 基线；无新失败）；10 个 client 相关测试文件 75 pass；`client.js` 6166 行不变（LEGACY 不变）；`npm pack --dry-run` 59 files（架构端口化新增了 `host-dsh.js`/`host-memory.js`/`tool-catalog.js`）。
- 未验证：深色主题下吸底条与紧凑卡片配色；真实浏览器点保存/删除。本轮先试的「真实 web profile 隔离副本」宿主在并发重构进行中启动失败（`workbench/status: active Service "workbench" is unavailable`，同时多个插件报 `@deepseek-ai/dsh-*` module not found），改用 fresh smoke profile 验证；未重试真实 web profile 副本。

## 五跟进（同日）：机器人编辑器重设计（现代设置界面）

- 用户反馈四跟进「扭在一起、没有设计感」，要求现代设计风格的交互设计。于是重新设计 `RoleBody`：h1 卡片的 helper `field()` 删除，基本信息改为 profile hero（52px 头像 + 更换头像文字按钮在左列；显示名 360px / id 230px 在右列；头像说明独占一行；提示词 rows 4 / min-height 96px）；工作容量两列各带自己的说明（`wb-role-cap`），分隔线后是正在进行的需求；MCP/Skills/工具三张卡共用 `.wb-role-sec-head` 行——左侧标题 + 数量 pill（`.wb-role-count`），右侧批量按钮（`.wb-role-toolbar`）；勾选项改为圆角 8px 的 hover 行、组按钮为胶囊；focus 用 ACCENT 描边 + 3px 浅色 ring；错误是淡红提示条；sticky 保存条保留。样式全部在 `client.styles.js` 的 `.wb-role …` 块（详见 `docs/guides/PANEL-CLIENT.md` 五跟进与 `docs/contributing/HARD-CONSTRAINTS.md` 五跟进）。
- 踩到的契约：`typography.test.js` 禁止字面量 13px（host 阶梯只允许 10/12/14/16/18/19）——新规则的正文 13px 用 `var(--wb-ui)`、说明用 `var(--wb-meta)`；颜色/背景只用 host token，`--dsw-alias-bg-base` 缺失时沿用 `${SURFACE}`。
- 测试：`tool-groups.test.js` 仍 6 个，RoleBody 断言改为 hero（2 个 input、avatar-pick、更换头像）、两个 `wb-role-cap` 的 hint 文本、`.wb-role-divider`、3 个 `wb-role-sec-head` 与 `wb-role-count` 文本 `['2','roleToolsNone','20']`、textarea rows=4；样式断言改为新的卡片/hero/容量/toolbar/checkbox 规则。全量 `npm test` **799 pass / 0 fail**；`client.js` **6175** 行（LEGACY 同步 6175，字号契约修复后行数不变）；`client.styles.js` 524 行；`npm pack --dry-run` 59 files。
- 渲染验证：隔离 DSH_HOME 的 fresh smoke host + ego-browser（编辑区约 840px）。实测卡片 padding 18px 20px / 圆角 14px；hero gap 20px、头像 54px、显示名 360×40、id 230×40、并发 260×38、模型 340×35、提示词 815×110 rows=4；`wb-role-sec-head` 高 28px、数量 pill 圆角 999；sticky gap 0。截图 `.build/ui-redesign-top.png` / `-mcp.png` / `-tools.png` / `-final.png`（gitignored）。
- 未验证：深色主题配色；窄容器（<520px）下的换行（hero 右列 flex 1 1 240px + wrap 的 fallback 未在浏览器里缩窗实测）；真实用户 web host 3080 未重启，刷新页面加载新 client/styles 即可（本轮只改 client）。
