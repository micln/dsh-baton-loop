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
- **`client.js` 暂不拆**。宿主源码（`packages/client/modules/src/client/system.ts`、`index.ts`）确认的唯一官方机制是兄弟 chunk：文件名匹配 `^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$`，主文件用 `require.async('./client.<名>.js')` 按需异步加载。以下为读源码推断，**未实测**：
  - 加载变异步，`core` 同步纯函数与 `wire-fixture.js` 的同步加载方式都要改；
  - 宿主 HMR 只轮询 `client.js` 的 `{mtimeMs,ctimeMs,size}`，改 chunk 文件可能不触发热更新，浏览器按 rev 缓存可能读到旧 chunk；
  - 每个 chunk 都要进 `package.json` 的 `files`。
  - 若要拆，先在 scratch profile（隔离 `DSH_HOME`）实测 chunk 的热更新行为，再决定。
- **无 git**：`dsh-workbench` 没有基线，拆分无法回滚。拆前 `plugin.test.js`、`wire.test.js` 的备份只在 `/tmp/*.bak`，会随系统清理。
- 拆分中踩到的坑：新模块漏搬 import（`wake-message.js` 缺 `deriveWakeMessageId`）导致 7 例失败；装配顺序必须晚于所依赖的解构（否则 TDZ）。已修，已有测试覆盖。

## 下一步（按需）

1. 是否拆 `client.js`：见上，先实测 chunk 热更新。
2. `AGENTS.md` 已超 65536 字节的注入预算（约 68KB），末尾会被截断；建议精简历史验证表或把专题挪到 `docs/`。
3. `index.js` 仍高于软限制 600 行，可继续把 `dispatch` / `pump` 抽出。
