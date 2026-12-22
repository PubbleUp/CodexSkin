<p align="center"><img src="public/logo.svg" width="88" alt="Codex Skin"></p>

# Codex Skin

Codex Skin 是一款面向 Windows 和 macOS 的独立 Codex 主题管理器。你可以为白天和夜晚分别设计一套界面，让主题随系统外观自动切换。它既能搭配原生 Codex 使用，也能与 Codex++ 一起运行。

**[下载最新版本](https://github.com/PubbleUp/CodexSkin/releases/latest)** · Windows 10/11 x64 · macOS 12 及以上（Apple Silicon / Intel）

## macOS 独立启动

无需启动 Codex++。首次使用时，先完全退出已普通启动的 Codex 或 ChatGPT，在 Codex Skin 的「Codex 连接」中点击「启动并连接」，再打开皮肤。路径留空时优先查找 `/Applications/Codex.app`，其次是 `/Applications/ChatGPT.app`。如已连接，则直接复用窗口。

需要以后一起启动时，开启「随 Codex Skin 启动应用」和「自动接管」。前者默认关闭，只在 Codex Skin 启动时检查一次；后者负责给新窗口应用设置。调试端口仅在可信设备上使用。

## 主要功能

- **主题编辑**：分别调整侧边栏、菜单、消息气泡、过程回复、命令执行、输入框和代码块的颜色、边框与透明度，实时对比修改前后的效果。
- **扩展设置**：自定义侧栏账号资料的本地显示，调整对话和输入框的居中宽度，也可开启「会话删除」。单击侧栏会话标题或用键盘聚焦会话后按 `Delete` 打开 Codex 原生删除确认。点击快捷键可录制新按键或组合键，按 `Esc` 或移开焦点取消录制。连接期间始终隐藏 Codex++ 的侧栏删除按钮。
- **图片与视频壁纸**：为每个主题单独设置透明度、模糊、缩放和位置。
- **主题库**：从 DreamSkin 社区和主题市场预览、安装主题，也可以复制、导入或导出自己的作品。
- **快捷切换**：通过 Windows 系统托盘或 macOS 菜单栏切换外观，随时恢复原有界面。
- **在线更新**：在「关于与更新」查看正式版本，确认后自动下载、验证签名并安装。使用 1.0.0 的用户请先从发行页安装新版。

## 开源许可

[AGPL-3.0-only](LICENSE) · [第三方声明](THIRD_PARTY.md)

---

> **版本**: v2.1.1
> **作者**: PubbleUp
> **更新人**: PubbleUp
> **更新日期**: 2026-12-20
