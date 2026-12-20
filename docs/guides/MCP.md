# MCP 端点（`/mcp`）

Baton Loop 在插件的 web server 上暴露一个 **Streamable HTTP MCP** 端点 `POST /mcp`，让 Claude Code
等 MCP 客户端也能建需求、读需求、评论、记进度、提交验收、关联 PR/CI、派任务给 DSH 会话。
它是**无状态**的 JSON-RPC 端点：没有 SSE 流、没有 `Mcp-Session-Id`、没有额外进程。

实现：`mcp-http.js`（HTTP / JSON-RPC）、`tools.js` 的 `buildTools(api)`（与 DSH 工具共用同一份
ToolDefinition）、`tool-names.js`（命名映射）。测试：`mcp-http.test.js`、`plugin-mcp.test.js`、
`tool-names.test.js`。

## 启用

profile config 里给一个 token，路由才会注册；不配就完全不开放（默认关闭）：

```yaml
workbench:
  mcp:
    token: 'env:BATON_MCP_TOKEN'   # 或字面量；env:NAME 在启动时读环境变量，读不到=不注册
    cwd: /abs/path/to/project      # 可选：缺省项目目录，未带 ?cwd= 时使用
```

- 需要带 web server 的宿主（`web` / `desktop` profile）；headless 下 `runtime.status.mcp === 'unavailable'`。
- token 读不到时 `runtime.status.mcp === 'not-configured'`，路由不存在。
- `mcp` 只认 profile config，不进面板/项目设置。
- token 被解析到的值用于 `Authorization: Bearer <token>` 比较（常量时间）；路由在 DSH 层是
  `auth: 'anonymous'`，鉴权完全由插件自己做，不依赖网页登录 cookie。

## 接入 Claude Code

DSH Web 跑在 `http://127.0.0.1:<port>`（面板地址的 origin）时：

```sh
claude mcp add --transport http baton http://127.0.0.1:<port>/mcp \
  --header "Authorization: Bearer $BATON_MCP_TOKEN"
```

- server 名 `baton` 由你定；Claude Code 里的工具会带 `mcp__baton__` 命名空间前缀。
- Claude Code 在项目目录运行、但 HTTP 请求本身没有进程 cwd：把默认项目目录经过 URL 编码写进
  `?cwd=`（绝对路径，例如 `/abs/path` → `%2Fabs%2Fpath`）：

  ```sh
  claude mcp add --transport http baton 'http://127.0.0.1:<port>/mcp?cwd=%2Fabs%2Fpath' \
    --header "Authorization: Bearer $BATON_MCP_TOKEN"
  ```

  也可以不写 `?cwd=`，在 `issue_create` 里显式传 `workspace`（工作区 id）。`?cwd=` 的值原样
  交给 `api.describeWorkspace(cwd)` 解析。
- 自测（`tools/list` 无需先 `initialize`，但标准客户端会先握手）：

  ```sh
  curl -s http://127.0.0.1:<port>/mcp \
    -H "Authorization: Bearer $BATON_MCP_TOKEN" -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
  ```

- token 不要写进仓库；`claude mcp add` 支持 `${VAR}` 展开的版本以你的 Claude Code 文档为准。

## 工具

`tools/list` 返回 19 个工具（与 DSH 的 `baton_*` 完全同一份定义），MCP 面去掉 `baton_` 前缀：

| DSH 工具 | MCP 工具 |
|---|---|
| `baton_issue_create` / `baton_issue_assign` / `baton_issue_submit` / `baton_issue_review` | `issue_create` / `issue_assign` / `issue_submit` / `issue_review` |
| `baton_issue_block` / `baton_issue_unblock` / `baton_issue_comment` / `baton_issue_get` / `baton_issue_list` | `issue_block` / `issue_unblock` / `issue_comment` / `issue_get` / `issue_list` |
| `baton_progress_update` / `baton_issue_link` / `baton_stage_advance` | `progress_update` / `issue_link` / `stage_advance` |
| `baton_task_dispatch` / `baton_task_complete` / `baton_bus_emit` / `baton_bus_tail` | `task_dispatch` / `task_complete` / `bus_emit` / `bus_tail` |
| `baton_bot_list` / `baton_bot_save` / `baton_bot_bind` | `bot_list` / `bot_save` / `bot_bind` |

`bus_emit`（以及 HTTP 通用入口）只接受 `external.received` 或自定义（非内置）事件类型；用它们注入 `issue.created`、`issue.started`、`issue.submitted`、`issue.reviewed` 等内置生命周期事件会被拒绝。生命周期事件必须用对应工具，由业务路径校验证据、来源与验收闸门。`issue_list` / `issue_comment` 的 `state` 接受现行状态并可兼容旧别名 `open`（→`pool`）和 `done`（→`accepted`）；`bus_emit` 不能把 `payload.bySessionId` 伪造成 `human` 来绕过唤醒预算，调用者身份由工具运行时决定。

- `inputSchema` 就是 ToolDefinition 的 `parameters`；`tools/call` 会先按 JSON-Schema 子集校验
  参数（`type`、`required`、`properties`、`additionalProperties`、`items`、`enum`），非法参数返回
  JSON-RPC `-32602`。
- 成功返回 `{ content: [{ type: 'text', text: JSON.stringify(result) }], isError: false }`——文本就是
  DSH 工具同样的 `output.render` 输出；工具抛错返回 `isError: true`（HTTP 仍是 200）。
- `bot_bind` 的 `sessionId` 是 DSH 会话 id；MCP 调用者自己没有可被唤醒的会话，不会成为
  `mainSessionId` 的默认值（见下）。

## 调用者身份（外部 actor）

MCP 调用者**不是 DSH 会话**，以 `actorId = 'mcp'` 记账：

- 事件 `by` / `bySessionId` 为 `'mcp'`，评论 `actor` 为 `'mcp'`，进度/评审记录也走 `bySessionId`。
- 它不是 `human`：不享受人类唤醒预算豁免（`humanWakeOf` 只认 `by/bySessionId/comment.actor === 'human'`
  且 source 属于本地白名单），不伪造人类验收；`issue_review` 的 `by` 是 `'mcp'`。
- 它也不是 DSH 会话：`mainSessionId` 缺省时不再指向调用者（`issue_create` 创建的需求没有
  `mainSessionId`）；`task_dispatch` 缺省 `sessionId` 也不会指向它。MCP 调用不能当作被唤醒的
  worker——要 DSH 会话接手，用 `assignee`（机器人/预设，由队列启动 DSH 会话）或显式传真实的
  `mainSessionId`。
- `issue_submit` 只有需求的 `leadSessionId` 能调用；MCP 调用者是 `mcp`，不是 DSH 会话，因此用它提交会被拒绝（不写事件、不改状态）。`issue_review` 仍可用：它不是 `leadSessionId`/`submittedBy` 时按独立验收处理；自审拦截逻辑不变。
- 写事件仍走 `emit` → 总线 → dispatch：唤醒、预算、阶段门禁、CI 门禁与 DSH 工具调用完全一致。
  评论不触发起工/复活（`suppressPromotions`），创建时带 `assignee` 会追加 `issue.assigned` 让队列接手。

## 协议细节

- 仅 `POST /mcp`。`GET` / `DELETE` 返回 405（`Allow: POST`）；不提供 SSE 流，不维护会话状态。
- 支持的方法：`initialize`、`notifications/initialized`（及其他无 `id` 通知 → 202 空响应）、
  `ping`、`tools/list`、`tools/call`。其它方法 → `-32601`。
- `initialize` 的 `protocolVersion`：客户端请求 `2025-06-18` / `2025-03-26` / `2024-11-05` 时回显，
  其它值回最新支持的 `2025-06-18`；`capabilities` 只有 `tools.listChanged: false`，`serverInfo.name`
  为 `baton-loop`，`instructions` 提示外部 actor 与 `?cwd=` / `workspace`。
- 错误：非法 JSON → HTTP 400 + `-32700`；JSON-RPC 信封不合法或 batch → HTTP 400 + `-32600`；
  `tools/call` 的未知工具 / 非法参数 / 未知方法（`-32601`）→ HTTP 200 + JSON-RPC `error`。
- 鉴权：缺/错 token → 401 + `WWW-Authenticate: Bearer`；带 `Origin` 且不等于本请求 Host 的
  `http(s)://<host>` → 403。
- 请求体上限 1 MiB（`content-length` 声明或流式累计超限都 413）。
- 所有 HTTP handler 整体 try/catch，内部异常才回 500 + `-32603`，并把消息记进
  `runtime.status.lastMcpError`（`WB_DEBUG=1` 时 trace `mcp:*`）。
- 不支持：MCP resources / prompts / sampling / elicitation / 进度通知 / 服务端主动请求 / batch。
  没有 SSE 流，也就没有 `GET` 长连接。

## 与 ingress / 面板的区别

| 入口 | 用途 | 鉴权 |
|---|---|---|
| `POST /mcp` | MCP 客户端按工具语义读写工作流（推荐给 Claude Code） | `Authorization: Bearer <mcp.token>` |
| `POST /workbench/ingress/generic` / `github` | 外部 webhook / cron 投递**原始事件**，只 append 不校验工具语义 | 可选 HMAC（`ingress.*`） |
| 面板 `workbench.*` Remote | DSH Web 面板的浏览器 RPC | DSH 网页登录态 |
| DSH `baton_*` 工具 | DSH 会话内的模型工具 | DSH 工具运行时 |

`/mcp` 不需要 DSH 的网页 cookie；token 一旦泄露等于获得 19 个工具的全部写权限（包括
`bot_save`、`task_dispatch`）。只在本机监听（DSH web server 默认）并保管好 token。

## 与旧 `wb_*` 工具名的兼容

工具注册名从 `wb_*` 改为 `baton_*`（面板/角色里旧名仍能对应，见 `roles.js` / `client.js` 的别名
逻辑：旧 `wb_*` → `baton_*`、更早的 `wb_role_*` → `baton_bot_*`）。机器人 `allow`/`deny` 里存的
旧名在读取和保存时自动归一化，旧记录不会被原地重写，下一次保存才落新名。

## 未验证 / 限制

- 单测覆盖了协议、鉴权、`schemaErrors`、真实插件 boot 下 19 个工具同名同源、外部 actor 记账；
  `plugin-mcp.test.js` 用 stub webServer 直接调 handler。**未**在真实 DSH 宿主上通过真实 HTTP
  客户端（Claude Code）端到端验证；当前宿主 `client module /plugins/events` 404 已知失败。
- `?cwd=` 依赖 DSH 的 `describeWorkspace(cwd)`（工作区注册表最深匹配）；未注册目录只能按路径归组，
  与 DSH 工具相同。
- 不提供自动唤醒 Claude Code；队列只唤醒 DSH 会话。
