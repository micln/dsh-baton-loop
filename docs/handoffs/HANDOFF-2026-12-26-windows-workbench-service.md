# 交接：Windows 首次启动 `workbench` 服务不可用（2026-12-26）

> 一次性交接快照。现行行为以代码、[`docs/guides/CONFIGURATION.zh.md`](../guides/CONFIGURATION.zh.md) 与 [`VALIDATION.md`](../contributing/VALIDATION.md) 为准。

## 现象与根因

用户安装 `dsh-baton-loop@0.1.0` 后第一次打开面板报：

```
gateway/service-unavailable: typert gateway: workbench/listIssues: active Service "workbench" is unavailable
```

宿主侧 `include:workbench` 为 active，但 `workbench` Remote 服务没有注册。直接根因不在 Typert 协议解析：`src/storage/domain-owner.js` 的 `acquireDomainOwner()` 写完 `$DSH_HOME/storages/baton.lock` 后调用 `fsyncSync` 同步父目录；Windows 对目录句柄 `fsync` 返回 `EPERM`。启动因此在 `mountService()` 之前进入 catch，锁文件留在磁盘；之后每次启动看到残留锁并报 `domain already owned`。当前 desktop profile 的锁记录是 2026-12-20 创建、pid 已退出的旧实例，与安装日志时间一致。

同类 Windows 问题还有：`project-files.js` 的备份用只读句柄 `openSync(backup, 'r')` 后 `fsyncSync`，Windows 同样 `EPERM`；`bot-store.js`、`settings.js`、`stage-store.js`、`strict-import.js` 各自复制了目录 fsync。

## 修改

- 新增 `src/storage/fsync-directory.js`：POSIX 保留目录 fsync；Windows 跳过不支持的目录项屏障。文件内容 fsync 不变。`domain-owner.js`、`project-files.js`、`bot-store.js`、`settings.js`、`stage-store.js`、`strict-import.js` 改用该 helper。
- `project-files.js` 的备份句柄改为 `'r+'`，让 Windows 也能 fsync 备份字节。
- 新增 `replaceFileSync`：Windows 上 `renameSync` 因扫描器/索引器短暂占用而报 `EPERM` / `EACCES` / `EBUSY` 时有界退避重试（最多 24 次、约 2 秒），仍失败则抛出原错误，不改变不确定提交的报告语义；项目文件、机器人、设置、阶段存储共用。
- `domain-owner.js` 新锁写入 `pid` 与 `hostname`；新增 `.reclaim` 守卫，仅回收本机已退出 pid 的合法 v1 锁（Windows 兼容 0.1.0 无 host 的残留锁）；存活、外部主机、损坏锁仍 fail-closed。
- 测试：Windows 上按平台限定目录 fsync / symlink / 只读 mode 断言；strict storage 与 offline migration 套件在 Windows skip（产品明确 POSIX-only）；worktree-merge 测试改用 `mkdirSync`；`scripts/host-smoke.mjs` 改用系统临时目录，Windows 经 `cmd.exe` 调用 `dsh.cmd` 并用 `taskkill /t /f` 清理进程树。
- `package.json` 的 `npm test` 固定 `--test-concurrency=4`，降低 Windows 实时扫描与多进程临时文件写入的 rename 争用；配合 `replaceFileSync` 的有界退避。

## 验证

- Windows 全量 `npm test`：**972 tests / 908 pass / 0 fail / 64 skipped**（54 条 POSIX-only strict/migration skip + 原有 10 条 skip）。
- Linux/WSL 复核（Debian + Node v24.11.1，clone `v0.1.1`）：**976 tests / 966 pass / 0 fail / 10 skipped**。
- `npm pack --dry-run`：**70 files**，含 `src/storage/fsync-directory.js`，不含 `migration.js` / `strict-import.js`。
- `node scripts/host-smoke.mjs --port 0`：profile / plugin add / dump-config / host start / startup log / cleanup 通过，停在已知 `/plugins/events` 404 基线。
- 隔离真实宿主（含预先写入的 0.1.0 残留锁）：`workbench/status` 返回 `ready:true`，`workbench/listIssues` 正常返回，锁被回收并写入 hostname，无 `startup-*.log`。

## 未验证与用户恢复

- 2026-12-27：`0.1.1` 已通过 tag 触发的 [Publish workflow](https://github.com/micln/dsh-baton-loop/actions/runs/52037842168) 发布到 npm（`latest`）并创建 GitHub Release。发布认证因 GitHub immutable OIDC subject claim / npm/cli#9969 暂用 package-scoped `NPM_TOKEN` secret，细节见 [RELEASE.md](../contributing/RELEASE.md)。
- 2026-12-27：本机 desktop profile 已执行 `dsh plugin --profile desktop add dsh-baton-loop@0.1.1`，磁盘依赖与 `list_bundles` 均为 `0.1.1`、enabled true；正在运行的 DSH desktop 进程需完全重启才会加载新代码。仅手动删除 `$DSH_HOME/storages/baton.lock` 不能恢复 0.1.0：旧代码会在同一次启动再次因目录 fsync 失败并留下锁；新版本会自动回收旧残留锁。
- 未在真实浏览器中点击面板复测；Windows 全量单测通过（972/908/0/64），Debian WSL + Node v24.11.1 的 Linux 全量复核通过（976/966/0/10）。
