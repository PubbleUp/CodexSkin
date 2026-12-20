# 开发与维护

## 构建

Windows x64 使用 Node 24、npm、Rust stable MSVC、Windows SDK、NSIS、WebView2。PowerShell 在项目根目录加载 `. E:\project\other\CodexSkin\scripts\env.ps1`，运行 `npm.cmd ci` 与 `npm.cmd run dev`。有本机工具链时脚本设置当前进程编译环境，没有时使用已有开发者终端。SKIN_CACHE 可指定独立绝对路径，默认 D:\BuildCache\CodexSkin，磁盘不存在时回退本地应用数据目录。构建脚本从 NSIS 产物生成北京时间文件名。不要使用其他项目的目标目录。

macOS 使用 Xcode Command Line Tools、Rustup、Node 24。原生程序默认位于 `/Applications/Codex.app/Contents/MacOS/Codex`。通过 AppHandle 的窗口外观与 ThemeChanged 检测系统主题，图片转换使用 sips。工作流支持手动运行或 v 开头标签触发，两个架构分别上传 DMG 构件，不执行发布。分发前需在 macOS 确认签名、公证、菜单栏及辅助启动行为。

## 连接生命周期

Rust 每 5 秒查询一次指定回环端口的 /json/list，不扫描端口。只处理 page 类型的 app://-/index.html，排除头像浮窗。端点由本机地址、端口和受限 target ID 组合，不信任返回的外部地址。手动接管仅记住已有窗口，自动模式发现新窗口。每轮校验版本和 CSS 计算标记，版本不匹配才传完整渲染器、配置和媒体。大资源按窗口发送，未实现跨窗口零拷贝。刷新后按发现周期恢复，连接失败时等待下次检查。

渲染器使用独立 data-cskin 属性、CSS 变量、样式表注册表和清理函数，明确设置分层优先级。租约从页面计时器续期，退出主动 stop，断开时超时撤销。不要调用 Codex++ 的清除或设置函数。维护时检查目标 DOM 契约和上游首层 important、行内 important、动画与 CSP；程序只检查自身标记，不能据此推断每个像素都正确。

「会话删除」是独立开关，皮肤停用时也能使用。运行时只接管能从侧栏确认会话 ID、主机归属且通过 Codex 原生删除检查的行。点击后交给 Codex 显示确认、永久删除和刷新会话状态。Codex++ 的同一行删除按钮仅在接管期间隐藏，功能关闭或租约到期后恢复。维护时应检查 Codex 的侧栏属性、AppScope 和原生确认入口；不支持时保留已有入口，不直接修改数据库或会话文件。

## 主题与接口

独立数据根目录下 settings.json 原子替换；dream-skin/themes 下按 ID 分目录，使用 theme.json、image.* 和可选 theme.css、manifest.json、LICENSE.txt。缓存与缩略图可重新生成。上游社区使用 https://api.dreamskin.cc/v1/themes ，每页 48，最多 500；详情、缩略图和下载分别追加版本 ID 以及 preview/thumbnail 或 download。核对元数据、大小、SHA-256、清单、文件类型与安全 CSS 白名单。主题市场读取 https://raw.githubusercontent.com/BigPizzaV3/CodexPlusPlus-Themes/main/index.json ，按受限相对路径下载配置和媒体并校验两个摘要。两个来源分别缓存。未经信任的主题 JS 不作为可执行输入。

## 版本维护

同步 package.json、npm 锁文件、Rust 清单及锁文件、Tauri 配置和前端展示版本；运行时内部版本按实际改动维护。依赖使用锁文件。升级参考代码时逐项对照迁移表，保留 upstream 授权。正式发布按 [Codex Skin 发布指南](https://github.com/PubbleUp/CodexSkin/blob/main/docs/RELEASE.md) 更新版本、提交和推送标签、打包验收，并通过 ego-browser 在 GitHub 网页发布。

---

> **版本**: v1.0.0
> **作者**: PubbleUp
> **更新人**: PubbleUp
> **更新日期**: 2026-12-20
