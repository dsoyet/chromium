---
name: gallery-115-api
description: 开发或审查 Gallery 的 115 网盘 API 时，采集官方 Web App 请求、验证契约和数据保护。纯本地功能和界面调整无需使用。
---

# 核对 115 Web API

1. 先读 SPEC.md。退出 115 浏览器，在仓库执行 `task api:capture`。复用已登录的开发 Profile，等待终端打印输出位置后在官方页面操作。只在独立测试目录中写入，使用合成文件。观察一次一个动作，等待响应完成。弹窗首次请求如有遗漏，在弹窗刷新只读页面。不要重放写入。
2. 按 Enter 或关闭主窗口结束。按行读取临时目录的 schemas.jsonl，核对 method、host、path、query、body、status、state、response。网络失败标记 network-error，非 JSON、超限或已淘汰的响应可能标记 unavailable。数组仅采样首项，分别观察文件、目录和空结果。字段类型来自 JSON 或表单编码，不能由类型推断取值。
3. 工具只处理来自 https://115.com/ 页面的 115 HTTPS Fetch/XHR。未知路径段、主机和键以 * 遮蔽。扩展时先在本机 DevTools Network 核对静态名称和公共常量，再补充 scripts/capture.ts 的词表并重新采集。动态段始终遮蔽。禁止输出请求头、原始值、HAR、链接、个人数据或截图。媒体图片在 Network 的 Img 分类就地核对来源及变换方式。
4. 将可复现的操作、字段和适用范围更新到下表。无官方对应行为时保留原实现并写明原因。不从 SDK、第三方文档或猜测补齐接口。按授权先更新规范再改封装。复用后台调度、鉴权、逐项校验和限流中止机制。
5. 执行 `task verify`。需要真实验证时用 `task live`，仅验证批量操作可用 `task live:flatten`。核对分接口计数和测试目录回收结果。不要用大规模在线建样探测极限。

## 2026-12-26 官方页面核对

以下路径均位于 webapi.115.com。成功样本为布尔 state，写入表单使用 POST，业务错误保留 errno 或 errNo 的结构。批量整体成功仍需逐项复查。

| 操作 | 请求与响应 |
| --- | --- |
| 打开目录，在更多 → 高级功能切换每页数量并恢复 | GET /files，aid=1、cid、offset、limit、type=0、show_dir=1、fc_mix=1、natsort=1、count_folders=1、format=json、custom_order=0。实测 115 和 1150。返回 count、path、data。目录用 cid/pid，文件用 fid/cid，共用 n、pc、te，文件另有 s、sha、iv、ec、u。Gallery 保留显式 o=file_name、asc=1 和图库原页长以维持排序和翻页。 |
| 更多 → 切换视频、图片、压缩包，再恢复全部 | GET /files 同目录参数，type 分别为 4、2、5，恢复为 0。三者均观察到 fid、cid 指向后代文件及其父目录，无子目录条目。仅按类型提取使用，默认 flatten 仍需父链和空目录。 |
| 在上级目录搜索下级唯一名称 | GET /files/search，search_value、cid、offset、limit=50、aid=1、type=0、count_folders=1、resp_ver=0、format=json。count 和 data 含匹配的后代。未证实无关键词能完整列出所有层级、空目录和父链。flatten 仍逐目录读取并校验父链。选择目标时的 nf=1 目录列表不能代替完整扫描。 |
| 新建目录 | POST /files/add，pid、cname，读取顶层 cid。 |
| 复制到、选中两项移动 | POST /files/copy 或 /files/move，pid、format=json、fid[0] 起的索引字段。普通移动样本未带 conflict_policy，Gallery 额外保留 keep_both 防止并发冲突损失。每批 50 是客户端策略。 |
| 批量重命名 | POST /files/batch_rename，files_new_name[ID]、format=json。 |
| 删除并确认 | POST /rb/delete，fid[0] 起的索引字段、源 pid、ignore_warn=0、format=json。只移入回收站。 |
| 选中视频，在属性切换显示封面 | GET /files/cover 用 file_id、folder_as_file=1 查询。POST 同路径用 file_id、show=1 开启，刷新列表验证 ec 和 u。列表返回 cdnimg 的 style/128 缩略图。未确认网页版存在 Gallery 高清还原及 SHA 回退的等价操作，保留原 URL 安全校验与缓存。 |
| 打开合成 MP4，刷新官方播放器 | GET /files/video，pickcode、local=1、supports_origin_file=1。样本返回 file_name、parent_id、download_url，未见 video_url。原文件地址不能替代 HLS。保留 Gallery 的 pickcode 播放请求和 /files/download 字幕读取，尚无等价字幕请求样本。 |
