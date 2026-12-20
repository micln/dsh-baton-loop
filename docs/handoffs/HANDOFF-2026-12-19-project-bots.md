# HANDOFF 2026-12-19 — 项目级机器人、禁用与研发小队预设

> **状态：历史快照（2026-12-19）。** 本文只保留当时的交接记录，不代表现行行为；现行文档见 [docs/README.md](../README.md)，最新验证见 [VALIDATION.md](../contributing/VALIDATION.md)。

按用户要求，把机器人从「只有全局、没有新建入口、不能停用」推进到完整的一版：

1. **ID 只读就不占整行**：`RoleBody` 的 id 输入框删掉，改为 hero 里显示名下方的一行只读小字 `.wb-role-idline`（`<code>`，`title=roleIdHint`，可选中复制）。
2. **「新建机器人」按钮挪到机器人列表下面**：从 `RoleBody` 操作条移到 roles tab 列表列底部 `.wb-role-listfoot`（sticky，`.wb-btn.wb-role-new`），列表为空时也在。
3. **首次安装预置研发小队**：`seedRoles()` 6 个全局机器人：`steward` 大总管 🧭(load 3)、`pm` 产品经理 🧩、`architect` 架构师 🏗、`developer` 开发工程师 🛠、`tester` 测试工程师 🧪、`verifier` 审查员 🔍（其余 load 2）。seed id 避开 `dev`/`reviewer` 等宿主常见预设名（机器人优先于同名 preset）。
4. **每个机器人可禁用**：`disabled: true`；禁用后不进名册和 `baton_bot_list`、不能指派新工作、不再开始新会话（已在进行的会话继续）；取消勾选恢复。
5. **新建时选全局还是项目级**：新草稿显示归属下拉（系统全局 / 某个已注册项目）；创建后只读显示归属 pill。
6. **列表标识归属**：每行加 `全局` 或 `项目 · <项目名>` pill，以及 `已禁用` pill；禁用行名变灰。
7. **项目级存项目 `.baton`**：`<workspace>/.baton/bots.json`（`{version:1,bots:[…]}`），随项目共享；`bot-store.js` 走锁 + sha256 revision + 备份 + 临时文件原子替换 + 回读。

## 数据层

- 新文件 `bot-store.js`（241 行，已进 `package.json` files；`npm pack` 66 files）：`readProjectBots(workspacePath)` → `{path,exists,bots,revision,error}`；`writeProjectBots(workspacePath, bots, expectedRevision)`；严格校验（version 1、bot 字段类型、重复 id、256 KiB 上限），坏文件 `read` 返回 error 和空 bots；`write` 拒绝过期 revision。
- `projects.js` 的 `refreshProjects()` 读 `project.bots = readProjectBots(path)`；坏文件**不**让整个项目不可用（只写 `runtime.status.lastRoleError`，不加进 `errors` 数组）。
- `roles.js`：`listRoles()` = 全局 + 所有项目机器人（每条带 `scope`/`workspaceId`/`workspaceTitle`/`workspacePath`；项目机器人文件里**不存**这些字段）；`getRole(id)` 先全局再项目；`saveRole(input)` 支持 `scope:'project'|'global'` + `workspace`（用注入的 `workspaceFor=settingsWorkspace` 解析成 `{id,title,path}`）；`deleteRole(id)` 会找项目文件删；跨 scope/项目重复 id 拒绝（生成的 8 位 id 让碰撞几乎不可能，但手工/agent 传 id 仍要防）。
- `normalizeRole` 带 `disabled: role.disabled === true`。`botRosterText` 过滤 disabled。
- 注入：`index.js createRoles({ ..., refreshProjects, workspaceFor: settingsWorkspace })`；`autoAssignTarget` 跳过 disabled 配置并回退第一个启用机器人。

## 禁用语义（检查点）

- `baton_bot_list` 过滤；`settings-api` 的 `roles` 选项过滤（reviewer / autoAssign 下拉）；`autoAssignTarget` 跳过。
- 指派拒绝：`commands-api.assignIssue` / `createIssue`、`tools.js` 的 `baton_issue_create`、`commands-api.dispatchTask`（`bot is disabled: <id>`）。
- `queue.pumpQueues`：disabled 机器人 `continue`，不为它开始新会话（ready 需求等启用后再起）。
- `stages.js`：handoff / reviewer 引用禁用机器人报错；`startStage` 返回 `disabled:true`，queue 自动阻塞并写明「已被禁用」。
- `auto-review.js` / `mr-link.js`：禁用 reviewer 时跳过审查，reason `reviewer-disabled`。
- 不禁：`getRole`、`bindRole`（`baton_bot_bind` 仍可手动绑定）、已在进行会话的唤醒。

## RPC / wire

- `botSave` / `roleSave` 在 `mcp, skills` 后追加 `disabled`(BOOLEAN)、`scope`(STRING)、`workspace`(STRING) → **13 参**。`wire.js` 与 `client.js` 的 `WORKBENCH_SPEC` 同步（`wire-contract.test.js` 断言 `.slice(-5)`）。
- `service.roleSave(id,name,prompt,allow,deny,model,load,avatar,mcp,skills,disabled,scope,workspace)`：缺省 `false/global/''`（10 参旧调用得到全局启用机器人）。
- `baton_bot_save` 加可选 `disabled` 布尔；**工具没有 scope/workspace 参数**，agent 经工具创建的机器人仍是全局。`baton_bot_list` 只列启用机器人，带 `scope`/`workspaceTitle`。
- client `save()` 先发 13 参；旧宿主 `arguments-invalid`：
  - `staleScopeSignature`（提到 disabled/scope/workspace）或 `staleAccessSignature`（提到 mcp/skills）；
  - **先**判 `roleScopeChanged(draft)`（disabled true / scope project / workspace 非空）→ 报 `roleScopeNeedsRestart` 不退回（8 参宿主会先报 mcp，所以 scope 判断在 access 判断之前）；
  - 否则 10 参（scope stale）或 8 参（access stale）降级；再遇 access stale 且 access 改了 → `roleAccessNeedsRestart`。

## 面板

- 新建按钮：roles tab 列表列底部 `.wb-role-listfoot`（sticky `bottom:-14px`）/ `.wb-btn.wb-role-new`；不在 `RoleBody` 操作条里。
- id：`.wb-role-idline` 里的 `<span class="wb-role-id-label">` + `<code class="wb-role-id-value">`（`user-select:all`，`title=roleIdHint`）；hero 只剩 name 一个 input。
- `.wb-role-attrs`：新草稿 `.wb-role-scope-select`（`''` = 系统全局，其余 `projectKey(workspace)`，显示 `项目 · projectTitle`；只列 `id` 非空的 `workspaceOptions`——issue-only bucket 不是可回读项目，不提供）；已有 `.wb-role-scope-read` + pill（归属创建后不可改，`roleScopeFixedHint`）。`.wb-role-disabled` checkbox（**故意不用 `wb-check`**，工具测试按 `.wb-check` 计数）。`onChange` 用一次 `change({scope, workspace})`，不要两次 `set`（旧 draft 闭包会互相覆盖）。
- 列表：行 `data-disabled`；`.wb-role-pill-scope`（`roleGlobal` / `roleProject · projectTitle`）、`.wb-role-pill-off`（`roleDisabledOn`）；禁用行名变灰。
- 草稿：`roleDraftPolicy` 带 `scope`/`workspace`/`disabled`；`readRoleDraft`/`persistRoleDraft` 持久化；空草稿闸门放行 `scope === 'project'` 或 `disabled === true`；`roleWorkspaceKey(role)` = workspaceId 或 workspacePath。
- 指派下拉过滤 disabled：ComposeCard 的 `roles`、IssueRow 快捷指派、详情 More 的 `state.roles`。
- 字典新增 `roleScope*`/`roleGlobal`/`roleProject`/`roleDisabled*`/`roleWorkspaceRequired`/`roleScopeNeedsRestart`，`roleId` 改为 `id`。
- 样式：`.wb-role-idline`/`.wb-role-id-label`/`.wb-role-id-value`、`.wb-role-attrs`、`.wb-role-listfoot`、`.wb-role-pill-off`、`.wb-row[data-disabled=true] .wb-role-name`。

## 关键文件

- 运行时：`bot-store.js`（新）、`roles.js`、`projects.js`、`index.js`、`commands-api.js`、`queue.js`、`tools.js`、`stages.js`、`settings-api.js`、`auto-review.js`、`mr-link.js`、`service.js`、`wire.js`、`package.json`
- client：`client.js`、`client.dicts.js`、`client.styles.js`
- 测试：`project-bots.test.js`（新 4 个）、`tool-groups.test.js`（+2 改 2）、`wire-contract.test.js`、`wire-panel-state.test.js`、`service.test.js`、`plugin-roles-wake.test.js`、`size-limit.test.js`
- 额度：`client.js` 7244（LEGACY 从 7138 上调，一次）；`client.styles.js` 603 行（<800）
- 文档：README 双语、`docs/guides/BOTS.md`、`docs/guides/DATA-MODEL.md`、`docs/guides/PANEL-CLIENT.md`、`docs/contributing/HARD-CONSTRAINTS.md`、`docs/contributing/VALIDATION.md`

## 验证（2026-12-19 实测）

- `npm test`：**931 tests / 923 pass / 8 skipped / 0 fail**（上一版 924/916/8，+7 新测试）。
- `npm pack --dry-run`：66 files（新增 `bot-store.js`）。
- 临时目录里的 `bot-store` 往返、revision 拒绝、坏文件、重复 id、字段校验均由 `project-bots.test.js` 走真实 fs。
- 插件级（boot 夹具）验证：项目级保存落到 `.baton/bots.json`、列表带 scope、跨项目/跨 scope id 冲突拒绝、删除清空、项目机器人可被指派；禁用后 `baton_bot_list` 隐藏、名册不列、`baton_issue_create`/`assign` 拒绝、恢复后重新出现；fresh install 的 6 人 seed 顺序/名称/摘要。

## 未验证 / 已知边界

- **真实宿主浏览器的完整点击**（新建 → 选项目 → 保存 → 刷新列表 → 禁用 → 重新指派）没有跑；UI 只有 stub React 的树测试、`WorkbenchPage` 渲染测试。`host-smoke` 未跑，仍是已知的 `/plugins/events` 404 基线。
- **项目级只面向有注册表 id 的工作区**：scope 下拉只列 `workspaceOptions` 里 `id` 非空的项；issue-only bucket（id null）和 headless 无 registry 的 `workspaces()` 兜底不提供项目归属，只能建全局机器人。`workspaceFor=settingsWorkspace` 本身也接受目录路径，但面板不提供。
- **项目级不是强隔离**：`listRoles()`/`getRole()` 是全局+全项目一个注册表，任何项目的 issue 都可以指派任意项目机器人；scope 只决定存储位置、归属展示和删除/保存目标。名册会列出其他项目的启用机器人。没有按项目过滤。
- **外部改 `.baton/bots.json` 的即时刷新**：面板的 `roles` RPC 不会主动 `refreshProjects`，要等下一次 refresh/pump；没有文件 watch。
- **禁用不打断在进行的会话**：已绑定的会话继续收到 waking 事件；禁用只挡新会话/新指派/新名册。想立刻停下要手动处理会话。
- **seed 是补缺式**：每次启动会把缺失的 seed（含本次新增的 pm/architect/developer/tester）补进已有安装；用户改过的 prompt 不会被覆盖，但删除某个 seed 机器人后下次启动会回来（原有行为）。
- `baton_bot_save` 工具仍不能建项目级机器人 / 不能指定归属；`baton_bot_bind` 仍可绑定禁用机器人（手动会话）。
- 并发：`writeProjectBots` 的 revision/锁沿用 settings/stage-store 的协议，只协调遵守协议的合作写入者；外部编辑器/Git 竞态不排除。桌面 profile、真实 LLM 分工、多窗口同时新建/禁用未测。
