# dsh-baton-loop（Baton）

**你的超级工作台，何必只能是个对话框？**

需求像接力棒：交出去、再交回来验收。为 DeepSeek Harness 的 agent 补上「谁该被唤醒、谁在等结果」这一层：持久事件总线、带评论流的 GitHub 式 issue、以及显式的唤醒决策。

项目数据默认存放在 `.baton/`：版本化状态文件是事实源，单文件写入带锁且原子替换，失败会报告而不会覆盖上一次有效快照。自动化测试覆盖状态、恢复和迁移路径；真实宿主验证与实际迁移旧数据仍取决于你的环境（见「状态」）。

[English](README.md) | 中文

DSH 已经知道怎么在会话里跑一个 agent，但不知道**什么事件该唤醒它**、**谁在等结果**。这个插件补的就是中间那层：

- **入口从不直接唤醒。** webhook、脚本、人的评论都只变成一条总线事件，到此为止。
- **由消费者决定。** 订阅规则和 issue 自己的会话决定这条事件是否唤醒 agent、唤醒哪个会话、用什么 preset。每个决策都会落库，包括「谁都没唤醒」的那些。
- **issue 比会话活得久。** issue 把人和 agent 的评论收在同一条有序流里；task 是推动它前进的派发记录。

## 提供什么

| 面 | 作用 |
|---|---|
| `baton_issue_create` | 建 issue：标题、正文、标签、**验收标准**、可选主会话、可选所属项目、可选 `assignee`、可选布尔 `worktree`。trim 后非空的 assignee 会在创建后追加 `issue.assigned`，让需求离开需求池、进入队列并按该机器人/预设唤醒；空白或缺省保持旧的留池行为。`worktree: true` 开工时建独立 worktree，`worktree: false` 在当前分支工作，缺省则跟随项目 `worktreeMode` 设置。 |
| `baton_issue_comment` | 在 issue 下评论，可顺带改状态、标签、负责人。 |
| `baton_issue_get` / `baton_issue_list` | 读单个 issue（含 worktree、负责会话、工作区、阶段定义与可游标翻页的评论流），或按项目、状态、标签列 issue。 |
| `baton_issue_submit` / `baton_issue_review` / `baton_issue_block` | 提交验收（带证据）、通过或打回、报告阻塞。 |
| `baton_progress_update` | 记录需求进度：试过什么、卡在哪、下一步（可附备注）；不唤醒、不改状态，`baton_issue_get` 读回。 |
| `baton_task_dispatch` | 派任务：复用某个会话，或按宿主预设 / 机器人 id 开新会话（机器人 id 用默认预设，并套用它的提示词与工具策略）。 |
| `baton_task_complete` | 结束任务；完成结果回到派发它的会话。 |
| `baton_bus_emit` / `baton_bus_tail` | 往总线发外部/自定义事件 / 读最新事件。内置生命周期事件类型会被拒绝；请用对应 issue/task 工具，让闸门、证据与来源校验生效。 |
| issue 看板 | 壳里的整页（`main` 面板），侧栏一行进入：issue 列表、Markdown 正文、评论与唤醒决策合并的活动流、置底评论框。 |
| HTTP 入口 | `POST /workbench/ingress/generic`、`POST /workbench/ingress/github`（可选 HMAC；请求体上限 256 KiB，超限返回 413）。 |
| MCP 端点 | `POST /mcp`（Streamable HTTP MCP，Bearer token，默认关闭；MCP 工具名不带前缀，见 [`docs/MCP.md`](docs/MCP.md)）。 |

面板、HTTP 入口与 MCP 端点需要带 web server 的宿主（`web` / `desktop` profile）。headless profile 下面板不出现，总线、工具、存储照常工作——插件按「装到哪都能跑、缺能力就安静降级」写的。

issue 工具使用现行状态机：`pool`、`ready`、`in_progress`、`blocked`、`awaiting_acceptance`、`accepted`、`closed`。`baton_issue_list` 与 `baton_issue_comment` 也接受旧别名 `open`（→ `pool`）和 `done`（→ `accepted`）；存储里的状态始终是现行名称。`baton_issue_unblock` 与面板解除阻塞一样会重置需求的自动唤醒预算。

看板是壳里的整页，不是浮层抽屉：插件注册一个 `main` 面板和一行 `sidebar.panellist`（同一个 id），点这行就在中间栏打开，和宿主自带的「插件」页并列。给 URL 加 `?wbdebug=1` 可以看到 client 半卡在哪一步。

### 项目

issue 归属「它要做的项目（DSH 工作区）」：工具拿会话 cwd 去工作区注册表里解析，取**最深**匹配的那一个。在面板里建单时直接指定工作区，跟进会话从该目录开工。未注册的目录也可以成为独立项目分组。

会话在侧栏里也跟着项目走。宿主只在建会话那一刻被明确告知时才分组，所以插件把自己开的会话挂到 cwd 所属的工作区，并把更早的会话补挂上去。只做**精确路径**匹配：在子目录里开的会话不会被顺手注册成新工作区。补挂分小批进行（`workspaceSyncBatch`），并按 `workspaceSyncMs` 周期重跑，已经欠了几百条归属的机器几分钟内补齐，而不是一次性全挂。

面板把项目切换放在状态筛选同一行的右端：最近用过的 3 个项目常驻成按钮，点一次就切；
鼠标移到项目控件上就展开完整列表（`全部项目 · 7`、`dsh-suite · 3`、`未归属 · 2`），
再点一次即选中。面板侧（`listIssues(limit, workspace)`、`workspaces()`）和 `baton_issue_list({ workspace })`
都按它过滤，`baton_issue_create({ workspace })` 可以故意把 issue 归到别的项目。
选中的项目会记住，刷新后行内仍不重复显示项目名，而不是悄悄退回「全部项目」。

### 项目数据与共享

集成将版本化 JSON 记录保存在各项目中：`.baton/issues/<id>.json` 和 `.baton/tasks/<id>.json` 保存当前业务状态；`.baton/events/<id>.json` 保存事件历史；`.baton/settings.json` 保存项目覆盖设置。**状态文件是事实源**，事件历史不用于重建状态或唤醒 agent；外部编辑不补造事件。共享事件标识不同于本机总线序号。

项目数据可以通过 Git 交换，但 Git 不是协调服务。只同步部分相关状态与事件文件并不安全，应一起审查和同步项目数据。目标运行时会重读外部新增和修改，按状态规则处理；删除后停止跟踪和安排新工作，不会终止既有会话。非法 JSON 或冲突标记应报错，不覆盖最后有效快照；无法确认有效状态时停止执行。Git 冲突由用户解决。锁、备份、原子替换和写后校验只作用于单文件，不构成多文件事务。锁只协调遵守协议的写入者：编辑器或 Git 可能在检查与替换之间发生竞态。手工编辑和执行 Git 操作期间应暂停项目写入；操作失败可能留下部分变更，需要检查和恢复。

项目文件更新可能在 `.baton/` 内留下备份，其中可能包含旧的敏感内容；锁文件和临时文件也可能出现在其中。迁移后的历史事件可能在 payload 或 subject 中保留旧机器路径。通过 Git 共享前应审查项目文件的隐私内容，并按需忽略备份、锁和临时文件；不要删除恢复所需的数据。

完整宿主会话、本机游标、租约、去重及其他运行态留在本机；共享项目文件不会转移会话，也不协调多台机器。会话来源标识可能包含 `user@hostname#agentName`，可能随 Git 公开，且不是安全身份。引用的会话不可用时应检查来源并遵循现有恢复策略，不要假定会自动新建替代会话。

### 迁移

从旧本地存储和 `.agents/baton-loop.json` 迁移的目标是离线单次操作，不是启动时自动转换或长期新旧格式并用。**集成和迁移仍在审核，不能把下面的步骤当成已经验证可用于生产的迁移方案。** 制定计划或应用前，停止新旧全部写入者及 Git 同步。旧版不遵守锁或切换标记，切换后不要重启旧版。保留旧数据，确认项目归属，核对数量、内容和关联。全局机器人、全局设置和本机运行态留在原存储域。

旧域（`baton`、`workbench`）由精简脚本 `migrate-lean.mjs` 离线一次性导入（先停止所有加载本插件的 DSH 实例）。无法归属到所选项目的记录（其他项目、无 issue 的 task、无法归属的事件）会被跳过并计数，不强行迁移；同 ID issue 冲突时取 `updatedAt` 较新者。写入前把来源复制为 `<source>.pre-project-<时间戳>`；已存在的项目文件不会被覆盖。

```sh
node migrate-lean.mjs --project <项目绝对路径> --source <域目录> [--source <域目录> ...] --domain <宿主 baton 域目录>   # dry-run
# 加 --apply 才写入 .baton/{issues,tasks,events}，并在 --domain 下写切换标记（meta/projectStorageV1）
```

早先的严格版 `migration.js` / `strict-import.js` 是未完成草稿，当前不使用，也不随 npm 包发布；`migrate-lean.mjs` 已包含在包内。

## 面板怎么用（一分钟）

侧栏入口和「插件」「插件市场」并列。标题、标签页和操作共用一行，空间不足时自动换行。界面用一套跟随宿主明暗主题的中性设计：分段式标签导航、统一焦点环的圆角输入框、选中行左侧的强调边、卡片化的设置页；机器人页首次打开会选中第一个启用的机器人，「禁用此机器人」是一个开关。需求页分左右两栏：

- **左边是 issue 列表。** 第一行整行留给标题（最多两行）；第二行从负责人头像开始（未指派时是悬停/聚焦才出现的指派入口），随后是状态、评论数、唤醒次数和标签。ID 和指派入口默认隐藏：鼠标悬停在行上（或键盘聚焦）才在第二行末尾显示 ID，再悬停到 ID 上才高亮可点击；触屏设备始终显示这些控件。顶部分段控件按状态筛选，除「已验收」外每个状态右侧都显示当前项目里该状态的需求数；同一行右端是最近项目按钮和悬停即开的项目菜单。选中项目后，行内不再重复显示项目名。
- **「需要我」筛选是跨状态的待办列表。** 它收集所有等你动手的需求：待人验收、需要人处理的受阻（agent 标了 `needs: 'agent'` 的自解阻塞不进来）、跟进会话已结束/已空闲/从未绑定的进行中需求，以及会话正卡在提问或授权上的需求。列表行会额外标出「会话已结束」「会话空闲」「无跟进会话」「等你决策」，不动很久的需求不用点开也能看见。等待状态直接读宿主的 pending-interaction 注册表，和聊天页回答问题时用的是同一份来源。
- **右边是选中的 issue。** 头部常驻状态、负责人和绑定会话，其余（唤醒次数、标签、阶段、worktree、CI、指派、结束需求）收在右侧「更多」里，需要时展开；正文按 Markdown 渲染；评论（人的评论蓝点、agent 绿点）与唤醒决策按时间合并在同一条活动流里；底部固定一行紧凑的评论框，正文再长也不会把它顶走。点进去才展开提示和发送按钮，写得多会自动长高（有上限）；回车发送，Shift+回车换行。
- **会话 ID 是链接，不是裸 id。** 详情里凡是指向会话的地方（跟进会话、决策去向、agent 评论）都显示会话标题，点一下就在主视图打开它；agent 动态还写明是哪个机器人发的（比如「大总管」），你自己的评论显示「你」，不再出现「人 人」。
- **回程就在会话里。** 会话绑定了需求（跟进人或建单人）时，会话头部显示醒目的「回到需求 #五位编号」按钮，点一下就在工作台里打开它；没绑需求的会话不显示任何东西，宿主没有可选的 layout 服务时也照样记下这次跳转，下次打开工作台直接落在那条需求。
- **验收框是唯一需要跳出来的东西。** 它是浅琥珀色决策卡，标着「需要你决定」；待验收时它取代评论框。无需批注即可通过验收；输入批注后才会出现「打回」。回车按批注打回，Shift+回车换行。**通过的批注**保存在需求上（`acceptedNote`），显示为详情里的「验收批注」；批注随验收结果一起写入，不再额外发一条评论，也不会先唤醒会话。
- **搜索、键盘与密度。** 工具栏左端是搜索框（标题、正文、项目名、负责人、标签），最右的 `⋯` 视图菜单里切换「舒适 / 紧凑」行距；`/` 聚焦搜索、`j`/`k` 在可见列表里上下移动、`Enter` 重开当前需求，搜索框里 `Esc` 清空并退出。快捷键在输入框、下拉、contenteditable 里都不抢键。
- **「需要我」里能直接处理。** 这个筛选下，待人验收的行右侧出现「通过验收」、受阻的行出现「解除阻塞」，点一下就走 `remote.reviewIssue` / `remote.unblockIssue`，不用先打开详情；会话卡在提问/授权上的行出现「去会话处理」，直接跳到对应会话——回答本身仍然在那边输入区完成。其余筛选不显示这些按钮。
- **详情里能看到循环信息。** 头部的「更多」面板里显示阶段（第几阶段、第几轮 / 上限、已停留多久）、worktree 分支（点一下复制路径；不提供打开目录按钮）和最新 CI 结论（成功 / 失败 / 进行中 / 未收到，可点开 check 链接）；CI 失败的需求在列表行上也有红色「CI 失败」。正文下方依次是：阶段轨道和上游阶段的产出（可折叠）；**进度**（试过 / 卡在 / 下一步 / 备注，以及最近一次打回批注；默认折叠，有阻塞或打回批注时才自动展开），面板只读，由 agent 用 `baton_progress_update` 写；**CI 与 PR**（失败的 check 排第一、红色显示，PR 列表带打开 / 已合并 / 已关闭）。受阻详情会写明这是需要你处理的阻塞，还是 agent 自己能解决的。
- **验收卡上的阶段放行与机器初审。** 停在 human gate 时，卡片写「阶段放行：<阶段名>」「阶段放行，不是需求验收」，按钮是「阶段放行」/「打回本阶段」（仍走 `remote.reviewIssue`，宿主识别为阶段 gate）；这里不显示需求级验收标准，它们在最终验收时才校验。开了自动派审时，卡片显示审查员的结论与批注，通过时标「机器初审已通过，待你终审」。
- **草稿不会丢。** 评论与验收批注按 issue 分别存在 `dsh-baton-loop:drafts:v1`（最多 40 条、每条 4000 字符），切走再回来、刷新页面都还在；发送或打回成功后清掉对应字段。
- **时间线默认折叠常规唤醒。** 连续的未拦截唤醒决策（不论层级）合并成一行「自动唤醒 × N · #首–#尾」并默认折叠，单条也折叠，点开看每一条。被拦截的决策单独成行常显，评论保持可见。

两栏之间的竖线可以拖：左右拖动改左栏宽度（两栏都留 240px 底线），双击、或聚焦后按 `Home` 恢复默认；宽度记在本机，下次打开还是它。`←` / `→` 每次 24px，`End` 拉到最宽。

**继续上次的工作状态。** 如果上次正在看工作台，刷新页面或重启 DSH 后会回到工作台；选中的项目、需求、标签页、状态筛选和搜索内容都保存在本机，草稿、密度和两栏宽度也会保留。切换到会话或其他页面会清除「上次在工作台」的记录。宽窗口下点击侧栏工作台入口时，展开的侧栏会收起；侧栏的收起状态也会记住，窄窗口由宿主自动收起则不记为个人偏好。

**两个关系视图。** 「关系」标签页描述机器本身，而不是统计历史。*状态模型* 定义 7 个需求状态与 5 个子任务状态（各自含义、哪些是终态/保留态），画出生命周期，并列出 13 条需求设计迁移与 3 条子任务迁移，每条都带触发事件和条件。*事件模型* 画出事件全景（触发器 → 写入/状态投影 → 本地总线 → 消费方），定义 19 种事件，并给出「事件 × 触发器/消费方」矩阵以及 5 类触发器、5 类消费方。定义都在宿主侧（`policy.js`、`issue.js`、`flows.js`），页面不会和行为脱节；`flows.js` 已接收项目 key 并返回 `source`，这是未来按项目覆盖的接缝。

两个布局里看不出来的点：

- **评论就是唤醒的手柄，但它不会新建会话。** issue 绑了会话，评论会唤醒那个会话；没绑，评论照样记录，总线同时落一条 *未路由* 决策——在同一条活动流里能看到，不会有东西悄悄消失。写评论也不会顺带推进别的需求：不会认领需求池里的单、不会启动排队的单、不会复活停滞的会话。
- **需求正文可以直接改。** 点正文就进入编辑；`⌘/Ctrl+Enter` 保存、`Esc` 取消，正文里的链接仍然照常打开而不是开始编辑。保存写的是一条 `issue.updated` 事件：活动流里看得到，不改工作流状态，也不唤醒任何人。正文可以改成空；标题不在这里改。
- **建单有两个入口：人用右上「＋ 新建需求」，agent 调 `baton_issue_create`。** 面板会打开右侧抽屉，要填标题、正文和**所属工作区**（必填），再选「指定智能体跟进」：默认「自动分配」交给可用的智能体；选「不分配（留在需求池）」就只进池，等你以后手动指派；也可以直接点名机器人，在有并发容量时开始工作。「创建 worktree」复选框默认跟随所选工作区的有效 `worktreeMode`：不勾选时这条需求直接在工作区当前分支工作，勾选时即使项目默认关闭也会新建独立 worktree 和分支。空面板上的卡片写了三步操作，并提供一键复制的话术，新装完就有明确下一步。

投递成功的决策读作 `#seq 事件类型 层级 → 去向`：层级是「生产者指定会话 / 任务完成回执 / 需求绑定会话 / 规则命中 / 未路由」这样的中文短语，事件类型说明是哪一步（需求创建、指派、开局、提交……），去向是会话标题（没绑会话时写「未知会话」，不留空壳）。被拦截的显示 `#seq 事件类型` 和「已拦截: 闸门」，写明是哪道闸门拦下的（级联深度、静默时段、预算、并发名额、自己唤醒自己，或没有命中），能解释结果的再补一句，例如「→ 无处可唤醒：当时还没有跟进会话，也没有命中的规则」。这些序号属于本机；唤醒次数及其展示须在存储集成后验证。

## 一条需求的完整旅程

建需求（需求池）→ 指派给某个 agent（待开始，按其负载排队）→ 该 agent 用自己的新会话开工（进行中，可分开发/测试阶段）→
提交验收（待人验收）→ 人通过或打回（打回回到进行中）→ 通过后还能继续推动合并 / 发版。提交时跟进会话就会结束；**通过验收只改状态，不唤醒任何人**，打回才把那个会话叫回来继续改。验收不是终点：在已验收的需求里评论、或再给它派任务，需求会回到进行中——看板不会在会话还在干活、或还在等你回答时继续显示「已验收」；agent 自己写的状态说明不会重开需求。

**中断后续跑。** 工作台会定期检查停滞的进行中需求和已派发子任务，尝试在原会话恢复，而不是另开会话；已经排队的消息会先被唤醒。恢复需要原会话及其预设仍可用。旧数据若没有可靠的会话关联，或恢复反复失败，需要人工处理；新派发的任务若无法建会话（例如挂预设失败、半成品会话已回滚），任务会直接标成失败并写明原因、通知派发者，而不是在总线上重试；投递结果不确定的情况仍保留原重试路径。排队任务的原始会话确实不存在（`resume` 报会话不存在）时，第一次 sweep 就会把任务标成失败并说明需人工重新派发（关联需求同时受阻），不消耗 `maxTaskAttempts`。达到续跑上限后需求会被标为受阻并写明原因「自动续跑已达 N 次，需人工处理」，不再占用并发槽；会话修好后解除受阻即可重新获得续跑预算。静默时段内这套续跑整体暂停：不请求唤醒、也不消耗次数，不会因为根本没发生的唤醒把需求标成受阻。会话消息与工作台记录不能原子提交，异常退出时无法保证恰好执行一次；请检查原会话记录后再处理。

**进度记录。** 每条需求有一份进度记录（试过什么、卡在哪、下一步，外加可选备注），存在需求状态文件里。agent 在关键节点调用 `baton_progress_update` 写入，`baton_issue_get` 读回；写进度不唤醒任何会话，也不改变需求状态。续跑、打回、解除阻塞和子任务续跑唤醒时，如果有记录，唤醒消息会附上「上次进度」一节；打回时验收批注单独记为「最近一次打回批注」，只保留最新一条。各字段有长度上限，超出截断。细节见 [docs/PROGRESS.md](docs/PROGRESS.md)。

细节与工具清单见 [docs/workbench-user-journey.md](../docs/workbench-user-journey.md)。

### 验收标准与证据

需求可以带**验收标准**——要满足什么、怎么判定。每条是一行说明加一个可选命令：

- **带命令**的断言必须有一条执行同一条命令（trim 后比较）且退出码为 0 的证据才算通过；
- **不带命令**的断言由提交者自述、由验收人确认。

`baton_issue_create({ criteria: [{ text, command }] })` 建标准；面板新建抽屉里一行一条，写成 `说明 :: 命令`；详情页可以就地编辑同一份清单。改断言会清空旧证据：旧措辞的证据不能拿来支持新断言。等待验收期间断言冻结，写错了先打回。

只有需求的 **lead 会话**（`leadSessionId`）能调用 `baton_issue_submit`；被派发的子会话用 `baton_task_complete` 把结果回报给派发者。被拒绝的提交不写事件、不改状态，避免子会话在 lead 还在复核或合并时就把需求翻成「待人验收」。

`baton_issue_submit` 必须为每条断言给一条证据：

```json
[{ "criterionId": "crit-1", "command": "npm test", "exitCode": 0, "digest": "sha256:…" },
 { "criterionId": "crit-2", "verdict": "pass", "note": "README 补了一节" }]
```

有命令的断言没有「同 criterionId、同命令、exitCode 0」的证据、或人工断言没有 verdict 时，提交会被拒绝并点名是哪条；验收同理。不同命令的证据算该断言缺少证据，既不算通过也不算失败。没有验收标准的需求保持旧的免证据路径，既有数据和工作流不受影响。

**验收必须独立。** 干活的会话（或提交它的会话）不能给自己的需求验收，需要另一个 agent 或面板上的人来点。人如果看过缺口仍要放行，面板上有「仍要通过（跳过校验）」，会在需求上记 `acceptanceOverride`，而不是假装证据齐全。

**批注随 verdict 走。** 验收通过或打回时写的说明只作为 `issue.reviewed` 的 `note`：通过存入 `acceptedNote`（面板显示「验收批注」），打回存入进度记录的 `rejection.note`；不会再多发一条会唤醒会话的 `issue.commented`。

证据是**结构化的自述**：工作台记下「声称跑了哪条命令、退出码是多少」，但无法证明命令真的跑过。把它当验收清单看，不要当可信执行记录；命令被记下来，才能复核时重跑。

### 自动派审

设置 `autoReviewer: verifier`（全局或项目的 `.baton/settings.json`；默认关）后，需求每进一次「待验收」，就为该机器人**新开一个会话**做审查：唤醒消息里带验收标准与提交的证据，要求逐条复核、有命令就重跑，然后调用 `baton_issue_review`。同一次提交只派一次。

- `humanFinalAcceptance`（默认 `true`）：审查员通过只记「机器初审」（需求上的 `machineReview`），需求仍等人终审；设为 `false` 时审查员通过直接进入已验收。审查员打回照旧回到进行中并唤醒跟进会话。
- `reviewerDifferentModel`（默认 `false`）：开启后，审查员与跟进会话的有效模型相同——或任一边取不到——就不派审，记一条诊断并（若订阅了）通知人。机器人填了模型时，审查会话会用那个模型。
- 审查会话受并发唤醒上限、单需求唤醒预算、静默时段约束，给出结论后结束。三个设置都在设置页（审查员是带「关闭」的机器人下拉）。

### 主动通知与阻塞分级

`notify.outbound` 每项是 `{ url, secret?, events?, format? }`。不写 `events` 只发 `task.completed`（与以前一致）；可订阅 `issue.blocked`、`issue.submitted`、`issue.machine_reviewed`（审查员结论）、`issue.review_skipped`（审查员未派出）、`issue.ci`（某提交第一次 CI 失败）、`issue.pr_merged`、`task.failed`、`task.completed`。`format: dingtalk` 按钉钉自定义机器人发 markdown（需求标题、状态、原因、项目），配了 `secret` 按钉钉加签（`timestamp` + `sign`）；`secret` 支持 `env:变量名`。发送失败只记诊断，不重试、不阻塞。

`baton_issue_block` 可带 `needs: 'agent'`，表示 agent 自己能解决的阻塞（例如在等子任务），不发通知；默认 `human` 会通知。自动停止（续跑或预算耗尽、启动失败、子任务失败）一律按 `human`。细节见 [docs/REVIEW-NOTIFY.md](docs/REVIEW-NOTIFY.md)。

## 多阶段需求（可选，按项目）

没有 `.baton/stages.json` 时行为完全不变。有了它，项目里每条需求按阶段推进，例如需求评审 → 技术设计 → 技术开发 → 功能测试：

```json
{ "version": 1, "stages": [
  { "id": "review", "label": "需求评审", "gate": "reviewer", "reviewer": "verifier", "maxRounds": 3 },
  { "id": "design", "label": "技术设计", "gate": "human", "maxRounds": 2, "timeoutMs": 86400000 },
  { "id": "dev", "label": "技术开发", "bot": "coder", "maxRounds": 5, "criteria": [{ "text": "单测全绿", "command": "npm test" }] }
] }
```

需求开工即进入第一个阶段（此后 dev/test 的 `phase` 不再使用）。第一阶段写的 `bot` 在开工前也生效：需求当前负责人和它不一致时，先自动指派给该 bot；第一阶段指定的 bot 不存在时需求自动阻断，等人处理。agent 用 `baton_stage_advance({ issueId, output, evidence? })` 结束一个阶段：此时校验本阶段的验收标准，产出交给之后所有阶段。gate `none` 直接进入下一阶段；`reviewer` 复用自动派审为审查机器人新开会话，通过进入下一阶段、打回留在本阶段并计一轮；`human` 停在待验收，等人在面板通过或打回。下一阶段指定了别的 `bot` 时需求回到队列，由队列为该机器人开新会话，唤醒文案带阶段名、本阶段标准与最近一个上游阶段的完整产出（更早阶段只给摘要与 `baton_issue_get` 查看指引），原会话退役。最后一个阶段用 `baton_issue_submit` 收尾（需求级标准 + 最后阶段标准），之后走原有验收。超过 `maxRounds`（gate 打回、自动续跑都计轮）或停留超过 `timeoutMs` 时自动阻塞交给人（照常通知；静默时段不计数、不升级）。文件非法会报告原因，该项目按无阶段运行。

面板也能编辑同一份文件：**设置 → 项目层 → 阶段流程**用结构化阶段卡片编辑（id / 名称 / 执行机器人 / 放行方式 / 审查机器人 / 轮次上限 / 超时 + 标准行），支持增删和上下移动，校验错误就地显示；文件当前非法时退回原文文本框修复。需求详情会显示当前阶段的执行 bot、本阶段标准和下一站；「关系」页渲染项目的阶段管线和设计好的阶段流转。旧宿主没有这些 RPC 时提示重启 DSH，不会画成空流程。细节见 [`docs/STAGES.md`](docs/STAGES.md)。

## CI / PR 关联与 CI 门禁（门禁可选）

HTTP 入口收到的 GitHub 事件（`pull_request`、`check_suite`、`check_run`、`workflow_run`、`status`）和 generic CI 载荷（`{ "kind": "ci", "conclusion": "failure", "branch": "…", "sha": "…", "url": "…", "name": "…" }` 或 `{ "kind": "pr", "url": "…", "state": "merged" }`）会按顺序关联到需求：显式 `issueId` → 分支名 `baton/<issueId>` → 已关联到某条需求的分支 / 提交 / PR → PR 标题、正文或分支名里写的需求 id；都对不上只记一条诊断。需求上记录 `links.prs` 和按提交汇总的 `ci`（任一失败即失败、全部成功才成功），状态不变。需求进行中或待验收时，某个提交第一次失败会唤醒跟进会话一次，文案带失败的 check 名和链接；成功不唤醒。agent 开完 PR 可用 `baton_issue_link` 登记。设置 `requireCiPass: true`（项目或全局，默认关，设置页是一个勾选框）后，提交和验收都要求最新 CI 为成功，面板人工跳过校验仍可放行。`issue.ci`（失败）与 `issue.pr_merged` 可订阅通知。webhook 要勾哪些事件、载荷形状与门禁文案见 [`docs/CI-LINK.md`](docs/CI-LINK.md)。

## MR 联动（评论与新提交审查）

GitHub webhook 的 `issue_comment`（仅 PR 评论）、`pull_request_review_comment`、`pull_request_review` 与 `pull_request`（`opened` / `reopened` / `synchronize`）会关联回需求：MR 评论写成 `issue.commented` 并唤醒跟进会话（已验收需求重开），新 PR 提交则为 `mrReviewer` 机器人新开一个只读代码审查会话（默认关；在 profile、项目设置或设置页填机器人 id，独立于 `autoReviewer`）。generic 发送方可 POST `{ "kind": "mr_comment", … }` 或 `{ "kind": "pr", "action": "synchronize", … }` 载荷；`ingress.github.ignoreAuthors`（仅认 profile config）用于跳过指定评论作者。细节、载荷示例与限制见 [`docs/MR-LINK.md`](docs/MR-LINK.md)。

不想配 webhook 时：在面板「设置」里选「自动发现关联 MR」（`mrWatch`），用本机已安装并已登录的 `gh` / `glab` / `gt` 读取 worktree 需求的 MR 信息与评论；对应 CLI 必须已登录（`gh auth login` / `glab auth login` / `gt auth login`）。它复用同一条 `external.received` → MR 联动链路，不依赖公网入口。`auto` 按 workspace 的 git remote 选 CLI，显式 `gh` / `glab` / `gt` 则直接使用对应 CLI。`mrWatch` 也可写在 profile 或项目设置（`mrWatch: auto`），但面板保存的值优先于 profile；`mrReviewer`（审查机器人开关）与 `mrWatch` 独立。默认每 60s 轮询（`mrWatchIntervalMs`，仅认 profile config，下限 5000ms）。首次成功读取某个 PR 的评论时只记录基线，之后才 emit 新出现的评论（给 accepted 需求启用自动发现不会重放历史评论或唤醒它）。细节见 [`docs/MR-LINK.md`](docs/MR-LINK.md) §13。

## 每条需求独立 worktree（可选）

默认关闭；关闭时行为完全不变，也不会调用 git。给项目把 `worktreeMode` 设成 `per-issue`（设置页，或在 `.baton/settings.json` 写 `"worktreeMode": "per-issue"`）后，新需求默认在开工时先建一个 git worktree：位置 `<workspace>/.baton/worktrees/<issueId>`，分支 `baton/<issueId>`，基于当前 HEAD（或 profile 的 `config.worktreeBase`）。新建需求抽屉的「创建 worktree」复选框（以及 `baton_issue_create` 的可选布尔参数 `worktree`）可按需求覆盖这个默认：不勾 / `false` 直接在工作区当前分支工作，勾选 / `true` 即使项目设置关闭也建 worktree。`.baton/worktrees/` 会写进仓库的 `.git/info/exclude`，`git status` 保持干净，不改任何受版本管理的文件。会话仍在工作区目录里打开（侧栏归组不受影响），唤醒文案写明 worktree 路径和分支，要求 agent 只在那里改、在那个分支上提交，禁止直接改主干。需求验收通过或结束、会话退役后，worktree 干净才用 `git worktree remove`（不加 `--force`）删除，分支保留；不干净就留着。工作区不是 git 仓库时照常开工、不建 worktree；git 命令失败按启动失败处理（退避重试，用尽后 blocked）。设置页里这一项是下拉（关闭 / 每需求），继续作为新需求的默认值。

验收通过**不会自动合并**。带 worktree 的需求在详情页多一个「代码合入」区域，两个按钮都要验收通过后才可用：**合并到 `<目标分支>`** 在本地把需求分支合入主工作区（默认 squash，仓库不允许时用 merge commit；有冲突、主工作区或 worktree 有未提交改动、主工作区不在目标分支、找不到分支时按钮变红禁用并写明原因）；**创建 / 合并 PR**（GitLab / Gitea 显示 **MR**）在没有 PR/MR 时 push 分支并创建，已有且平台确认可合并时合并；冲突、CI/评审未满足、草稿或落后主分支会红色禁用并显示平台原因和「查看」链接。合并保留 `baton/<issueId>` 分支，只更新现有 PR 关联，不唤醒会话、不改需求状态。细节见 [`docs/WORKTREE.md`](docs/WORKTREE.md)。

## 机器人

机器人（bot）是具名定义，不是 DSH 会话：它包含提示词、并发容量、可选模型、工具策略，以及可用的 **MCP 服务器**和 **skills** 白名单，可在面板「机器人」页编辑；「新建机器人」按钮就在机器人列表下面，列表给每个机器人标出「全局」或「项目 · <项目名>」，**id** 自动生成（`bot-` 加 8 位随机 base36 字符）并以只读的紧凑一行显示（需求和派单用它指代机器人）。新建时可选择**系统全局**（存在本机 `baton` 存储域，所有项目可用）或**项目级**（存在 `<项目>/.baton/bots.json`，随项目走）；归属创建后不可改。每个机器人还有一个「禁用此机器人」勾选：禁用后不进名册和 `baton_bot_list`、不能被指派新工作、不再开始新会话（已在进行的会话继续），取消勾选即可恢复。首次安装会把一支六人研发小队预置为全局机器人：大总管 `steward`、产品经理 `pm`、架构师 `architect`、开发工程师 `developer`、测试工程师 `tester`、审查员 `verifier`（种子 id 避开宿主常见预设名如 `dev`、`reviewer`，因为机器人优先于同名预设）。没有单独的能力说明字段：**提示词第一行**就是其他机器人名册里看到的一句话简介——把「擅长什么」写在第一行，后续行再写详细指令。历史内部字段和存储键可能仍叫 `role`，它们不是另一套机器人命名空间。

机器人的可选**模型**会应用到为该机器人打开的每个会话：需求的工作会话、fresh task 派发和自动审查会话。宿主模型目录会解析裸模型 id 或 `provider/model`；配置的模型不在目录里时，会话启动会失败，而不是悄悄回退到宿主默认模型（自动审查路径会记录一次跳过）。模型留空则沿用宿主默认模型或 `agentDefaults`。

机器人的**提示词**在支持该能力的宿主上是 agent 作用域的 system prompt section（`workbench:bot-role`）：绑定、保存或解绑机器人时随工具策略一起重新应用，改提示词对已绑定会话的下一回合就生效；旧宿主没有这个服务时回退为「绑定后第一次唤醒」的 user 消息前缀，只注入一次。

每个机器人的这个 system prompt section 里还带一份精简的**其他机器人的名册**：`id（名称）：摘要`，摘要是该机器人提示词的第一行（超过 80 字截断）。它列出谁存在、各自擅长什么，并提示用 `baton_bot_list` 看完整资料、用 `baton_issue_assign` / `baton_task_dispatch` 派活。`baton_bot_list` 返回每个机器人的派生 `summary`、`prompt`、工具策略、`mcp`/`skills` 白名单、并发上限 `load` 以及当前进行中的需求数 `running`，调度者可以按能力和余量挑人。别的机器人改动后，你的名册在下一次唤醒（重新应用策略）时刷新；名册不含机器人自己，也不含被禁用的机器人（`baton_bot_list` 同样不返回它们）。旧宿主没有 agent 作用域 system prompt 时，首唤回退仍只带该机器人自己的提示词——名册只能通过 `baton_bot_list` 查看。

机器人可设头像（一个 emoji 或一个字），留空时使用名字首字；编辑器提供头像面板，悬停或聚焦头像可查看详细信息。编辑器的基本信息卡是头像 + 显示名（生成的 id 作为只读小字放在下面），新建时有「归属」下拉（系统全局 / 某个项目），还有「禁用此机器人」开关。编辑器里的工具、MCP 服务器、Skills 都是勾选网格，默认全选：取消勾选即从该机器人的会话里移除。宿主在 DSH 0.3 下把预设自己的本地工具与技能挂载在预设作用域里，所以目录读取的是「全局 + 唤醒预设」的合并视图（不会再出现工具格空白）。 工具策略卡带搜索框，可按名称过滤工具；限制失败时 Baton 不会唤醒该会话，但宿主创建 hook 失败不能证明外部独立调用该会话也被阻止。

- **工具策略**：只配置**非 MCP** 工具，只能收窄已有工具（`allow` / `deny`），加工具要靠预设。卡片顺序是「MCP 服务器 → Skills → 工具策略」；机器人页很长，底部保存/删除操作条会始终贴在面板底部（不用滚到底）。编辑器采用分区卡片式设置界面：基本信息用头像 + 显示名/id 的 profile 布局，每个字段的说明文字跟在对应控件下面；MCP 服务器 / Skills / 工具策略的卡片标题右侧有数量徽标与批量操作。工具网格按类别分组（工作台 / 文件与命令 / 智能体与消息 / 目标与计划 / 后台任务 / MCP 资源 / 技能与插件 / 其他），每个分组标题右侧还有整组的「全选 / 全不选」按钮。内置工具按名称归到固定类别；你自己新增的工具按名字前缀自动成组（第一个 `_` 前相同的一段至少有 2 个工具时，如 `jira_create` + `jira_search` → `jira` 组），认不出的单个工具放「其他」仍可单独勾选。
- **MCP 服务器**：MCP 服务器提供的工具（名字以 `mcp__` 开头）**不出现在工具网格里**，只由这里的服务器勾选控制——这是唯一的开关，不存在和工具策略的冲突：勾选的服务器其工具可用，未勾选的服务器其工具不可用。项目级按会话自动挂载的 MCP（如 `dsh-mcp-autoload`）由它自己的会话作用域管理，不受这里控制。
- **Skills**：未勾选的技能会在该机器人的会话作用域里被同名的不可调用条目遮蔽，因此不会出现在技能目录里，`skill` 工具加载和 `/skill` 调用也会被拒绝；其他机器人的会话不受影响。绑定、改机器人或在每次唤醒前都会重新应用，技能目录变化后下一次唤醒会补上新的隐藏项。
- **旧机器人兼容**：没有这两个字段的历史机器人视为不限制（全部可用）。`mcp` / `skills` 存为白名单数组；`null`/缺省表示全部，空数组表示一个都不允许。旧版界面可能把 MCP 工具名写进了 `allow` / `deny`：这些 MCP 名字现在会被忽略（以 MCP 服务器选择为准），再次改动工具勾选时会被清掉。`baton_bot_save` 与 `botSave`/`roleSave` RPC 接受同样的选择（RPC 里是 JSON 数组字符串，空串表示全部）。
- 限制失败时 Baton 不会唤醒该会话（工具、MCP 或 skills 任一应用失败都按失败处理），但宿主创建 hook 失败不能证明外部独立调用该会话也被阻止。旧宿主不认识新的 MCP/skills 参数时，面板不会静默丢弃你改过的选择，而是提示重启 DSH 后再保存。

机器人工具为 `baton_bot_list`、`baton_bot_save` 和 `baton_bot_bind`；绑定时传 `sessionId` 和可选的 `botId`。`baton_bot_list` 只返回启用的机器人，带派生的 `summary`（提示词第一行）、`scope`/`workspaceTitle`、能力和当前占用——派活前用它看能力和当前占用。`baton_bot_save` 接受可选的 `disabled`；`botSave`/`roleSave` RPC 另有 `disabled`、`scope`、`workspace` 三个参数（旧宿主会拒绝新参数：只要用户没真的选项目归属或禁用状态就自动退回旧调用，否则提示重启 DSH）。


## 设置

面板的「设置」页把配置里的旋钮做成两层，层的切换是一行平铺的 tab：第一个是**全局**，后面每个工作区一个 tab——切项目点一下就到，不用先开下拉框。

- **全局**——对所有需求生效，存在本实例的存储里，重启后仍在，不用改 profile。
- **项目**——只对某个工作区的需求生效，保存在 `<workspace>/.baton/settings.json`。文件只存覆盖项，其余继承全局；被覆盖字段有重置控件，清空所有覆盖项即恢复继承。项目文件可以随仓库共享。

每个输入框下面都有一句说明这个旋钮是干什么的——只有标题的话看不懂。可改的字段：自动认领的目标（第一个可用机器人 / 关闭 / 指定机器人）、新机器人的默认并发（机器人自己的并发数优先）、唤醒会话的预设（从宿主预设清单生成的下拉单选）、自动续跑次数与冷却、单条需求的自动唤醒预算（本地人工评论、验收和指派既不占额度也不受预算拦截，重新指派或解除阻塞会清零）、每需求 worktree（关闭 / 每需求下拉）、自动派审（带「关闭」的机器人下拉）、MR 自动 CR（带「关闭」的机器人下拉）、自动发现关联 MR（关闭 / 自动 / GitHub / GitLab / Gitea 下拉）、人工终审、审查员换模型与要求 CI 通过（三个勾选框）、级联深度上限、并发唤醒上限（最多同时有多少个 wake settle 窗口在途；wake 启动与 followup 仍按事件顺序）、心跳间隔（0 = 关闭）。其中级联深度、并发唤醒上限和心跳只属于实例，不进项目层。

全局层属于本机实例；项目设置是共享文件。revision 用于检测过期的项目设置表单，冲突后须重新读取。遇到错误或冲突时应先检查并解决；并发外部编辑或多个客户端操作并不是分布式事务。

## 安装

```sh
dsh plugin --profile <profile> add /absolute/path/to/dsh-baton-loop
```

宿主半需重启生效；之后改 client 半会热替换。

想先试而不碰真实 profile：

```sh
dsh plugin --profile scratch add /absolute/path/to/dsh-baton-loop
dsh --profile scratch --dump-config | grep workbench
```

## 使用

agent 用工具，人用面板（headless 下也可以用工具）。

1. agent 建 issue：`baton_issue_create`，给标题和正文。
2. 人在面板里评论。评论就是一条 `issue.commented` 事件。消费者判断：issue 绑了主会话就唤醒它（但会话自己调 `baton_issue_comment` / `baton_issue_review` 写的评论或验收只记录、不唤醒自己，总线按 `bySessionId` 认出调用方并抑制自触发）；没绑就记一条 unrouted 决策，谁都不唤醒。
3. 被唤醒的 agent 读评论（`baton_issue_get`）、派活（`baton_task_dispatch`）、回报（`baton_task_complete`）。
4. 每次唤醒、每次拦截都留在决策日志里可见。死信会出现在**事件**页，列出事件类型、序号、订阅、尝试次数和最后的错误；点**从这条事件重试**会从该事件起回退对应订阅的游标重新处理（其后的事件可能也会重放；已投递的 wake intent 保持幂等）。

### 定时唤醒

总线刻意不带自己的调度器：DSH 已经有 schedule，再加一层只会互相抢跑。两种定时唤醒都有现成路径。

1. **DSH 内**——schedule 任务把 prompt 投递到某个会话，那一轮调用 `baton_bus_emit` 发一条 `external.received` 或自定义事件，事件就跟其他事件一样进总线。由匹配的规则决定是否唤醒、唤醒到哪里；任务自己的会话也可以充当判定者。
2. **DSH 外**——`launchd`/`cron` 直接 `POST /workbench/ingress/generic`。入口只做归一化和 append，决策仍然发生在总线里。

### MCP（Claude Code 等外部客户端）

带 web server 的 profile 可以在 profile config 里开启 `POST /mcp`（无状态 Streamable HTTP MCP）：

```yaml
workbench:
  mcp:
    token: 'env:BATON_MCP_TOKEN'   # 不配或环境变量读不到 = 不开放
    cwd: /abs/path/to/project      # 可选：未带 ?cwd= 时的缺省项目目录
```

Claude Code 接入：

```sh
claude mcp add --transport http baton 'http://127.0.0.1:<port>/mcp?cwd=%2Fabs%2Fpath' \
  --header "Authorization: Bearer $BATON_MCP_TOKEN"
```

MCP 面工具名不带前缀（`issue_create`、`issue_comment`…），与 DSH 的 `baton_*` 工具同一份定义。调用者是外部 actor `mcp`：不是 human、不是 DSH 会话，也不会成为 `mainSessionId` 的默认值；要 DSH agent 接手用 `assignee` 或显式 `mainSessionId`。协议范围、鉴权与限制见 [`docs/MCP.md`](docs/MCP.md)。

### 配置

本机状态（总线日志、游标、机器人、全局设置）存放在宿主的 `baton` 存储域；项目业务数据存放在 `<项目>/.baton/`。默认后端在打开存储前会在 `$DSH_HOME/storages/baton.lock`（或 `config.domainLockPath`）取得跨进程 owner 锁；同一域上的第二个存活实例会以 `domain already owned` 启动失败。`config.strictStoragePath` 是可选的实验性后端，使用自己初始化的目录与 `owner.lock`，日常使用不需要它。

```yaml
workbench:
  maxDepth: 3              # 级联超过这个深度就不再唤醒
  maxConcurrentWakes: 3    # 最多同时有多少个 wake settle 窗口在后台并发；启动仍按事件顺序
  workspaceSyncMs: 60000   # 把漏挂的会话补到所属工作区的周期；0 = 关
  workspaceSyncBatch: 40   # 每轮补挂条数
  perIssueWakeBudget: 20   # 单个 issue 的自动唤醒预算，用完即拦；本地人工唤醒跳过预算且不占额度；重新指派/解除阻塞清零
  startRetryLimit: 3       # 启动会话连续失败几次后把需求标为受阻
  maxTaskAttempts: 3       # 子任务自动续跑上限；达上限后任务失败并阻塞所属需求
  startCooldownMs: 30000   # 首次失败后的等待；每次失败翻倍
  startCooldownMaxMs: 300000 # 退避的上限
  quietHours: '23:00-08:00'
  mcp:
    token: 'env:BATON_MCP_TOKEN'   # 开启 POST /mcp；不配 = 关闭
    cwd: ''                        # 可选：缺省项目目录
  ingress:
    generic: { secret: 'env:WB_INGRESS_SECRET' }   # 请求体上限固定 256 KiB，超限 413
    github:
      secret: 'env:WB_GITHUB_SECRET'
      ignoreAuthors: []    # 跳过的 MR 评论作者（不区分大小写）；仅认 profile config
  notify:
    outbound:              # 每项 { url, secret?, events?, format? }；不写 events 只发 task.completed
      - url: https://oapi.dingtalk.com/robot/send?access_token=…
        secret: env:WB_DINGTALK_SECRET
        format: dingtalk   # generic（默认）| dingtalk
        events: [issue.blocked, issue.submitted, issue.machine_reviewed, issue.review_skipped, task.failed]
  autoReviewer: ''         # 机器人 id = 提交后自动派审；'' / none = 关
  mrReviewer: ''           # 机器人 id = 关联 MR 新提交时做只读代码审查；'' / none = 关
  mrWatch: auto            # off / auto / gh / glab / gt；面板、项目或 profile 均可设（面板保存的值优先）
  mrWatchIntervalMs: 60000 # MR 自动发现轮询间隔；仅认 profile config，最小 5000
  humanFinalAcceptance: true   # 审查员通过只记机器初审，人终审
  reviewerDifferentModel: false # 审查员与跟进会话模型相同时不派审
  agentDefaults: {}        # fresh 派发用的 { provider, model, reasoningEffort }；
                           # 省略时取宿主默认模型选择
  rules: []                # 播种订阅规则，见下
```

除 `quietHours`、`ingress`、`notify`、`rules`、模型默认值、三个 `startRetry*`、`maxTaskAttempts`、`mrWatchIntervalMs` 以及自动派审的三个开关与 `requireCiPass`（可写在项目 `.baton/settings.json`）外，其余都能在面板「设置」页改；存储里的值优先于 profile。`mrReviewer` / `mrWatch` 是可在面板或 profile 设置的按项目旋钮（面板保存的值优先）；`mrWatchIntervalMs` 描述本机的轮询间隔，只认 profile 配置。`startRetry*` 描述的是本机怎么处理一次失败的启动，不是单条需求的偏好，所以只认 profile 配置。工作区里的项目层 `<workspace>/.baton/settings.json` 只覆盖那个项目的按项目旋钮。

规则是数据，不是代码：

```yaml
rules:
  - id: github-issue-assigned
    when: { source: github, type: external.received, partition: 'issue:*' }
    wake: { mode: reuse, sessionId: session-abc }
```

`rules` 与旧名 `rulesSeed` 都接受（非空的 `rulesSeed` 优先）。`config.rules` 只在存储里的 `rules` 表为空时于启动阶段播种；之后以已存储的规则为准。`when` 支持 `source`、`type`、`typePrefix`、`partition`、`partitionPrefix` 和 `label`；`partition` 默认精确匹配，末尾带 `*` 时按前缀匹配。`wake` 是 `then` 的别名，动作字段相同：`{ mode, sessionId?, preset? }`。

## 开发

```sh
npm test          # node --test，离线、无需安装
npm pack --dry-run
```

结构：`index.js`（宿主插件：装配、boot/dispose 与对外 api），其组成部分拆在 `dispatch-loop.js`（总线推进与 dispatch：wake 启动按序、settle 后台并发）、`emit-event.js`（单事件写入路径）、`projects.js`（`.baton/` 快照）、`settings-api.js`、`roles.js`、`queue.js`、`liveness.js`、`agent-sessions.js`、`wake.js` / `wake-message.js`、`queries.js`、`commands-api.js`、`ingress-http.js`、`plugin-config.js`、`restart.js`；`workspace-sync.js`（把会话挂回 cwd 所属工作区）、`bus.js`（信封、claim/lease、连续游标、死信与重试）、`raw-events.js`（阻止原始入口注入生命周期事件）、`policy.js`（决策链与闸门）、`issue.js`（issue/task 状态机辅助函数）、`flows.js`（状态与事件模型定义：状态、事件、触发器、消费方、设计迁移）、`store.js`（storage-domain 表 + 同步影子）、`tools.js` + `tools-progress.js` + `tools-ci.js`（十九个工具）、`ci-link.js`（CI / PR 关联与 CI 门禁）、`mr-link.js`（MR 评论与新提交审查联动）、`mr-watch.js`（用本机 gh/glab/gt CLI 自动发现 MR）、`progress.js`（需求进度记录）、`commands.js`（工具与面板共用的载荷构造）、`service.js` + `wire.js` + `typert.js`（Remote 面）、`client.js`（浏览器 bundle），以及纯数据 chunk `client.spec.js`、`client.dicts.js`、`client.styles.js` 和离线迁移脚本 `migrate-lean.mjs`。

架构分三层：**内核**（`bus/policy/issue/flows/stages/progress/settings/project-files/...`，只 import `node:*` 与内核）→ **端口**（[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) §2 的 6 类能力：agentRuntime、toolPolicy、workspaces+sessions、models、http、storage；`port-contract.test.js` 用共享契约钉语义）→ **适配器**（`host-dsh.js` 是唯一的 DSH 适配器，`index.js` 是组合根；`client*.js` 是 DSH 客户端接入壳）。宿主调用只能出现在 `arch-boundary.test.js` 的 `ALLOWED` 清单里，内核出现 `ctx`/DSH 服务名直接单测失败；`ALLOWED` 是棘轮，只许减不许增。目标是换 harness 或做独立应用时只换适配器与组合根，不动内核。

`WB_DEBUG=1` 会把启动轨迹写到 `/tmp/wb-workbench-debug.log`。

客户端 chunk 是纯数据，在 `client.js` 之后通过 `require.async` 加载。宿主只对主文件做 rev 哈希，所以改 chunk 后必须让主文件 mtime 变化才生效：开发时运行 `npm run watch:client`，或改完后执行 `touch client.js`；然后刷新浏览器页面即可，不需要重启宿主。`npm run watch:client` 会监听 `client.*.js` chunk，防抖后 touch `client.js`。

改 host 半（`wire.js`、`index.js`）不重启就不生效，而终端起的 `dsh web` 没有守护进程，所以面板可以自己重启宿主：在面板的**设置 → 开发模式**里勾选，「刷新」旁边就会出现 **重启 DSH** 按钮——不用改文件，也不用先把宿主停掉（这是全局设置项）。同样的开关也可以写成工作台 entry 的 `config.devMode: true`；建议优先使用设置页，避免手动修改 profile。插件卸载时会等待进行中的操作并关闭存储域，以便重新加载时释放域名；这不保证其他插件或宿主配置的重载一定成功。点按钮后它会先起一个独立进程等旧进程释放端口，再用同一条命令行拉起新进程，页面轮询到新进程后自动刷新。默认关闭——这是开发开关，不是「本地安装就该有」。两个边界：新进程不再写原来的终端输出；垫片失败不会回滚，只能手动重启。

## 状态

默认项目存储路径、恢复、并发编辑保护、迁移脚本与 RPC 契约都有自动化测试覆盖（`npm test` 包含架构边界与 port-contract 全套）。真实宿主冒烟依赖环境：此前在 DSH 0.3.0-rc.4 上停在宿主侧 `client module /plugins/events` 404；真实 LLM/webhook 会话、Windows 严格存储和旧草稿迁移本轮未重验。证据与剩余缺口见 `AGENTS.md` 与 `docs/VALIDATION.md`。

## 卸载

```sh
dsh plugin --profile <profile> remove dsh-baton-loop
```

卸载插件不代表项目文件或本机数据已删除。项目数据位于各工作区的 `.baton/`；全局机器人、设置及本机运行态使用本地 `baton` storage domain。手动删除前请先检查并备份。

## License

MIT
