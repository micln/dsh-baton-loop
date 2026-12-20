# 通用插件开发手册（dsh-suite 工作区）

2026-11-27 从工作区根 `AGENTS.md` 拆出：根目录现在只做索引与红线，通用流程、宿主加载模型、调试、
测试、发布与坑库都在这里。插件专属细节仍写在各插件的 `AGENTS.md`。
宿主源码看工作区根 `deepseek-harness-src/`（只读）。

## 2. 插件骨架

### 2.1 目录

照 `dsh-quick-reply/` 抄最快：

```
<plugin>/
├── package.json           # dsh.bundle / dsh.client 声明，exports、files
├── index.js               # host 半：Cordis 插件（export name + apply）
├── client.js              # 浏览器半：window.__ModuleLoader__.load(...)
├── cordis.patch.yml       # loader patch：把插件插进 Cordis 配置树
├── locale/{en,zh}.json    # 插件展示元信息（meta.title / meta.description）
├── *.test.mjs / *.test.js # node --test
├── README.md              # 英文主档（见 2.8）
├── README.zh.md           # 中文档（见 2.8）
├── AGENTS.md              # 面向 agent：本插件结构、命令、硬约束
└── .github/workflows/publish.yml
```

小/中型插件可以保持这个根目录平铺。代码量变大后按职责分层到 `src/`（如 `src/host`、`src/domain`、`src/storage`、`src/runtime`、`src/web`），同时把 `exports`、`files`、测试与脚本里的相对路径指向实际位置；`dsh-baton-loop` 是分层后的例子，模块地图见其 [`docs/contributing/MODULES.md`](contributing/MODULES.md)。

### 2.2 package.json

```jsonc
{
  "type": "module",
  "exports": {
    ".": "./index.js",
    "./client": "./client.js",           // 必需：client 半靠它解析
    "./locale/*.json": "./locale/*.json" // 必需：locale 元信息靠它解析
  },
  "files": ["index.js", "client.js", "cordis.patch.yml", "locale/*.json", "README.md", "README.zh.md"],
  "engines": { "node": "^22.19.0 || >=24.0.0", "dsh": ">=0.2.0 <0.4.0" },
  "repository": { "type": "git", "url": "git+https://github.com/<owner>/<plugin>.git" },
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },   // 可为单文件或有序数组
    "client": {
      "platform": "web",                            // 必须显式等于 "web"
      "immediately": true,
      "inject": ["@deepseek-ai/dsh-client-ui-conversation"]  // 模块图前置行，见 2.4
    }
  }
}
```

- `dsh.bundle.patch` 是**可安装**的必要条件；只声明 `dsh.client` 会被列表站的收录 gate 拦下（上游校验 `dsh.bundle`）。
- `repository.url` 必须指回本仓库：awesome-dsh-plugin 的 npm 映射靠它认领，漏了站点永远不显示 npm 安装命令；改地址要**重新发版**才生效（旧版本 manifest 已固化）。
- `files` 是发布白名单。新增任何运行时文件立刻登记，`npm pack --dry-run` 核对。

### 2.3 host 半（`index.js`）

功能全在浏览器时的最小形态：

```js
export const name = 'quick-reply'   // loader 诊断里显示的插件名
export function apply() {}          // 无宿主行为就留空
```

需要宿主能力时用 Cordis：`apply(ctx)` 里用 `ctx.effect()`（注册即绑定生命周期）、`ctx.plugin()`（返回 Fiber，`fiber.dispose()` 卸载）、`ctx.set()` 提供服务。

### 2.4 client 半（`client.js`）

浏览器 bundle **不是 ESM**：不能用 `import`，也不能 import 任何 host 模块。

```js
window.__ModuleLoader__.load({
  id: 'dsh-quick-reply',
  factory(require) {
    const React = require('react')                                    // 只能 require 冻结模块表里的包
    const Primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    async function apply(ctx) { /* ctx.inject / ctx.locale / ctx.slots */ }
    return { name, inject, apply, core }   // core：暴露纯函数给 node --test
  },
})
```

两条极易踩错的语义：

- **返回对象上的 `inject` 是 Cordis 服务依赖，且是硬依赖**：Cordis 对 `inject` 里每个名字都要求存在实现，任一缺失该插件就停在 PENDING（client 半可观测为 `waitingFor`），**`apply` 根本不会执行**——不是"回调晚点来"。要让可选服务真正降级，就别把它放进 `inject`，改成 `ctx.get('webTerminals')` 后判空。`dsh-quick-reply` 踩过这个坑（可选服务曾被写进 `inject`），已在 `b028f88` 修掉，现在只 `inject` 必需的 `slots` / `locale` / `sessions`。
- **`package.json` 的 `dsh.client.inject` 是另一回事**：它是"这些 client 模块行必须先加载"的**模块图前置**，不是服务依赖。名字撞车，别混。

其他约定：

- 纯逻辑一律挂到返回对象的 `core` 上，这是唯一能在 Node 里测到的部分。
- 持久化 key 带版本（如 `dsh-quick-reply:items:v1`），读取失败/损坏 JSON/超长必须回落到默认值并限幅。

### 2.5 client UI 约定

- **`conversation.composer.dock` 只有负 order 能用**（宿主自带 `activity`=0、`usage`=1，dock 之后固定渲染 context meter）。当前分配：

  | order | 归属 |
  |---|---|
  | `-100` | `dsh-quick-reply` |
  | `-50` | `dsh-mcp-autoload` |
  | `0` / `1` | 宿主 `activity` / `usage` |

  新增插件先查这张表，**不要硬编码别人的 order**；确实要挤进去就回填本表。
- 弹层用 `ReactDom.createPortal` 到 `document.body`，配 `useDismissOnOutsidePointer` + Escape 监听；**不要替换 app-root**。
- 样式只引宿主主题 token 并带 fallback；注入的 `<style>` 要**引用计数**，归零才 remove（否则卸载一个实例会删掉其他实例的样式）。
- 图标优先用 primitives 的内置图标，并**守卫取不到的情况**（`typeof Icon === 'function' ? h(Icon) : null`），否则 primitives 改导出名会白屏；仓库里的 `icon.svg` 列表站不会用（只收 GitHub 托管的 PNG/JPG/WebP）。当前 `dsh-quick-reply/client.js` 有守卫，`dsh-mcp-autoload/client.js` 仍是直接渲染，两处应对齐。
- 宿主壳里未必有 `window.confirm`，使用前 `typeof window.confirm === 'function'` 兜底。

### 2.6 locale

- `locale/en.json` 应当存在：结构 `{ "meta": { "title": "...", "description": "..." } }`，两者都必须是非空字符串。缺了不会崩，只是回退到 `package.json` 的 `name` / `description`（插件列表里就没有本地化标题与描述）。
- 文件名（去 `.json`）就是 language id，可放多份；缺 `title` 回退 `package.json.name`，缺 `description` 回退 `package.json.description`。
- 这套 JSON 只是**插件展示元信息**（插件列表里的标题/描述）。**运行期 UI 文案不走它**，走 client 半的 `ctx.locale.register(NS, DICTS)`（`{en, zh}` 两套要齐全），命名空间用点分名。

### 2.7 cordis.patch.yml

顶层是 loader patch 数组：

```yaml
- insert:                 # 新增 entry（插件随包带的那份就是这个形态）
    - id: quick-reply     # 全局唯一 id
      name: dsh-quick-reply
      config: {}          # 传给 apply(ctx)
# 覆盖/禁用已有 entry 时用：- id: <已存在的 id> / name: ... / disabled: true
```

### 2.8 双语 README（强制）

每个插件都要有英文和中文两份 README，并互相引用（照 `dsh-mcp-autoload/` 的形态）：

| 文件 | 语言 | 互引行（放在开头一段之后） |
|---|---|---|
| `README.md` | 英文（主档） | `English \| 中文（README.zh.md）` |
| `README.zh.md` | 中文 | `English（README.md） \| 中文` |

- **内容对等**：功能、安装/更新/卸载、使用说明、开发（结构、依赖、调试、测试）、发布，各节两份都要有；改一份就当次改另一份。
- 两份都必须在 `package.json` 的 `files` 里，否则不进发布包。
- 列表站用 `README.md` 出英文正文、`README.zh.md` 出中文正文（各 48 KB 上限），所以正文只留用户需要的内容，深水区写进插件自己的 `AGENTS.md`。
- 本地安装示例用占位路径（如 `/absolute/path/to/<plugin>`），不出现真实机器路径、用户名或主机名。

---

## 3. 宿主加载模型与排查入口

> **要研究 DSH 本体实现：源码就在本工作区的 `deepseek-harness-src/`**（上游 checkout，独立 `.git`，默认分支 `master`）。它是**只读参考**：不要在其中提交、打 tag 或改文件试效果。查宿主行为（client 模块图、插件路由、CLI、profile 加载等）**直接读这个目录**，不要瞎找；目录内检索/搜索随便用（§7.1）。桌面 App 运行时加载的是打包产物（`.asar`），与这份 checkout 不自动同步——查「源码怎么写」看 `deepseek-harness-src/`，查「当前实例实际加载了什么」看下文的 `--dump-config` / `/plugins/events`。

一个 profile 的 entry 树由四层按序拼接（**后面的覆盖前面的**）：

```
空 entry 列表
  → dsh.profile.bundles 里每个 bundle 的 patch（按数组顺序）
  → $DSH_HOME/profiles/<profile>/cordis.patch.yml
  → $DSH_HOME/cordis.patch.yml
  → launcher 的 --patch
```

- `dsh plugin` 是 **pnpm 透传**（`forwarding the remaining arguments to pnpm in the profile directory`）。它把依赖写进 `$DSH_HOME/profiles/<profile>/package.json`（本地克隆记成 `link:<绝对路径>`），并把包名追加进 `dsh.profile.bundles`。
- client 半入口解析：读最近祖先 `package.json` 的 `dsh.client`，要求 `platform === "web"`，再取 `exports["./client"]`；字节通过 HTTP 路由发出（**不内联进 HTML**）：入口 bundle 是 combo 形式 `/plugins/??<id>[,<id2>]/client.js&rev=<rev>`（注意是 `??` 与 `&`；写成 `/plugins/<id>/client.js?rev=` 会 404），chunk 才是 `/plugins/<id>/<file>?rev=<rev>`；rev 不可变。

排查入口（按顺序用）：

```sh
dsh --profile <profile> --dump-config            # 组合后的完整 entry 树，每段标注来源；查"插件进没进树"首选
curl -N http://127.0.0.1:<port>/plugins/events   # 实时 client 模块图（每行 id/rev/inject/immediately）+ rebuilt 帧
$DSH_HOME/logs/startup-<ISO>-<uuid>.log          # 仅启动失败时落盘：失败插件表（包/错误/栈）+「等待服务」表
$DSH_HOME/profiles/<profile>/.plugin-manager/logs/operation-<id>/pnpm.log   # 每次 dsh plugin 的 pnpm 输出
```

**判断插件是否真的加载，看 `--dump-config` 或 `/plugins/events`，不要看 `node_modules`**（profile 里可能残留已卸载包的 symlink）。

---

## 4. 调试循环

```sh
# 1. 把本地克隆注册进目标 profile（记成 link: 依赖）
dsh plugin --profile <profile> add <workspace>/<plugin>
# 2. 重启对应实例使其进入树；之后改 client 半见下
```

- **先确认改的是哪个实例**：桌面 App 用 `desktop` profile，`dsh web` 用 `web` profile，两者互不影响。改一个 profile 不会影响另一个正在运行的窗口。
- **client 半**：保存即热替换。宿主自带的 client HMR 每 500ms 轮询已加载 client 资源的 `{mtimeMs, ctimeMs, size}`，变化后经 `/plugins/events` 推 `rebuilt`，浏览器替换该插件 bundle——**无需重启宿主、无需刷新页面**（bundle 重载会重置该插件的前端状态）。没生效就去「设置 → 插件」重试。
- **host 半**：改 `index.js` 不会自动重载（宿主 HMR 只监听配置文件，不监听源码目录）。重启最稳；宿主文档另称已链接包的目标文件变化会在下一次重新组合时被替换——**这条只有文档依据、未实测**。
- `pnpm run dev:web` 属于 DSH 本体源码（`deepseek-harness-src/`），**与插件开发无关**（插件无构建步骤，源码即产物），不要引用它。
- `dsh plugin --profile desktop list` 可用；但 `dsh --profile desktop --dump-config` 会被拒（desktop profile 由 Electron 排他管理）。
- 改完先自测，再让用户验证；验证不了的就直说不确定。

---

## 5. 测试与验证

```sh
npm test             # node --test；两个包都无 node_modules，离线全绿
npm pack --dry-run   # 核对发布白名单：运行时文件一个不少，测试/临时文件一个不多
```

- 测试**不依赖网络、不装依赖**。
- `client.js` 的两种测法（都在用，任选）：
  - `new Function(readFileSync('client.js','utf8'))()` + 桩 `globalThis.window.__ModuleLoader__.load` 捕获 factory，用 `Proxy` 兜 react/primitives，断言 `core`；
  - `runInNewContext` 求值 + 桩 `ctx`，适合**校验 host/client 两侧 descriptor 契约一致**（去掉 `sourceLocation` 后 `deepEqual`）。
- `.test.js` 与 `.test.mjs` 都会被 `node --test` 拾取。
- 纯逻辑测边界：空值、超长、损坏 JSON、越界索引、非法语法、原型链键（`__proto__`）。

---

## 6. 发布与收录

```sh
git checkout master && git pull origin master
# 改 package.json 的 version（必须等于 tag 去掉 v 前缀）
git commit -am "chore: release X.Y.Z"
git push origin master
git tag vX.Y.Z && git push origin vX.Y.Z
```

- **禁止本地 `npm publish`**：账号 token 被 2FA 策略禁用，只有 CI 的 Trusted Publishing（OIDC）能发（来自项目历史记录，仓内无法验证）。`npm deprecate` / `npm unpublish` 不支持 OIDC，需要人工 OTP。
- workflow：校验 tag == `package.json` version → `npm test` → 版本已存在则跳过 → `npm publish --provenance` → 建 GitHub Release；需要 `id-token: write` 与 npm ≥ 11.5.1。
- `dsh-quick-reply` 的 workflow 显式带 `--access public`（首次发布时加的；`dsh-mcp-autoload` 的 workflow 没有这个参数，也一路发布成功——两个包都是 unscoped，**它是否必要未证实**）。
- 发布后核对 `npm view <pkg> dist-tags`；registry 传播有几十秒延迟（历史经验，未实测），别把延迟当失败。
- 收录到 awesome-dsh-plugin：条目、两项 CI、合并后站点生效时序（**合并 ≠ 页面完整**，npm 命令与 README 要等 nightly 探测）见 [PUBLISHING.md](../../dsh-mcp-autoload/PUBLISHING.md)。

---

## 7. 工作守则（硬约束）

1. **文件系统红线**（最高优先级）：红线保护的是**系统目录与其他磁盘**，不是项目代码——禁止扫描 `/`、`/Volumes/*`、`/System`、`/usr`、`/etc`、`/Applications`、`~/Library` 等，以及 `find ~`、`mdfind`、`locate`、`du -s /` 这类全盘 / 全家目录检索。**项目目录内的 `glob`、递归 `grep`/`rg` 随便用，不需要逐次申请**（含本工作区、各插件仓库、`deepseek-harness-src/`），只请排除 `node_modules/`、`dist/`、`build/`、`.git/`，否则结果会被淹没。只有跨项目、或覆盖整个家目录的批量检索，才需先说明「范围 + 命令 + 目的」。
2. **不写个人环境信息**：MD 与代码里只出现仓库相对路径或 `$DSH_HOME` 占位，不写具体机器的绝对路径、用户名、主机名、内网域名。
3. **多会话隔离**：本工作区常年多会话并行。改动在 worktree 里做，收尾核对主工作区未被污染：
   ```sh
   git -C <plugin> worktree add /tmp/<name> master
   # 只显式 git add 自己改的文件；禁止 git add -A / git commit -a
   git -C <plugin> worktree remove /tmp/<name>   # 必须收尾，否则留下 prunable 残留
   ```
4. **契约双写**：host 的 wire/descriptor 与 `client.js` 里的镜像手工同步，改一边必须改另一边（`dsh-mcp-autoload` 有 `wire.test.js` 钉死；`dsh-quick-reply` 目前只能人工核对）。
5. **发布白名单**：新增运行时文件 → 立刻加进 `files` → `npm pack --dry-run` 核对。
6. **凭据**：不本地 `npm publish`，不做需要 OTP 的 registry 写操作。
7. **DSH 版本范围**：上限 = 当前官方稳定版次版本 + 2（当前 0.3.x 即 `<0.4.0`）；升级 DSH 后若插件不兼容，再收窄或放开。`engines.dsh` 与 `peerDependencies` 由**两套规则**判定，照抄同一个范围会踩坑：
   - `engines.dsh`：DSH 用 `includePrerelease: true` 判定（宿主 `@deepseek-ai/dsh-app-boot` 的 `satisfies()`），简单上限就能覆盖 `0.3.0-rc.2`。
   - `peerDependencies`：npm 按**严格**预发布规则判定，同样的范围对 `0.3.0-rc.2` 判 `false`，安装报 `ERESOLVE`；必须在匹配的元组上带显式预发布分支。
   ```jsonc
   "engines": { "dsh": ">=0.2.1-0 <0.4.0" }                                // DSH 规则
   "@deepseek-ai/dsh-mcp-client": ">=0.2.1-0 <0.3.0 || >=0.3.0-0 <0.4.0"   // npm 规则
   ```
   已知取舍：`includePrerelease` 下 `<0.4.0` 也会接受 `0.4.0-rc.N`，需要严格排除 0.4.x 预发布时写 `<0.4.0-0`。**peerDependencies 只声明真正用到的宿主包**，用户安装报 `ERESOLVE` 通常是 peer 范围与宿主版本不匹配。

   **反例：纯 client 插件不要声明 `peerDependencies`。** client 半只能 `require` 宿主冻结模块表里的包（`react` / `react-dom` / `@deepseek-ai/dsh-client-ui-primitives`），这些包由宿主在浏览器里提供、**不在 profile 的 `node_modules` 里**，不是 npm 依赖；声明了只会让 npm 去 registry 解析并可能报 `ERESOLVE`。只有 host 半真正 `require` 的官方包才进 `peerDependencies`。见 §8。
8. **写用户文件必须可恢复**：加锁 → 备份 → 原子替换 → 写后校验；任何失败路径都不允许留下「文件声称的状态 ≠ 会话实际能做到的状态」。**例外**：`dsh-mcp-autoload` 的启停面板按用户要求**不写备份副本**（开关本身可逆），只保留加锁 + 原子替换 + 写后校验；其余插件仍要备份。
9. **代码风格**：全 ESM、**无构建步骤**（源码即发布产物）、2 空格缩进、单引号。
10. **改行为必须同步改文档**：README 的**两个语言版本**（§2.8）、该插件 `AGENTS.md`（结构/命令/硬约束）、本文件坑库。
11. **不编造**：API、命令、验证结果都标明是否实测；不确定就说不确定。
12. **坑要落地**：当次会话确认的新坑当场写进 §8，不留到下次。

---

## 8. 坑库（持续追加）

追加格式：`日期 | 症状 | 规则 | 证据`。只有**能复现、根因已确认**的才写进来。

| 日期 | 症状 | 规则 | 证据 |
|---|---|---|---|
| 2026-10-25 | 发布包缺文件，装完即坏 | 新增运行时文件立刻登记 `files`，发布前 `npm pack --dry-run` | `manifest.js` 曾漏登记，同次提交补上 |
| 2026-10-25 | 安装报 `ERESOLVE` / 幽灵依赖 | 只声明真正用到的 peer；范围带预发布分支 | `c5e2db9` 删掉未使用的 `@deepseek-ai/dsh-atomic-write` |
| 2026-10-25 | 中文/超长 server 名直接抛错 | 名称进入宿主 API 前规范化为确定性 slug（`^[A-Za-z0-9_-]{1,32}$`） | `8e1fef6` |
| 2026-10-25 | 慢写入者被当成 stale 踢掉 → 双写损坏 | 锁持有者 pid 活着就**绝不回收**；deadline 每轮循环顶部检查；release 只在 token 匹配时执行 | `9af5ce5` 推翻 `f229b79` 的 mtime 版 |
| 2026-10-25 | 锁文件是目录/被占时裸 `EISDIR` 逃出 | 回收路径的删除要 catch；锁等待有界（超时上限） | `65d7d5d`（删除要 catch）、`9af5ce5`（等待有界） |
| 2026-10-25 | 清备份误删用户同名文件 / 删掉刚回报给 UI 的那份 | 只匹配本插件产出的时间戳模式，并排除本次回报的备份 | 测试用 decoy 文件名钉死 |
| 2026-10-25 | 界面显示已禁用，会话里工具还在（或反之） | 禁用＝先卸载成功再写盘；启用＝写盘后挂载失败必须回滚，回滚失败写进错误字段而不是吞掉 | `65d7d5d`、`f229b79` |
| 2026-10-25 | 用户的 manifest 是 symlink 时直接拒绝 | 跟随 realpath，锁/读/原子 rename 都针对真实文件，保留用户的链接 | `f229b79` |
| 2026-10-25 | 读者看到半截 JSON / 权限位丢失 | 同级 temp（`wx`）+ `chmod` + `rename`；写完回读校验；mode 用 `mode & 0o777` 保留 | 测试断言 `0o640` 保持 |
| 2026-10-25 | 用户 JSON 里的 `__proto__` 被当真实条目 | 一律 `Object.hasOwn` + 类型校验，不用 `in`/真值判断 | 测试断言 `__proto__` 被拒 |
| 2026-10-29 | 契约漂移：host 与 client 两侧 descriptor 不一致 | 手工同步两份副本，测试对两侧 descriptor 做 `deepEqual` | `wire.test.js` |
| 2026-10-25 | 承诺"服务缺失只降级"，实际整个 dock 不注册（`dsh-quick-reply` 中招） | `inject` 是硬依赖（缺一即停在 PENDING）；可选服务不要放进 `inject`，改 `ctx.get()` 判空 | Cordis `fiber._refresh()` 语义；2026-10-31 `b028f88` 修复 |
| 2026-10-29 | 把 `dsh.client.inject` 当成服务依赖来读 | 它是 client 模块图的前置加载顺序，与服务 `inject` 无关 | client 模块图行 |
| 2026-10-31 | 两个插件抢同一个 dock order，触发器被挤到后面 | dock order 冲突时后到者让位（mcp 从 -100 让到 -50）；order 回填 §2.5 分配表 | `701a33b` |
| 2026-10-25 | 宿主壳里没有 `window.confirm`，点击直接抛错 | 用前 `typeof` 兜底 | `f229b79`（`dsh-mcp-autoload/client.js`） |
| 2026-10-31 | 卸载一个实例就把共享 `<style>` 删掉 | 样式注入做引用计数（`liveInstalls`），归零才 remove | `dsh-quick-reply` `5fadcc5`；`dsh-mcp-autoload` 自 `2add6d0` 起即如此 |
| 2026-10-31 | 首次发布 CI 失败 | 首发 workflow 显式 `--access public`（根因未证实） | `499bb7a`（仅 `dsh-quick-reply`） |
| 2026-10-31 | 插件只有单语 README，列表站上另一种语言没有正文 | 每个插件都要 `README.md`（英）+ `README.zh.md`（中）并互引，且都进 `files` | §2.8；`dsh-quick-reply` 当次补齐 |
| 2026-10-31 | 给纯 client 插件声明 `@deepseek-ai/dsh-client-ui-primitives` 为 peer | client 半只能 require 宿主冻结模块表，这些包**不在 profile 的 `node_modules` 里**（实测 web/desktop/headless/acp 四个 profile 均无），不是 npm 依赖；只有 host 半真正 `require` 的官方包才进 `peerDependencies` | `dsh-quick-reply` host 半零 require；同作者的 `dsh-mcp-autoload` 同样 require primitives 却未声明 |
| 2026-11-21 | 用户在输入框打字，client bundle 热更新后文字消失 | client 半每 500ms 轮询 bundle 的 `{mtimeMs,ctimeMs,size}` 热替换，**旧模块副本仍在跑**：草稿类持久化必须「显式清除」（关闭/提交成功才删键），空表单只跳过写入，绝不 `removeItem` | [`../AGENTS.md`](../AGENTS.md) 硬约束 19；`client.js` 的 `persistCompose(storage, state, clear)` + `wire.test.js` 的「过期空表单不擦新内容」 |
| 2026-10-31 | 插件展示文案写了代码证明不了的行为，投稿会被当"夸大"打回 | 展示描述（`locale/*.json`、`package.json.description`、投稿条目）只写代码能证明的行为：一次点击只发一条、`send(text)` 没传 mode 就不写「queue 模式」；README 与 locale 一起改 | recon 审计：`dsh-quick-reply/client.js:400/604-627/884`；`MAX_ITEMS`/`MAX_TEXT_LENGTH` 才是可写的数字 |
| 2026-10-31 | desktop 主插件 ACTIVE、样式存在，但快捷回复按钮缺失 | 可选 Remote 命名空间直接 `ctx.get('remote.skills')`；先 get `remote` 再读 `.skills` 仍触发依赖检查 | `669f8b0` / v0.2.3；子 fiber FAILED、注册入口回归测试先红后绿，用户 desktop 实测恢复 |
| 2026-11-21 | 插件卸载后重载，存储域仍被占用，服务无法重建 | `storageDomain.open()` 返回的域由调用方关闭；卸载须等待在途操作和写入再关闭，启动失败也要释放。完整 Gateway 热重载尚未验证 | `dsh-workbench/store.js` 与 [`../AGENTS.md`](../AGENTS.md)；真实 DomainFacility 隔离复现 `domain 'baton' is already open` |
| 2026-11-21 | 重启/刷新后插件的 `main` 整页没了，总是回到最后那个会话 | 宿主 `ui-layout` 的 `activePanelId` 只在内存里、从不持久化；插件要自己记（`dsh-baton-loop:last-view:v1`）并在注册完 `main` 槽后 `layout.selectPanel(<id>)` 恢复。`layout` 用 `scope.inject(['layout'], …)` 拿（可选服务，不进硬 `inject`）；`selectPanel` 对未注册 panel 抛错，失败要保留存储值下次再试 | `dsh-workbench/client.js` `restoreLastView()`；`ui-layout/src/client/stores.ts` 初值 `activePanelId: null`；`wire.test.js` / `sidebar.test.js` 钉死 |
| 2026-11-21 | 侧栏收起状态重启/刷新后丢失（`ctx.layout` 只有 `toggleSidebar()`，没有侧栏快照） | 侧栏偏好（`layoutInfo.sidebar` / `narrowExpanded`）同样只在宿主内存。插件侧补偿只能读 frame 的 DOM：`[data-shell-overlay]` 的父节点是 frame，`data-sidebar-collapsed` 存在即收起；用 MutationObserver 镜像 + 首次宽屏（≥1024，宿主 `SIDEBAR_AUTO_COLLAPSE`）恢复，窄窗口的自动收起不算偏好。别改成 monkey-patch `toggleSidebar`：宿主键盘快捷键绕过时状态会反 | `dsh-workbench/client.js` `watchSidebar()` / `sidebarState()`；`ui-layout/src/client/AppFrame.tsx` 的 `data-sidebar-*`；`wire.test.js` 四条侧栏用例 |
| 2026-11-21 | DSH 0.2.2 删掉 primitives 的 `useAnchoredPosition`，停靠栏插件渲染抛 TypeError 后被宿主静默摘掉（`dsh-mcp-autoload` 0.5.x、`dsh-quick-reply` 0.2.3 都中招） | 面板定位一律改 CSS anchor positioning（触发器 `style={{ anchorName }}` + portal 面板 `style={{ positionAnchor }}`，CSS 用 `right: anchor(right)` / `bottom: calc(anchor(top) + 8px)`，照宿主 `ui-model-selection/ModelSelect.module.css` 的 `.menu`）；**同时**加 `REQUIRED_PRIMITIVES` 探针 + React 错误边界，缺 API/抛错时渲染可见的「X · 渲染失败」，否则宿主只留空的 `div[data-slot-error]`，与"插件没内容"无法区分 | `dsh-mcp-autoload` `329b13e`（v0.6.1）、`dsh-quick-reply` `3e6d744`（v0.2.4）；`deepseek-harness-src` 0.2.2-rc.3 已无该 hook；无头 Chrome 157 实测面板右对齐且悬于触发器上方 8px |
| 2026-11-21 | 插件 `AGENTS.md` 长到 68 KB，会话里尾部章节被静默截断（`命令` 之后的规则全丢），agent 以为读过其实没读到 | 插件 `AGENTS.md` 必须留在 **65536 字节**以内（宿主注入预算，按字节不是按行）；体积大的专题（如面板结构）搬进该插件 `docs/`，文件顶部建「专题文档」索引表。超限时先拆专题，别指望压缩 | [`../AGENTS.md`](../AGENTS.md) 实测 68345 字节被截到 65135；抽出 [`docs/guides/PANEL-CLIENT.md`](guides/PANEL-CLIENT.md) 后 49.5 KB，360 测试不变 |
| 2026-11-22 | 把 client bundle 拆成兄弟 chunk（`client.<名>.js` + `require.async`）后，改 chunk 文件页面不更新 | 宿主 client 热更新只按**主文件** `{mtimeMs,ctimeMs,size}` 算 rev 并推 `rebuilt`；chunk URL 带主文件 rev，生效期首次 GET 的字节还会被服务端冻结、`immutable` 让浏览器也不重取。**只改 chunk 必须 `touch client.js`** 才生效（代价：该插件前端状态重置）。所以**逻辑块**不该为了行数拆 chunk；**纯数据块**（字典、CSS 模板——无 React、无状态、不进 `core`）可以拆，因为那次 `touch` 与「改 client.js 里的内联文案/CSS」代价相同（`dsh-baton-loop` 2026-11-22 已这么做：`client.js` 5418 → 4792，chunk `client.dicts.js` / `client.styles.js`） | `dsh` 0.2.2-rc.5 隔离 `DSH_HOME` + 无头 Chrome 实测：只改 chunk → rev 不变、无 `rebuilt`、同 rev 返回旧字节；`touch`/改主文件 → rev 变、推 `rebuilt`、页面更新。宿主源码 `packages/client/modules/src/index.ts:229/1184-1210`；细节 `HANDOFF-2026-11-21-file-size-split.md` |
| 2026-11-22 | 插件在全新 profile 里 `ready:true`、client 模块也在，但第一次写项目就 400 `project unavailable or invalid: unresolved workspace` | `??` 兜底**挡不住空数组**：宿主 `workspaceRegistry.list()` 在空注册表时返回 `[]` 而不是 `undefined`，`listed ?? config.cwd` 真的取了空列表 → 零项目。回退判断用 `Array.isArray(x) && x.length > 0`；「全新 profile 首次写入」必须进真实宿主冒烟 | `dsh-workbench/projects.js` 修复 + `plugin-projects-journey.test.js`「an empty workspace registry keeps config.cwd as a project」（先红后绿）+ [`scripts/host-smoke.mjs`](../scripts/host-smoke.mjs) 的 `cwd-only ingress`；dsh 0.2.2-rc.5 隔离实例实测 |
| 2026-11-22 | 自动续跑到上限后需求一直「进行中」、永久占并发槽，面板没有任何停因；日志里 `lastRelive.action='stopped'` 是唯一线索 | 「停止自动续跑」必须**改状态**（落 `blocked` + 原因文案），不能只写诊断字段：后台 `setInterval` 是无人值守的语义，只记日志等于用户永远看不到。自动产生的状态变更要带机器可读标记（`payload.automated:true`），并让 `policy` 对这类事件返回 `mode:'none'`，否则「停下来」这个动作本身又会唤醒刚判死的会话 | `dsh-workbench/liveness.js` `reconcileStalledIssues()` 达上限 emit `issue.blocked`；`policy.js` 对 `automated` blocked 返回 `mode:'none'`；`plugin-recovery.test.js`「the relive budget bounds how often a stuck requirement is woken」（先红后绿，旧代码 3 处断言 `+ 'in_progress' - 'blocked'`） |
| 2026-11-22 | 用 `dsh web` 打印的 token URL 打开面板，页面能渲染但所有 `/api/*` 返回 403 `forbidden`（面板显示 `transport failure ... HTTP 403`），看着像插件 RPC 坏了 | `dsh.localhost` 过不了宿主的 API Host 栅栏，`/api` 只认 `principal.kind === 'owner'`。**验证面板一律走回环 IP**：`http://127.0.0.1:<port>/?token=<token>`（token 见 `$DSH_HOME/logs/dsh-web-<port>.log` 最后一行，每进程一次性）。首页 200 不代表 `/api` 通 | `deepseek-harness-src/packages/client/connection/src/rpc-host.ts:157`（非 owner 直接 403）、`host/authentication-token/src/index.ts:33/73`（owner peer）、`api-request-trust.ts:121`（Host 栅栏）；2026-11-22 :<port> 实测：`dsh.localhost` 全 403，`127.0.0.1` 全 200 |
| 2026-11-22 | 无头浏览器里探针看到「滚动按钮不消失 / 点了没滚动」，像是产品 bug | 后台标签的 `requestAnimationFrame` 被节流，靠 rAF 合帧的自测测量不跑；探针读到的是上一帧。**先 `Page.bringToFront`，再轮询到 DOM 连续两次不变才判定**，不要固定 sleep 后直接读（本次因此误判过两轮） | `dsh-workbench/client.js` 的 `DetailScroll`（rAF 合帧 `measure`）；2026-11-22 无头 Chrome 实测：固定 400ms sleep 读到旧状态，`bringToFront` + 稳定轮询后结果与预期一致 |
| 2026-11-22 | 「人工解除受阻后重置预算」总是失效：单测里一直是旧预算 | 同一毫秒内的两次写入，`updatedAt` 与 `at` **相等**；用 `updatedAt > at` 判「之后」永远为假。时间戳比较要按「不早于」写 `>=`（或给 `at` 减 1），并且必须在固定时钟下写回归测试而不是靠真实 `Date.now()` 的抖动 | `dsh-workbench/liveness.js` 的 `issue.updatedAt >= (stored.at ?? 0)`；`plugin-recovery.test.js`「unblocking a requirement that spent its relive budget gives it a fresh budget」先红后绿 |
| 2026-11-22 | 点「结束需求」后列表行、状态胶囊、chip 都不变，手动刷新才消失（同一刻 `getIssue`/磁盘已是 closed） | Remote 方法返回的**对象里**不许放未 await 的 Promise：网关只解顶层，内层 Promise 被序列化成 `{}` 并立刻回包，真正的 emit/落盘/`refreshProjects()` 在响应之后才跑，面板紧接着的重扫只能读到旧快照。写成 `async` + `await`，照 `unblockIssue` 的形状 | `dsh-workbench/service.js` 的 `closeIssue`（全文件唯一漏 await 的方法，响应比自己的落盘早约 109ms、value 为 `{issue:{}}`）；`service.test.js`「closeIssue answers only after the close has been written」先红后绿 |
| 2026-12-15 | DSH 升到 0.3.0-rc.2 后自查插件兼容性，`engines.dsh` 与 peer 写的是同一个范围，却一个放行一个会在安装时报 `ERESOLVE` | `engines.dsh` 与 `peerDependencies` **两套判定规则**：DSH 判 engines 带 `includePrerelease`，npm 判 peer 严格；peer 必须带显式预发布分支（`... \|\| >=0.3.0-0 <0.4.0`），否则 `0.3.0-rc.N` 宿主装不上 | semver 7.8.6 实测：`>=0.2.1-0 <0.4.0` 对 `0.3.0-rc.2` 在 DSH 规则 `true` / npm 规则 `false`；`dsh-mcp-autoload` 0.6.2 改后两者皆 `true`；宿主源码 `@deepseek-ai/dsh-app-boot/lib/index.js` 的 `satisfies()` |
| 2026-12-16 | `dsh-mcp-autoload` 0.6.2 在 DSH 0.3.0-rc.2 上打开面板即报「加载 MCP 清单失败: gateway/internal: ctx.tools?.schemas is not a function」，server 一行都列不出来 | 0.3 把 `ctx.tools.schemas(scope)` 换成了 `ctx.tools.getAll(scope)`（返回整份 `ToolDefinition`，`name`/`description`/`parameters` 仍在）。读工具清单的 host 代码要**两代 API 兼容**（`typeof tools.schemas === 'function'` 优先，再退 `getAll`），并 try/catch 降级成「只有 server、没有工具」，别让一次读表失败把整块清单干掉 | 0.3.0-rc.2 asar 内 `@deepseek-ai/dsh-tools/src/index.ts:387` 的 `getAll(scope)`、`src/registry.ts` 的 `ToolRegistry`；0.2.2-rc.3 只有 `schemas()`（`packages/core/tools/src/index.ts:316`）。隔离 `DSH_HOME` + `dsh --profile web` 实测：旧代码报上述错，新代码列出 `time`（项目级 3 工具）与三个用户级 server，「已连接 4/4」，禁用/启用往返后 manifest 与工具同步 |
| 2026-12-16 | `dsh-mcp-autoload` 的启停会在 `.agents/mcp.json` 旁堆 `.bak-<时间戳>-<uuid>`，用户明确说不要备份 | 面板开关**不再写备份副本**：加锁 + 同级 temp + 原子 rename + 写后校验足够（读者看不到半截文件，开关本身可逆）。同理不要顺手清理目录里的 `.bak-*`——那是用户文件。删备份逻辑时要把 `setEnabled` 结果里的 `backupPath`、`wire.js`/`client.js` 的镜像 schema、locale 文案、测试一起删干净，否则 wire 契约漂移 | `wire.test.js` 对两侧 descriptor 做 `deepEqual` 会立刻报错；`manifest.test.js` 改成断言「一次开关只产生 manifest 一个文件、用户自建的 `mcp.json.bak-*` 原样保留」，23 用例全绿 |
| 2026-12-16 | 一个项目级 MCP 在面板里出现两次：项目级那行「挂载失败: serverName \"x\" is already in use by another mcp-client instance」，另有一条用户级「已连接 · 6 个工具」的同名行 | 同一会话里同一 `serverName` 只能有一个实例。`status()` 的「用户级」分类必须用**所有启用的项目条目名**做排除（不只是已挂载的），否则失败行的工具会被当成用户级 server 再列一遍；`discoverForAgent` 必须挡住同一 agent 的并发重入，并按 rawName **复用已有 fiber**，绝不重复 `ctx.plugin(McpClient)`；插件卸载要 `disposeMounts()`，因为 mount 挂在 agent scope 下、不随插件 fiber 卸载，残留实例会让下次加载撞名 | `index.js` 的 `_pending` 闸门、`previous.mounts` 携带复用、`disposeMounts()` 卸载 effect；`async-mount.test.js` 三条用例（第二次发现不重挂、并发发现只挂一次、遗留实例只出一行）；隔离 `DSH_HOME` + 强制二次/三次发现的诊断构建实测：面板单行、已连接 3 工具、4/4 |
| 2026-12-19 | `dsh-workbench` 一次瞬时写失败后每次 `flush()` 都返回 false；修第一版时同键背靠背写入又让旧失败重试把新值覆盖回旧值 | 写失败要有生命周期（首次 flush 报 false 并留 `lastWriteError`，之后 flush 重试，成功清错）；每个 record 用单调 generation 判断最新写，旧 op 的失败/重试不得记录或覆盖新值；测试要覆盖背靠背同键写、retry await 期间的新写、del↔put 互相取代 | `store.js` `failedWrites`/`writeSeq`/`latestWrites`；`store-write.test.js` 14 条；`dsh-workbench` 652 测试全绿时合入 |
| 2026-12-19 | `wakeCounts` 把被 budget/quiet_hours 压掉的唤醒算作已送达；单测全绿因为 fixture 用了 boolean，而生产记录是字符串 | 过滤枚举字段用真值/非空判断而不是 `=== true`；单测 fixture 从真实生产 record 抄形状（或在 dispatch 后读真实表），布尔假数据会掩盖类型漂移 | `service.js` `if (decision.suppressed) continue`；`index.js` 存 `suppressed: verdict.suppressed`（字符串）；`service.test.js` 新增 `'budget'` 回归，真实 dispatch 复现曾得 2 次而实际 1 次 |
| 2026-12-19 | 带批注的验收（面板/agent 工具）会先唤醒并复活已退休的跟进会话；打回被评论和 verdict 各唤醒一次；agent 评论还能顺带把排队需求开工 | 验收/打回批注随 verdict 走（`acceptedNote` / `progress.rejection.note`），**不要**在 verdict 前发会唤醒的 comment；任何评论路径不得裸调 `pumpNow()`，必须 `suppressPromotions` + `pumpNow({promote:false})`（或统一走 `addComment`） | `service.js` / `tools.js` / `commands-api.js`；`plugin-review-wake.test.js` 6 条；`dsh-workbench` 2026-12-19 |
| 2026-12-19 | 改完 host 半后跑 `node scripts/host-smoke.mjs`，在 `client module` 步骤失败：`/plugins/events returned HTTP 404` | 先在同仓库审计前基线（`97be4dd`）上交叉复跑：基线同样失败，说明是当前宿主版本/环境问题而非本次回归；记录为「未验证」，不要为此改产品代码。冒烟脚本的预期要与实际宿主版本对齐后再修 | 隔离 profile 实测两次（master 与 97be4dd）；dsh 0.3.0-rc.4 |
| 2026-12-19 | 需求验收通过了，但用了 worktree 的代码还在 `baton/<id>` 分支上，master 没动 | **worktree 只隔离工作区，不会自动合并**；验收 = 状态通过，不是 merge。要提供手动合入时，`git merge --squash` 后用目标分支上没有祖先关系的分支 head 判断「已合并」会永远误报未合并，必须记录/识别 squash 提交（`worktree-merge.js` 的 `Baton-Loop-Issue`/`Baton-Loop-Head` trailer）；仓库不允许 squash 时按仓库设置回退 merge commit；GitHub 的显示术语是 PR（GitLab/Gitea 才是 MR）。细节见 [`WORKTREE.md`](guides/WORKTREE.md) 与 `HARD-CONSTRAINTS.md` | `dsh-workbench` 2026-12-19 新增 `worktree-merge.js` / `worktree-pr.js`、`worktree-merge.test.js` 6 条真实 git 用例、`worktree-pr.test.js` 8 条 CLI 用例、`plugin-worktree.test.js` 2 条端到端、`worktree-panel.test.js` 5 条；真实 PR 创建/合并未验证 |

### 插件按钮缺失：排查教训（2026-10-31）

- **先查完整生命周期**：模块已到达却没有按钮时，立即检查页面 Loader 的主 fiber **及所有子 fiber** 的 state、依赖和错误；主插件 ACTIVE、样式存在、clientSync 无失败，都不能证明子插件正常。本次过晚检查子 fiber，拖长了排查。
- **按层收集证据**：目标 profile/安装 → `/plugins/events` 与资源响应 → 主/子 fiber → 原始 slot ledger → 组件错误与实际 props → CSS。一次收集关键状态，减少让用户反复复制零散 Console 脚本；每轮只验证一个明确假设。
- **别误读 React 树**：匿名/压缩函数名会漏检，优先查注册 ID 与所属插件；错误边界不携带 sessionId 是正常的，不能据此判断组件缺会话。`slotErrors: []` 不证明此前没崩溃；原始注册表与渲染后的有效 entry 要分开检查。
- **噪声不等于根因**：批次 404 要同时检查单资源回退；单资源 200 且插件 ACTIVE 后，先回到注册链路。本次在旧批次 404 上投入过多轮次，其原因仍未确认，不应归因于快捷回复。
- **可选服务读完整名称**：使用 `ctx.get('remote.skills')` 后判空；`ctx.get('remote')?.skills` 仍触发依赖检查，`?.` 不能阻止 getter 抛错。保持服务可选，缺失时按钮仍须注册。
- **测试覆盖故障入口**：纯函数全绿不能证明插件初始化成功；注册测试须覆盖受保护 Remote facade、有/无可选服务，并确认旧代码失败、修复后通过。桩注册测试不是完整 Cordis/React 集成测试，最终还要在原 desktop 场景验证。
- **平台差异不猜测**：web 正常不证明写法正确；版本号/插件源码相同不证明客户端产物及服务拓扑相同。无实际对照就标未验证，本次未确定 web 为什么没触发。
- **发布状态分层**：分别确认 Git 推送、CI 发布受理、GitHub Release、registry 可查询/可下载。CI 成功不等于已可安装；有 registry“处理中”证据时，404 不等于发布失败，勿重复发版或改 tag。

已知未落地/待办（不算坑，但会咬人）：

- `dsh-quick-reply` 用 `screenshots.json` 声明了 `docs/panel.png`；仓库没有方形位图，条目未写 `icon:`，市场回退作者头像。

---

## 9. 维护本手册

- **踩坑即写**：确认一条新坑（症状可复现 + 根因明确）当场补进 §8；插件独有的细节写进该插件 `AGENTS.md`，§8 留一行指向它。
- **流程变了就改**：发布方式、CLI 命令、目录约定变了直接改对应章节，不做"历史沿革"式堆叠。
- **单一事实来源**：工作区级共性写本文件；插件专属写插件 `AGENTS.md`；发布收录细节写 `PUBLISHING.md`，不复制。
- **动手前先核实，别信记忆**：本工作区常年有其他会话推进，§1 的版本/状态、代码里的 order 与依赖随时会变。改某个插件前先跑 `node -p "require('./<plugin>/package.json').version"`、`git -C <plugin> log --oneline -3`、`git -C <plugin> status --short`，再照手册动手。
- **保持精简**：本文件在每次会话的必读预算里，删掉不再成立的行比新增更重要。
