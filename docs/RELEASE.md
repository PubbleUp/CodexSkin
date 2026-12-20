# Codex Skin 发布指南

正式版发布顺序：**更新版本号 → 提交代码 → 创建标签 → 将发布分支和标签推送到远程 → 打包并签名 → 参考历史 Release 编写说明 → 用 ego-browser 在 GitHub 网页发布 → 验证下载和在线更新**。

本文用 `v1.2.1` 演示命令。每次发布都要换成实际版本，并确认该版本尚未使用。Git 标签为 `vX.Y.Z`，GitHub Release 标题填纯文本 `Codex Skin vX.Y.Z`。在文档中引用已发布版本时，可写成 [**Codex Skin v1.2.0**](https://github.com/PubbleUp/CodexSkin/releases/tag/v1.2.0)。

## 1. 更新版本号，提交并推送

1. 从干净的工作区开始。用 `ego-browser` 技能打开 [GitHub Releases](https://github.com/PubbleUp/CodexSkin/releases)，确认最近的正式版和计划发布的版本。用 `git fetch origin --tags` 获取远程分支和标签，核对目标是 `PubbleUp/CodexSkin`、发布分支是 `main`，且本地和远程都没有同名标签。
2. **先改版本，再提交**。把 `package.json`、`package-lock.json` 顶层和 `packages[""]`、`Cargo.toml` 和 `Cargo.lock` 的 `codex-skin` 包、`tauri.conf.json`、`README.md` 版本栏改成同一个新版本。产品版本在配置里不带 `v`；README 和 Git 标签带 `v`。确认应用「关于与更新」显示新版本；独立的运行时内部版本按开发需要维护，避免全局替换旧版本号。
3. 运行本次改动相关的检查，复核差异后提交版本变更。按项目的合并流程把发布内容合入 `main`。如果远程 `main` 与本地分叉，先按正常流程合并并核对最终差异。若走 PR 并用 squash 或 rebase 合并，以合入远程后的实际提交为准创建标签。
4. 在最终发布提交上创建带说明的标签。直推发布分支时，先推 `main`，确认远程分支包含该提交，再推标签；走 PR 时，确认合并成功并同步本地 `main`，再创建并推送标签。下面以已检查、可正常推送的 `main` 为例，在仓库根目录执行，每步成功后再执行下一步：

   ```powershell
   git switch main
   git status --short
   $ReleaseTag = 'v1.2.1'
   git tag -a $ReleaseTag -m "Codex Skin $ReleaseTag"
   git push origin main
   git push origin $ReleaseTag
   ```

   `git rev-parse "$ReleaseTag^{commit}"` 给出应当打包的提交 SHA。用 `git ls-remote origin refs/heads/main "refs/tags/$ReleaseTag" "refs/tags/$ReleaseTag^{}"` 核对远程分支和标签，带 `^{}` 的那行是带说明标签实际指向的提交。已有公开标签或安装包时，修正内容用新版本发布；不要移动已发布的标签或覆盖同版安装包。

## 2. 从同一个标签打包

Windows 本地构建和 macOS Actions 都使用第 1 步记录的提交 SHA。建议 Windows 使用一个干净的独立工作区，避免把主工作区的改动或上一次构建的安装包混进来。在仓库根目录运行以下命令，按提示输入尚未使用的工作区绝对路径：

```powershell
$ReleaseTag = 'v1.2.1'
$ReleaseWorkspace = Read-Host '输入发布工作区的绝对路径'
git worktree add --detach $ReleaseWorkspace $ReleaseTag
if ($LASTEXITCODE -ne 0) { throw '创建发布工作区失败' }
& (Join-Path $ReleaseWorkspace 'scripts/build.ps1')
```

- **Windows x64**：按[开发与维护](https://github.com/PubbleUp/CodexSkin/blob/main/docs/DEVELOPMENT.md)准备工具链。正式发布的安装包命名为 `CodexSkin-<版本>-windows-x64-setup.exe`。当前构建和签名脚本仍使用带时间戳的文件名，发版前需同步调整两处脚本。确认使用本次构建生成的安装包，核对安装后显示的版本并做启动检查。
- **macOS**：推送 `v*` 标签会触发 [Codex Skin DMG 工作流](https://github.com/PubbleUp/CodexSkin/actions/workflows/macos.yml)。确认运行对应本次标签和 SHA，且 `aarch64-apple-darwin` 与 `x86_64-apple-darwin` 两项均成功。从同一运行下载两份构件，每份含一个 `.dmg` 和一个 `.app.tar.gz`。工作流只生成构件，Release 在浏览器中创建。

把本次的 Windows EXE 和四个 macOS 文件汇总到同一目录。安装包和更新包保持原始文件名。发版前至少检查对应平台能安装和启动；如有平台只通过了构建或架构校验，在说明中写清验证范围。

## 3. 生成在线更新文件并整理附件

在同一个标签的发布工作区根目录运行以下命令，按提示输入本次 Windows 安装包和正式更新签名密钥文件的绝对路径：

```powershell
$WindowsInstaller = Read-Host '输入 Windows 安装包的绝对路径'
$UpdateSigningKey = Read-Host '输入更新签名密钥文件的绝对路径'
node (Join-Path $PWD.Path 'scripts/sign-update.mjs') $WindowsInstaller $UpdateSigningKey
```

脚本验证三个平台的更新签名，并在安装包所在目录生成 `latest.json`、`SHA256SUMS.txt` 和独立的 `.sig` 文件。更新客户端从 `latest.json` 读取签名。签名密钥由维护者保管，不能提交到仓库或上传到 Release；更新签名与 Windows 发行商签名、macOS 签名及公证分别核对。

正式版需要上传以下七项。发布前核对 `latest.json` 的 `version` 以及 `windows-x86_64`、`darwin-aarch64`、`darwin-x86_64` 三个条目：每个下载地址中的标签和文件名都必须匹配实际附件。`SHA256SUMS.txt` 应对应本次的五个安装或更新包以及 `latest.json`。文件如有变动，重新签名并生成清单。

| 用途 | 附件 |
| --- | --- |
| Windows 10/11 x64 手动安装及在线更新 | `CodexSkin-<版本>-windows-x64-setup.exe` |
| macOS Apple Silicon 手动安装 | `CodexSkin-<版本>-macos-arm64.dmg` |
| macOS Intel 手动安装 | `CodexSkin-<版本>-macos-x64.dmg` |
| macOS Apple Silicon 在线更新 | `CodexSkin-<版本>-macos-arm64.app.tar.gz` |
| macOS Intel 在线更新 | `CodexSkin-<版本>-macos-x64.app.tar.gz` |
| 在线更新清单 | `latest.json` |
| 下载完整性校验 | `SHA256SUMS.txt` |

## 4. 先看以前的 Release，再写本次说明

用 ego-browser 打开 [Release 列表](https://github.com/PubbleUp/CodexSkin/releases)，阅读最近两版的正文和附件。可参考 [v1.2.0](https://github.com/PubbleUp/CodexSkin/releases/tag/v1.2.0) 的「新功能」「修复」「安装与更新」结构，以及 [v1.1.0](https://github.com/PubbleUp/CodexSkin/releases/tag/v1.1.0) 对手动更新起点的写法。若本次改变了升级方式或兼容范围，将对应提示放在正文前面。

以「上一正式标签 → 本次标签」为范围，通过 `git log --oneline v1.2.0..v1.2.1` 和 `git diff --stat v1.2.0 v1.2.1` 核对实际发出的改动，版本号依实际发布替换。每条说明写明用户能看到什么、入口在哪、需要做什么；没有内容的栏目可省略。下载表用实际附件名，平台支持、签名、公证和测试情况按本次结果写。

以下是适合下一版的会话删除说明示例。发布前按新标签中的实际内容和验证结果修订：

```markdown
## 新功能

- 新增 Codex 会话删除。打开「扩展设置 → 会话删除」后，把鼠标移到支持的侧栏会话上，即可显示删除入口，由 Codex 原生弹窗确认。该开关默认关闭。与 Codex++ 同时启用时，Codex Skin 优先显示自己接管的会话行的删除入口；关闭后恢复原入口。

## 安装与更新

已安装支持在线更新的版本，可在「关于与更新」中检查更新。首次安装或需要手动升级时，从本页 Assets 下载对应的安装包。

| 平台 | 下载 |
| --- | --- |
| Windows 10/11 x64 | `<Windows EXE 实际文件名>` |
| macOS 12+ Apple Silicon | `<arm64 DMG 实际文件名>` |
| macOS 12+ Intel | `<x64 DMG 实际文件名>` |

`latest.json` 和 `.app.tar.gz` 供在线更新使用；用 `SHA256SUMS.txt` 校验下载文件。
```

## 5. 用 ego-browser 在 GitHub 网页发布

按 `ego-browser` 技能说明启动浏览器。使用同一个发布任务空间，先读取当前页面的 `snapshot()`，再用本轮可见的控件填写或点击。需要登录、双重验证或人工确认时，用 `task.handOff()` 交还浏览器，完成后再继续。

1. 打开 [PubbleUp/CodexSkin Releases](https://github.com/PubbleUp/CodexSkin/releases)，确认当前账号有发布权限，进入 **Draft a new release**。从列表选择已推送的标签，例如 `v1.2.1`。
2. 在 **Release title** 填 `Codex Skin v1.2.1`，粘贴整理好的 Markdown 说明，用 **Preview** 检查标题格式、表格和链接。
3. 上传第 3 节的七项附件并等上传完成。可用 `page.setInputFiles()` 对已观察到的文件输入框传入绝对路径；若页面通过点击打开文件选择器，先调用 `page.waitForFileChooser()`，再点击上传并用 `chooser.setFiles()`。核对列表中的文件名、数量，以及版本和架构。
4. 保存草稿后检查标签、标题、正文和附件。按正式版发布时，确认未标为 **Pre-release**，并将其设为最新版（**Latest**）。确认可以对外上线后，点击 **Publish release**。若本次只要求准备发布，交付草稿供审阅。

## 6. 发布后验证

- 从 [最新版 Release](https://github.com/PubbleUp/CodexSkin/releases/latest) 确认它跳转到本次标签，且公开页面上标题、说明和附件都正确。
- 检查 [正式版在线更新清单](https://github.com/PubbleUp/CodexSkin/releases/latest/download/latest.json) 可公开下载，三条平台链接均指向本次真实附件。抽查公开下载的安装包与 `SHA256SUMS.txt` 是否一致。
- 用已安装且支持在线更新的上一版，在「关于与更新」中检查和安装更新，确认重启后显示新版本。记录实际验证的平台和仍待验证的情况。完成网页验证后，按技能说明用新一轮执行 `await task.finish({ keep: [] })`。

---

> **版本**: v1.0.0
> **作者**: PubbleUp
> **更新人**: PubbleUp
> **更新日期**: 2026-12-20
