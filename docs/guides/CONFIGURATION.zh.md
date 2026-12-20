# Baton 配置

[English](CONFIGURATION.md) | 中文

profile 级配置、MCP 端点和种子规则。面板里可改的旋钮及其全局/项目两层见 [SETTINGS.md](SETTINGS.md)；MCP 协议细节见 [MCP.md](MCP.md)。

## MCP 端点（Claude Code 等外部客户端）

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

MCP 面工具名不带前缀（`issue_create`、`issue_comment`…），与 DSH 的 `baton_*` 工具同一份定义。调用者是外部 actor `mcp`：不是 human、不是 DSH 会话，也不会成为 `mainSessionId` 的默认值；要 DSH agent 接手用 `assignee` 或显式 `mainSessionId`。协议范围、鉴权与限制见 [`docs/guides/MCP.md`](MCP.md)。

## Profile 配置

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
