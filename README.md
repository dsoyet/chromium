# Cloud115

在 Windows 上安装 Bun 和 115 浏览器。已验证 Bun 1.5.0 与 115 浏览器 Chromium 125.0.6422.61。项目通过 `bunfig.toml` 让 WXT、TypeScript 等命令使用 Bun，无需另装 Node.js 或 pnpm。

## 开发

```powershell
bun install
bun run dev
```

WXT 自动加载开发扩展并用 App Mode 打开 115 文件页。首次使用请手动登录，再进入文件页。默认开发资料位于 `%LOCALAPPDATA%\Cloud115\Profiles\ChromiumDev`，下次启动会继续使用。退出时先关闭开发浏览器，再在终端按 Ctrl+C。

启动前可按需设置以下环境变量。

| 变量 | 用途 |
| --- | --- |
| `CLOUD115_BROWSER` | 指定 115 浏览器 exe 路径。默认在 LocalAppData 和 Program Files 下的 115Chrome、115Browser 目录查找。 |
| `CLOUD115_DEV_PROFILE` | 指定独立的开发数据目录。请勿使用日常浏览器或旧项目的资料目录。 |
| `CLOUD115_CDP_PORT` | 指定开发浏览器的本机调试端口，默认 9335。 |

WXT 在 `127.0.0.1:3000` 提供热更新。可从 `http://127.0.0.1:9335/json/list` 查找调试目标。播放器内按 D 切换统计面板，按 V 切换 2D 和 SBS，长按左右键扫描，按 S 切换原生定位。

## 验证和构建

```powershell
bun run typecheck
bun run test
bun run build
bun run test:browser
bun run zip
```

`test:browser` 使用最近一次正式构建，在独立临时资料中启动 115 浏览器，使用模拟网盘接口和合成视频。测试时请保留浏览器窗口。无需登录或启动 PRG。

在 115 浏览器扩展管理页开启开发者模式，选择“加载已解压的扩展程序”，指向 `.output/chrome-mv3`。也可解压 `.output/cloud115-0.4.3-chrome.zip` 后加载包含 `manifest.json` 的目录。正式扩展不需要开发服务器或 CDP。

打开 `https://115.com/storage/allfiles` 进入统一 Explorer，或点击扩展图标打开独立页面。添加本地目录时，在扩展弹窗中确认选择。新安装默认关闭 PRG，需要时可在扩展选项中配置并启用。
