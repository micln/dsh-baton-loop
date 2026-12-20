# 全页面视觉刷新（2026-12-19，分支 `feat/ui-refresh`）

> **状态：历史快照（2026-12-19）。** 本文只保留当时的交接记录，不代表现行行为；现行文档见 [docs/README.md](../README.md)，最新验证见 [VALIDATION.md](../contributing/VALIDATION.md)。

用户反馈「整个 UI 太丑」，要求按现代审美与交互风格优化整个 Baton 面板。这是一次**视觉与交互层**的改造：没有新增 RPC、没有改数据模型；唯一的行为改动是机器人页首次打开时自动选中第一个启用的机器人（原先是一个空的「新建机器人」草稿）。

## 改了什么

### 样式覆盖层（`client.styles.js`，604 → 780 行）

在模板字符串末尾追加了一整段 `/* ===== 2026-12-19 visual refresh ... */` **覆盖层**。**旧规则一字未删**：`typography.test.js` / `detail-head.test.js` / `quiet-row.test.js` / `quiet-panel.test.js` / `session-jump.test.js` / `tool-groups.test.js` 用字面量钉住了旧规则的写法。新层用同选择器或更高 specificity 的规则，靠源顺序覆盖。文件仍是 780 行 < 800 硬上限，但只剩 20 行余量：**下一次再加视觉规则要先合并/替换，不要再堆**。

面板级变量（挂在 `.wb-panel,.wb-backdrop,.wb-avatar-pop,.wb-avatar-card` 上，portal 根也有）：

| 变量 | 值 | 用途 |
|---|---|---|
| `--wb-wash` | `color-mix(in srgb, TEXT 6%, SURFACE)` | 浅底块：pill tab 轨道、分段控件轨道、统计 chip、标签、事件图标、设置勾选行、机器人「归属」卡 |
| `--wb-line` / `--wb-line-soft` | `TEXT` 的 11% / 7% | 卡片、输入框、表格的描边；头部/底部细分隔线 |
| `--wb-accent-soft` | `ACCENT` 8% + `SURFACE` | 选中行底色 |
| `--wb-ring` | `ACCENT` 22% | 所有输入框/搜索框的 3px focus ring |
| `--wb-shadow` | 1px 轻投影 + 30px 大半径负扩散 | 卡片 elevation |

**必须从 `TEXT` ink 派生 wash/line，不能从 `RAISED` 派生**：实测当前宿主浅色主题的 `--dsw-alias-bg-layer-1` 近乎白色，`color-mix(RAISED 55%, SURFACE)` 与底色分辨不出（抽屉顶部的提示框第一版因此看不见背景）。`color-mix(in srgb, TEXT …)` 在明暗主题都能给出正好可辨的浅底/细线。

### 各区域

- **头部**：`h2::before` 画一个圆角品牌块（`ACCENT` 渐变 + 闪电 SVG mask，无新 icon 常量）；标签改成 `.wb-tabs` 的浅色轨道 + 选中白色 pill（`box-shadow` 抬一层）；统计变一个小 chip；头部次级按钮（刷新/重启）变透明 ghost，主按钮保留实心。
- **工具栏**：搜索框/项目选择器 34px 高、10px 圆角；筛选 `.wb-seg` 同样是轨道 + 白色选中 pill；最近项目变透明 chip。
- **需求列表**：行 12px 圆角，hover 用宿主 `HOVER`；选中行 `--wb-accent-soft` 底 + `inset 3px 0 0 ACCENT` 左边条；标题 14/20 不变（测试要求），meta 行间距 6px。
- **需求详情**：标题 19/27、600；头部 18/24 padding；正文容器 `.wb-detail-scroll` 20/24 padding，`.wb-md` 最大 76ch；区块标题 12px 弱化；验收标准行变带描边的白卡（10px 圆角）；评论白卡 + 轻投影；空态图标放进圆角底块；`wb-composer` 有 focus-within 边框与 ring。
- **事件**：`.wb-evtable` 变圆角 14px、带描边的 ledger，表头 sticky 用 `--wb-wash`；行高 9px 上下 padding；展开详情的 payload 也换 wash 底。列宽/滚动结构不变。
- **关系**：图与表格卡片变白底带细描边圆角；行 padding 加到 9/12；关系模型/事件模型的列结构没动。
- **设置**：滚动区 24/28 padding，卡片最大 900px 居中、16px 圆角；字段网格 `minmax(230px,1fr)` 三列自适应、行列间距 16/22；字段名 13px/500；勾选型字段变整行浅底描边卡。
- **机器人**：卡片 20/22 padding、16px 圆角白底；「归属」+禁用从普通字段变成一块浅底 row；**「禁用此机器人」是纯 CSS 开关**（`appearance:none` 的 checkbox + `::after` 滑块，`:checked` 时 `ACCENT` 底、滑块 `translateX(15px)`）；列表底部「新建机器人」按钮变白底描边、38px 高；sticky 保存条加 `backdrop-filter` 半透明；工具勾选格 wash 底。
- **新建需求抽屉**：宽 560px、遮罩 `blur(4px)`、圆角 12px 的顶部提示块；字段多 1px 边线、统一 focus ring；头/脚 padding 18–24。
- **动效**：按钮/tab/seg/行/输入框/搜索框统一 150ms 过渡；`@media (prefers-reduced-motion:reduce)` 关掉过渡和抽屉滑入。
- **响应式**：沿用原先的 760px 断点，新增该断点下的 16px 侧距（头部/工具栏/详情/设置/事件/关系），窄栏仍按原 `@container` 规则收缩。

### 文案（`client.dicts.js`）

`roleHint`（中/英）从 200+ 字的实现说明压成两句用户向说明：机器人定义头像/提示词/并发/模型/权限，指派后开专属会话，提示词第一行是名册摘要。旧版关于「旧宿主回退、名册、工具收窄」的说明留在 README / `docs/guides/BOTS.md`。

### 行为：机器人页自动选中（`client.js` 7328 → 7336 行）

- 新增 `roleDraftOf(role, tools)`，列表点击与自动选中共用（原先点击处理器里内联拼的 draft 去掉，净增 5 行）。
- `refresh()` 在 `roles` 读回后，如果**当前 `roleId` 为空或不在名单里**、且 `roleDraft` 仍是「没动过的新建草稿」（`originalPolicy.id === ''`、name/prompt 为空、`toolsChanged !== true`），就选名单里第一个 `disabled !== true` 的机器人（都禁用则第一个），`roleId = bot.id`、`roleDraft = roleDraftOf(bot, tools)`。
- 用户已经输入内容的草稿、已保存的选中项都不会被替换（`ui-refresh.test.js` 第二条钉住）。
- `size-limit.test.js` 的 `LEGACY['client.js']` 由 7328 调到 **7336**（注释写明买的是哪 8 行）。

### 测试

- 新增 `ui-refresh.test.js`（3 条）：① 首个启用机器人被自动选中（`steward` 禁用时选中 `pm`，draft id/name/originalPolicy 对齐）；② 已输入的草稿不被自动选中覆盖；③ 覆盖层的设计 token、pill tab、品牌块 mask、选中行左侧 accent 边、统一 focus ring、禁用开关、设置 900px 卡片、reduced-motion 规则都还在。
- 全量 `npm test`：**master 上 944 tests / 944 pass / 0 skipped / 0 fail**（上一版 941/933/8）。worktree 没有 node_modules，`service.test.js` 的 8 条依赖 Typert peer 的用例会 skip（worktree 里的数字是 936 pass / 8 skipped）；合并后在主仓重跑才是完整结果。
- 顺手修了上一轮 project-bots 遗留的一条过期断言：`service.test.js` 的 `bot RPC wrappers preserve the existing role registry and bindings` 仍期望 8 参 `botSave` 的旧返回（没有 `disabled`/`scope`/`workspace`）；主仓有 Typert peer 时它会真正执行并失败。预期对象补上 `disabled: false, scope: 'global', workspace: ''`，不改实现。
- 侧重样式断言的文件全绿：`typography`、`detail-head`、`quiet-panel`、`quiet-row`、`session-jump`、`tool-groups`、`wire-misc`、`size-limit`。

## 视觉核对（真实宿主 + headless Chrome）

检查时桌面会话被锁（`cua.getCapabilities().sessionLocked === true`，ego-browser 的 `Page.captureScreenshot` 15s 超时），改用 **headless Chrome + CDP**（一次性脚本在 `.build/`，未入库）加载真实宿主页面截图；宿主是 `dsh-baton-loop` 的 `feat/ui-refresh` 工作树，隔离 `DSH_HOME` + 临时 web profile，数据通过 workbench RPC 种子（7 条需求、评论、6 个 seed bot、默认设置）。

- 已看过：1512×873 下的需求列表、需求详情、事件、关系、机器人（自动选中大总管 + 新 roleHint）、设置、新建需求抽屉、机器人编辑滚动；1100×820、820×820、660×780 下需求详情（`document.documentElement.scrollWidth === innerWidth`，无横向溢出）。
- 计算样式核对（Chrome 实测）：选中 tab 30px 高、白底 + 双层 shadow；选中行背景 `color(srgb .925 .925 .926)`、`inset 3px 0 0 #0f1115`（宿主浅色主题的 brand primary 是近黑色，所以主按钮/边条是黑色，暗色主题由 host token 给其它颜色）；抽屉提示块 padding 10/12、圆角 10。
- 暗色：只在 `.wb-panel` 上 inline 覆盖 `--dsw-*` token（宿主题外壳仍是浅色），确认 whiten 卡片文字可读、wash/线上色正确；**这不是宿主真实暗色主题的完整验证**。
- **未验证**：解锁后的真实浏览器 hover/focus/抽屉滑入/切换动画目视（只有 computed style 与截图静态状态）；真实宿主里点保存/删除/禁用；真实 `host-smoke` 未跑（已知 `/plugins/events` 404 基线）。
- 宿主会把 client chunk 缓存在进程里：**改 `client.styles.js` / `client.dicts.js` / `client.js` 后要重启宿主**才看得到新版本（浏览器刷新不够）。本次曾因此把未转义撇号的旧 `client.dicts.js`（我改文案时引入、随即已修）发给浏览器，页面 SyntaxError；重启后恢复。`dsh plugin add` 的副本/缓存以启动时为准。

## 未做 / 可继续

- 没有改任何 RPC、事件、数据形状；旧宿主降级不变。
- 没有引入新字体或外部资源（仍用 `--dsw-font-family` 和 ladder：10/12/14/16/18/19）。
- 未抽 `DESIGN.md`：设计 token 说明写在 `docs/guides/PANEL-CLIENT.md` 的「视觉刷新层」一节。
- `client.styles.js` 只剩 20 行余量；如还要大改视觉，先考虑合并/删旧规则，或另起样式 chunk（目前没有）。
