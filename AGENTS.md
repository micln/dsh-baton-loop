# dsh-baton-loop（Baton Loop）— agent notes

包名 `dsh-baton-loop`，显示名 **Baton Loop**；界面标签补上「工作台」这两个字的语义（侧栏行与面板标题都是 `Baton Loop · 工作台`，英文 `Baton Loop · Workbench`），因为只写 Baton Loop 用户看不出这是干什么的。改标签要同时改 `client.js` 的 `title` **与** `entry`（侧栏行读 `entry`）以及两份 `locale/*.json` 的 `meta.title`。
Cordis entry id、Typert 服务/Remote 面和 `main` panel key 仍是 `workbench`，工具前缀是 `wb_*`，本地存储域为 `baton`。项目存储和机器人术语集成仍在进行；不得把旧实现的验证或迁移结果当成新实现已验证。

面向后续维护者（人和 agent）。用户文档在 `README.md` / `README.zh.md`，本文件只写结构、命令、硬约束、已验证/未验证的边界。

设计方案原文：`../docs/workbench-bus-design.md`（v1.2）。这份 AGENTS.md 记录**实现偏离设计的地方**和**验证到哪一步**。

## 交接与进度（先读这里找到「现在到哪」）

| 文件 | 内容 |
|---|---|
| [`docs/HANDOFF-2026-11-27-p0.md`](docs/HANDOFF-2026-11-27-p0.md) | P0 落地：验收标准/证据、独立验收、任务预算；合并注意、未做项与维护提示 |
| [`docs/HANDOFF-2026-11-21-file-size-split.md`](docs/HANDOFF-2026-11-21-file-size-split.md) | 单文件行数限制、测试文件与 `index.js` 拆分结果；**跟进记录**（2026-11-22）：chunk 热更新实测结论（逻辑块不拆）、纯数据块拆到 `client.dicts.js`/`client.styles.js`、`AGENTS.md` 瘦身、git 基线 |
| [`docs/HANDOFF-2026-11-21-project-storage.md`](docs/HANDOFF-2026-11-21-project-storage.md) | 项目存储交接（§3–§5 的「尚未迁移/不可默认启动」已过时，见 [`DATA-MODEL.md`](docs/DATA-MODEL.md)）：需求、方案、未完成代码、迁移阻点 |
| [`docs/HANDOFF-2026-11-21.md`](docs/HANDOFF-2026-11-21.md) | 较早的插件开发和历史验证记录；与最新交接冲突时以后者为准 |

规则：交接文档放 `docs/HANDOFF-<YYYY-MM-DD>.md` 并在上表加一行；**不要写进 `/tmp`**。进度与一次性结论写这里，稳定约定写专题文档。

## 专题文档（长期有效，改对应代码前必读）

| 文件 | 内容 |
|---|---|
| [`docs/HARD-CONSTRAINTS.md`](docs/HARD-CONSTRAINTS.md) | 26 条硬约束全文（踩过的坑与必须遵守的写法）；**改代码前必读** |
| [`docs/LIFECYCLE.md`](docs/LIFECYCLE.md) | 需求状态机、存活检测/续跑与预算、会话归属工作区、验收证据与独立验收 |
| [`docs/DATA-MODEL.md`](docs/DATA-MODEL.md) | 项目存储位置与迁移边界、「项目」的判定规则 |
| [`docs/BOTS.md`](docs/BOTS.md) | 机器人的存储、生效点、预设挂载与工具勾选 |
| [`docs/SETTINGS.md`](docs/SETTINGS.md) | 设置字段表、全局/项目两层与面板约定 |
| [`docs/PANEL-CLIENT.md`](docs/PANEL-CLIENT.md) | 面板（`client.js`）的结构、UI 约定、字号 token、持久化键、面板硬点与入口诊断。改 UI 前必读 |
| [`docs/FLOWS.md`](docs/FLOWS.md) | 状态与事件模型：状态含义、设计迁移、事件、触发器、消费方；面板「关系」tab 的权威定义 |
| [`docs/VALIDATION.md`](docs/VALIDATION.md) | 验证状态与证据（真实宿主冒烟、真实模型端到端）；结论按日期看，未验证项在文末 |
| [`docs/PROGRESS.md`](docs/PROGRESS.md) | 需求进度记录（试过/卡在/下一步）：存储决策、`issue.progress` 不唤醒不推进、打回批注、唤醒注入与冻结 |
| [`docs/REVIEW-NOTIFY.md`](docs/REVIEW-NOTIFY.md) | 自动派审（`autoReviewer` / `humanFinalAcceptance` / `reviewerDifferentModel`、有效模型怎么取、幂等）、出站通知（事件订阅、钉钉 markdown 与加签、`env:` 密钥、失败隔离）、阻塞分级 `needs` |
| [`docs/P0-SPEC.md`](docs/P0-SPEC.md) | P0 冻结契约：验收标准/证据/独立验收/任务预算的数据形状与门禁规则 |
| [`docs/RELEASE.md`](docs/RELEASE.md) | 与设计文档的差异、发布前检查项 |
| [`docs/WORKTREE.md`](docs/WORKTREE.md) | 可选的每需求 git worktree（`worktreeMode`，默认关）：开工建、失败语义、会话 cwd 取舍、验收/结束后清理 |
| [`docs/STAGES.md`](docs/STAGES.md) | 按项目的多阶段流程（`.baton/stages.json`）：存储取舍、阶段折叠、`wb_stage_advance` 与三种 gate、换机器人开会话、轮次/超时升级、与 `phase` 和需求级门禁的关系 |
| [`docs/CI-LINK.md`](docs/CI-LINK.md) | CI / PR 关联（GitHub webhook 勾选项、generic 载荷、关联规则、按提交汇总）、CI 失败只唤醒一次、`requireCiPass` 验收门禁（默认关）、`wb_issue_link` |
| [`docs/MR-LINK.md`](docs/MR-LINK.md) | MR 联动：GitHub 评论/审查/PR 新提交与 generic 载荷、匹配规则（复用 `matchIssue`）、MR 评论唤醒与 accepted 重开、`mrReviewer` fresh 只读审查、去重/诊断/安全/限制；以及 MR 自动发现（`mrWatch`，本机 `gh`/`glab`/`gt` CLI 轮询、remote→CLI、读取前置校验、限制） |

**本文件与各专题都要留在 65536 字节以内**：这是每次会话的注入预算，超了尾部会被静默截断（2026-11-21 实测 68345 字节被截到 65135）。体积大的内容拆到 `docs/`，本文件只留索引与速查。

## 硬约束速查（全文见 [`docs/HARD-CONSTRAINTS.md`](docs/HARD-CONSTRAINTS.md)，改代码前必读）

0. **单文件行数**：>600 行警告、>800 行失败；`client.js` 的 `LEGACY` 额度只由当次改动的负责人按最终行数上调一次，不许预留、不许替别人上调。
1. **入口永不直接唤醒**：`handleIngress` 只归一化 + append，唤醒只发生在 `dispatch`。
2. **每次写事件都带 `bySessionId`**；按会话调用的命令 API 要把它透传，别只在工具里手写。
3. **可选服务一律 `ctx.get()`，绝不进硬 `inject`**；对外提供服务先 `ctx.provide()` 再 `ctx.set()`。
4. **wire 契约双写**：`wire.js` 与 `client.js` 镜像逐字段一致，`wire-contract.test.js` 用 deepEqual 钉死。
5. **路由 handler 整体 try/catch**：宿主不为插件兜异常，一次未捕获异常杀掉整个进程。
6. **评论不触发起工/复活**：`suppressPromotions` + `pumpNow({ promote: false })`。
7. **client 热更新跑在旧宿主上**：RPC 加参数必须能降级重试；旧签名表达不出的选项要报错，不许静默丢。
8. **草稿清除必须显式**：空表单只跳过写入，绝不 `removeItem`（HMR 旧副本会擦掉新草稿）。
9. **验收通过不唤醒会话**（`policy` 对 accept 返回 `mode:'none'`）；reject 必须继续唤醒。
10. **Remote 方法返回对象里不许有未 await 的 Promise**（网关只解顶层）。
11. **时间戳比较用 `>=`**（同一毫秒会相等）；**空数组不是「未知」**，回退用 `Array.isArray(x) && x.length > 0`。

## 结构

| 文件 | 职责 | 能否脱离宿主测试 |
|---|---|---|
| `index.js` | 宿主插件：Cordis `apply` 装配（把下列模块用 `createXxx({...依赖})` 接起来）、对外 api、boot/dispose | 通过 `plugin-*.test.js` 的 stub ctx（夹具 `plugin-fixture.js`） |
| `dispatch-loop.js` | 总线推进循环（pump 排空、promotions）与 dispatch：按 seq 顺序同步完成决定/预算与并发预留/wake 启动（intent 落盘、session 获取、followup），settle（等 turn / `wakeFlushTimeoutMs`、sessions/store flush、delivered 落盘）在后台并发，最多 `maxConcurrentWakes` 个在途；事件在 settle 成功 ack 或失败 fail 前不算完成，Bus 连续 ack 配合；dispose 时 `cancelWaiters()` 解除槽位等待、`settleInflight()` 不强等卡死 flush | 是（`wake-concurrency.test.js` 与 `plugin-*.test.js`） |
| `plugin-config.js` / `restart.js` | `DEFAULTS` + `normalizeConfig`；面板「重启 DSH」的垫片与 `restartHost` | 是（经 `plugin-*.test.js`） |
| `emit-event.js` | 单事件写入路径：项目文件（intent→事件→issue/task）→本地总线，失败隔离到项目 | 同上 |
| `projects.js` / `settings-api.js` | 项目归属与 `.baton/` 快照刷新、`projectAvailable` 闸门、`knob()`；设置两层与两个面板 RPC | 同上 |
| `roles.js` / `queue.js` / `liveness.js` | 机器人（角色）与工具策略；自动认领与按并发启动；停滞续跑 | 同上 |
| `agent-sessions.js` / `wake.js` / `wake-message.js` | 会话创建/续接与预设挂载；一次唤醒的投递；唤醒文案 | 同上 |
| `queries.js` / `commands-api.js` / `ingress-http.js` | 面板只读查询；写命令（指派/建单/评论…）；HTTP 入口 | 同上 |
| `auto-review.js` / `notify.js` | 提交后自动派审（dispatch 侧生产者）；出站通知（dispatch 消费方，通用 JSON / 钉钉） | 是（`plugin-auto-review.test.js`、`notify.test.js`） |
| `workspace-sync.js` / `session-retire.js` | 会话挂入工作区；需求收尾后退役会话 | 有专属测试 |
| `ci-link.js` / `tools-ci.js` | CI/PR 关联：入口瘦身 GitHub 载荷，dispatch 侧把 `external.received` 转成 `issue.linked` / `issue.ci`（折叠、汇总、`alert`、`ciGaps` 门禁）；`wb_issue_link` 在后者 | 是（`ci-link.test.js`、`plugin-ci-link.test.js`） |
| `mr-link.js` | MR 联动：入口瘦身 MR 评论/审查 GitHub 载荷（`mrGithubPayload`），dispatch 侧把 `external.received` 的 `mr_comment` / `pr` 转成 `issue.commented` / `issue.mr_review_requested`（`mrReviewer` fresh 只读审查；`ingress.github.ignoreAuthors` 过滤） | 是（`mr-link.test.js`、`plugin-mr-link.test.js`） |
| `mr-watch.js` | MR 自动发现：按 `mrWatch`（`off`/`auto`/`gh`/`glab`/`gt`）用本机已登录 CLI 轮询 worktree 需求的 MR 与评论，只 emit `external.received`（`pr` / `mr_comment`）；先对每个 workspace 校验全部候选列表命令再 emit；每 PR 用 meta 记评论基线 + `{state,sha,generation}`，首扫只建基线、之后仅新命名空间评论 id emit；分页最多 20×100；auto 读全部 remote（多已知 provider 歧义跳过）；`whenIdle()` 供 dispose 等待；写 `lastMrWatch` 诊断 | 是（`mr-watch.test.js`、`mr-watch-hardening.test.js` 假 `exec`；`plugin-mr-watch.test.js` 端到端） |
| `worktree.js` | 可选的每需求 git worktree（默认关）：开工建、验收/结束后干净才删；git 经注入的 `exec` | 是（`worktree.test.js` 假 exec；`plugin-worktree.test.js` 真 git） |
| `bus.js` | 信封归一化、去重、seq、claim/lease、级联深度；连续 ack（乱序完成存内存 `completed`，重启靠 wake 幂等重放）、`logIndex` 仅 `{key,seq}` 元数据 + `logIndexEntries()`/`validatedLogIndexEntries()` live 校验、死信（`reviveDeadLetter` 已删） | 是（`bus.test.js`） |
| `policy.js` | 决策链 L-target/L0/L1/L2/L3/L4 + 闸门顺序 | 是（`policy.test.js`） |
| `issue.js` | issue/task 状态机与事件处理辅助函数；共享历史不得回放覆盖状态文件；`acceptanceGaps` 有 command 断言要求同 criterionId + command trim 后相等 + `exitCode===0` | 是（`issue.test.js`） |
| `flows.js` | 面板「关系」tab 的状态/事件模型定义：状态含义、13+3 条设计迁移、29 种事件、8 类触发器、5 类消费方。**不读事件日志、不统计历史**；迁移由 `flows.test.js` 逐条对 `foldIssue`/`foldTask` 验证。按项目自定义的接缝在 `buildFlows()`：项目有 `.baton/stages.json` 时带上 `stages`/`stageFlow` 并返回 `source: 'project'`。设计原文 [`docs/FLOWS.md`](docs/FLOWS.md) | 是（`flows.test.js`） |
| `store.js` | storage-domain 表封装 + 同步影子（未落盘的写立刻可读）；`peek` 只读引用不拷贝，落盘成功后 `confirmWrite` 清 shadow 与 `latestWrites`，失败写/旧 generation 保护不变 | 是（plugin-*.test 用内存 stub；`store-write.test.js`） |
| `tools.js` / `tools-progress.js` / `tools-ci.js` / `tools-stages.js` | 19 个 agent 工具（手写 ToolDefinition，不 import 宿主）；`wb_progress_update`、`wb_issue_link`、`wb_stage_advance` 在后三者 | 是 |
| `stage-model.js` / `stages.js` / `tools-stages.js` | 多阶段：定义校验与 `foldStage`（`foldIssue` 末尾调用，无阶段时原样返回）、阶段文案；运行时推进/gate/轮次与超时升级（挂在心跳 sweep 与 `beforeRecovery`）；`wb_stage_advance` 与最后阶段提交校验（见 [`docs/STAGES.md`](docs/STAGES.md)） | 是（`stage-model.test.js`、`plugin-stages.test.js`） |
| `progress.js` | 需求进度记录：截断、patch 校验、折叠、打回批注、唤醒节（见 [`docs/PROGRESS.md`](docs/PROGRESS.md)） | 是（`progress.test.js`） |
| `ingress.js` | 入口签名规则（GitHub/通用 header、HMAC 常量时间比较），不碰总线 | 是（`ingress.test.js`） |
| `commands.js` | comment/dispatch/completion 载荷构造，工具与面板共用 | 是 |
| `settings.js` | 设置字段表 + 全局/项目两层归一化 + 项目配置文件读写 | 是（`settings.test.js`） |
| `wire.js` | Remote 契约（invocation 描述符） | 是（`wire-*.test.js` 与 client 镜像对比，夹具 `wire-fixture.js`） |
| `typert.js` | 宿主 Typert manifest | 是 |
| `service.js` | `WorkbenchService extends TypertRemoteService`，动态 import 宿主包 | 否（需要宿主 typert） |
| `client.js` | 浏览器 bundle：`main` 整页（`sidebar.panellist` 行选中它）；纯数据 chunk `client.dicts.js`（en/zh 文案）、`client.styles.js`（CSS + 图标路径 `GLYPHS`） | 是（`wire-*.test.js` 用 `new Function` 加载；`loop-panel.test.js` 钉阶段/进度/CI/机器初审/阻塞分级与设置控件） |
| `scripts/host-smoke.mjs` | 真实宿主冒烟：隔离 `DSH_HOME` + 临时 web profile，装插件、启动、验装配/入口/项目落盘/热重载/禁用恢复，自清理（**不进发布包**，`files` 不含 `scripts/`） | 它自己就是验证器：`node scripts/host-smoke.mjs` |

## 命令

```sh
npm test                          # node --test，离线
npm pack --dry-run                # 发布白名单核对
WB_DEBUG=1 dsh --profile <p> ...  # 启动轨迹写 /tmp/wb-workbench-debug.log
```

`node scripts/host-smoke.mjs` 是**真实宿主冒烟**（零参数、零依赖）：自建临时 `DSH_HOME` + web 模板 profile，`dsh plugin add` 本仓库、启动、验装配/client 行/入口签名与幂等/首投（未注册 workspace 也可）/项目 `.baton` 落盘/热重载/禁用卸载/恢复，最后自清理。`--keep` 保留现场，`--port` 指定端口。**改 host 半或入口逻辑后先跑它**，再叫人验证；它不覆盖面板渲染、真实 LLM turn、`desktop` profile、真实 GitHub webhook、进程重启持久性。

临时验证 profile `wbprobe`（`$DSH_HOME/profiles/wbprobe`）曾用来跑真实启动，`bundles` 里同时装了 `dsh-baton-loop`、`wb-probe` 和 `dsh-headless`。注意 `dsh plugin add` 会**整体重写** `dsh.profile.bundles`，手工加过的 bundle 会被冲掉。

## 验证状态

完整记录（最新一条在最上面，含真实宿主冒烟、真实模型端到端、三态建需求、重启按钮）见 [`docs/VALIDATION.md`](docs/VALIDATION.md)。

- **最新：2026-12-19 面板静默化第二批（分支 `feat/quiet-task-list`）**：① 详情头 `.wb-detail-meta` 只常驻状态/负责人/会话 pill + 右端「更多」；`DetailMore`（`key: issue.id`，`aria-expanded`）展开 `.wb-detail-more`（`flex:1 0 100%`）才显示 unavailableSessionOrigin、唤醒次数、phase、`LoopPills`（阶段/worktree/CI）、标签、指派人 select、结束需求；`core.DetailMore` 已导出。② `ProgressSection` 默认折叠：`open` 仅在 `progressView` 有 `blocker` 行或 `rejection` 时传 `true`，否则 `undefined`（用户手动展开不被 prop 覆盖）。③ `groupActivity` 把连续、未拦截（`!decision.suppressed`，兼容字符串 gate 值）的 decision 合成一折，不论层级、单条也折叠；被拦截决策与评论独立常显；活动流不再为单条 group 渲染 `DecisionRow`。④ `RoleBody` 工具卡加 `.wb-role-toolsearch` 搜索（`filterToolNames(names, query)` 大小写不敏感；无匹配 `roleToolsNoMatch`），`RoleBody` 以 `key: state.roleId` 挂载、切机器人重置查询。⑤ 工具栏删除常显 `.wb-density`，改为 `ViewMenu`（`details.wb-viewmenu` + summary `⋯` + `wb-viewmenu-backdrop` + 两个 `menuitemradio` 的 `.wb-viewmenu-item`，选中项 `data-on` + check；点 backdrop/Escape 关闭），`more` 图标加入 `GLYPHS`。新增 `quiet-panel.test.js`（6 个测试：DetailMore 开合、进度默认折叠/自动展开、groupActivity 折叠、ViewMenu、filterToolNames + RoleBody 搜索 UI、样式与 glyph）；`wire-refresh-compose.test.js` 的 groupActivity 断言按新语义更新。`npm test` **770 tests / 763 pass / 7 skipped / 0 fail**（基线 764/757 + 6）；`npm pack --dry-run` **57 files**（未新增发布文件）；`client.js` 5937 行（LEGACY 上调到 5937 并注明买到的内容）、`client.styles.js` 491 行、`client.dicts.js` 691 行；`impeccable detect --json client.styles.js` 返回 `[]`。静态预览（真实 stylesheet；ego-browser 1512px 截图）核对头部收起/展开、活动流折叠、进度折叠/展开、工具搜索、视图菜单开合。**未验证**：真实宿主渲染（静态预览不是宿主；host-smoke 已知 404）、暗色主题、触屏、真实 React 下的 `details` 状态/backdrop 行为（单测用 stub React）。细节见 [`docs/VALIDATION.md`](docs/VALIDATION.md) 最新条目。
- **上一条：2026-12-19 需求行安静化（分支 `feat/quiet-task-list`）**：`IssueRow` 改成「第一行只有标题（整行宽、两行截断）＋第二行 meta」：owner 槽（已指派头像常显 / 未指派指派控件悬停出现）在最左，状态/计数/项目/标签居中，`.wb-row-side`（`needs_me` 快捷动作 + ID chip）在末尾；`.wb-row-main` 删除。`@media (hover:hover)` 下 ID chip 与指派控件默认 `width:0;padding:0;border-width:0;opacity:0;pointer-events:none`（0 宽避免 meta 换行多出空行），行悬停或 `:focus-within` 恢复，只有 ID chip 自身 `:hover` 才高亮 ACCENT 边框 + SURFACE 底；`(hover:none)` 常显。新增 `quiet-row.test.js`（4 个）：DOM 顺序、owner/ID 位置、未指派控件、CSS 显隐/高亮契约。`npm test` **764 tests / 757 pass / 7 skipped / 0 fail**；`npm pack --dry-run` **57 files**（未新增发布文件，`client.js` 5878 行、`client.styles.js` 478 行，LEGACY 未上调）；`impeccable detect --json client.styles.js` 返回 `[]`。静态预览（真实 `client.styles.js` + `core.IssueRow` 渲染，420px 舒适 / 280px 紧凑，ego-browser）核对：标题宽=行内宽、idle ID 宽 0/opacity 0、行悬停 ID 透明边框底、chip 悬停 ACCENT 边框 + SURFACE 底、窄栏无空行、Tab 能进入隐藏控件并由 `:focus-within` 展开。**未验证**：真实宿主里的面板渲染（静态预览不是宿主；当前 host-smoke 已知 404 未跑通）、暗色主题与真实触屏；280px 紧凑栏悬停显示 ID 可能让行高 +28px，待真机确认。细节见 [`docs/VALIDATION.md`](docs/VALIDATION.md) 最新条目。
- **上一条：2026-12-19 审计修复第二批（分支 `fix/audit-integration`，`38294f6..c76ac65`）**：8 点——① `perIssueWakeBudget` 只拦自动唤醒：人类发起的唤醒需 `event.source` 属于本地可信白名单 `comment`/`workbench`/`panel`/`tool`/`dispatch`（外部 ingress/github/generic/未知 source 即使 payload 声称 human 也不豁免），且非 `external:*`（`payload.by==='human'` / `bySessionId==='human'` / `comment.actor==='human'`）在 `gate` 用 `skipBudget` 跳过预算检查且不涨 budget，mode/depth/quiet/concurrency 闸门照常，agent/`external:*` 仍被预算拦；② pump/dispatch 拆到 `dispatch-loop.js`（499 行，`index.js` 577 行）：事件仍按 seq 顺序启动（intent 落盘、session 获取、followup），settle（有界等 turn / `wakeFlushTimeoutMs`、sessions.flush、wake delivered 落盘、store.flush）在后台并发，最多 `maxConcurrentWakes` 个在途，事件在 settle 成功 ack 或失败 fail 前不 ack；dispose 时 `cancelWaiters()` 解除槽位等待、`settleInflight()` 不再等待卡死的 settle flush；`Bus.ack` 只沿连续完成推进 cursor（内存 `completed`，重启后乱序重放靠 wake intent/delivered 幂等兜底）；③ `Store.confirmWrite` 在成功落盘后清 shadow 与 `latestWrites`（失败写/旧 generation 保护不变）；`Bus.logIndex` 只存 `{key,seq}` 元数据、`logIndexEntries()`/`validatedLogIndexEntries()` 供 queries 用（每次 listEvents 用 live 行校验，外部删/改 log 行即使 meta/seq 未变也立即 rebuild），`Store.peek` 只读引用不深拷贝；log/dedupe/decisions 仍无 retention；`reviveDeadLetter` 已作为死代码删除；④ `queries.listEvents` 用索引元数据倒序分页，只读进入当前页事件的 log payload/decision，total/projects/workspace 语义不变（外部删/改 log 行后 total/hasMore/projects 立即正确）；3000 事件 10× 约 63.5ms（旧全表约 146.8ms）、5000 事件约 104.1ms vs 235.3ms，仍每事件一次 meta 点读；⑤ `wb_issue_create({assignee})` trim 后非空会在 `issue.created` 后追加 `issue.assigned`（离开池、排队并按 assignee 唤醒，preset/role 均可），trim 后空白/缺省不写入 assignee 并保持留池；⑥ 有 command 的验收断言必须有同 criterionId、command trim 后相同且 `exitCode===0` 的证据，不同 command 算 missing evidence（不算通过也不报 failed），无 command 断言不变；⑦ `startIssue` 在 `createAgent` 成功后若 role bind/applyRolePolicy/项目可用性/`issue.started` emit 失败，回滚新会话（dispose、ownedAgents/roleApplies/role meta/Workspace/retirement 清理；`discardAgent` 由 `index.js` 显式注入 `createQueue`，不再挂 runtime）仍走原退避/`startRetryLimit`/自动 block；项目写入 quarantine 歧义以稳定 `code:'project_write_ambiguous'` 判定（旧 `project write failed at … earlier files may have committed` 消息前缀 fallback 保留），保留会话、记 `gaveUp` 需人工检查且不自动重试，人工修复项目后 pump 将其 blocked；未覆盖 `wake.js` fresh 路径；⑧ 测试：`npm test` **760 tests / 753 pass / 7 skipped / 0 fail**，`npm pack --dry-run` **57 files**（`package.json` `files` 加 `dispatch-loop.js`），`node --test size-limit.test.js` 通过；新增 `wake-concurrency.test.js`（4 个测试，含 dispose 槽位等待 1s 内退出）、`plugin-start-rollback.test.js`（5 个测试，含稳定 code 与 emit-event code/cause），wake-budget（4 种外部 source 伪造 human 均被预算拦）、store-json（`peek` 不深拷贝）、bus（`validatedLogIndexEntries` 外部删行/改 seq 重建）、queries-events（预热索引后外部删最新 log 行 total 立即正确）等更新。**未验证**：真实宿主冒烟（当前宿主 `client module /plugins/events` 404 已知失败）、真实 LLM、真实 webhook、多进程重启后乱序完成重放、`strictStoragePath`；log/dedupe/decisions 仍无 retention。细节见 [`docs/VALIDATION.md`](docs/VALIDATION.md) 最新条目与 [`docs/HARD-CONSTRAINTS.md`](docs/HARD-CONSTRAINTS.md) 末节。
- **2026-12-19 MR 自动发现加固（master 4efd9b9）**：新增 `mr-watch-hardening.test.js`（15 个测试）；`mr-watch.js` 777 行；`mr-watch.test.js` 796 行（>600 软警告、<800 通过；26 个测试）、`mr-watch-hardening.test.js` 15 个、`plugin-mr-watch.test.js` 9 个，共 50 个；本 worktree `npm test` **725 pass / 0 fail**，`npm pack --dry-run` 56 个文件（含 `mr-watch.js`）。`mrWatch` 设置（`off`/`auto`/`gh`/`glab`/`gt`，默认 `off`，全局+项目，面板下拉；保存设置后 kick）、`mrWatchIntervalMs` 仅 profile config（默认 60000ms，下限 5000）。加固：首次成功读评论只建 meta 基线（键 `mrWatchPr_<sha256(provider|url)>` 记 `{ids,state,sha,generation}`，不发历史评论，accepted 首扫不重开不唤醒）；评论 ID 加命名空间（gh/gt `comment:`/`review-comment:`/`review:`，glab `note:`，缺 id 用 `h-<sha256(author|body) 前 24 hex>`）；评论 / 评审分页每类 100 条 × 最多 20 页（<100 停止，空类别一页，gh/gt PR list limit 30、glab 默认）；PR 去重键加 `generation`（state/sha 变化 +1 emit，同 sha open→closed→open 重新 emit）；GitHub 任意 http(s) host + `gh api --hostname`（短 `/pull/<n>` 从 remote 推 owner/repo）；空 stdout 视为错误、合法 `[]` 才成功，未知 host probe 不锁死 provider；auto 读全部 remote，多个不同已知 provider 歧义诊断并跳过 workspace（零 emit），同 provider 多 remote 继续；dispose 等 `whenIdle()`、stop 后 in-flight 不 emit/不写误报诊断、kick in-flight 合并补跑一次；trace 脱敏 remote userinfo；任一评论类别 / 分页失败不推进基线、不发评论，已成功的 PR link 事件仍保留。**真实 CLI**：真实 `gh` 仅 list 语法返回 `[]` 实测（当时 `--limit 10`，现实现 `--limit 30`），`gh auth status` 已登录；glab/gt 真实读取与真实网络分页未实测（离线 fake `cliExec` 测试），`gt`（gitea-cli）本机未安装且 PATH 同名 `gt` 可能是无关工具（需确认安装来源与 PATH 顺序）。**未验证**：真实 LLM、真实 webhook、真实宿主；`node scripts/host-smoke.mjs` 未通过（当前宿主基线 `client module /plugins/events` 404 已知失败）。细节见 [`docs/MR-LINK.md`](docs/MR-LINK.md) §13 与 [`docs/VALIDATION.md`](docs/VALIDATION.md) 最新条目。
- **2026-12-19 MR 联动（master）**：新增 `mr-link.js`、`mr-link.test.js`、`plugin-mr-link.test.js`；MR 评论/审查（`issue_comment` 仅 PR、`pull_request_review_comment`、`pull_request_review`）瘦身成 `mr_comment`，dispatch 侧写 `issue.commented`（accepted 带 `state:'in_progress'` 重开、closed 跳过、Bot / `ignoreAuthors` 过滤）；`pull_request` 的 `opened` / `reopened` / `synchronize` 按 `mrReviewer`（默认关，按 `mr-review:<issueId>:<prUrl>:<sha>` 幂等）写 `issue.mr_review_requested` 开 fresh 只读审查会话（绑定 bot、可钉模型，不改状态、不调 `wb_issue_review`）；`mrReview` 折叠 + stale 检查，审查会话在被新 sha 取代/发出结论评论/需求 accepted·closed 时退役；关系模型 29 事件 / 8 触发器。审查修复后 `npm test` **675 pass / 0 fail**（MR 两个测试文件 23 个），`npm pack --dry-run` 55 个文件（含 `mr-link.js`）。**未验证**：真实 GitHub webhook 投递（样本按 GitHub schema 手写，离线仅用真实 HMAC 签名经路由 handler 验证）、真实 LLM 审查会话（stub agent）；`node scripts/host-smoke.mjs` 未因本改动通过（当前宿主基线在 `client module /plugins/events` 一步 404 已知失败，未取得通过结果，不声称通过）。细节见 [`docs/MR-LINK.md`](docs/MR-LINK.md) 与 [`docs/VALIDATION.md`](docs/VALIDATION.md) 最新条目。
- **2026-12-19 审计修复（master）**：修 9 类问题——`Store.flush` 瞬时写失败不再永久卡死（失败写入保护 + 同键 generation 防旧重试覆盖新值）、验收/打回批注随 `issue.reviewed` 走（accept 存 `acceptedNote`；不再先发 waking comment；评论/评审不触发 promotion）、`wb_issue_comment` 走 `addComment`、`wakeCounts` 跳过真实字符串 suppression、`deadLetters()` 只列真死信、`issueView` 透传 `start`、stage reviewer gate 由 `stages.sweep()` 幂等补派（`lastStageReviewError`）、ingress 256 KiB 上限 + 413、`Bus.since` 内存索引 + `listEvents` 点查（5000 事件实测 `since` 100 次约 1832ms→30ms）。`npm test` 652 pass / 0 fail（基线 605 + 新增 47）；真实宿主冒烟在当前 `dsh 0.3.0-rc.4` 下于 `client module /plugins/events` 一步 404，基线 `97be4dd` 同样失败（环境/宿主版本问题，非本次回归，冒烟尚未通过）；真实 LLM / 真实 webhook 未测。**未做** log/dedupe/decisions 全表 retention（仍无上限，删除会破坏 cursor/dedupe/历史，需单独数据模型设计）。细节见 [`docs/VALIDATION.md`](docs/VALIDATION.md) 最新条目与 [`docs/HARD-CONSTRAINTS.md`](docs/HARD-CONSTRAINTS.md) 末节。
- **2026-11-30 面板接入四批能力（分支 `feat/panel-loop`）**：设置页显示 `autoReviewer`（机器人下拉）/ `humanFinalAcceptance` / `reviewerDifferentModel` / `requireCiPass`（勾选框）/ `worktreeMode`（下拉）；详情显示阶段、进度（只读）、CI/PR、机器初审、阻塞分级、worktree 分支；「需要我」不收 `needs:'agent'`。没加 RPC，`issueView` 补 `worktree`/`links`/`ci`，详情补 `stageDefs`。`npm test` 605 通过；`node scripts/host-smoke.mjs` PASS 21/21；隔离真实宿主 + ego-browser 截图核对（数据由签名 ingress 注入，不是真实 agent），截图与未核对项见 [`docs/PANEL-CLIENT.md`](docs/PANEL-CLIENT.md)「循环信息」。`client.js` 5878 行（LEGACY 同步上调）。
- **2026-11-30 按项目多阶段流程（分支 `feat/stages`，已合并 master 的 CI/PR 关联）**：合并后 `npm test` 597 通过；本 worktree `node scripts/host-smoke.mjs` 合并前后均 PASS 21/21（合并后关系视图 28 事件 / 7 触发器）；冒烟不覆盖阶段推进。真实宿主上的换机器人开会话、真实 LLM 多阶段闭环、面板展示阶段未验证，见 [`docs/STAGES.md`](docs/STAGES.md) §9。
- **2026-11-30 CI/PR 关联 + CI 门禁（分支 `feat/ci-link`，基于 `feat/verify-notify` 合并后的提交）**：`npm test` 577 通过；本 worktree `node scripts/host-smoke.mjs` PASS 21/21（关系视图 25 事件 / 7 触发器）。真实 GitHub webhook 投递、Codeup/云效/Jenkins 回调、真实 LLM 对 CI 失败唤醒的反应、面板展示 `links`/`ci` 均未验证（冒烟不发 CI 载荷），见 [`docs/CI-LINK.md`](docs/CI-LINK.md) §11。`npm pack --dry-run`（临时 cache）51 个文件，含 `ci-link.js`、`tools-ci.js`。
- **2026-11-30 自动派审 + 主动通知（分支 `feat/verify-notify`，已合并 master 的 worktree 与 progress）**：合并后 `npm test` 551 通过；`node scripts/host-smoke.mjs` PASS 21/21（关系视图 23 事件 / 6 触发器）。真实钉钉 webhook、真实 LLM 审查闭环、真实宿主上的模型取值路径未验证，见 [`docs/REVIEW-NOTIFY.md`](docs/REVIEW-NOTIFY.md) §5。
- **2026-11-27 P0 + 关系模型**（隔离 `DSH_HOME` + 临时 web profile）`node scripts/host-smoke.mjs` PASS 20/20；`npm test` 488 通过。面板的验收标准区块、验收卡与关系视图只有单测，真实浏览器渲染未核对。
- **2026-11-25 关系视图**冒烟 PASS 21/21（`workbench/flows` 返回 12 状态 / 19 事件 / 16 条设计迁移）。
- **2026-11-22 真实宿主冒烟** PASS 20/20；当场修掉「空 `workspaceRegistry.list()` 不回退」与「descriptor 漂移误报」（硬约束 22）。
- **尚未验证**：`desktop` profile、真实 GitHub webhook、真实 LLM turn 与验收闭环、整进程重启后的域持久性、多实例双写、面板渲染自动化（2026-11-30 只做过一次人工驱动的浏览器核对）、`config.strictStoragePath`。
- 改 host 半或入口逻辑后**先跑 `node scripts/host-smoke.mjs`**，再叫人验证；它不覆盖面板渲染与真实模型 turn。
