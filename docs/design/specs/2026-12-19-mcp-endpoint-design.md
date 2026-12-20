# Baton Loop MCP 端点（`/mcp`）+ 工具改名 `baton_*` — 设计规格

日期：2026-12-19
状态：已由用户确认，直接实现。

## 目标

让 Claude Code 等 MCP 客户端通过 **Streamable HTTP MCP** 使用 Baton Loop 工作流；同时把 DSH 侧
19 个 `wb_*` 工具全量改名为 `baton_*`，MCP 对外使用不带前缀的工具名。

非目标：stdio MCP 传输、独立 CLI、让 Claude Code 成为被队列自动唤醒的 DSH 会话、把 MCP 能力
开放给无 token 的本机进程、HTTP 入口（webhook）的改动。

## 1. 工具命名

- DSH 工具注册名：`wb_*` → `baton_*`（如 `baton_issue_create`、`baton_bus_emit`、`baton_stage_advance`）。
  19 个工具一个不少；`baton_*` 避免 DSH 扁平注册表里和其他插件撞名。
- MCP 对外名：去掉 `baton_` 前缀（如 `issue_create`、`issue_comment`）。MCP 客户端已经按 server
  名加命名空间（Claude Code 里是 `mcp__<server>__<tool>`），不再叠一层前缀。
- **旧名兼容**：所有角色（机器人）`allow`/`deny` 里出现的旧名在读取和保存时归一化：
  - `wb_role_list` / `wb_role_save` / `wb_role_bind` → `baton_bot_list` / `baton_bot_save` / `baton_bot_bind`
  - 其余 `wb_*` → `baton_*`
  - 其他名字原样返回（允许未来的工具名、未知名字）。
  面板里同名映射保留（旧的 `wb_role_*` 与 `wb_*` 草稿仍能对上 `baton_*` 选项）。角色数据不会被
  原地重写（读取时归一化即可），下次通过面板或 `baton_bot_save` 保存时才持久化新名。
- 实现：新增 `tool-names.js`，导出 `TOOL_PREFIX`、`legacyToolName(name)`、`normalizeToolNames(names)`。
  roles.js 的 `listRoles` / `getRole` 返回归一化后的 `allow`/`deny`（浅拷贝），`saveRole` 与
  `applyRolePolicy` 也过一遍归一化。

## 2. MCP 端点

- 路径：`/mcp`（`kind: 'exact'`），注册在插件现有的 `webServer` 上；没有 web server 的 profile
  不可用。仅 `POST /mcp` 提供 JSON-RPC；`GET` / `DELETE` 返回 405（无状态服务器不提供 SSE 流）。
- 鉴权：`Authorization: Bearer <token>`，token 来自 profile config `mcp.token`（支持 `env:NAME`，
  复用 `ingress.js` 的 `resolveSecret`）。解析不到 token 时**不注册路由**。token 校验用
  `timingSafeEqual`（按 UTF-8 字节，长度不等直接拒绝）。401 带 `WWW-Authenticate: Bearer`。
  路由自带鉴权（`auth: 'anonymous'`），不依赖 DSH 的网页登录 cookie。
- 协议：无状态 Streamable HTTP MCP，单条 JSON-RPC 消息（不接 batch）。支持：
  - `initialize` → `protocolVersion`（客户端请求的版本在支持列表里就回显，否则回最新支持
    `2025-06-18`；列表：`2025-06-18`、`2025-03-26`、`2024-11-05`）、`capabilities: { tools: { listChanged: false } }`、
    `serverInfo: { name: 'baton-loop', version }`、`instructions`（说明 MCP 调用者是外部 actor、
    项目默认目录用 `?cwd=` 或 `workspace` 参数）。
  - `notifications/initialized` 等无 `id` 的通知 → `202` 空响应。
  - `ping` → `{}`。
  - `tools/list` → `{ tools: [{ name, description, inputSchema }] }`；19 个工具的 `parameters`
    原样当 `inputSchema`。
  - `tools/call` → 调同一份 ToolDefinition 的 `execute`；成功用 `output.render(args, value)` 的
    text block 组成 `{ content, isError: false }`；异常 `{ content: [{type:'text',text: message}], isError: true }`。
    未知工具/参数 → JSON-RPC error（`-32602` 或 `-32601`）。
  - 未知 method → `-32601`；非法 JSON → HTTP 400 + `-32700`；JSON-RPC 错误用 HTTP 200 返回。
  - 响应 `Content-Type: application/json`。若客户端带 `Origin` 且不等于本请求 Host 的 origin → 403。
  - 请求体上限 1 MiB（超限 413）。所有 handler 整体 try/catch。
- 工作目录（默认项目）：HTTP 没有进程 cwd。`POST /mcp?cwd=<绝对路径>` 的 query 作为本次请求的
  `actor.cwd`（可省略）；也可用 config `mcp.cwd` 兜底；都不给时回退 `api.config.cwd`。`baton_issue_create`
  仍可用 `workspace`（工作区 id）显式覆盖。`cwd` 只影响工作区解析（`describeWorkspace(cwd)`）。
- 客户端配置示例：
  `claude mcp add --transport http baton http://127.0.0.1:<port>/mcp --header "Authorization: Bearer <token>"`
  （Claude Code 支持 `?cwd=` 的 URL；或依赖显式 `workspace`）。

## 3. 调用者身份（外部 actor）

MCP 调用者不是 DSH 会话。给 ToolDefinition 的 `execute` 传合成 exec：

```
{ external: { actorId: 'mcp', cwd } }
```

`actorOf(exec)` 改为返回：

- `sessionId`：真实 DSH 会话 id，MCP 时 `null`（**不会成为唤醒目标 / 默认 sessionId**）；
- `agentId`：MCP 时为 `'mcp'`；
- `by`：DSH 为 `sessionId ?? 'human'`（原行为），MCP 为 `'mcp'`；
- `bySessionId`：DSH 为 `sessionId ?? undefined`（原行为），MCP 为 `'mcp'`；
- `cwd`：`exec.external.cwd ?? agent.session.header.cwd ?? api.config.cwd`。

据此把工具里所有 `by: actor.sessionId` / `actor: actor.sessionId ?? humanActor` / `bySessionId: actor.sessionId ?? undefined`
改为 `actor.by` / `actor.bySessionId`；只保留 **默认目标会话** 字段（`mainSessionId` 缺省、`dispatch` 的
`sessionId` 缺省与 `initiator.sessionId`）继续用 `actor.sessionId`。效果：

- MCP 创建的需求 `mainSessionId` 为空；`assignee` 指定机器人或显式 `mainSessionId` 才能让 DSH 会话接手/被唤醒。
- `bySessionId: 'mcp'` 不是 `human`，因此不会触发人类预算豁免，也不会被当作某个 DSH 会话做自唤醒抑制；
  自审校验（`leadSessionId`/`submittedBy` 与 `bySessionId` 比较）仍生效。
- `source` 保持工具现有取值（`tool`）；不新增 external 前缀，故不受 `humanWakeOf` 豁免。

## 4. 配置

`plugin-config.js`：`DEFAULTS.mcp = { token: undefined, cwd: undefined }`；`normalizeConfig` 归一化：
`token` 非空字符串去空白否则 undefined；`cwd` 非空字符串否则 undefined。profile-only，不进面板/项目设置。
`index.js` 在 `registerTools` 之后调用 `setupMcp`（类似 `setupIngress`）；boot 状态记
`runtime.status.mcp = 'ready' | 'not-configured' | 'unavailable'`。token 存在但 `webServer` 缺失 → `unavailable`。

## 5. 代码布局

- `tool-names.js`（新）：工具前缀/旧名归一化。
- `tools.js`：`registerTools` 内部抽 `buildTools(api)` 返回 `{ definitions, actorOf }`，
  并导出 `toolDefinitions(api)` 供 MCP 使用（或 registerTools 返回 definitions）。MCP 用
  `definition.execute(args, exec)`，`definition.parameters` 作 inputSchema，`definition.output.render` 渲染结果。
- `mcp-http.js`（新）：`createMcpHttp({ ctx, runtime, config, trace, definitions, version })` → `{ setupMcp, handleRequest }`，
  纯函数部分（JSON-RPC 分发、鉴权、URL cwd 解析）可脱离宿主演。
- `index.js`：装配与注册（`runtime.status.tools` 保持返回工具名数组）。
- `package.json`：`files` 加 `mcp-http.js`、`tool-names.js`；exports 不变（`index.js` 已导出）。

## 6. 测试

- `tool-names.test.js`：旧名映射（`wb_*` → `baton_*`、`wb_role_*` → `baton_bot_*`）、去重、未知名保留。
- 现有测试：`wb_*` → `baton_*`（`wb_role_*` 兼容用例改为断言 `baton_bot_*`）；roles 归一化的读写兼容。
- `mcp-http.test.js`：鉴权 401/成功；`initialize`（版本回显/不支持回退）；`tools/list` 19 个且名字无前缀；
  `tools/call` 成功/失败/未知工具；非法 JSON 400；GET/DELETE 405；体限 413；Origin 403；
  `?cwd=` 进入 workspace 解析；外部 actor 的 bySessionId 是 `mcp`、mainSessionId 为空、不享人类预算豁免。
- `plugin-mcp.test.js`：真实 boot（stub ctx + webServer）验证路由注册、status、token 配置正反例、
  通过 handler 建 issue 并读回。
- 全量 `npm test`、`node --test size-limit.test.js`、`npm pack --dry-run`。

## 7. 文档

- 新增 `docs/guides/MCP.md`：配置、Claude Code 接入命令、协议范围、工具名映射、身份语义、安全限制、限制。
- `README.md` / `README.zh.md`：工具表改 `baton_*`，加 MCP 一节与安全说明。
- `AGENTS.md`：结构表加 `mcp-http.js` / `tool-names.js`，工具前缀说明改 `baton_*`，验证状态加一条。
- 其他 docs 中 `wb_*` 引用统一改 `baton_*`。
