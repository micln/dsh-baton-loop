# 存储、项目归属与改名

从 `AGENTS.md` 拆出（2026-11-27）。项目存储位置、迁移边界与「项目」的判定规则。

## 存储位置与改名（2026-11-21）

项目存储设计见 `docs/design/specs/2026-11-21-baton-project-storage-design.md`；项目存储已是默认运行路径，自动化测试覆盖状态、恢复、并发保护与迁移脚本。以下是维护边界，不是对任意真实环境迁移结果的承诺。

- `<workspace>/.baton/issues/<id>.json`、`<workspace>/.baton/tasks/<id>.json` 是版本化业务状态事实源；`<workspace>/.baton/events/<id>.json` 是历史，不得回放成状态或唤醒。共享事件标识不能依赖本机 seq。`.baton/settings.json` 是项目设置覆盖层。`.baton/bots.json`（`{version:1,bots:[…]}`）是**项目级机器人**定义（2026-12-19 起）：随项目共享，`bot-store.js` 用同 settings 的单文件锁 + sha256 revision + 备份 + 临时文件原子替换 + 回读；全局机器人在本机 `baton` storage domain 的 `rules` 表。
- 全局机器人和全局设置保留在本机 `baton` storage domain；项目级机器人保存在项目自己的 `.baton/bots.json`；完整宿主会话、游标、租约、去重、决策及其他运行态不随项目共享。浏览器偏好和草稿在本机 localStorage。
- 运行中重读外部新增、修改和删除；按状态规则处理，不补造事件。删除停止跟踪及安排新工作，不终止已有会话。无效 JSON 或冲突标记应报告并保留最后有效快照；不能确认有效状态时停止执行。Git 冲突由用户处理。
- 同级临时文件、锁、备份、原子替换与回读只作用于相应单文件，不是跨文件事务；锁只协调合作写入者，外部编辑器或 Git 可能在检查与 rename 之间竞态。手工编辑和 Git 操作期间暂停项目写入；失败要报告可能的局部提交，供人工检查恢复。项目设置 RPC 使用包含项目文件 revision 和全局设置摘要的 revision 检测陈旧表单，发生冲突应重新读取；它不能排除不遵守协议的外部写入者竞态。
- 项目文件更新可能在 `.baton/` 内留下包含旧敏感内容的备份，也可能出现锁和临时文件。迁移后的历史事件可能在 payload 或 subject 中保留旧机器路径；通过 Git 共享前审查项目文件的隐私内容，按需忽略备份、锁及临时文件，不要删除恢复所需数据。
- 会话来源可用 `user@hostname#agentName` 标记，可能随 Git 公开，不是安全身份；旧来源未知。不可用时提示并沿用原会话恢复策略，不自动创建替代会话。
- 默认启动：未配置 `config.strictStoragePath` 时用宿主 `ctx.storageDomain`（`inject` 含 `storageDomain`）打开 `baton` 域，并在打开前用 `acquireDomainOwner` 取得跨进程锁：默认 `$DSH_HOME/storages/baton.lock`，可用 `config.domainLockPath` 覆盖。同一域上的第二个存活实例会启动失败（`domain already owned`），不会同时推进 seq/claim。锁记录 pid 与 hostname；本机 owner 进程已退出时，下次启动经 `.reclaim` 守卫回收该锁（Windows 0.1.0 的无 hostname 残留锁按本机死进程回收），存活/外部主机/损坏锁仍拒绝。项目目录仍有 `.baton/owner.lock`。Windows 上目录 fsync 不可用，目录项屏障跳过，文件数据仍 fsync。`strictStoragePath` 是可选实验性后端（目录需离线初始化），使用自己的 `owner.lock`，仅支持 POSIX；`strict-storage.js`/`domain-owner.js` 同时服务默认与严格后端的锁。Git 部分同步相关状态/事件不安全；手工编辑或同步期间应停写。
- 迁移（2026-11-21 二八原则）：`scripts/migrate-lean.mjs` 离线导入指定项目（命令示例见 [USER-GUIDE.zh.md](USER-GUIDE.zh.md)「迁移」，随 npm 包发布），不能归属的记录跳过；`migration.js` / `strict-import.js` 是未完成严格草稿，不使用，也不在 `package.json.files` 中。已迁移 `dsh-suite` 项目（31 issue / 7 task / 279 event），旧域已备份为 `<域>.pre-project-<时间戳>`，`baton` 域写入了 `meta/projectStorageV1` 切换标记。其他项目（`data/automation`、`dsh-mcp-autoload`）、4 条无 issue 的 task、1 条死信 `dispatch-209`、无法归属的事件未迁移，保留在旧域备份中。本轮未重做真实宿主迁移联调。

## 项目归属（分项目）

issue 的「项目」= DSH 工作区（`workspaceRegistry`），不是自造的目录字段：

- 建 issue 时把 `payload.cwd`（建单会话的 cwd）经 `describeWorkspace()` 解析成
  `{workspaceId, workspaceTitle, workspacePath}` 供当前运行时使用；共享状态不得把旧机器绝对路径作为项目归属；**取最深匹配**（子目录
  里的工作区不能被父工作区抢走，`/code/suite/plugin` 归 `plugin` 而不是 `suite`）。
- `workspaceRegistry` 是可选服务（`ctx.get`）：headless 没有它时退化为
  `{workspaceId: null, workspaceTitle: 目录名, workspacePath: cwd}`，仍然可分项目，只是没 id。
- 旧数据迁移须离线明确归属；不得依赖回放历史事件猜测归属。
- 面板：`listIssues(limit, workspace)` + `workspaces()`（`{id,title,path,count}`）；项目切换在工具栏右端
  （最近 3 个项目按钮 + 悬停菜单），`全部项目` 的 key 是空串（网关注解要求每个声明参数都传值）。
- **`projectTitle()` 不能读 `entry.title`**：issue 自己的 title 就是需求标题，读了会把 issue
  标题当项目名渲染（已踩过）。项目名只读 `workspaceTitle`，再退回 `workspacePath` 的末段。
