# 验证状态（dsh-baton-loop）

从 `AGENTS.md` 拆出（2026-11-22，AGENTS.md 已顶到宿主 65536 字节注入预算）。内容与拆分前逐字一致；
结论的时效性以小节标题里的日期为准，最新一条在最上面。**未验证项不要当成已完成。**


**最新一条（优先看）：MCP 端点 `/mcp` + 工具改名 `baton_*`（2026-12-19，分支 `feat/mcp-endpoint`**）

| 项目 | 结果 |
|---|---|
| 单测（本 worktree 实测） | `npm test` **788 tests / 781 pass / 7 skipped / 0 fail**；新增 `mcp-http.test.js` 16 个、`plugin-mcp.test.js` 7 个、`tool-names.test.js` 5 个；`node --test size-limit.test.js` 通过（`client.js` 5877 行，未上调 LEGACY；`mcp-http.js` 314 行、`tool-names.js` 41 行） |
| 发布白名单 | `npm pack --dry-run` **59 files**（新增 `mcp-http.js`、`tool-names.js`；`docs/` 不进包） |
| 覆盖 | **命名**：19 个 DSH 工具 `wb_*` → `baton_*`（`tools.js` + 三个 tools-*.js）；角色 `allow`/`deny` 读取/保存时把旧 `wb_*` → `baton_*`、`wb_role_*` → `baton_bot_*`（`tool-names.test.js`；`plugin-mcp.test.js` 从旧存储 role 读回归一化名，`client.js` 别名同逻辑保留旧草稿兼容）。**MCP**：`/mcp` 无状态 Streamable HTTP JSON-RPC（initialize / notifications→202 / ping / tools/list / tools/call；未知方法 -32601；非法 JSON→400 -32700；非法信封/batch→400 -32600；参数按 JSON-Schema 子集校验→-32602；tool 抛错→result.isError）；Bearer token 常量时间比较、401 + `WWW-Authenticate`、Origin 校验 403、GET/DELETE 405、1 MiB 体限 413；`?cwd=` > `mcp.cwd` > `config.cwd`；`setupMcp` 无 token → `not-configured`、无 webServer → `unavailable`、`env:NAME` 启动时解析。**同源**：`buildTools(api)` 同时供 `registerTools` 与 MCP，MCP 工具名去 `baton_` 前缀（`issue_create` 等 19 个），inputSchema = `parameters`，输出走 `output.render`。**外部 actor**：`exec.external = { actorId: 'mcp', cwd }`，事件 `by/bySessionId='mcp'`、评论 `actor='mcp'`、`mainSessionId` 缺省为 null、不享受 human 唤醒预算豁免、评论不促发 claim（plugin 级真实 boot 覆盖）；`wb_issue_submit` → `wb_issue_review` 的 `submittedBy` 自审规则仍以 `bySessionId` 比较。**真实 HTTP 冒烟（离线本地）**：用 `node:http` + `fetch` 打真实 handler：initialize 200 `application/json`（协议回显）、notification 202 空体、tools/call 返回 `actor:{actorId:'mcp',cwd:'/my/project'}`、GET 405 `Allow: POST`、无 token 401 `WWW-Authenticate: Bearer` |
| 真实宿主冒烟 | `node scripts/host-smoke.mjs`：profile / plugin add / dump-config / host start **PASS**，随后在已知基线失败步 `client module /plugins/events` HTTP 404 失败（与 master 基线一致，不是本次改动引入）。手动在该 smoke 临时 profile 的 workbench 配置里加 `mcp.token` 后重启真实 `dsh 0.3.0-rc.4` web profile 并请求：`POST /mcp` `initialize` → 200（`protocolVersion: 2025-06-18`、`serverInfo: baton-loop/0.1.0`）；`tools/list` → 200，19 个无前缀工具（`issue_create` 等）；`tools/call issue_create` → 200 `isError:false` 返回 `issueId`、`state: in_progress`（该 profile 自动认领开启）；无 token → 401；`GET /mcp` → 405。验证用临时目录已删除。 |
| 未验证 | 真实 Claude Code 客户端端到端 MCP 握手/调用；真实 LLM turn；真实 webhook；`desktop` profile；整进程重启持久性；`strictStoragePath`；`host-smoke.mjs` 404 之后的步骤（live reload / disable / restore）本次未跑到 |
| 文档 | 新增 [`docs/MCP.md`](MCP.md) 与 `docs/superpowers/specs/2026-12-19-mcp-endpoint-design.md`、`docs/superpowers/plans/2026-12-19-mcp-endpoint.md`；README 双语/MCP 节与配置、`AGENTS.md`、`docs/FLOWS.md`、`docs/BOTS.md`、`docs/HANDOFF-2026-11-21.md` 等旧名改 `baton_*`；旧 `wb_*` 仅在迁移/别名/测试保留 |

**最新一条（优先看）：审计修复第二批 + follow-up 硬化（2026-12-19，分支 `fix/audit-integration`，commit `c76ac65`，范围 `38294f6..c76ac65`）**

| 项目 | 结果 |
|---|---|
| 单测（lead 在集成分支 `c76ac65` 实测） | `npm test` **760 tests / 753 pass / 7 skipped / 0 fail**；`node --test size-limit.test.js` 通过；新增 `wake-concurrency.test.js`（4 个测试，新增 dispose 槽位等待 1s 内退出）与 `plugin-start-rollback.test.js`（5 个测试，新增稳定 code 与 emit-event code/cause）；更新 `wake-budget`（外部伪造 human 被预算拦，4 种外部 source，本地人类仍豁免）、`store-json`（`peek` 不深拷贝）、`bus`（`validatedLogIndexEntries` 外部删行/改 seq 重建）、`queries-events`（预热索引后外部删最新 log 行 total 立即正确）等 |
| 发布白名单 | `npm pack --dry-run` **57 files**（`package.json` 的 `files` 新增 `dispatch-loop.js`）；`index.js` 577 行、`dispatch-loop.js` 499 行 |
| 覆盖 | **① 唤醒预算人工豁免**：`wake-budget.test.js` 钉死本地人类评论/打回不受已耗尽预算拦截且不占额度、agent/`external:*` 仍被拦、`unblock` 清零；仅 `HUMAN_WAKE_SOURCES = comment/workbench/panel/tool/dispatch` 的本地可信 source 可豁免，外部 ingress（`github`/`generic`/未知 source）即使 payload 声称 human 也被预算拦；`policy.test.js` 钉死 `gate` 仅对 human 跳过 budget，depth/quiet/concurrency/mode 仍生效。**② 并发唤醒**：pump/dispatch 拆到 `dispatch-loop.js`（499 行，`index.js` 577 行）；`wake-concurrency.test.js` 钉死 `maxConcurrentWakes` 为 2/3 时 settle 重叠且不超过窗口上限、为 1 时串行、失败 wake 释放槽位且不耗预算、dispose 时卡死 settle flush 也能 1s 内退出（`cancelWaiters()`/`settleInflight()`）；`bus.test.js` 钉死乱序 ack 不越过缺口推进 cursor、迟到 ack 不回退；`pumpNow` 正常排空时等在途 settle 与 flush。**③ Store/Bus 内存**：`store-write.test.js` 钉死成功写后 `confirmWrite` 清 shadow 与 `latestWrites`，失败写/旧 generation 保留；性能（worker 实测，3000 次写）shadow log 3000→0、latestWrites 12001→0；`store-json.test.js` 钉死 `Store.peek` 返回只读实时引用、错误调用方不得 mutate，`get` 仍拷贝；`bus.test.js` 钉死 `logIndex` 只存 `{key,seq}`、`logIndexEntries()` 与版本失效、`validatedLogIndexEntries()` 外部删行/改 seq 后重建；`reviveDeadLetter` 已删。**④ queries**：`queries-events.test.js` 钉死按索引元数据倒序分页、total/projects/workspace 过滤语义不变、只读入页事件的 log payload/decision、预热索引后外部删最新 log 行 total 立即正确；3000 事件 10×`listEvents` 约 63.5ms（旧全表约 146.8ms）、5000 事件约 104.1ms（旧约 235.3ms）；首调用暖索引约 20–25ms；仍每事件一次 `meta/eventProject` 点读，log/dedupe/decisions 仍无 retention。**⑤ `baton_issue_create({assignee})`**：`plugin-projects-journey.test.js` 的「creating a requirement with an assignee leaves the pool and wakes that agent」「an empty or missing assignee on create keeps the old pool behavior」及 trim 后空白不写入；`assignee` 先 trim，空白/缺省不写字段且不追加 `issue.assigned`。**⑥ 验收 command 匹配**：`issue.test.js`（同 command 才算、不同 command 不算失败）、`plugin-acceptance.test.js`（不同 command 的提交被拒且不落盘）；`docs/P0-SPEC.md` 已同步。**⑦ 启动失败回滚**：`plugin-start-rollback.test.js` 5 个测试覆盖 role policy 失败回滚、创建期间需求变更回滚、quarantine 歧义保留会话并停止自动重试、稳定 `code:'project_write_ambiguous'` 与 emit-event code/cause；`discardAgent` 改为显式注入；`session-retire.test.js` 覆盖 `untrack` 清 pending requests。**⑧ 文档与契约**：README 双语同步用户可见行为 |
| 未验证 | 真实宿主冒烟（当前宿主 `client module /plugins/events` 404 已知失败，`node scripts/host-smoke.mjs` 未通过，不声称通过）；真实 LLM turn；真实 webhook；多进程重启后乱序完成重放（内存 `completed` 会丢，依赖 wake intent/delivered 幂等，仅有单测模型）；`strictStoragePath`；log/dedupe/decisions 仍无 retention（log 无上限仍成立）；`wake.js` fresh 路径的同类启动失败未覆盖；raw 本地受信 source 仍可伪造（`event.source` 是事件字段而非认证） |
| 文档 | 双语 README、`AGENTS.md`、`docs/HARD-CONSTRAINTS.md`、`docs/VALIDATION.md`、`docs/SETTINGS.md`、`docs/LIFECYCLE.md` 同步；`docs/P0-SPEC.md` 已与代码一致（未再改） |

**上一条：MR 自动发现加固（2026-12-19，master `4efd9b9`，分支 `feat/mr-watch-docs`）**

| 项目 | 结果 |
|---|---|
| 单测（本 worktree 实测） | `npm test` **725 pass / 0 fail**（`mr-watch.test.js` 26 个 + `mr-watch-hardening.test.js` 15 个 + `plugin-mr-watch.test.js` 9 个 = 50 个；`mr-watch.js` 777 行、`mr-watch.test.js` 796 行，均 >600 软警告、<800 通过） |
| 发布白名单 | `npm pack --dry-run` 56 个文件，含 `mr-watch.js` |
| 加固覆盖 | 首扫评论基线（每 PR meta 键 `mrWatchPr_<sha256(provider|url)>` 记录 `{ids,state,sha,generation}`，首次只建基线、不发历史评论，accepted 首扫不重开不唤醒）；评论 ID 命名空间（gh/gt `comment:`/`review-comment:`/`review:`、glab `note:`，缺 id 用 `h-<sha256(author|body) 前 24 hex>` 兜底）；分页（三类 gh API / glab notes / 三类 gt 命令每类最多 20 页 × 100，<100 停，空类别一页）；任一评论类别/分页失败不推进基线、不发评论，已成功的 PR link 仍保留；PR 去重键加入 `generation`（state/sha 变化 +1 emit，同 sha open→closed→open 重新 emit）；GitHub 任意 http(s) host 解析 + `gh api --hostname <host>`；空 stdout 视为错误、`[]` 才是成功，未知 host probe 不锁死 provider；全部 remote 的 provider 集合（不同已知 provider 歧义跳过、同 provider 继续）；显式模式绕过 auto；dispose 等 `whenIdle()`、stop 后 in-flight 不 emit/不写误报诊断、kick in-flight 合并补跑；remote trace userinfo 脱敏；gh/gt PR 列表 limit 30 |
| 真实 CLI | 真实 `gh` 仅实测过 list 语法：`gh pr list --head <不存在分支> --state all --limit 10 --json number,url,title,headRefName,headRefOid,state` 返回 `[]`（当时命令；现实现 `--limit 30`）；`gh auth status` 已登录。`glab auth status` 有已登录自建 host，但真实 glab/gt 的 MR 读取、评论与真实网络分页未在本仓库验证（全部离线 fake `cliExec` 测试）；`gt`（gitea-cli）本机未安装，未实测（PATH 上同名 `gt` 可能是无关工具，需确认安装来源与 PATH 顺序） |
| 未验证 | 真实 glab / gt MR 读取、评论与真实网络分页、真实 GitHub Enterprise、真实 host 上的自动发现、真实 LLM 审查闭环、真实 GitHub webhook；`node scripts/host-smoke.mjs` 未通过（当前宿主基线在 `client module /plugins/events` 一步 404，已知失败，不声称通过） |
| 文档 | [`docs/MR-LINK.md`](MR-LINK.md) §13 同步加固实现（命令、基线、命名空间、分页、多 remote、dispose、去重键与限制）；[`docs/SETTINGS.md`](SETTINGS.md)、`AGENTS.md` 同步 |

**上一条（加固前）：MR 自动发现（2026-12-19，分支 `feat/mr-watch-docs`，基于 master `39f6192`）**

| 项目 | 结果 |
|---|---|
| 单测（本 worktree 实测） | `npm test` **710 pass / 0 fail**（新增 `mr-watch.test.js` 28 个 + `plugin-mr-watch.test.js` 7 个 = 35 个；`mr-watch.test.js` 790 行，>600 软警告、<800 通过） |
| 发布白名单 | `npm pack --dry-run` 56 个文件，含 `mr-watch.js` |
| 覆盖 | 候选需求过滤（非 closed + `workspacePath` + worktree 分支 / `in_progress` / `awaiting_acceptance` / `accepted` 且有 `links.prs`）、`worktree.branch` 优先于 `baton/<id>`、`mrWatch` 设置与 `normalizeConfig` 默认 `off`、remote→CLI（github/gitlab/gitea/codeberg 与未知 host 探测）、gh/glab/gt 列表命令精确参数与 `cwd`、JSON 归一化、空数组 = 成功但没有 MR、每个 workspace 全部候选列表成功前零 emit（remote 检测失败/CLI 缺失或失败/JSON 畸形只写诊断）、显式 provider 不读 remote、评论/评审读取失败不阻断已成功的 PR link/push（gh 的 issue/inline/review 三类、glab 跳过 system 便签、gt 的 comment/review）、评论正文截断 4000 与空正文跳过、PR/评论 payload 与 `mr-watch:*` dedupeKey、`lastMrWatch` / `lastMrWatchError`（成功清空）、emit 失败隔离、扫描并发合并与 stop/kick、设置保存（全局/项目）后 kick 扫描；插件端到端验证 `external.received` → `issue.linked` / `issue.mr_review_requested` / `issue.commented`、`mrReviewer` fresh 只读审查与 owner 跟进唤醒、重复扫描与新 sha 去重 |
| 真实 CLI | 仅在本机跑过 `gh pr list --head <不存在分支> --state all --limit 10 --json number,url,title,headRefName,headRefOid,state` 返回 `[]`（真实 GitHub CLI 读取语法通过）；`gh auth status` 已登录。`glab auth status` 有已登录的自建 host，但真实 glab/gt 的 MR 读取与评论未在本仓库验证（全部离线 fake `cliExec` 测试）；`gt`（gitea-cli）本机未安装，未实测 |
| 未验证 | 真实 glab / gt MR 读取与评论、真实 host 上的自动发现、真实 LLM 审查闭环、真实 GitHub webhook；`node scripts/host-smoke.mjs` 未通过（当前宿主基线在 `client module /plugins/events` 一步 404，已知失败，不声称通过） |
| 文档 | [`docs/MR-LINK.md`](MR-LINK.md) 新增 §13（MR 自动发现）并更新代码/设置/测试清单与限制；[`docs/SETTINGS.md`](SETTINGS.md)、[`docs/FLOWS.md`](FLOWS.md)、双语 README、`AGENTS.md` 同步 |

**上一条：MR 联动（2026-12-19，分支 `feat/mr-docs`，基于 master `86659b6`）**

| 项目 | 结果 |
|---|---|
| 单测（本 worktree 实测） | `npm test` **675 pass / 0 fail**（含新增 `mr-link.test.js` 与 `plugin-mr-link.test.js` 共 23 个；审查修复后新增 stale 请求、审查会话退役、`human` 登录名预算、generic 长正文/无 id 重投边界） |
| 发布白名单 | `npm pack --dry-run` 55 个文件，含 `mr-link.js` |
| 覆盖 | GitHub 评论/审查/PR 载荷瘦身（`issue_comment` 仅 PR、`pull_request_review_comment`、`pull_request_review`）、generic `mr_comment` 与 `pr synchronize`、`matchIssue` 按已关联 PR url 匹配、MR 评论写 `issue.commented`（accepted 带 `state:'in_progress'` 重开、closed 跳过、Bot / `ignoreAuthors` / 空正文 / action 过滤）、`mrReviewer` 对新提交写 `issue.mr_review_requested`（仅 `in_progress` / `awaiting_acceptance`、`opened` / `reopened` / `synchronize`、同 `sha` 幂等、bot 绑定与模型钉/回滚、只读唤醒文案）、真实 HMAC 签名经插件真实路由 handler 的入口测试；审查修复后补：`mrReview` 折叠与 stale 请求丢弃、被新 sha 取代/结论评论/需求结束时的审查会话退役、外部 `human` 登录名仍计入预算、generic 长正文截断与无 id 重投幂等 |
| 未验证 | **真实 GitHub webhook 投递**（样本按 GitHub 文档 schema 手写，离线只验证了签名与路由 handler）；**真实 LLM 审查会话**（派审 → 只读审查 → `baton_issue_comment` 写结论，仅用 stub agent 验证）；**`node scripts/host-smoke.mjs` 未因本改动通过**（当前宿主基线在 `client module /plugins/events` 一步 404 已知失败，未取得通过结果，不声称通过） |
| 文档 | `docs/MR-LINK.md` 新增，FLOWS、SETTINGS、CI-LINK、REVIEW-NOTIFY、双语 README、AGENTS 同步 |

**上一条：审计修复（2026-12-19，master）**

| 项目 | 结果 |
|---|---|
| 单测 | `npm test` **652 pass / 0 fail**（基线 605；新增 47：store-write 14、plugin-review-wake 9、ingress-http 6、stage-review-recovery 5、bus/queries-events 等 13） |
| 覆盖 | 问题 1–9：`Store.flush` 失败生命周期、review 批注不先唤醒/不双唤醒、评论不触发 promotion、ingress 256 KiB 上限 + 413、`wakeCounts` 跳过字符串 suppression、`deadLetters` 只留真死信、`issueView` 透传 `start`、stage reviewer gate 幂等补派、`Bus.since` 索引与 `listEvents` 点查 |
| 性能（worker 实测，5000 事件） | `since` 100 次（limit 50）约 1832ms → 30ms；`listEvents` 5 次约 240ms → 145ms |
| 未验证 | 真实宿主冒烟：当前 `dsh 0.3.0-rc.4` 下 `/plugins/events` 返回 404，基线 `97be4dd` 同样失败（环境/宿主版本问题，非本次回归，未取得通过结果）；真实 LLM / 真实 webhook 未测；未做全表 retention（log/dedupe/decisions 仍无上限，刻意保留，见 AGENTS） |
| 文档 | AGENTS、HARD-CONSTRAINTS、WORKSPACE-DEV 坑库、双语 README、CI-LINK、STAGES、PROGRESS、LIFECYCLE、PANEL-CLIENT、REVIEW-NOTIFY 同步 |

**上一条：面板接入四批能力（2026-11-30，分支 `feat/panel-loop`）**

| 项目 | 结果 |
|---|---|
| 单测 | `npm test` 605 pass / 0 fail（新增 `loop-panel.test.js` 7 个、`plugin-settings-restart.test.js` 1 个；改写 `settings.test.js` 两条「面板不显示」断言） |
| 真实宿主冒烟 | `node scripts/host-smoke.mjs` **PASS 21/21**（冒烟不覆盖面板渲染） |
| 真实浏览器 | 用冒烟 `--keep` 留下的隔离 `DSH_HOME` 起真实宿主，签名 ingress 注入阶段/进度/PR/CI/阻塞/机器初审事件，ego-browser 打开 `?wbdebug=1` 面板截图（`docs/screenshots/panel-*.png`）；设置页保存审查员 + CI 门禁后重新读取一致；human gate 点「阶段放行」后 design → dev。数据不是真实 agent / 真实 webhook 产生的 |
| 未核对 | 暗色主题、窄屏断点、阶段打回按钮、关系页 `stages`/`stageFlow`、真实审查员会话写的 `machineReview` |

**上一条：按项目多阶段流程（2026-11-30，分支 `feat/stages`，已合并 master 的 CI/PR 关联）**

| 项目 | 结果 |
|---|---|
| 单测 | 合并后 `npm test` 597 pass / 0 fail（新增 `stage-model.test.js` 7 个、`plugin-stages.test.js` 13 个；合并前分支单独 571） |
| 真实宿主冒烟 | 合并前后各跑一次 `node scripts/host-smoke.mjs`，均 **PASS 21/21**；合并后 `relation views` 返回 events=28 / triggers=7。冒烟不写 `stages.json`、不跑阶段推进 |
| 发布白名单 | `npm pack --dry-run`（临时 cache）54 个文件，含 `stage-model.js`、`stages.js`、`tools-stages.js` |
| 未验证 | 真实宿主上的阶段推进、换机器人开会话与原会话退役、真实 LLM 多阶段闭环、面板展示阶段（`client.js` 未接入），见 [`STAGES.md`](STAGES.md) §9 |

**上一条：CI/PR 关联 + CI 门禁（2026-11-30，分支 `feat/ci-link`）**

| 项目 | 结果 |
|---|---|
| 单测 | `npm test` 577 pass / 0 fail（新增 `ci-link.test.js`、`plugin-ci-link.test.js` 等 26 个） |
| 真实宿主冒烟 | `node scripts/host-smoke.mjs` **PASS 21/21**；`relation views` 返回 events=25 / triggers=7。冒烟本身不发 CI / PR 载荷 |
| 新增覆盖 | 五种 GitHub 事件映射、generic 载荷、四条关联规则与歧义/不匹配、按 sha 汇总、CI 失败只唤醒一次而成功不唤醒、门禁开/关/项目层/override、通知订阅、`baton_issue_link`、真实 HMAC 签名经插件路由 handler 的端到端（401/202/重投去重） |
| **未验证** | 真实 GitHub webhook 投递（样本按 GitHub 文档手写）；Codeup / 云效 / Jenkins 真实回调；真实 LLM 收到 CI 失败唤醒后的行为；面板展示 `links` / `ci` |

**P0 验收证据与任务预算（2026-11-27）**

| 项目 | 结果 |
|---|---|
| 单测 | `npm test` 473 个测试 / 469 pass / 4 skip / 0 fail |
| 真实宿主冒烟 | `node scripts/host-smoke.mjs` **PASS 20/20**（装配、client 行、cwd-only ingress、项目落盘、热重载、禁用/恢复） |
| 新增覆盖 | 断言解析/折叠、提交门禁（缺证据、exitCode≠0）、自验收拦截、独立验收标记、面板 override、任务续跑预算（达限 `task.failed` + `issue.blocked`、静默不计数、停意重发） |
| **未验证** | 面板新建抽屉/详情验收标准区块/验收卡的真实浏览器渲染与 CSS；老宿主对 `criteria` 第 6 参、`setCriteria`、`override` 的降级只用 stub 模拟；证据是自我报告，无法证明命令真的执行；`desktop` profile 未跑 |

*以下是先前记录，按日期看。*

**关系模型视图的真实宿主冒烟（2026-11-25，隔离 `DSH_HOME` + 临时 web profile，未碰用户的 `web`/`desktop`）**

`node scripts/host-smoke.mjs` **PASS 21/21**（新增 `relation views`）：`workbench/flows` 返回 **12 个状态（需求 7 + 子任务 5）、19 种事件、5 类触发器、5 类消费方、16 条设计迁移（需求 13 + 子任务 3）**。视图不再读事件日志或项目状态（`queries-flows.test.js` 用一个「一读就抛错」的 store 钉死）。设计迁移逐条由 `flows.test.js` 验证：合法（`ISSUE_TRANSITIONS` / `TASK_TRANSITIONS`）且用 `foldIssue` / `foldTask` 能复现目标状态。面板端两个视图、SVG 图、矩阵、旧宿主降级与过期响应由 `flows-tab.test.js` 覆盖；**没有**在真实浏览器里截图核对排版与窄屏横向滚动，这一项仍未验证。设计原文见 [`FLOWS.md`](FLOWS.md)。

**真实宿主冒烟（2026-11-22，隔离 `DSH_HOME` + 临时 web profile，未碰用户的 `web`/`desktop`）**

`node scripts/host-smoke.mjs`（20 项检查，零依赖）**PASS 20/20**，另做了一次手工冒烟；`dsh` 0.2.2-rc.5。

| 项目 | 结果 |
|---|---|
| 装配 | trace 走完 `apply → boot:open-store → ingress → tools → service → ready`，`ready:true` / `service:true`，无 `startup-*.log` |
| client 行 | `/plugins/events` 出现 `dsh-baton-loop` 与 rev |
| HTTP 入口 | 正确 HMAC → 202 + eventId；错误签名 → 401 `bad signature`；同 `x-request-id` 重投 → `duplicate:true` |
| 项目落盘 | `<workspace>/.baton/{issues,events,owner.lock}`；issue 文件 `version:1` + 记录，事件带 `dedupeKey` |
| 面板 | 侧栏 `Baton Loop · 工作台` 行 → `main` 整页 `.wb-panel` 渲染，无插件侧报错（手工无头 Chrome/CDP，未进脚本） |
| 热重载 / 禁用 / 恢复 | 改 profile 后 `status.dev` 当场生效、入口仍 202；`disabled:true` 时 SSE 行消失、status 不可用、宿主存活；恢复后回到 ready 并继续落盘。**未出现** `domain 'baton' is already open`、`active Service "workbench" is unavailable` |

冒烟当场发现并修掉的缺陷：全新 web profile 的 `workspaceRegistry.list()` 返回 `[]`，旧代码的 `listed ?? config.cwd` 不回退 → boot 成零项目 → 第一次 ingress 400 `unresolved workspace`（见硬约束 22，单测 + 冒烟 `cwd-only ingress` 双重回归）；宿主不公开 `descriptors` 时 `wire descriptor drift` 每次 boot 都告警，也已改成「空列表 = 无法比较，不告警」。

以下为更早的证据，不能推断新集成或迁移已验证。

已实测（真实宿主，`dsh` 0.2.2-rc.5，profile `wbprobe`，headless）：

- 插件在真实 Cordis 树里 ACTIVE，启动轨迹走完 `apply → store.open → ingress → tools → service → ready`；
- 工具注册成功（旧实现后增至 16 个：需求 create/assign/comment/submit/review/block/unblock/get/list、task dispatch/complete、bus emit/tail 和当时的角色工具；新公开名称为 `baton_bot_*`）；
- headless 下 `ingress.http = "unavailable"`（优雅降级，不是报错）；
- `service = true`：Typert Remote 服务在宿主里挂起来了。

旧实现曾单元测试（历史记录 **170 项全绿**，`npm test`，不代表本次集成已测试）：信封/去重/深度/claim/死信、决策链、闸门、投影、工具契约（16 个）、宿主机集成（stub ctx 驱动整个 apply）、原会话恢复、页面状态与侧栏交互、client 镜像契约、locale 双语对齐。新恢复逻辑和侧栏点击尚未在真实宿主及 GUI 验证。

已实测（真实宿主 + 真实浏览器，scratch profile `wbweb`，未碰用户的 `web` profile）：

- 侧栏 `sidebar.panellist` 出现「工作台」行，点开是 `main` 整页；`listIssues` / `getIssue` / `addComment` / `dispatchTask` 四个 Remote 往返全部成功；
- HTTP 入口 `POST /workbench/ingress/generic` 返回 202 + eventId，同 `x-request-id` 重投返回 `duplicate:true`，事件进入投影与面板决策日志；
- 派发到 fresh 会话真的建出 `session-wb-*` 并把唤醒消息投进 inbox（该 turn 因缺 provider/model 报错，随后改为从 `agentDefaultModel` 取默认模型）。

端到端验证（2026-11-20，scratch profile `wbverify`：`dsh-base` + `dsh-web-app` + `wb-probe`（假 LLM provider）+ `dsh-baton-loop`，模型走 `probe-fake`，无需 key）：

| 阶段 | 结果 |
|---|---|
| 启动 | 实例起在 :<port>，`config.agentDefaults` 生效 |
| GitHub 入口签名 | 正确签名 → 202 + eventId；错误签名 → 401 `bad signature` |
| fresh 派发 | 202 → 建出 `session-wb-*` → 唤醒消息进 inbox → turn 跑完（`turn/end {kind:'completed'}`，模型输出 `pong-from-probe`）|
| 出站通知 | `task.completed` → 本地 sink 收到 1 条 POST |
| 重启持久性 | 重启后 decision 数不变（3→3），历史不被重放成新唤醒 |

真实模型端到端（2026-11-21，用户的 `web` profile，:<port>，真 key、真模型）：

| 阶段 | 证据 |
|---|---|
| 建需求 | `POST /workbench/ingress/generic` `issue.created` → `e…45` |
| 指派 | `issue.assigned` → `e…46`，队列有空位 → `issue.started` `e…47` |
| 开局 | 新建 `session-wb-…<id>`，`preset standard -> …`（`mountPreset` 生效）|
| 干活 | 该会话真实 ReAct：`bash` 写 `/tmp/e2e-live/HELLO.md`（内容 `hello from workbench`）|
| 提交 | `baton_issue_submit` → `issue.submitted` `e…48` → `awaiting_acceptance` |
| 验收 | `issue.reviewed` accept → `e…49` → `accepted`、`acceptedBy=human`、无死信 |

三态建需求端到端（2026-11-21，scratch profile `wbe2e`：`web` profile clonefile 一份 + 隔离 `DSH_HOME`，全新 baton 库，不碰用户的 `web` profile；无头 Chrome + CDP 驱动）：

| 阶段 | 证据 |
|---|---|
| 面板 | 点侧栏行开 `main` 整页，刷新链路 9 个 Remote 全 200 |
| 抽屉 | 智能体下拉恰好三项：`'' 自动分配` / `'@none' 不分配（留在需求池）` / `steward 🧭 大总管` |
| 创建（不分配） | 选 `@none` 后创建成功，notice「需求已创建，留在需求池。」，无 `arguments-invalid`（5 参调用被宿主接受）|
| 落盘 | `listIssues` 返回 `autoAssign:false`、`state:'pool'`、`assignee:null`；同一宿主 `autoAssignRole='auto'`（本会认领给 steward）——说明 `pumpAssignments` 的跳过生效 |
| 详情 | 中性 callout「不自动分配：需求会留在需求池，直到你选一个智能体跟进。」 |

重启按钮端到端（2026-11-21，scratch profile `wbre`，同样隔离 `DSH_HOME`，无头 Chrome + CDP）：

| 阶段 | 证据 |
|---|---|
| 按钮出现 | 入口配置 `devMode: true` → `status.dev === true`，面板头部出现「重启 DSH」（title 写明行为）；未配置时按钮不渲染 |
| 点击 | 旧宿主进程 PID <pid> 退出，垫片等到端口释放后用同一命令行拉起新进程 PID <pid>（PPID 1，detached） |
| 页面自动回来 | 客户端轮询本机同源 `/`，新进程应答后 `location.reload()`；刷新后 `.wb-panel` 正常、头部无错误、`status.dev` 仍是 true |
| 已验证边界 | 新进程不再写原来的终端日志（`stdio: 'ignore'`）；垫片失败的回滚路径没有构造出来（要模拟端口永不被释放） |

**尚未验证（不要当成已完成）**：

- 桌面 App（`desktop` profile）里跑同一条链路：本次只在 `web` profile 验证；App 窗口的宿主如果被重启，会走 App 自己的 `fatal-recovery` 弹窗。
- 真实 GitHub webhook 的签名校验（本机用 generic 入口验证投递链路）。
- `workbench` domain 落盘后的跨重启持久性（本次每个场景都是冷启动一库，重启后没有重复验证）。
- 多实例（desktop + web 同时跑）会双写总线，v1 假定单实例。
- 面板渲染的**自动化**（脚本只覆盖 host 半；面板靠一次手工无头 Chrome）。
- 真实 LLM turn / `baton_issue_submit` → 验收闭环（本次只观察到 `preset standard -> session-wb-*`，没驱动模型）。
- 完整进程重启后的 `baton` 域持久性（冒烟只做插件热重载，不重启进程）。
- `config.strictStoragePath` 替代后端。
