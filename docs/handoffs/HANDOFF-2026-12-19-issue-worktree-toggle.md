# 2026-12-19 新建需求可选 worktree（逐需求覆盖）

> **状态：历史快照（2026-12-19）。** 本文只保留当时的交接记录，不代表现行行为；现行文档见 [docs/README.md](../README.md)，最新验证见 [VALIDATION.md](../contributing/VALIDATION.md)。

## 需求

新建需求时要能勾选是否创建 worktree；不勾选就直接在所属工作区的当前分支工作。原有 `worktreeMode`（全局 / 项目：`off` / `per-issue`）继续作为默认值。

## 实现

### 数据与开工

- `issue.created` 新增可选布尔 `useWorktree`（只有显式给布尔才写；老事件形状不变）。`issue.js` 的 `foldIssue` 把它折叠到需求顶层 `useWorktree`；`project-files.js` 的 `validateRecord` 接受该可选布尔字段。
- `worktree.js` 的 `prepare(issue)`：`typeof issue.useWorktree === 'boolean'` 时用该值，否则回退 `knob(issue, 'worktreeMode') === 'per-issue'`。`false` 直接 `return undefined`（零 git 调用、不写 `issue.worktree`、唤醒文案无 worktree 段），`true` 在设置 `off` 时也建。清理、合入、PR/MR 流程不变（只看 `issue.worktree`）。
- `baton_issue_get` 回显 `useWorktree`（未记录为 `null`）。

### 写入口

- `commands-api.createIssue({ ..., useWorktree })`：只有布尔才写进 payload；`service.createIssue(title, body, workspace, assignee, autoAssign, criteria, useWorktree)` 是第 7 参，未传/非布尔不写。
- `wire.js` 与 `client.js` 的 `WORKBENCH_SPEC` 同时给 `createIssue` 加第 7 个参数 `useWorktree`（BOOLEAN），双写一致。
- 工具：`baton_issue_create` 新增可选布尔 `worktree`，映射为 payload 的 `useWorktree`；MCP `issue_create` 共用 schema。
- 查询：`queries.workspaceOptions()` 每项带有效 `worktreeMode`（注册表分支、无注册表回退分支、issue-only extras 三处）。`createQueries` 新增依赖 `worktreeModeForWorkspace(path)`，`index.js` 传 `path => knob({ workspacePath: path }, 'worktreeMode')`（项目层覆盖全局）。

### 面板

- `client.js` 新纯函数（`core` 导出）：`composeWorktreeDefault(state)`（从 `workspaceOptions` 读所选工作区有效 `worktreeMode`，`'per-issue'` → true，`'off'` → false，没有该项/字段 → undefined）、`composeWorktreeChoice(state)`（显式 `newWorktree` 优先，否则默认；默认 undefined 时返回 undefined）、`staleWorktreeSignature(error)`（`arguments-invalid` 且提到 `useWorktree`）。
- `ComposeCard` 在工作区下拉之后渲染 `.wb-check` 复选框（`composeFieldWorktree` / `composeWorktreeHint` 词典键，en/zh 都有）。只有 `composeWorktreeDefault(state) !== undefined` 才显示——旧宿主没有 `worktreeMode` 字段时不显示复选框、继续 6 参调用。
- 状态：`state.newWorktree`（`boolean | undefined`）；打开抽屉/关闭/创建成功后设回 undefined；切换工作区也设回 undefined（重新跟随新工作区默认）；显式勾选/取消写布尔。`COMPOSE_KEY` 草稿只在显式布尔时写 `worktree`，`readCompose` 没有该字段时不返回键（保持旧 deepEqual 形状）；`draftSignature` 与 `persistDraftState` 的比较包含 `newWorktree`。
- `submitCompose`：`composeWorktreeChoice(state)` 为 undefined 走旧 6 参逻辑；否则先 7 参，`staleWorktreeSignature` 命中时若取值等于 `composeWorktreeDefault(state)` 才退回 6 参（旧宿主本来就按项目设置决定，结果一致），否则 `composeHeldNeedsRestart` 保留抽屉打开。原有 `autoAssign`/`criteria` 的 6→5→4 参降级保持不变。
- `composeHeldNeedsRestart` 文案改成通用表述（不再只提「留在需求池」「另外两项」）。

### 文档

README.md / README.zh.md（工具表、建单入口、worktree 章节）、`docs/guides/WORKTREE.md`（新增「逐需求开关」）、`docs/guides/SETTINGS.md`、`docs/guides/PANEL-CLIENT.md`、`docs/contributing/HARD-CONSTRAINTS.md`（新增「逐需求 worktree 选择」）、`docs/contributing/VALIDATION.md`、`AGENTS.md` 索引与验证状态。

## 改动文件

服务端：`issue.js`、`project-files.js`、`worktree.js`、`commands-api.js`、`service.js`、`wire.js`、`queries.js`、`index.js`、`tools.js`、`tools-issue.js`。
客户端：`client.js`（7244 → 7328 行，`size-limit.test.js` LEGACY 同步）、`client.dicts.js`。
测试：`worktree.test.js`、`plugin-worktree.test.js`、`issue.test.js`、`wire-criteria.test.js`、`wire-refresh-compose.test.js`、`compose-drawer.test.js`、`wire-panel-state.test.js`、`size-limit.test.js`。

## 验证

- 全量 `npm test`：**941 tests / 933 pass / 8 skipped / 0 fail**（基线 931/923/8，新增 10 个测试）。
  - `worktree.test.js` +2：`useWorktree: true` 在 `mode: off` 下建；`useWorktree: false` 在 `mode: per-issue` 下零 git 调用、无 `lastWorktree`。
  - `plugin-worktree.test.js` +3（真实 git）：工具 `worktree: true` 在项目设置 off 下建 worktree；`worktree: false` 在 per-issue 项目下不建、仍留在当前分支（分支名前后相同、无 `.baton/worktrees`、spy 无 git 调用、唤醒无 worktree）；`api.createIssue({ useWorktree })` 双向选择落盘 + `workspaceOptions` 项带 `worktreeMode: 'per-issue'`。
  - `issue.test.js` +1：`useWorktree` true/false 折叠，缺省不出现键。
  - `wire-criteria.test.js`：`createIssue` 参数表更新为 7 项，断言 criteria 为倒数第二个、`useWorktree` 为 boolean。
  - `wire-refresh-compose.test.js` +3：默认值/显式值 helper；7 参真实传值；旧宿主（stub `arguments-invalid ... useWorktree`）默认值降级 6 参、显式偏离时 `composeHeldNeedsRestart` 且保持抽屉。
  - `compose-drawer.test.js` +1：复选框显示/不显示、per-issue 默认勾选、off 默认不勾、显式切换、旧选项无字段时隐藏。
  - `wire-panel-state.test.js`：草稿 `worktree: false/true` 往返，缺省不写键。
- `npm pack --dry-run`：66 files（未新增运行时文件；仅改既有文件）。
- **未验证**：真实宿主浏览器里手动点复选框并创建（只有 stub React 树 + 离线 RPC 测试）；旧宿主降级只用 stub 模拟 gateway 拒绝，没在真实旧 host 半上跑；`node scripts/host-smoke.mjs` 未跑（已知当前宿主基线 `/plugins/events` 404）。

## 坑 / 注意

- `workspaceOptions` 的 `worktreeMode` 是有效值（项目层覆盖全局），由 `knob` 计算，不要从 `settings().global` 单读。
- `readCompose` 不能无条件返回 `worktree: undefined` 键，否则 `wire-panel-state.test.js` 的旧 deepEqual 失败。
- 旧宿主降级只在「选择 == 当前工作区默认」时安全；显式偏离默认必须 hold（`composeHeldNeedsRestart`），不能静默按旧宿主项目设置创建。
- `baton_issue_create` 的 `worktree` 传 `false` 必须被识别为布尔（不要写 `if (args.worktree)`），否则 `false` 会回退到设置默认。
