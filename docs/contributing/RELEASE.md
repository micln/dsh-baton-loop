# 发布与已知偏离

从 `AGENTS.md` 拆出（2026-11-27）。与设计文档的差异、发布前检查项。

## 已知偏离设计文档的地方

- 设计里的「L-judge 批量裁判」与「审计视图」属于 M5/M6，本次没做（只留了 `rules` 播种位）。
- 设计里的通知三选项，实现了 (a) 写回发起者会话 + (b) `notify.outbound` HTTP POST；(c) macOS osascript 没做。
- schedule 桥接没有做独立模块：定时触发走 `POST /workbench/ingress/generic`（launchd/cron 自己 curl），因为 DSH 自带 schedule 已经能直接投递会话，再包一层只会增加耦合。

## 发布流程

- GitHub 仓库是 `micln/dsh-baton-loop`，`package.json` 的 `repository.url` 与 `homepage` 都指向它。
- `.github/workflows/publish.yml` 由 `v*` tag 推送、GitHub Release 发布或手动 `workflow_dispatch` 触发：校验 tag 与 `package.json.version` 一致 → `npm test` → 版本已在 npm 上则跳过发布 → `npm publish --provenance` → tag 触发时创建 GitHub Release。
- Trusted Publisher（npm 包设置）：GitHub Actions，仓库 `micln/dsh-baton-loop`，workflow 文件名 `publish.yml`，允许 `npm publish` 与 `npm stage publish`。
- **0.1.1 起实际发布使用仓库 secret `NPM_TOKEN`，不是 OIDC。** 该配置本身正确，但 GitHub 对该仓库默认签发 immutable OIDC subject claim（`repo:micln@.../dsh-baton-loop@...`），npm 的 token exchange 返回 `OIDC token exchange error - package not found`（[npm/cli#9969](https://github.com/npm/cli/issues/9969)）；GitHub API 也无法关闭 `use_immutable_subject`。在 npm 修复前，workflow 在 Publish 步骤用 `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}`，并保留 `setup-node` 的 `registry-url` 以写出认证配置。该 granular token 仅限 `dsh-baton-loop` 发布、创建于 2026-12-27、90 天有效（2027-03-27T01:24:53Z 到期）；到期前在 npm Access Tokens 轮换，再 `gh secret set NPM_TOKEN --repo micln/dsh-baton-loop`。npm 修复后可以移除 secret 并恢复纯 OIDC。
- 发新版：更新 `package.json.version` → commit（author 与 committer 邮箱都用 `zhrlnt@gmail.com`）→ push `master` → `git tag vX.Y.Z` → `git push origin vX.Y.Z`。tag 必须指向包含 `.github/workflows/publish.yml` 的提交。用 `npm view dsh-baton-loop dist-tags` 核对 `latest`；registry 可能延迟几分钟。
- 只读查看 Trusted Publisher（`npm trust list`）或执行 `npm trust` 也可能要求 2FA；npm CLI 会给出网页验证链接。

### 0.1.0 的首次发布（一次性 bootstrap）

npm 不支持用 OIDC 首次发布一个尚不存在的包（[npm/cli#8544](https://github.com/npm/cli/issues/8544)），所以 0.1.0 是通过维护者账号的网页登录 + WebAuthn 2FA 做了一次性 `npm publish --access public`。npm 先创建 `0.0.0-stage` 占位版本，约 4 分钟后 `0.1.0` 上架、`latest` 指向它。之后已按上面的配置绑定 Trusted Publisher。**后续版本不要本地 `npm publish`**；将来若发布全新包名，仍需先 bootstrap 首个版本才能配置 Trusted Publisher。

## 已发布版本

- **0.1.1（2026-12-27）**：npm `dsh-baton-loop@0.1.1`（`latest`，registry 约 2 分钟后可见）；GitHub tag `v0.1.1`（publish commit `16c3779`）；[Actions run 52037842168](https://github.com/micln/dsh-baton-loop/actions/runs/52037842168) 成功（测试、Publish、GitHub Release 全过）；[Release v0.1.1](https://github.com/micln/dsh-baton-loop/releases/tag/v0.1.1)。修复 Windows 首次启动因目录 `fsync` `EPERM` 导致的 `workbench` 服务不可用；本机 desktop profile 已更新到 0.1.1，需重启 DSH 加载。
- **0.1.0（2026-12-20）**：npm `dsh-baton-loop@0.1.0`（`latest`）；GitHub tag `v0.1.0`；[Actions run 50585005078](https://github.com/micln/dsh-baton-loop/actions/runs/50585005078) 成功（`Publish` 因版本已存在按设计跳过，GitHub Release 已创建）。npm 版本列表另有自动占位的 `0.0.0-stage`，不要安装或引用它。

## 其它注意

- `@deepseek-ai/dsh-typert-protocol` 是 optional peer：本仓库为本地开发用 `npm i --no-save` 装过一份，不要提交 `node_modules`。
