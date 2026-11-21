# 交接：单文件行数限制与大文件拆分（2026-11-21）

## 做了什么

- **限制**：`size-limit.test.js` 随 `npm test` 运行。>600 行只警告，>800 行失败。历史超标文件登记在其 `LEGACY`，只许减不许增；降到 800 以内必须删条目。
- **测试文件拆分**（纯搬移，用例数不变）：
  - `plugin.test.js`（1546 行，63 例）→ `plugin-{roles-wake,projects-journey,recovery,compose-tasks,settings-restart,dispose}.test.js` + 夹具 `plugin-fixture.js`
  - `wire.test.js`（1085 行，47 例）→ `wire-{contract,panel-state,refresh-compose,restore-sidebar,misc}.test.js` + 夹具 `wire-fixture.js`
- **`index.js` 拆分**（2514 → 728 行，行为不变）：抽出 `plugin-config.js`、`restart.js`、`emit-event.js`、`projects.js`、`settings-api.js`、`roles.js`、`queue.js`、`liveness.js`、`agent-sessions.js`、`wake.js`、`wake-message.js`、`queries.js`、`commands-api.js`、`ingress-http.js`。每个模块导出 `createXxx({依赖})`，`apply()` 只做装配。
- `package.json` 的 `files` 补齐所有新模块，以及原先漏登记的 `workspace-sync.js`、`session-retire.js`；已核对所有相对 import 都在白名单内。
- 同步了 `AGENTS.md` 结构表与硬约束第 0 条、`README.md` / `README.zh.md` 的结构说明。

## 结果

- `npm test`：360 项全过。`index.js` 728 行（>600，仅警告）。
- 唯一仍在 `LEGACY` 的是 `client.js`（约 4939 行）。

## 没做 / 未验证

- **没在真实宿主跑过**：只有单元测试（`plugin-*.test.js` 驱动整个 `apply`）。真实 Cordis 装配、热重载未验证。
- 拆分中踩到的坑：新模块漏搬 import（`wake-message.js` 缺 `deriveWakeMessageId`）导致 7 例失败；装配顺序必须晚于所依赖的解构（否则 TDZ）。已修，已有测试覆盖。

## 跟进记录（2026-11-22 00:10）

接手时的实测状态：`npm test` 360 全过；`client.js` 4939 行（LEGACY 登记值 5083）；`index.js` 728 行；`AGENTS.md` 68345 字节。

### 1. `AGENTS.md` 瘦身（已做）

68345 → 49527 字节。宿主注入预算 65536，此前**尾部被静默截断**（实测截到 65135，`命令` 之后的「面板入口与诊断 / 已知偏离 / 发布注意事项 / 项目归属」全部没进过会话）。

- 把「面板（client 半）结构」整节（21750 字节，46 条 bullet）原样移到 [`PANEL-CLIENT.md`](PANEL-CLIENT.md)，`AGENTS.md` 只留 11 条最容易踩死的硬点 + 必读指针。
- `AGENTS.md` 顶部加「专题文档」索引表，并写明「本文件必须留在 65536 字节以内 + 实测截断证据」。
- 移出内容已用 diff 与备份逐行核对，无丢失；测试数不变（360）。

### 2. git 基线（已做）

仓库原本只有一个空 `.git`（无 commit），所以上一轮拆分「无法回滚」。已建初始提交 `4b30ab8`（87 个文件，`git add` 显式列举；`node_modules/`、`.build/` 走 `.gitignore`）。**没有 remote、没接 CI**，只是本地回滚点；后续改动可以正常 `git diff` / 开 worktree。

### 3. chunk 热更新实测（已做，结论：不拆）

上一轮留的「先实测 chunk 热更新」已做：隔离 `DSH_HOME` + `--from-default-profile web` 的新 profile `probe` + 探针插件 `chunk-probe`（`client.js` + `client.lazy.js` + `require.async`）+ 无头 Chrome 157 / CDP。dsh 0.2.2-rc.5 web 实例，端口 <port>，未碰用户的 `web` / `desktop` profile。

| 场景 | rev | `/plugins/events` rebuilt | 同 rev 的 chunk 字节 | 页面里的 chunk 版本 |
|---|---|---|---|---|
| 只改 chunk 文件 | 不变 | **不推** | **旧字节**（该 rev 首次 GET 时已冻结） | 不更新 |
| `touch client.js`（内容不变） | 变 | 推 | 新 rev 返回新字节 | 更新 |
| 改 `client.js` 内容 | 变 | 推 | 新 rev 返回新字节 | 更新 |

- 根因（读宿主源码确认，非推断）：`artifactRevision` 只哈希主文件 `{mtimeMs,ctimeMs,size}`（`packages/client/modules/src/index.ts:229`）；chunk 响应按含 rev 的 URL 物化并记忆化（`:1184-1210`、`:431-440`）；换 rev 时旧 chunk 缓存被 URL 相等校验拒成 404（`:1178`、`:864-869`）。
- 结论：**拆成 chunk 后，唯一的开发热更新通道变成「必须动主文件」**——改任何 chunk 都要 `touch client.js` 才生效，且每次都会重置该插件前端状态。加之 `require.async` 让 `core` 变异步（`wire-*.test.js` 的同步 `new Function` 加载方式要改）、每个 chunk 都要进 `files`，收益只有行数，代价是开发体验与测试加载方式。
- 因此**决定 `client.js` 维持单文件**，见 `AGENTS.md` 硬约束 0。若上游将来让 chunk 也参与 rev/监听，再重开这个议题。
- 实验材料在 `/tmp/chunk-probe/`（含 `RESULT.md`、各阶段 `/plugins/events` 快照）；**`/tmp` 会被系统清理**，关键证据已抄到上表。

### 4. `index.js` 728 → 抽 `dispatch` / `pump`（决定不做）

- 只被 stub ctx 测试覆盖，真实 Cordis 装配仍未验证（见上「没做」）。
- `pump` → `dispatch` → `schedulePump` → `pump` 是循环引用，抽取要靠晚绑定 getter，改动面覆盖整个 `apply` 装配顺序（上一轮已因 TDZ 踩过一次）。
- 728 行只是软限制警告，收益是消警告，风险是唯一未经真实宿主验证的装配层。**结论：暂不抽**；要做先补一条真实宿主冒烟。

## 下一步

1. **真实宿主验证**（仍是最大缺口）：真实 Cordis 装配、插件重载/卸载、桌面 `desktop` profile。
2. 若上游让 chunk 参与 rev 或监听，重开 `client.js` 拆分评估（实验脚本与结论见 `/tmp/chunk-probe/` 与上一节表）。
3. `index.js` 继续增长、超过 800 行硬限制时，再按「先补真实宿主冒烟，再抽 dispatch/pump」的顺序处理。
