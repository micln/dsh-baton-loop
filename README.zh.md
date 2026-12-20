# dsh-baton-loop（Baton）

**把需求交给 DeepSeek Harness agent，再交回来验收。** Baton 为 DSH agent 提供持久事件总线、需求工作流和唤醒决策层。

[English](README.md) | 中文

![Baton 面板](docs/screenshots/panel-needs-me.png)

DSH 已经能在会话里运行 agent。Baton 补的是中间这一层：什么事该唤醒 agent、由谁决定、谁在等结果。

- **入口从不直接唤醒。** Webhook、脚本和评论只变成总线事件，然后停下。
- **由消费方决定。** 需求绑定的会话、规则或机器人决定唤醒谁；每次唤醒与拦截都会记录。
- **需求的生命周期比会话长。** 评论、证据和决策都留在需求上。

> **状态：0.1.0，尚未发布到 npm；项目存储与迁移集成仍在复核。** 当前 checkout 有自动化测试覆盖；真实宿主与真实模型的验证边界见 [VALIDATION.md](docs/contributing/VALIDATION.md)。要求 DSH `>=0.2 <0.4`；面板、HTTP 入口和 MCP 需要 web 或 desktop profile，工具和存储也可在 headless 下使用。

## 快速开始

需要 Node `^22.19.0 || >=24.0.0` 和一个 DSH profile。

1. 把本插件加入 profile，然后重启这个 DSH 实例：

   ```sh
   dsh plugin --profile <profile> add /absolute/path/to/dsh-baton-loop
   dsh --profile <profile> --dump-config | grep workbench
   ```

   host 半在重启后加载；client 半在之后的编辑中热更新。

2. 在 DSH 侧栏打开 **Baton**，点 **＋ 新建需求**（标题、正文、工作区）。选择跟进的机器人，或者把需求留在需求池里。
3. 机器人会在自己的会话里开工，并用证据提交验收（`baton_issue_submit`）；你在面板里通过或打回。通过验收不会唤醒任何人，打回会唤醒跟进会话。

不碰真实 profile，也可以先开一个 scratch profile 试：

```sh
dsh plugin --profile scratch add /absolute/path/to/dsh-baton-loop
dsh --profile scratch --dump-config | grep workbench
```

## 提供什么

| 能力 | 说明 |
|---|---|
| 需求与验收 | 按项目归属的需求、评论流、标签、验收标准与证据、独立审查，以及持久可查的唤醒决策日志。 |
| 机器人与派发 | 有名字的 agent 配置：提示词、模型、并发、工具/MCP/Skills 策略；支持排队、会话续用、恢复与唤醒预算。 |
| 面板 | 整页 Baton 看板：需求、事件（含死信与重试）、关系、机器人、设置；支持搜索、快捷键和草稿。 |
| 自动化 | 可选的多阶段流程、自动派审、出站通知（通用 JSON / 钉钉）、CI/PR 关联、MR 审查，以及按需求创建 git worktree 并手动合入或发 PR。 |
| 入口 | 19 个 `baton_*` agent 工具、HTTP 入口（`/workbench/ingress/generic`、`/github`）和无状态 Streamable HTTP MCP（`/mcp`）。 |
| 存储 | 本机运行时状态在宿主 `baton` 存储域；可共享的项目状态在 `<workspace>/.baton/`。 |

## 文档

完整索引见 [docs/README.md](docs/README.md)。

- **了解怎么用：** [使用指南](docs/guides/USER-GUIDE.zh.md)（[English](docs/guides/USER-GUIDE.md)）覆盖面板、需求旅程、验收、机器人、阶段、CI/MR、worktree 与设置。
- **配置：** [配置参考](docs/guides/CONFIGURATION.zh.md)（[English](docs/guides/CONFIGURATION.md)）包含 profile YAML、MCP、入口、通知和规则。
- **查行为：** [LIFECYCLE](docs/guides/LIFECYCLE.md)、[BOTS](docs/guides/BOTS.md)、[SETTINGS](docs/guides/SETTINGS.md)、[STAGES](docs/guides/STAGES.md)、[WORKTREE](docs/guides/WORKTREE.md)、[CI-LINK](docs/guides/CI-LINK.md)、[MR-LINK](docs/guides/MR-LINK.md)、[REVIEW-NOTIFY](docs/guides/REVIEW-NOTIFY.md)、[PROGRESS](docs/guides/PROGRESS.md)、[FLOWS](docs/guides/FLOWS.md)、[MCP](docs/guides/MCP.md)、[DATA-MODEL](docs/guides/DATA-MODEL.md)、[PANEL-CLIENT](docs/guides/PANEL-CLIENT.md)（面向开发）。
- **参与维护：** [AGENTS.md](AGENTS.md) 是命令与必须遵守的规则；[架构](docs/contributing/ARCHITECTURE.md)、[硬约束](docs/contributing/HARD-CONSTRAINTS.md)、[验证](docs/contributing/VALIDATION.md)、[发布说明](docs/contributing/RELEASE.md) 面向维护者。

## 开发

```sh
npm test                     # node --test "test/**/*.test.js"，离线
npm run watch:client         # 纯数据 chunk 变化时 touch src/web/client.js
npm pack --dry-run           # 核对发布文件白名单
node scripts/host-smoke.mjs  # 隔离 DSH_HOME 的真实宿主冒烟
```

源码在 `src/` 下按职责分组：`host/`（DSH 适配器、Remote 面、配置）、`domain/`（事件、需求、策略与阶段模型）、`storage/`（持久化、设置、迁移）、`runtime/`（派发、唤醒、机器人、队列、恢复）、`integrations/`（HTTP/MCP 入口、CI/MR、worktree、通知）、`tools/`、`api/`（面板查询与命令）、`web/`（浏览器 bundle 及同目录的 `client.*.js` chunk）。测试在 `test/` 下镜像同样的分组；`test/meta/` 放架构与文件大小棘轮。

## 卸载

```sh
dsh plugin --profile <profile> remove dsh-baton-loop
```

卸载插件不会删除 `<workspace>/.baton/` 下的项目数据，也不会删除本机的 `baton` 存储域；手动清理前请先检查并备份。

## License

MIT
