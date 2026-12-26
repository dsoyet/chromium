# Gallery

在 Windows 上安装 Bun 和 115 浏览器。已验证 Bun 1.5.0 与 115 浏览器 Chromium 125.0.6422.61。项目通过 `bunfig.toml` 让 WXT、TypeScript 等命令使用 Bun，无需另装 Node.js 或 pnpm。

## 官方 API 采集

新增或调整 115 功能前，先退出 115 浏览器，在项目根目录执行 `task api:capture`。任务复用开发 Profile 和本机 CDP，不加载本次构建。等终端显示路径后，在官方页面手动操作。写入只用独立测试目录，完成后自行回收测试数据。等响应结束后按 Enter 或关闭主窗口。任务会关闭本次启动的浏览器。

输出为系统临时目录下的 `gallery-api-*/schemas.jsonl`。每行记录 Fetch/XHR 的方法、脱敏路径、参数和响应类型、HTTP 状态和布尔 state。只保留已审核的静态名称，未知名称显示为 `*`。不写请求头、参数值、错误正文、签名链接或原始网络记录。不要提交采集文件。采样范围、扩展词表方法、已验证接口及播放等例外见 [项目 Skill](.agents/skills/gallery-115-api/SKILL.md)。

## 人工交互测试

安装依赖和 Task 后，正常退出 115 浏览器（包括后台进程），在项目根目录执行：

```powershell
task dev
```

任务会重新构建 `.output/chrome-mv3`，加载扩展并直接打开 Gallery 独立页。固定使用 `%LOCALAPPDATA%\115Chrome\User Data` 中已有的 `Default` Profile，复用日常登录状态，忽略 `GALLERY_USER_DATA_DIR` 和 `GALLERY_PROFILE_DIRECTORY`。检测到 115 浏览器仍在运行时，请正常退出后重试。

命令结束后浏览器保持打开，可按 F12 测试 Console，测试结束后手动关闭浏览器。此命令不启动热更新服务或 CDP。修改代码后请关闭浏览器并重新执行 `task dev`。

## 热更新开发

```powershell
bun install
bun run dev
```

运行前请先正常退出 115 浏览器，包括后台进程。检测到已有 115 进程时，WXT 会提示关闭并停止启动。退出开发时先关闭浏览器，再在终端按 Ctrl+C。

WXT 使用 `%LOCALAPPDATA%\115Chrome\User Data` 下最近使用的 Profile，自动加载开发扩展并以 App Mode 打开 115 文件页。未记录最近使用的 Profile 时使用 `Default`。指定的目录必须已存在。开发扩展和本机 CDP 可以访问所选 Profile 的登录会话。

启动前可按需设置以下环境变量。更名后旧变量不再生效。若曾指定资料目录，请先设置 `GALLERY_USER_DATA_DIR` 和相应的 `GALLERY_PROFILE_DIRECTORY`，避免意外打开默认资料。

| 变量 | 用途 |
| --- | --- |
| `GALLERY_BROWSER` | 指定 115 浏览器 exe 路径。默认在 LocalAppData 和 Program Files 下的 115Chrome、115Browser 目录查找。 |
| `GALLERY_USER_DATA_DIR` | 指定包含 `Local State` 的 User Data 目录。 |
| `GALLERY_PROFILE_DIRECTORY` | 指定 User Data 下已有的 Profile 子目录名，例如 `Default` 或 `Profile 1`。 |
| `GALLERY_CDP_PORT` | 指定开发浏览器的本机调试端口，默认 9335。 |

WXT 在 `127.0.0.1:3000` 提供热更新。可从 `http://127.0.0.1:9335/json/list` 查找调试目标。播放器内按 D 切换统计面板，按 V 切换 2D 和 SBS，长按左右键扫描，按 S 切换原生定位。

## 验证和构建

安装 Task 后可用 `task format` 格式化代码，用 `task verify` 依次执行格式检查、类型检查、单元测试、正式构建和浏览器端到端测试。也可直接用 Bun 分步执行，按需打包。

```powershell
bun run typecheck
bun run test
bun run build
bun run test:browser
bun run zip
```

`test:browser` 使用最近一次正式构建，在独立临时资料中启动 115 浏览器，使用模拟网盘接口和合成视频。测试时请保留浏览器窗口。无需登录。

`task live` 会重新构建，并通过开发 Runner 使用已登录的 115 浏览器 Profile。运行前先退出 115 浏览器。此任务会**真实写入网盘**，在根目录创建随机命名的 `gallery-e2e-<UUID>` 目录，上传随机文本，验证全部 Console 函数并将测试目录移入回收站。任务不会清空回收站。若测试被中断，请按终端输出核对测试目录。

在 115 浏览器扩展管理页开启开发者模式，选择“加载已解压的扩展程序”，指向 `.output/chrome-mv3`。也可解压 `.output/gallery-0.4.3-chrome.zip` 后加载包含 `manifest.json` 的目录。正式扩展不需要开发服务器或 CDP。

升级已解压的扩展时，请在原 Profile 中沿用原加载目录并点击“重新加载”。更换目录可能改变扩展 ID，导致原配置、挂载记录和封面缓存无法访问。Gallery 不自动跨 ID 或 Profile 迁移数据。

打开 `https://115.com/storage/allfiles` 进入统一 Explorer，或点击扩展图标打开独立页面。要直接进入 115 官方界面，请将旧书签的网址片段改为 `#gallery-official`。

## DevTools Console

登录 115，点击 Gallery 扩展图标，在打开的独立扩展页（`chrome-extension://…/local.html`）按 F12，选择 Console 的顶层上下文。函数只操作当前账号的 115 网盘。普通网页、嵌入式 Explorer 和本地挂载目录不提供这些操作。

每个页面从 `/` 开始，工作目录与界面独立，刷新页面后重置。使用 JavaScript 字符串表示路径，支持绝对路径、相对路径、`.`、`..`，不展开通配符。以下示例可按实际目录名修改。

```js
await pwd()          // "/"
await ls()           // 表格列出当前目录
await cd('/视频')    // "/视频"
await ls('./素材')
await find('旅行')   // 搜索当前目录和子目录，Path 列显示所在目录
await cd('..')       // "/"
```

`ls` 和 `find` 默认调用 `console.table()`，显示名称、类型、大小和本地修改时间。文件大小按 1024 进位显示，例如 `1.5 MiB`。目录大小和缺失信息显示为 `-`。写操作成功后打印一行结果。

所有函数都支持在末尾加 `{ raw: true }`，静默返回结构化数据。文件大小保留字节数，修改时间为 ISO 字符串，ID 为字符串。搜索的原始结果提供 `parentId`，跳过表格所需的目录路径查询。

```js
await pwd({ raw: true })                      // { id: '0', path: '/' }
const entries = await ls({ raw: true })
const clips = (await ls('/视频/素材', { raw: true }))
  .filter(f => !f.directory && f.name.endsWith('.mp4'))
  .sort((a, b) => (b.size ?? 0) - (a.size ?? 0))
const matches = await find('旅行', { raw: true })
```

写入会立即生效。以下示例假定当前目录有 `旅行.mp4` 且尚无 `演示` 目录。

```js
await mkdir('演示')
const copy = await cp('旅行.mp4', '演示/', { raw: true }) // copy.id 为副本 ID
await mv('演示/旅行.mp4', '演示/副本.mp4')
await rm('演示/副本.mp4')
await rm('演示')
```

- 遇到同名歧义会报错。搜索依赖 115 索引，刚写入的内容可能延迟出现。有依赖的写入请逐次 `await`。
- `mv` 和 `cp` 的目标可以是已有目录或新路径，已有文件不覆盖。`cp` 仅复制文件。若目标目录已有源文件名，复制到新名称时会借用随机命名的 `Gallery-copy-<UUID>` 子目录，用完后回收空目录。
- `rm` 将文件或目录及其内容移入回收站。不能移动或回收当前目录及其祖先。多步操作可能部分完成，报错时请先用 `ls` 检查源目录和目标目录，再决定是否重试。界面可用“刷新”查看变更。

### 批量操作

`mv`、`cp`、`rm` 仍接受单个路径。对相互独立的文件，可同时发起调用。路径检查完成后，同一轮就绪、操作和目标兼容的请求会合并，后台串行发送。用 `Promise.allSettled` 分别检查每一项。需要先建目录、覆盖同名文件或使用上一步结果时，仍需按顺序执行。

```js
await mkdir('备份')
const names = ['旅行.mp4', '日常.mp4']
const results = await Promise.allSettled(
  names.map(name => cp(name, '备份/', { raw: true }))
)
console.table(results.map((r, i) => ({ name: names[i], status: r.status })))
```

- `pwd` 使用页面内状态。`cd`、`ls`、`mkdir` 和写操作的路径检查复用本次解析已读的目录，并共享进行中的相同查询。写后核验使用新列表。`find` 的表格会复用已获取的祖先路径，未知父目录仍需查询，`raw` 跳过路径补全。
- 移动和复制使用 `/files/move`、`/files/copy`，传 `pid` 和 `fid[0]`、`fid[1]` 等字段。回收使用 `/rb/delete` 的同一组 ID 字段。重命名使用 `/files/batch_rename` 的 `files_new_name[ID]`，应保留原扩展名。批量调用可能只完成一部分，即使 115 返回成功，也会逐项核对目录中的 ID 或副本信息。
- [115 文件管理帮助](https://115.com/115115/T344778.html)和[批量重命名帮助](https://115.com/115115/T496627.html?uid=11500)没有给出这些 Web 接口的确切批量上限。公开客户端对[移动](https://github.com/ChenyangGao/p115client/blob/main/p115client/client.py#L17035)和[复制](https://github.com/ChenyangGao/p115client/blob/main/p115client/client.py#L11723)提示控制在 5 万项以内，[回收](https://github.com/ChenyangGao/p115client/blob/main/p115client/client.py#L12027)和[改名](https://github.com/ChenyangGao/p115client/blob/main/p115client/client.py#L19800)未给出可确认的硬上限。Gallery 自行限制每批最多 50 项。只用小样本验证了多项请求，未在线探测极限。
- Gallery 所有窗口的 GUI、Console 和封面生成共用一个后台队列。目录读取、搜索、分页、批量写入和结果校验均按实际 API 请求计数。默认每秒 1 次，前一次完成后才能发下一次，空闲不累积额度。播放和 CDN 传输不占额度。
- 构建前在 PowerShell 设置 `$env:GALLERY_API_RPS = '2'` 并运行 `bun run build`，重新加载扩展后请求启动间隔至少 500 毫秒。未设置或非正整数时使用默认值。
- 收到限流、访问受限或任务繁忙信号时停止，当前后台至少暂停请求 60 秒，并遵守更长的 `Retry-After`。不会自动重发写入。已完成的部分会保留。若覆盖中断，请先按提示核对备份和源目录。

### 目录扁平化

`flatten()` 会把当前目录所有层级子目录中的文件移到当前目录。传入路径可指定其他目标，工作目录保持不变。**默认目录是网盘根目录 `/`，首次使用请先用 `pwd()` 核对范围并预览。**

```js
await cd('/Movies')
await flatten({ dryRun: true, overwrite: true })
await flatten({ overwrite: true })
// 也可以从其他工作目录直接指定目标
await flatten('/Movies', { overwrite: true })
```

- 默认保留目标中的文件，跳过同名源文件。目标是同名目录时始终跳过，目标名称有歧义时报告错误。
- `overwrite: true` 开启覆盖。每层按名称、再按 ID 的字符串顺序升序，深度优先处理。例如 `A/deep/x.mp4` 先于 `B/x.mp4`，都成功时最终保留后者。旧文件先临时改名，按 ID 确认新文件到位后旧文件才移入回收站。
- 无冲突文件合批移动，同名文件单独按遍历顺序处理。文件处理完成后从最深层开始清理，逐个重新读取目录，确认其为空后按层批量回收，再按父目录核对结果。失败项所在的分支会保留。目标目录、当前工作目录及其祖先始终保留。
- `dryRun: true` 只读预览，模拟前面每一步对后续冲突和清理的影响。执行时重新扫描，请避免同时修改目录。操作分步完成，失败时已完成的步骤仍然生效。移动失败会保留源文件，并在原名称空闲时恢复旧文件。若网络中断等情况导致结果无法确认，请按错误中的 ID 和 `Gallery-backup-` 临时名称核对文件，避免直接重复执行。

默认逐项显示进度和最终统计。移动数 `moved` 包含覆盖数 `overwritten`，`removed` 统计回收的目录，`skipped` 和 `failed` 分别统计跳过和失败。预览显示预计值。`raw: true` 静默返回统计及 `actions` 明细。

```js
const plan = await flatten('/Movies', { raw: true, dryRun: true, overwrite: true })
console.table(plan.actions.filter(a => a.action === 'overwrite'))
```

**按类型提取会将所有直属子目录连同剩余内容移入回收站，即使没有匹配文件。** 先核对目标和预览，执行期间不要并发修改目录。指定非空数组 `types`（视频 `video`、图片 `image`、压缩包 `archive`，可任选一种或多种）并显式传入 `discardOthers: true`。单选也使用数组，例如 `types: ['video']`。收齐各分类的全部分页后按文件 ID 去重，按名称再按文件 ID 的字符串顺序统一批量处理，来源用父目录 ID 标识。同名覆盖仍需 `overwrite: true`，仅替换同类型文件。跳过或移动失败时保留子目录。工作目录及其祖先始终受保护。

```js
const options = { types: ['video', 'image'], discardOthers: true, overwrite: true }
await flatten('/Movies', { ...options, dryRun: true })
// 核对预览后单独执行
await flatten('/Movies', options)
```

实测从当前目录联合提取 1 个视频、1 张图片、3 个压缩包（1 个同名覆盖），回收 2 个直属目录及剩余内容。预览 4 次请求，执行 14 次（9 次 /files、2 次移动、1 次重命名、2 次回收，分别回收备份和整批子目录），不计建样和外部验收。

`task live:flatten` 验证扁平化和批量接口。与 `task live` 一样使用已登录的 115 浏览器，在独立目录中真实读写。只对指定测试文件注入一次移动失败，验证备份恢复。部分复制测试用刚回收的测试 ID 替换一项，确认只有成功的副本被报告。测试会重新加载 Gallery 后台，避免复用旧版服务工作线程。

测试按接口统计执行期间的 `webapi.115.com` 请求，排除建样、预览、额外的结果断言和清理。旧版基线来自 `7e3966d` 的实测，保存在测试中，复跑只执行新版。目录分页和后台活动可能影响总数。

| 真实测试场景 | 旧版请求 | 批量版请求 | 写请求变化 |
| --- | ---: | ---: | ---: |
| 6 个源文件，含 2 次同名覆盖，回收 3 个空目录 | 42 | 33 | 13 → 9 |
| 2 个文件依次复制、改名、移动、回收，旧版逐个执行，新版每步同时发起 | 45 | 18 | 8 → 4 |

本次小样本实测仍为 33 和 18 次，与上一批量版持平。Console 完整目录读取从每页 200 项改为 1150 项。离线模拟一个子目录含 1151 个文件时，计入父目录，`flatten({ dryRun: true })` 从按原页长计算的 7 次降至实测 3 次。官方关键词搜索每页 50 项，可命中后代，匹配项较多时可能增加搜索请求。官方类型查询不提供完整的空目录和父链信息，默认模式仍递归扫描并核验。

## 本地目录授权

使用本地目录前，**必须在 115 浏览器中打开 `chrome://flags/#file-system-access-persistent-permission`，选择 `Enabled` 并重启浏览器**。

独立页面可直接选择目录。嵌入式 Explorer 通过扩展小窗请求只读权限，返回目录句柄后立即关窗。挂载记录保存在 IndexedDB。

首次选择目录时，浏览器可能只授予临时权限。若关窗后提示重新授权，可重启浏览器，点击扩展图标打开独立页面，进入原挂载并点击“重新授权”。浏览器询问授权期限时，选择“每次访问都允许”（Allow on every visit），再返回嵌入式 Explorer。
