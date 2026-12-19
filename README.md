# Codex Skin 1.0.0

独立桌面皮肤管理器，Rust + Tauri 2 + React + TypeScript。当前为 Windows 可运行的验证版，原版 Codex++ 完整共存和 macOS 实机验收仍开放。无需安装 Codex++，不改写 Codex 配置、Codex++ 数据或安装目录。

## Windows 快速使用

1. 在 `E:\project\other\CodexSkin\release` 选择时间最新的 `CodexSkin-1.0.0-windows-x64-setup-YYYYMMDD-HHmmss.exe`。安装到当前用户，依赖 WebView2。安装包未签名。
2. 默认关闭皮肤。已有 Codex++：在「Codex 连接」填写它实际使用的本机调试端口（默认 9229）。纯原生：先自行退出 Codex，再在本程序选择「启动原生 Codex」，自动定位失败时填入桌面程序可执行文件的绝对路径。不会强制重启进程。普通启动且未开放端口的窗口不可接管。端口允许本机调试访问，仅在可信设备使用。
3. 在「首页」开启皮肤，查看已确认加载样式的窗口数。开关状态与实际连接分开。跟随系统时分别选择日间和夜间；直接应用主题会切为手动。编辑内置主题将生成副本。实时预览位于独立编辑器，保存后才传至已连接窗口。
4. 在「我的主题」选择图片、视频、ZIP 或完整备份；「从 Codex++ 复制」选择其数据目录、dream-skin 或 themes 文件夹。只读取已保存的主题，不读取浏览器 localStorage 和账号配置。复制后独立维护。单个素材最终限 16 MiB，视频限 MP4/WebM；ZIP 背景只支持 PNG/JPEG/WebP，限 10 MiB。
5. 在两个在线页面分别搜索、筛选、排序、预览并安装。安装仅加入主题库，需要切换时在「我的主题」中应用。更新同 ID 主题前先复制自己的修改。兼容 ZIP 仅导出上游允许的字段，视频、伴随照片、局部颜色与壁纸调整请用 `.cskin` 完整备份。完整备份导入分配新 ID。
6. 「恢复原有外观」释放本程序效果，保留 Codex++ 当前外观。启动后固定常驻，关闭窗口只隐藏主界面，已开启的皮肤继续生效。在 Windows 系统托盘或 macOS 菜单栏单击图标打开快捷设置，双击打开主界面，右键打开操作菜单。系统设置中开启「开机自启动」后，「静默启动」默认开启；将其关闭即可在登录时显示主界面。选择「恢复外观并退出」才会退出程序。旧版本的关窗退出设置自动失效。异常退出后下次页面计时器可运行时清理，通常约 22 秒；刷新可立即丢弃旧页面样式。

## 独立数据及更新

独立应用标识 `com.pubbleup.codexskin`。实际数据目录见系统设置。版本源默认留空；在「关于与更新」填自己的 GitHub `owner/repo` 后手动检查 Releases，打开下载页并手动安装。没有公共发布源或无人值守更新。未向远程发布。

## 源码与维护

在项目根目录使用 PowerShell 执行 `& 'E:\project\other\CodexSkin\scripts\build.ps1'`。macOS 在项目根目录分别执行 `bash scripts/build-macos.sh arm64`、`bash scripts/build-macos.sh x64`。两端构建不读取 CodexPlusPlus 源码。

参阅 [开发与维护](docs/DEVELOPMENT.md)、[迁移清单](docs/MIGRATION.md)、[测试与限制](docs/TESTS.md) 和 [来源声明](THIRD_PARTY.md)。本项目使用 GNU AGPL-3.0-only。

---

> **版本**: v1.0.0
> **作者**: PubbleUp
> **更新人**: PubbleUp
> **更新日期**: 2026-12-20
