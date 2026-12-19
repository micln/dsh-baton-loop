# dsh-baton-loop（Baton）— agent notes

包名 `dsh-baton-loop`，显示名 **Baton**；侧栏行与面板标题都是 `Baton`（英文同），不再加「工作台」/`Workbench` 后缀。改标签要同时改 `client.dicts.js` 的 `title` **与** `entry`（侧栏行读 `entry`）以及两份 `locale/*.json` 的 `meta.title`。
Cordis entry id、Typert 服务/Remote 面和 `main` panel key 仍是 `workbench`，工具前缀是 `wb_*`，本地存储域为 `baton`。项目存储和机器人术语集成仍在进行；不得把旧实现的验证或迁移结果当成新实现已验证。

面向后续维护者（人和 agent）。用户文档在 `README.md` / `README.zh.md`，本文件只写结构、命令、硬约束、已验证/未验证的边界。

设计方案原文：`../docs/workbench-bus-design.md`（v1.2）。这份 AGENTS.md 记录**实现偏离设计的地方**和**验证到哪一步**。

## 交接与进度（先读这里找到「现在到哪」）

| 文件 | 内容 |
|---|---|
| [`docs/HANDOFF-2026-12-19-architecture-ports.md`](docs/HANDOFF-2026-12-19-architecture-ports.md) | 架构端口化：`host-dsh.js` 适配器 / 端口契约 / 边界棘轮 / 模块去 ctx；端口语义、行为变化、未做的 client 拆分与加宿主调用的流程 |
| [`docs/HANDOFF-2026-12-19-bot-mcp-skills.md`](docs/HANDOFF-2026-12-19-bot-mcp-skills.md) | 工具目录空白修复（0.3 `getAll(scope)` + preset scope）；按机器人 MCP/skills 白名单的数据模型、生效机制、被遮蔽机制、旧宿主降级与未验证边界 |
| [`docs/HANDOFF-2026-11-27-p0.md`](docs/HANDOFF-2026-11-27-p0.md) | P0 落地：验收标准/证据、独立验收、任务预算；合并注意、未做项与维护提示 |
| [`docs/HANDOFF-2026-11-21-file-size-split.md`](docs/HANDOFF-2026-11-21-file-size-split.md) | 单文件行数限制、测试文件与 `index.js` 拆分结果；**跟进记录**（2026-11-22）：chunk 热更新实测结论（逻辑块不拆）、纯数据块拆到 `client.dicts.js`/`client.styles.js`、`AGENTS.md` 瘦身、git 基线 |
| [`docs/HANDOFF-2026-11-21-project-storage.md`](docs/HANDOFF-2026-11-21-project-storage.md) | 项目存储交接（§3–§5 的「尚未迁移/不可默认启动」已过时，见 [`DATA-MODEL.md`](docs/DATA-MODEL.md)）：需求、方案、未完成代码、迁移阻点 |
| [`docs/HANDOFF-2026-11-21.md`](docs/HANDOFF-2026-11-21.md) | 较早的插件开发和历史验证记录；与最新交接冲突时以后者为准 |

规则：交接文档放 `docs/HANDOFF-<YYYY-MM-DD>.md` 并在上表加一行；**不要写进 `/tmp`**。进度与一次性结论写这里，稳定约定写专题文档。

## 专题文档（长期有效，改对应代码前必读）

| 文件 | 内容 |
|---|---|
| [`docs/HARD-CONSTRAINTS.md`](docs/HARD-CONSTRAINTS.md) | 26 条硬约束全文（踩过的坑与必须遵守的写法）；**改代码前必读** |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | 内核 / 端口 / 适配器分层图、`host-dsh.js` 的 6 个端口语义与可靠性契约、ARCH-1…14 规约、换宿主清单与未做边界；**改宿主调用或新增端口前必读** |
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
12. **宿主调用只在适配器。** 内核只收端口对象、不出现 `ctx`/DSH 服务名；`arch-boundary.test.js` 的 `ALLOWED` 是棘轮（当前 6 个文件：`host-dsh.js`、`index.js`、`service.js`、`client*.js`），只许减不许增。
13. **新增宿主能力先加端口。** 改 `host-dsh.js` + `docs/ARCHITECTURE.md` §2 + `port-contract.test.js` 共享契约（`host-memory.js` 与 DSH 适配器双实现），再在内核用；可选能力用 `undefined/false/null/[]` 表示不可用并显式降级。

## 结构

| 文件 | 职责 | 能否脱离宿主测试 |
|---|---|---|
| `index.js` | 宿主插件：Cordis `apply` 装配（把下列模块用 `createXxx({...依赖})` 接起来）、对外 api、boot/dispose | 通过 `plugin-*.test.js` 的 stub ctx（夹具 `plugin-fixture.js`） |
| `host-dsh.js` | **唯一 DSH 适配器**：`createDshHost(ctx)` → `agentRuntime` / `toolPolicy` / `workspaces` / `sessions` / `teams` / `models` / `http` / `storage` 端口；raw agent → 端口句柄、DSH 收件箱消息 ↔ `{id,text}`、`agent/created\|disposed`、`getAll→schemas→definitions` 等宿主版本兼容都在这里。内核不再出现 `ctx` | 是（`port-contract.test.js` 的假 DSH ctx） |
| `tool-catalog.js` | 纯工具目录函数：`toolDefinitions`/`toolNames`/`mcpServerOfTool`/`isMcpToolName`/`mcpServerNames`（0.3 `getAll` 与旧 `schemas`/`definitions` 兼容） | 是（`bot-access.test.js`） |
| `host-memory.js` | 契约测试用的纯端口内存实现（不 import DSH 与内核）；第二个适配器的基线 | 是（`port-contract.test.js`） |
| `arch-boundary.test.js` / `port-contract.test.js` | 架构边界棘轮（`ALLOWED`、依赖方向）/ 端口共享契约（两个实现） | — |
| `dispatch-loop.js` | 总线推进循环（pump 排空、promotions）与 dispatch：按 seq 顺序同步完成决定/预算与并发预留/wake 启动（intent 落盘、session 获取、followup），settle（等 turn / `wakeFlushTimeoutMs`、sessions/store flush、delivered 落盘）在后台并发，最多 `maxConcurrentWakes` 个在途；事件在 settle 成功 ack 或失败 fail 前不算完成，Bus 连续 ack 配合；dispose 时 `cancelWaiters()` 解除槽位等待、`settleInflight()` 不强等卡死 flush | 是（`wake-concurrency.test.js` 与 `plugin-*.test.js`） |
| `plugin-config.js` / `restart.js` | `DEFAULTS` + `normalizeConfig`；面板「重启 DSH」的垫片与 `restartHost` | 是（经 `plugin-*.test.js`） |
| `emit-event.js` | 单事件写入路径：项目文件（intent→事件→issue/task）→本地总线，失败隔离到项目 | 同上 |
| `projects.js` / `settings-api.js` | 项目归属与 `.baton/` 快照刷新、`projectAvailable` 闸门、`knob()`；设置两层与两个面板 RPC | 同上 |
| `roles.js` / `queue.js` / `liveness.js` | 机器人（角色）与工具策略（含按机器人 MCP 过滤、skills 作用域遮蔽 `applyRoleSkills`）；自动认领与按并发启动；停滞续跑 | 同上 |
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

- **最新：2026-12-19 机器人编辑器重设计——现代设置界面（工作树）**：撤销四跟进的挤压式紧凑（删除 `.wb-role-ident`/`.wb-avatar-row`/`.wb-role .wb-field{padding:5px 8px}` 规则与 `field()` helper），`RoleBody` 改为现代设置界面：卡片 18px 20px 内边距 / 14px 圆角 / 间距 14px（`.wb-role{gap:14px}`、`.wb-role .wb-card{...}`）；基本信息是 profile hero（左列 52px 头像+徽标+「更换头像」文本按钮，右列显示名 360px → id 230px，说明独占一行，提示词 rows=4/min-height 96px）；工作容量两列 `minmax(200px,260px)`/`minmax(220px,340px)`，每列 `.wb-role-cap` 自己带说明（`.wb-hint` 紧跟控件下），分隔线后才列出进行中的需求；MCP/Skills/工具共用 `.wb-role-sec-head`（标题 + `.wb-role-count` pill + 标题行右侧批量按钮），`accessCard`/工具卡标题不再拼 `· N`；勾选项 8px 圆角 hover 行、组按钮胶囊；focus 用 ACCENT 边框 + 3px ring；checkbox `accent-color`、输入 `caret-color`；错误条淡红；sticky 保存条保留。踩坑：`typography.test.js` 只允许字面量 10/12/14/16/18/19px，正文 13px 写 `var(--wb-ui)`。`tool-groups.test.js` 仍 6 个但断言改为 hero/`.wb-role-cap` 两个说明/divider/3 个 sec-head/count pill 文本/rows=4 与样式正则；`npm test` **799 pass / 0 fail**；`client.js` 6175 行（LEGACY 同步 6175）；`client.styles.js` 524 行；`npm pack --dry-run` 59 files。隔离 DSH_HOME fresh smoke profile + ego-browser 实测（编辑区约 840px）：卡片 padding 18px 20px / 圆角 14px；hero gap 20px、头像 54px、显示名 360×40、id 230×40、并发 260×38、模型 340×35、提示词 815×110 rows=4；sec-head 高 28px、数量 pill 圆角 999px；sticky gap=0；截图 `.build/ui-redesign-*.png`。**未验证**：深色主题；窄容器换行（未缩窗）；真实浏览器点保存/删除/批量按钮。细节见 `docs/HANDOFF-2026-12-19-bot-mcp-skills.md`、`docs/PANEL-CLIENT.md` 五跟进、`docs/HARD-CONSTRAINTS.md` 五跟进。
- **2026-12-19 机器人「基本信息」「工作容量」紧凑化（工作树；已被同日重设计取代）**：`RoleBody` 的 id/显示名网格加 `wb-role-ident`（`minmax(0,200px) minmax(0,240px)`），并发/模型网格加 `wb-role-capacity`（`100px / 260px`），头像字段加 `wb-avatar-row` 变成一行（label + 头像 + 更换头像 + hint），提示词 textarea 默认 `rows: 3`；`client.styles.js` 追加 `.wb-role .…` 紧凑规则（卡片 padding 10px 12px / margin 8px 0、title 下边距 4px、卡片内 p 6px、field margin-bottom 6px / gap 4px、输入 padding 5px 8px）。`.wb-grid` 在样式表更后面，窄列规则必须写 `.wb-role .wb-grid.wb-role-…` 才盖得住。`tool-groups.test.js` 增至 6 个（新增 RoleBody 类名/rows=3 与 stylesheet 规则断言）；`npm test` **799 pass / 0 fail**；`client.js` 6166 行不变（LEGACY 不变）；`npm pack --dry-run` 59 files。隔离 DSH_HOME 的 fresh smoke profile + ego-browser 实测（编辑区约 840px）：id 200px、显示名 240px、并发 100px、模型 260px；基本信息卡 294px 高、工作容量卡 218px 高；textarea rows=3（72px）；头像/按钮/hint 同一行；保存条仍贴底。**未验证**：深色主题配色；真实浏览器点保存/删除；真实 web profile 隔离副本本轮因并发架构重构启动失败（workbench service unavailable）未重验，改用 fresh smoke profile。
- **最新：2026-12-19 架构端口化（工作树）**：新增 `docs/ARCHITECTURE.md`、`host-dsh.js`（唯一 DSH 适配器：`createDshHost(ctx)` → `agentRuntime`/`toolPolicy`/`workspaces`/`sessions`/`teams`/`models`/`http`/`storage`）、`tool-catalog.js`（纯工具目录函数）、`host-memory.js`（契约测试用内存实现）、`arch-boundary.test.js`（`ALLOWED` 棘轮 + 依赖方向 + 内核零宿主标记，剥注释后扫描）、`port-contract.test.js`（14 条共享契约跑 memory 与 dsh 两实现）。`index.js` 594 行（组合根）；`agent-sessions/wake/wake-message/liveness/auto-review/queries/roles/projects/workspace-sync/settings-api/ingress-http/tools/session-retire` 全部改为端口注入，`wake` 消息改为 `{id,text}`、`agent.status()` 方法、`agentRuntime.recordedMessage()/sessionModel()`。`npm test` **799 tests / 799 pass / 0 fail**（含 arch-boundary 5 + port-contract 14）；`size-limit` 通过；`npm pack --dry-run` 59 files。真实宿主冒烟 `node scripts/host-smoke.mjs` 仍在已知基线 `client module /plugins/events` 404 处失败（前面 profile/plugin add/dump-config/host start 都 PASS，与本次无关）；真实模型会话未重测。**未做**：`client.js` 的宿主接入壳仍未拆出（HMR 只热更新主 bundle，逻辑不能进 `client.*.js` chunk；`apply(ctx)` 是唯一宿主接入点，ARCH-11 仅评审）；无第二个正式适配器；storage 端口未再收敛。细节见 [`docs/HANDOFF-2026-12-19-architecture-ports.md`](docs/HANDOFF-2026-12-19-architecture-ports.md)。
- **最新：2026-12-19 Skills 挪到工具前 + 机器人保存条吸底（工作树）**：`RoleBody` 卡片顺序改为 基本信息 → 工作容量 → MCP 服务器 → **Skills → 工具策略**（用户偏好：多数工具不必禁用）；操作条加 `wb-role-actions`，`position:sticky;bottom:-20px;z-index:3;margin:8px -20px -20px;padding:10px 20px 12px;border-top;background:var(--dsw-alias-bg-base,${SURFACE})`，在 `.wb-role` 滚动容器里始终贴底可见（实测 scrollTop=0 与滚动中 bar 底 = scroller 底、gap 0；`bottom:0` 会漏 20px）。`tool-groups.test.js` 顺序断言改为 `roleMcp < roleSkills < roleTools` 并新增 `.wb-actions wb-role-actions` 存在/含按钮断言；`npm test` **779 pass / 0 fail**；`client.js` 6166 行不变（LEGACY 不变）；真实 web profile 隔离宿主 + ego-browser 实测卡片顺序（基本信息/工作容量/MCP 服务器 · 3/Skills · 58/工具策略 · 59）与保存条在滚动顶部/中部都贴底可见、背景不透明白色。**未验证**：深色主题背景；真实浏览器点保存/删除按钮。细节见 [`docs/HANDOFF-2026-12-19-bot-mcp-skills.md`](docs/HANDOFF-2026-12-19-bot-mcp-skills.md) 与 `docs/VALIDATION.md`。
- **2026-12-19 机器人页卡片顺序、整组勾选、自定义工具按名家族归类（工作树）**：`RoleBody` 卡片顺序改为 基本信息 → 工作容量 → MCP 服务器 → 工具策略 → Skills（`tool-groups.test.js` 检查标题顺序）；每个 `.wb-tool-group-head` 加组级按钮：整组已全勾显示「全不选」清整组，否则显示「全选」勾整组（`toggleToolGroup` 只改本组，仍走 `changeTools` → `rolePolicyForSave`）；`toolGroups()` 在 7 个内置组后新增按名家族自动成组（第一个 `_` 前同前缀 ≥2 个 → `{id:'family:<prefix>', label:<前缀去 _>}`），单个未知工具进「其他」，内置规则优先；宿主 ToolDefinition 没有分类元数据，不是语义分类。`tool-groups.test.js` 增至 5 个（新增 name-family 纯函数、卡片顺序+组按钮行为 2 个）；`npm test` **779 pass / 0 fail**；`client.js` 6166 行（LEGACY 同步）；真实 web profile 隔离宿主 + ego-browser 实测标题顺序（基本信息/工作容量/MCP 服务器 · 3/工具策略 · 59/Skills · 58）与 7 个分组的「全不选」按钮，并在页面里点「工作台」组按钮验证 19 个复选框 19→0→19、按钮在「全选/全不选」间切换而别的组不动。**未验证**：真实浏览器点组按钮后**再点保存**（单测覆盖 onClick → `panel.roleDraft.allow`）；真实自定义工具的宿主实例。
- **2026-12-19 按机器人 MCP 优先 + 工具列表分组 + skills 目录修复（工作树）**：MCP 工具（`mcp__*`）只由机器人的 MCP 服务器勾选控制，工具策略只作用非 MCP 工具——client 的 `policyTools()`/`isMcpTool()` 在 `refresh()` 过滤 `state.tools`，`RoleBody` 用 `toolGroups()` 渲染 8 个分组且不列 `mcp__*`（新增 `roleToolsMcpNote` 与 8 个 `toolsGroup*` 文案）；`applyRolePolicy` 丢弃历史 `allow`/`deny` 里的 MCP 名，allow 模式 `filter.allow = [...toolOnly(allow), ...allowedMcp]`、deny 模式 `filter.deny = [...toolOnly(deny), ...blocked]`（`allow` 非空但剔除后为空时保留 `allow: []`）。另修真实 web profile 下 `api.skills()` 返回 0 的静默 bug：`config.cwd` 缺省 undefined 且启动初期 `runtime.projects` 为空 → cwds 为空、循环不执行返回 `[]`（无异常无日志）；现在回退 `process.cwd()`。真实 web profile 隔离回放：tools 72（`mcp__*` 13 个，界面工具 59）、mcpServers 3、skills **0→58**，ego-browser 实测分组与三张卡（59 / 3 / 58）。`npm test` **777 pass / 0 fail**（新增 `tool-groups.test.js` 3 个、更新 `bot-access.test.js`；含另一会话的 `compose-drawer.test.js` 3 个），`client.js` 6128 行（LEGACY 同步），`npm pack --dry-run` 57 files。**未验证**：真实模型会话里限制实际生效；真实用户运行中的 web host（3080）/桌面 app 未重启刷新；未在真实浏览器点勾选保存。细节见 [`docs/HANDOFF-2026-12-19-bot-mcp-skills.md`](docs/HANDOFF-2026-12-19-bot-mcp-skills.md) 与 `docs/VALIDATION.md`。
- **2026-12-19 新建需求抽屉只在需求 tab 渲染的修复（工作树）**：`client.js` 的 `PageBody` 把 `state.composing ? h(ComposeCard…) : null` 误放成 `req` 分支非空列表 `.wb-body` 的最后一个实参（不是 `.wb-panel` 的直接子节点），所以切到事件/关系/机器人/设置页点「新建需求」只把按钮置灰、抽屉不出现，`req` 空列表也一样。现在只调整括号，把它挪回 `.wb-panel` 与 `HeadBar`、tab 内容并列；`core` 导出 `WorkbenchPage`/`ComposeCard` 给新测试。新增 `compose-drawer.test.js` 3 个，`npm test` **774 pass / 0 fail**，`node --test size-limit.test.js` 通过（`client.js` 6069 行不变），隔离真实宿主（DSH 0.3.0-rc.4）五个 tab 逐个点开抽屉、输入框自动聚焦、Escape 关闭通过。未验证用户自己的桌面 profile 与提交建单。详见 [`docs/VALIDATION.md`](docs/VALIDATION.md) 与 [`docs/PANEL-CLIENT.md`](docs/PANEL-CLIENT.md)。
- **2026-12-19 工具目录空白修复 + 按机器人 MCP/skills（工作树）**：`api.tools()` 原读 `ctx.tools.definitions()`（DSH 0.3.0-rc.4 已无此方法）→ 机器人页工具格空白。改 `hostToolNames(ctx)` 兼容 `getAll`→`schemas`→`definitions`，并经 `agentPresets.acquireScope(wakePreset)` 读预设作用域工具（0.3 的 `bash`/`edit` 等挂在 preset scope；真实宿主 0.3.0-rc.4 隔离冒烟从「空白」→ 54 工具，含 `bash`）。新增按机器人 `mcp: null|string[]`（白名单：未选服务器的全局 `mcp__<server>__*` 并进 `tools.restrict` deny/与 allow 相交）与 `skills: null|string[]`（`applyRoleSkills` 用 `skills.list({cwd,scope:agent})` 枚举、`agent.ctx.get('skills').register` 注册同名 `modelInvocable:false,userInvocable:false` 遮蔽条目；目录/`skill` 工具/`/skill` 一起失效；绑定/保存/`agent/created` 后台串行 kick，每次 wake 前 await，失败 fail-closed；解绑/改白名单 dispose 旧条目）。`botSave`/`roleSave` 末尾新增 `mcp`,`skills`（JSON 数组字符串，''=全部）；client 捕获 `arguments-invalid` 时仅在 `roleAccessChanged===false` 用旧 8 参数重试，否则 `roleAccessNeedsRestart`；新增 `mcpServers()`/`skills()` RPC（旧宿主无此方法时降级为空）。`wb_bot_save` 增加可选 `mcp`/`skills` 数组。`npm test` **771 pass / 0 fail**（新增 `bot-access.test.js` 9 个 + `wire-contract`/`service` 各 1 个）；`client.js` 6069 行（LEGACY 同步）。真实宿主冒烟（`.build/live-smoke.mjs` 临时副本）：tools 54、skills 57、mcpServers `[]`、botSave JSON 往返、hot reload 通过；`client module`/`disable unload` 仍因宿主 `/plugins/events` 404 基线失败。**未验证**：真实模型会话里 skills/MCP 实际被隐藏/拒绝、`restrict` 对 preset 工具在活会话生效、真实 MCP 服务器（新 profile 无 MCP）；`dsh-mcp-autoload` 的 scoped MCP 不受控制为已知限制。细节见 [`docs/HANDOFF-2026-12-19-bot-mcp-skills.md`](docs/HANDOFF-2026-12-19-bot-mcp-skills.md) 与 `docs/VALIDATION.md`。
- **2026-12-19 审计修复第二批（分支 `fix/audit-integration`，`38294f6..c76ac65`）**：8 点——① `perIssueWakeBudget` 只拦自动唤醒：人类发起的唤醒需 `event.source` 属于本地可信白名单 `comment`/`workbench`/`panel`/`tool`/`dispatch`（外部 ingress/github/generic/未知 source 即使 payload 声称 human 也不豁免），且非 `external:*`（`payload.by==='human'` / `bySessionId==='human'` / `comment.actor==='human'`）在 `gate` 用 `skipBudget` 跳过预算检查且不涨 budget，mode/depth/quiet/concurrency 闸门照常，agent/`external:*` 仍被预算拦；② pump/dispatch 拆到 `dispatch-loop.js`（499 行，`index.js` 577 行）：事件仍按 seq 顺序启动（intent 落盘、session 获取、followup），settle（有界等 turn / `wakeFlushTimeoutMs`、sessions.flush、wake delivered 落盘、store.flush）在后台并发，最多 `maxConcurrentWakes` 个在途，事件在 settle 成功 ack 或失败 fail 前不 ack；dispose 时 `cancelWaiters()` 解除槽位等待、`settleInflight()` 不再等待卡死的 settle flush；`Bus.ack` 只沿连续完成推进 cursor（内存 `completed`，重启后乱序重放靠 wake intent/delivered 幂等兜底）；③ `Store.confirmWrite` 在成功落盘后清 shadow 与 `latestWrites`（失败写/旧 generation 保护不变）；`Bus.logIndex` 只存 `{key,seq}` 元数据、`logIndexEntries()`/`validatedLogIndexEntries()` 供 queries 用（每次 listEvents 用 live 行校验，外部删/改 log 行即使 meta/seq 未变也立即 rebuild），`Store.peek` 只读引用不深拷贝；log/dedupe/decisions 仍无 retention；`reviveDeadLetter` 已作为死代码删除；④ `queries.listEvents` 用索引元数据倒序分页，只读进入当前页事件的 log payload/decision，total/projects/workspace 语义不变（外部删/改 log 行后 total/hasMore/projects 立即正确）；3000 事件 10× 约 63.5ms（旧全表约 146.8ms）、5000 事件约 104.1ms vs 235.3ms，仍每事件一次 meta 点读；⑤ `wb_issue_create({assignee})` trim 后非空会在 `issue.created` 后追加 `issue.assigned`（离开池、排队并按 assignee 唤醒，preset/role 均可），trim 后空白/缺省不写入 assignee 并保持留池；⑥ 有 command 的验收断言必须有同 criterionId、command trim 后相同且 `exitCode===0` 的证据，不同 command 算 missing evidence（不算通过也不报 failed），无 command 断言不变；⑦ `startIssue` 在 `createAgent` 成功后若 role bind/applyRolePolicy/项目可用性/`issue.started` emit 失败，回滚新会话（dispose、ownedAgents/roleApplies/role meta/Workspace/retirement 清理；`discardAgent` 由 `index.js` 显式注入 `createQueue`，不再挂 runtime）仍走原退避/`startRetryLimit`/自动 block；项目写入 quarantine 歧义以稳定 `code:'project_write_ambiguous'` 判定（旧 `project write failed at … earlier files may have committed` 消息前缀 fallback 保留），保留会话、记 `gaveUp` 需人工检查且不自动重试，人工修复项目后 pump 将其 blocked；未覆盖 `wake.js` fresh 路径；⑧ 测试：`npm test` **760 tests / 753 pass / 7 skipped / 0 fail**，`npm pack --dry-run` **57 files**（`package.json` `files` 加 `dispatch-loop.js`），`node --test size-limit.test.js` 通过；新增 `wake-concurrency.test.js`（4 个测试，含 dispose 槽位等待 1s 内退出）、`plugin-start-rollback.test.js`（5 个测试，含稳定 code 与 emit-event code/cause），wake-budget（4 种外部 source 伪造 human 均被预算拦）、store-json（`peek` 不深拷贝）、bus（`validatedLogIndexEntries` 外部删行/改 seq 重建）、queries-events（预热索引后外部删最新 log 行 total 立即正确）等更新。**未验证**：真实宿主冒烟（当前宿主 `client module /plugins/events` 404 已知失败）、真实 LLM、真实 webhook、多进程重启后乱序完成重放、`strictStoragePath`；log/dedupe/decisions 仍无 retention。细节见 [`docs/VALIDATION.md`](docs/VALIDATION.md) 最新条目与 [`docs/HARD-CONSTRAINTS.md`](docs/HARD-CONSTRAINTS.md) 末节。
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
