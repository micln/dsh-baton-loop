# MCP 端点实现计划（2026-12-19）

对应规格：`docs/design/specs/2026-12-19-mcp-endpoint-design.md`

## 步骤

1. **工具名归一化模块**
   - 新增 `tool-names.js`：`TOOL_PREFIX`、`legacyToolName`、`normalizeToolNames`。
   - `roles.js`：`listRoles`/`getRole` 返回归一化副本；`saveRole`、`applyRolePolicy` 归一化；旧
     `wb_role_*` 显式映射到 `baton_bot_*`。
   - `client.js`：`sameBotTool` 的别名逻辑覆盖旧 `wb_*` → `baton_*`、`wb_role_*` → `baton_bot_*`。

2. **19 个工具改名 + actor 语义**
   - `tools.js` / `tools-progress.js` / `tools-ci.js` / `tools-stages.js`：名字与描述里的 `wb_*`
     → `baton_*`；`actorOf` 返回 `by` / `bySessionId`，支持合成 `exec.external`；所有归因字段改
     `actor.by` / `actor.bySessionId`；默认目标会话仍用 `actor.sessionId`。
   - `tools.js` 导出 `buildTools(api)`（definitions + actorOf），`registerTools` 复用它。
   - 其他代码/提示词/错误文案里的 `wb_*` → `baton_*`（wake-message、stage-model、progress、stages、
     auto-review、mr-link、client 注释等）。
   - 既有测试里的 `wb_*` → `baton_*`（`wb_role_*` 兼容用例单独保留并断言新名）。

3. **MCP HTTP 模块**
   - 新增 `mcp-http.js`：`createMcpHttp({ ctx, runtime, config, trace, definitions, version })`；
     `setupMcp()` 注册 `POST /mcp`（exact，带 `Authorization: Bearer` 校验），GET/DELETE 405；
     JSON-RPC 方法 `initialize` / `notifications/*` / `ping` / `tools/list` / `tools/call`；
     请求体上限 1 MiB；Origin 校验；`?cwd=` 解析；`runtime.status.mcp`。
   - `plugin-config.js`：`mcp: { token, cwd }` 默认与归一化。
   - `index.js`：boot 时调用 `setupMcp()`，注册工具后创建 definitions；`runtime.status.mcp`。
   - `package.json`：`files` 加新文件。

4. **测试**
   - 新增 `tool-names.test.js`、`mcp-http.test.js`、`plugin-mcp.test.js`。
   - 跑 `npm test`，修剩余引用与失败；`size-limit.test.js` 必须过。

5. **文档与收尾**
   - `docs/guides/MCP.md`；README 中英；AGENTS 结构与验证；docs 其他旧名。
   - `npm pack --dry-run` 确认新文件在包内。
   - 提交到 `feat/mcp-endpoint`，合回 master，移除 worktree。

## 验证命令

```sh
npm test
npm pack --dry-run
```
