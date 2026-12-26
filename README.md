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

任务会重新构建 `.output/chrome-mv3`，等待扩展注册完成后以 App Mode 打开 Gallery 独立页。固定使用 `%LOCALAPPDATA%\115Chrome\User Data` 中已有的 `Default` Profile，复用日常登录状态，忽略 `GALLERY_USER_DATA_DIR` 和 `GALLERY_PROFILE_DIRECTORY`。检测到 115 浏览器仍在运行时，请正常退出后重试。

命令结束后浏览器保持打开，测试结束后手动关闭浏览器。此命令不启动热更新服务或 CDP。修改代码后请关闭浏览器并重新执行 `task dev`。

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

在 115 浏览器扩展管理页开启开发者模式，选择“加载已解压的扩展程序”，指向 `.output/chrome-mv3`。也可解压 `.output/gallery-0.4.3-chrome.zip` 后加载包含 `manifest.json` 的目录。正式扩展不需要开发服务器或 CDP。

升级已解压的扩展时，请在原 Profile 中沿用原加载目录并点击“重新加载”。更换目录可能改变扩展 ID，导致原配置、挂载记录和封面缓存无法访问。Gallery 不自动跨 ID 或 Profile 迁移数据。

打开 `https://115.com/storage/allfiles` 进入统一 Explorer，或点击扩展图标打开独立页面。要直接进入 115 官方界面，请将旧书签的网址片段改为 `#gallery-official`。

## 本地目录授权

使用本地目录前，**必须在 115 浏览器中打开 `chrome://flags/#file-system-access-persistent-permission`，选择 `Enabled` 并重启浏览器**。

独立页面可直接选择目录。嵌入式 Explorer 通过扩展小窗请求只读权限，返回目录句柄后立即关窗。挂载记录保存在 IndexedDB。

首次选择目录时，浏览器可能只授予临时权限。若关窗后提示重新授权，可重启浏览器，点击扩展图标打开独立页面，进入原挂载并点击“重新授权”。浏览器询问授权期限时，选择“每次访问都允许”（Allow on every visit），再返回嵌入式 Explorer。
