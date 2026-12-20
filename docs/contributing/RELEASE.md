# 发布与已知偏离

从 `AGENTS.md` 拆出（2026-11-27）。与设计文档的差异、发布前检查项。

## 已知偏离设计文档的地方

- 设计里的「L-judge 批量裁判」与「审计视图」属于 M5/M6，本次没做（只留了 `rules` 播种位）。
- 设计里的通知三选项，实现了 (a) 写回发起者会话 + (b) `notify.outbound` HTTP POST；(c) macOS osascript 没做。
- schedule 桥接没有做独立模块：定时触发走 `POST /workbench/ingress/generic`（launchd/cron 自己 curl），因为 DSH 自带 schedule 已经能直接投递会话，再包一层只会增加耦合。

## 发布注意事项

- GitHub 仓库是 `micln/dsh-baton-loop`，`package.json` 的 `repository.url` 与 `homepage` 都指向它。
- 不本地 `npm publish`（token 被 2FA 策略禁用），走 CI 的 Trusted Publishing。
- `@deepseek-ai/dsh-typert-protocol` 是 optional peer：本仓库为本地开发用 `npm i --no-save` 装过一份，不要提交 `node_modules`。
