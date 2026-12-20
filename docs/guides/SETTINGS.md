# 设置（全局 / 项目）

从 `AGENTS.md` 拆出（2026-11-27）。设置字段表、作用域与面板约定。

## 设置（全局 / 项目，2026-11-21）

面板的「设置」tab 编辑同一组旋钮，分两层：

- **全局**：`meta` 表的 `settingsGlobal` 键（键名不能带冒号——per-record 清洗器会把非法字符换成哈希后缀，读的时候按键前缀找不到）。启动时 `applyGlobalSettings()` 把它折进 `config`，所以预算/队列/心跳的读取点不用关心来源。
- **项目**：`<workspace>/.baton/settings.json`，保存项目覆盖字段，其余继承全局。旧 `.agents/baton-loop.json` 只作为离线迁移来源，不是新存储的实时备份或并行事实源。
- 外部更改、冲突与单文件写入边界见 [DATA-MODEL.md](DATA-MODEL.md) 的「存储位置与改名」；当前实现与自动化覆盖见 [VALIDATION.md](../contributing/VALIDATION.md) 最新条目。

字段与 scope（`settings.js` 的 `SETTINGS_FIELDS` 是唯一事实源）：

| 字段 | scope | 范围 |
|---|---|---|
| `autoAssignRole` | 全局 + 项目 | `auto`（第一个机器人）/ `none`（不认领）/ 机器人 id |
| `agentLoadDefault` | 全局 + 项目 | 1–20；新机器人保存时的默认并发（已保存的机器人以自己的 `load` 为准；兜底只对非机器人 assignee 生效） |
| `wakePreset` | 全局 + 项目 | 文本，≤200 |
| `reliveLimit` | 全局 + 项目 | 1–50 |
| `reliveCooldownMs` | 全局 + 项目 | 0–86400000 |
| `perIssueWakeBudget` | 全局 + 项目 | 1–1000；只拦并只统计自动唤醒；仅本地可信来源（`comment`/`workbench`/`panel`/`tool`/`dispatch`）的人类评论/验收/指派不占额度也不受预算拦截（`skipBudget`，其余闸门仍生效），外部 ingress（`github`/`generic`/未知 source）即使 payload 声称 human 也不豁免；重新指派或解除阻塞清零；agent/`external:*` 唤醒仍受预算限制 |
| `worktreeMode` | 全局 + 项目 | `off`（默认）/ `per-issue`：新需求开工时建独立 git worktree 的**默认值**，见 [`WORKTREE.md`](WORKTREE.md)；新建需求抽屉的「创建 worktree」复选框（`issue.created.useWorktree`，缺省跟随本设置）可按需求覆盖；设置页是下拉（选项来自 RPC 的 `options`） |
| `autoReviewer` | 全局 + 项目 | 文本；`''` / `none` = 关（默认），机器人 id = 提交后自动派审，见 [`REVIEW-NOTIFY.md`](REVIEW-NOTIFY.md)；设置页是机器人下拉，第一项「关闭」写 `none` |
| `mrReviewer` | 全局 + 项目 | 文本；`''` / `none` = 关（默认），机器人 id = 关联 MR 新提交时为新会话派只读代码审查，见 [`MR-LINK.md`](MR-LINK.md)；设置页是机器人下拉，第一项「关闭」写 `none`；与 `autoReviewer` 独立 |
| `mrWatch` | 全局 + 项目 | enum：`off`（默认）/ `auto` / `gh` / `glab` / `gt`。设置页是下拉（关闭 / 自动（按仓库 remote）/ GitHub（gh）/ GitLab（glab）/ Gitea（gt））：用本机已登录的 `gh` / `glab` / `gt` 自动发现 worktree 需求的 MR 与评论，默认每 60s 轮询，保存设置后立即 kick 扫描；需对应 CLI 已安装并登录；`auto` 读取全部 git remote 选 CLI（未知自建 host 按 gh→glab→gt 探测；多个 remote 指向不同已知 provider 时写 ambiguous 诊断并跳过该 workspace）；评论首扫只建基线、仅新评论 emit（分页每类最多 20×100 条）。详见 [`MR-LINK.md`](MR-LINK.md) §13 |
| `humanFinalAcceptance` | 全局 + 项目 | 布尔，默认 `true`：审查员通过只记机器初审，人终审；设置页勾选框 |
| `reviewerDifferentModel` | 全局 + 项目 | 布尔，默认 `false`：审查员与跟进会话模型相同或取不到时不派审；设置页勾选框 |
| `requireCiPass` | 全局 + 项目 | 布尔，默认 `false`；设置页勾选框：`true` 时提交与验收要求最新 CI 结论为成功（未收到结果也拦），面板人工跳过校验仍可放行，见 [`CI-LINK.md`](CI-LINK.md) |
| `maxDepth` | 仅全局 | 1–32 |
| `maxConcurrentWakes` | 仅全局 | 1–64；现在是真实并发 wake 窗口上限：wake 启动/followup 仍按事件 seq 顺序，settle（等 turn / `wakeFlushTimeoutMs`、flush、delivered 落盘）后台并发，最多此数在途 |
| `reliveSweepMs` | 仅全局 | 0–86400000，0 = 关心跳 |
| `devMode` | 仅全局 | 布尔；`true` 时面板头部出现「重启 DSH」（设置页可勾，profile 的 `config.devMode` 也认） |

消费点统一走 `knob(issue, key)`（项目层优先、否则 `config`）：`dispatch-loop.js` 的 `dispatch()` 读 `maxDepth`/`perIssueWakeBudget`（`maxConcurrentWakes` 读 `config`，仅全局）、`pumpQueues()` 的 `agentLoadDefault`、`createAgent()` 的 `wakePreset`、`reconcileStalled*()` 的 `reliveCooldownMs`/`reliveLimit`、`pumpAssignments()` 的 `autoAssignTarget(issue)`、`mr-watch.js` 的 `mrWatch`。**加新的按项目旋钮时把读取点改成 `knob()`，不要直接读 `config`。**

**面板字段（2026-11-30 起全部可见）**：`SETTINGS_FIELDS` 已没有 `panel: false` 的字段，`settings()` RPC 的 `fields` 带 `key/scope/kind/min/max/options`（`options` 是 enum 的取值，本轮新增）。`client.js` 里每个字段一行 `SETTINGS_TEXT[key] = [标签, 说明, 勾选文案?]`（键序即表单顺序，`SETTINGS_FORM_KEYS` 由它派生），控件由 `settingsControlKind(field)` 决定：`autoAssignRole` → `role`、`wakePreset` → `preset`、`autoReviewer` / `mrReviewer` → `reviewer`（机器人下拉 + 「关闭」= `none`；全局已经是关时选「关闭」写回全局值，不产生项目覆盖；已不存在的机器人 id 作为额外选项保留）、`kind: enum` → 原生 `<select>`（旧宿主不带 `options` 时退回文本框；`worktreeMode` 与 `mrWatch` 走这条）、`bool` → 勾选框（各自的勾选文案，不再共用「显示重启按钮」）、`int` → 数字框。`loop-panel.test.js` 钉死「每个字段都有标签与说明、控件类型」，并检查 `mrWatch` 五个选项的 en/zh 文案。
- **`keepUnlistedSettings()` 的语义**：保存请求里**没带**的键保留该层已存值（不再只限 `panel: false` 字段），**带了空串**仍表示清除。这样新面板总是带全量键、行为与以前一致；还没热更新的旧面板 bundle 不带新键，保存时也不会把文件里的 `autoReviewer` 等冲掉。加新字段时只需加 `SETTINGS_FIELDS` 一行和 `SETTINGS_TEXT` 一行（加上 en/zh 文案）。

**阶段定义不是设置字段**：按项目的多阶段流程放在 `<workspace>/.baton/stages.json`，不进 `SETTINGS_FIELDS`、没有全局层；面板在设置页的项目层用独立的阶段流程编辑器读写它（`stages` / `saveStages` RPC，带 revision 校验，文件非法时退回原文修复，见 [`STAGES.md`](STAGES.md)）。文件非法只让该项目回退到无阶段，不影响 `settings.json`。理由与格式见 [`STAGES.md`](STAGES.md)。`gate: reviewer` 未写 `reviewer` 时读本表的 `autoReviewer`（`knob()`）。

启动失败重试的三个旋钮（`startRetryLimit` / `startCooldownMs` / `startCooldownMaxMs`）**不在 `SETTINGS_FIELDS` 里**：它们描述本机怎么处理一次失败启动，不是需求的业务偏好，只认 profile `config`。

`mrWatchIntervalMs` 也**不在 `SETTINGS_FIELDS` 里**：MR 自动发现的轮询间隔，只认 profile `config`（默认 60000ms，下限 5000ms，非正数/非法值回退 60000），面板设置页不显示；`mrWatch` 本身则是上面的全局+项目 enum 字段。设置保存（全局或项目）后 `settings-api.js` 会可选调用 `mrWatch.kick()` 立即触发一次扫描，调用失败只写 trace、不影响保存。

- `reliveSweepMs` 默认 30s（`DEFAULTS` 里新增）；改成 0 时 `restartSweep()` 清掉 interval 不再起。心跳只在 `applyGlobalSettings()` 之后启动，否则存下来的间隔不会生效。
- `autoAssignRole` 的三态：`undefined` = 第一个机器人，`null` = 关闭，字符串 = 指定机器人 id。`normalizeSettings`/`applyGlobalSettings` 负责在 `'auto'`/`'none'` 与 `undefined`/`null` 之间翻译，别在别处再写一份。
- 契约：`settings(workspace)` 与 `saveSettings(scope, workspace, values, revision)` 两个 RPC；`values` 是 JSON 字符串，项目保存使用读取结果中的 revision，全局保存传空串。`wire.js` 与 `client.js` 镜像须逐字段一致；以集成后的 `wire.test.js` 验证，不以旧结果代替。
- 面板（2026-11-21 用户改版后）：作用域是**一层平铺的 tab**——第一个是「全局」，后面每个工作区一个 tab（`.wb-seg` 行，点哪个就 `loadSettings(remote,t,key)` 拉哪层），**不要再退回「两个按钮 + 项目下拉」**（用户原话：直接展开成一层 tab 页）。`state.settingsWorkspace` 是唯一的作用域来源（空串 = 全局），`settingsLayer` 字段已删。
- 表单每一项 = 标题 + 控件 + 一句说明（`SETTINGS_HELP` → `settingsHelp*` 文案，en/zh 两套）。**加字段必须同时加说明**：用户报过「除了标题什么都没有，看不懂」。
- `wakePreset` 是**原生单选框**（`<select>` 下拉，**不要用 radio / checkbox**——用户明确说「原生的 check box 太难用了」），选项来自宿主 `agentPresets.list()`（`settings()` 返回 `presets: [{id,name,description,broken}]`）；宿主没报告预设或值不在列表里时退回文本框/额外选项，不要当能力探测失败就报错。用户明确否掉了手填文本框。
- 项目层里被覆盖的字段显示「已覆盖」pill + ↺ 重置按钮：`settingsOverridden(global, project, key, draft)`（`core` 导出）判定「文件里有这个键 且 表单值仍与全局不同」；点 ↺ 把表单值写成全局值，保存时 diff 自然把该键从文件删掉，等于恢复继承。用户把值改回全局值时标记会自动消失，这是预期行为，不是没生效。
- 纯函数 `settingsFormValues(global, project, layer)` 与 `settingsWorkspaceKey(item)` 也挂在 `core` 上；`tabOf()` 是五个 tab（需求/事件/关系/机器人/设置）的唯一归一化入口（`readSelection`/`persistSelection`/`draftSignature` 都用它）。
- 空覆盖写入空 settings 对象，不删除文件；无法读取有效基线或遇到不支持字段时不得覆盖。当前路径的自动化覆盖见 [VALIDATION.md](../contributing/VALIDATION.md) 最新条目。
