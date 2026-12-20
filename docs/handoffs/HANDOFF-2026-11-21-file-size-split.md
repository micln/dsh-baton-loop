# 交接：单文件行数限制与大文件拆分（2026-11-21）

> **状态：历史快照（2026-11-21）。** 本文只保留当时的交接记录，不代表现行行为；现行文档见 [docs/README.md](../README.md)，最新验证见 [VALIDATION.md](../contributing/VALIDATION.md)。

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

- 把「面板（client 半）结构」整节（21750 字节，46 条 bullet）原样移到 [`PANEL-CLIENT.md`](../guides/PANEL-CLIENT.md)，`AGENTS.md` 只留 11 条最容易踩死的硬点 + 必读指针。
- `AGENTS.md` 顶部加「专题文档」索引表，并写明「本文件必须留在 65536 字节以内 + 实测截断证据」。
- 移出内容已用 diff 与备份逐行核对，无丢失；测试数不变（360）。

### 2. git 基线（已做）

仓库原本只有一个空 `.git`（无 commit），所以上一轮拆分「无法回滚」。已建初始提交 `4b30ab8`（87 个文件，`git add` 显式列举；`node_modules/`、`.build/` 走 `.gitignore`）。**没有 remote、没接 CI**，只是本地回滚点；后续改动可以正常 `git diff` / 开 worktree。

### 3. chunk 热更新实测（已做，结论：不拆；2026-11-22 部分推翻，见「跟进记录 6」）

上一轮留的「先实测 chunk 热更新」已做：隔离 `DSH_HOME` + `--from-default-profile web` 的新 profile `probe` + 探针插件 `chunk-probe`（`client.js` + `client.lazy.js` + `require.async`）+ 无头 Chrome 157 / CDP。dsh 0.2.2-rc.5 web 实例，端口 <port>，未碰用户的 `web` / `desktop` profile。

| 场景 | rev | `/plugins/events` rebuilt | 同 rev 的 chunk 字节 | 页面里的 chunk 版本 |
|---|---|---|---|---|
| 只改 chunk 文件 | 不变 | **不推** | **旧字节**（该 rev 首次 GET 时已冻结） | 不更新 |
| `touch client.js`（内容不变） | 变 | 推 | 新 rev 返回新字节 | 更新 |
| 改 `client.js` 内容 | 变 | 推 | 新 rev 返回新字节 | 更新 |

- 根因（读宿主源码确认，非推断）：`artifactRevision` 只哈希主文件 `{mtimeMs,ctimeMs,size}`（`packages/client/modules/src/index.ts:229`）；chunk 响应按含 rev 的 URL 物化并记忆化（`:1184-1210`、`:431-440`）；换 rev 时旧 chunk 缓存被 URL 相等校验拒成 404（`:1178`、`:864-869`）。
- 结论：**拆成 chunk 后，唯一的开发热更新通道变成「必须动主文件」**——改任何 chunk 都要 `touch client.js` 才生效，且每次都会重置该插件前端状态。加之 `require.async` 让 `core` 变异步（`wire-*.test.js` 的同步 `new Function` 加载方式要改）、每个 chunk 都要进 `files`，收益只有行数，代价是开发体验与测试加载方式。
- 因此**当时决定 `client.js` 维持单文件**，见 `AGENTS.md` 硬约束 0。若上游将来让 chunk 也参与 rev/监听，再重开这个议题。
  **2026-11-22 补充**：`require.async` 并不强制让 `core` 变异步——只把纯数据块放 chunk、`core` 保持同步构造即可；热更新代价则确认「与改 `client.js` 里的内联 CSS 等价」，所以纯数据块拆分被重新采纳，见下一节。
- 实验材料在 `/tmp/chunk-probe/`（含 `RESULT.md`、各阶段 `/plugins/events` 快照）；**`/tmp` 会被系统清理**，关键证据已抄到上表。

### 4. `index.js` 728 → 抽 `dispatch` / `pump`（决定不做）

- 只被 stub ctx 测试覆盖，真实 Cordis 装配仍未验证（见上「没做」）。
- `pump` → `dispatch` → `schedulePump` → `pump` 是循环引用，抽取要靠晚绑定 getter，改动面覆盖整个 `apply` 装配顺序（上一轮已因 TDZ 踩过一次）。
- 728 行只是软限制警告，收益是消警告，风险是唯一未经真实宿主验证的装配层。**结论：暂不抽**；要做先补一条真实宿主冒烟。

### 5. 真实宿主冒烟（已做，并当场修掉一个真 bug）

交接里最后一条「没做」是真实宿主验证。这次用隔离 `DSH_HOME` + 临时 web 模板 profile 跑通了，并固化成可复跑脚本 [`scripts/host-smoke.mjs`](../../scripts/host-smoke.mjs)（零依赖，**PASS 20/20**）：

- 建 profile → `dsh plugin add` → 写 entry 覆盖 → 启动 → 验装配（`apply → boot:ready`，`ready/service` 都为 true，无 `startup-*.log`）→ `/plugins/events` 有 client 行 → 入口 202 / 401 / duplicate → `.baton/{issues,events,owner.lock}` 真的落盘 → 改 profile 热重载 → `disabled:true` 卸载 → 恢复。**未出现** `domain 'baton' is already open` 或 `active Service "workbench" is unavailable`。
- 面板另用一次手工无头 Chrome/CDP 验证：侧栏 `Baton Loop · 工作台` 行 → `main` 整页 `.wb-panel` 正常渲染，无插件侧报错。脚本不含浏览器。

**冒烟抓到的缺陷（已修）**：

1. `projects.js` 的 `refreshProjects()` 用 `listed ?? config.cwd` 兜底，但全新 web profile 的 `workspaceRegistry.list()` 返回 `[]`（不是 `undefined`）→ 插件 boot 成零项目 → 第一次 ingress 400 `project unavailable or invalid: unresolved workspace`。插件自身 `ready:true`、client 模块也在，**只有项目写入口坏**，stub 测试因为不给 registry 而没覆盖。现在空列表也走 `config.cwd`；回归双保险：`plugin-projects-journey.test.js` 的「an empty workspace registry keeps config.cwd as a project」（先红后绿验证过）+ 冒烟的 `cwd-only ingress`（不注册 workspace 也要 202）。
2. `client.js` 的 `descriptorDrift(remote.descriptors ?? [])` 在宿主不公开 `descriptors` 时每次 boot 都 `console.warn`（`theirs:[]`）。真实浏览器 Console 里是纯噪声，还会淹没真漂移。现在 `core.descriptorDrift()` 把「空列表 = 无法比较」直接判为 null，`wire-contract.test.js` 增加两条断言。

仍未覆盖：`desktop` profile、真实 GitHub webhook、真实 LLM turn / 验收闭环、整进程重启后的域持久性、面板渲染自动化、`strictStoragePath`。

### 6. 纯数据块拆出主 bundle（2026-11-22，已做）

需求：`client.js` 撑到 5418 行，`size-limit.test.js` 的 `LEGACY['client.js'] = 5418` 余量归零，加一行就红。在排除了「重复实现 / 未用标识符 / 紧凑化」这些便宜解法后，按本文件 §3 的实测结论**只搬纯数据**（不动逻辑、不动 `core` 的同步性）。

| 文件 | 行数 | 内容 |
|---|---|---|
| `client.js` | 5418 → **4792** | 主 bundle；`DICTS` 与 CSS 模板串被替换为 chunk 加载 |
| `client.dicts.js` | **369** | en/zh 字典，`factory` 返回 `{ DICTS }` |
| `client.styles.js` | **338** | `stylesheet(tokens)`，返回原 CSS 模板串（只插值 8 个主题 token） |

- 机制：`window.__ModuleLoader__.load({ id: 'dsh-baton-loop', chunk: 'client.dicts.js', factory })` 登记；主 bundle 里 `await require.async('./client.dicts.js')` 取回。路由 `/plugins/dsh-baton-loop/<chunk>?rev=<主文件 rev>` 由宿主按主文件同目录读盘（`packages/client/modules/src/index.ts` 的 `chunkResponse`），**不需要 `exports` 条目**；两个 chunk 已进 `files`。
- `apply(ctx)` 先 `await loadChunks(ctx)` 再同步 `ctx.effect(...)`：两个 chunk 各自独立 try/catch，失败只 `ctx.logger?.warn` 并降级（空字典 / 不装样式），不抛穿 `apply`。`ctx.effect` 回调仍同步返回 disposer。
- `core` 仍同步可构造：`core.DICTS` 已删（它是唯一依赖数据块的导出）。测试新增 `client-chunks.mjs`（`chunk()` / `DICTS` / `chunkRequire()`），5 个测试文件里 29 处 `core.DICTS` 改为直接读 chunk；`sidebar.test.js` 的 `apply()` 用 `chunkRequire()` 真正加载两个 chunk；`typography.test.js` 与 `wire-misc.test.js` 的 CSS 断言改为取样 `client.styles.js`，断言未放宽。
- 结果：`npm test` **411/411 通过**（改前 398，其余由并行会话新增）；三个 js `node --check` 全过；`size-limit.test.js` 的 `LEGACY` **保持 5418 未抬**，注释记本次实测 4792，余量留给新功能（用满必须先精简）。
- 代价（照 §3）：改 chunk **必须 `touch client.js`** 才热更新，且会重置该插件前端状态；与改内联 CSS 等价，因此这不是「给行数找理由」，而是行数硬顶下的取舍。chunk 里**只许放纯数据**（无 React、无状态、不进 `core`）。
- 回滚：单文件改回内联即可（`DICTS` 与 CSS 原文在各 chunk 内逐字保留）；改前的 `client.js` 备份在 `/tmp/client.js.bak-before-chunks`（`/tmp` 会被清理，别依赖它）。

## 下一步

1. 每次改 host 半（`index.js` / `wire.js` / 入口）先跑 `node scripts/host-smoke.mjs`；它现在是真实宿主的第一道回归。
2. `desktop` profile 与真实 LLM turn / 验收闭环仍未验证；要做时最好也基于 `scripts/host-smoke.mjs` 扩一个场景，而不是再手工拼一遍环境。
3. `client.js` 的余量（5418 − 4792 = 626 行）用满时**先精简再考虑下一个 chunk**；纯数据块已搬完（见「跟进记录」6），再拆就要动逻辑，那是另一轮评估。若上游让 chunk 参与 rev/监听，可以重新评估是否拆逻辑块（证据见「跟进记录」3）。
4. `index.js` 继续增长、超过 800 行硬限制时，再按「先补真实宿主冒烟，再抽 dispatch/pump」的顺序处理——现在冒烟有了，硬限制还没到。
