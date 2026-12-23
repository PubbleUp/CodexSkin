# Codex Skin 发布流程

从 `main` 推送版本标签后，GitHub Actions 自动构建三平台安装包并签名。发布人核对 **7 个附件**，保存 GitHub Release 草案，确认发行说明后再公开发布。

以下用 `2.4.0` 演示。发新版本时，替换命令和模板中的所有 `2.4.0`，包括链接文字和地址。除附件校验外，命令均在仓库根目录执行。

## 1. 确定发布范围和版本号

```sh
git fetch origin --tags
git switch main
git pull --ff-only origin main
git status --short --branch
git log --oneline origin/main..HEAD
git branch --no-merged main
git tag --list 'v*' --sort=-version:refname
```

以本次要发布的 `main` 提交为准。核对本地领先的提交和未合并分支，按约定范围合入功能。若工作区有其他改动，先确认归属。选择尚未使用的版本号，即使旧标签没有对应的正式发行版，也保留原标签。

同步更新 **6 个文件、7 处版本号**。

| 文件 | 更新位置 | 示例 |
| --- | --- | --- |
| `package.json` | 顶层 `version` | `2.4.0` |
| `package-lock.json` | 顶层 `version` 和 `packages[""].version` | `2.4.0` |
| `src-tauri/Cargo.toml` | `[package]` 下的 `version` | `2.4.0` |
| `src-tauri/Cargo.lock` | 仅 `codex-skin` 包的 `version` | `2.4.0` |
| `src-tauri/tauri.conf.json` | 顶层 `version` | `2.4.0` |
| `README.md` | 文末「版本」栏 | `v2.4.0` |

## 2. 提交版本并推送附注标签

运行 `npm test` 和 `npm run build`。两项通过后，暂存版本文件并检查差异。

```sh
git add -- README.md package.json package-lock.json src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/tauri.conf.json
git diff --cached --check
git diff --cached
```

确认暂存区只包含本次版本变更，再提交并检查工作区。

```sh
git commit -m '🧰 chore: 更新版本至 2.4.0'
git status --short --branch
git log -1 --oneline
```

确认当前分支是 `main`、工作区干净、最新提交就是发布提交。将分支和附注标签一次推送到远程，任一引用更新失败时两者都不会生效。

```sh
git tag -a v2.4.0 -m 'Codex Skin v2.4.0'
git push --atomic origin refs/heads/main refs/tags/v2.4.0
git rev-parse HEAD 'v2.4.0^{commit}'
git ls-remote origin refs/heads/main 'refs/tags/v2.4.0^{}'
```

本地和远程输出的四个提交哈希应一致。附注标签用带 `^{}` 的远程引用核对提交。

## 3. 下载并核对构建产物

1. 在 [Native Builds](https://github.com/PubbleUp/CodexSkin/actions/workflows/native.yml) 打开由本次标签推送触发的运行，核对标签和提交哈希。确认三个平台均成功，从**同一次运行**下载下表前三个压缩包。
2. 打开对应的 [Sign Updates](https://github.com/PubbleUp/CodexSkin/actions/workflows/sign-update.yml) 运行。检查签名日志中三个平台均输出 `Verified`，校验步骤成功后下载第四个压缩包。
3. 将四个压缩包解压到同一个空目录，保留文件原名。上传时只选下表的 7 个文件。签名已写入 `latest.json`。

| Actions 产物 | 发布附件 |
| --- | --- |
| `CodexSkin-x86_64-pc-windows-msvc` | `CodexSkin-2.4.0-windows-x64-setup.exe` |
| `CodexSkin-aarch64-apple-darwin` | `CodexSkin-2.4.0-macos-arm64.dmg`、`CodexSkin-2.4.0-macos-arm64.app.tar.gz` |
| `CodexSkin-x86_64-apple-darwin` | `CodexSkin-2.4.0-macos-x64.dmg`、`CodexSkin-2.4.0-macos-x64.app.tar.gz` |
| `CodexSkin-2.4.0-signed` | `latest.json`、`SHA256SUMS.txt` |

在**解压目录**运行 `shasum -a 256 -c SHA256SUMS.txt`。应有 **6 项 OK**，覆盖 5 个二进制文件和 `latest.json`。校验失败时，先核对下载来源和构建批次，重新下载有问题的文件。

核对 `latest.json` 的 `version` 为 `2.4.0`。三个平台都应有签名，下载地址都指向本次标签。Windows 更新复用 EXE，macOS 更新使用对应架构的 `.app.tar.gz`，手动安装使用 DMG。

## 4. 编写发行说明并保存草案

通过 `ego-browser` 打开 [GitHub Releases](https://github.com/PubbleUp/CodexSkin/releases)。已有本版草案时直接编辑，否则起草发行版并选择已有标签 `v2.4.0`。标题填写 **🚀 Codex Skin v2.4.0**。

对照上一个正式发行版与本次标签之间的实际变更，用一句话说明用户能做什么。按需保留下面的栏目，将示例文字替换为具体内容，删去空栏目。「安装包」列用附件的完整文件名作为链接文字。正文以更新提示收尾，省略「相关链接」一节。

```markdown
用一句话概述本版最重要的变化。

## ✨ 新增功能

- 写明新功能的入口和用途。

## 🛠️ 功能优化

- 说明已有功能的使用体验有哪些改善。

## 🐛 问题修复

- 写清问题的触发条件和修复效果。

## 🎨 界面优化

- 说明界面或操作方式的变化。

## 💡 使用说明

1. 写明启用入口和所需配置。
2. 说明如何验证效果，以及是否需要重启。

## 📦 下载安装

| 系统 | 适用设备 | 安装包 |
| --- | --- | --- |
| Windows | x64 | [CodexSkin-2.4.0-windows-x64-setup.exe](https://github.com/PubbleUp/CodexSkin/releases/download/v2.4.0/CodexSkin-2.4.0-windows-x64-setup.exe) |
| macOS | Apple Silicon（M 系列） | [CodexSkin-2.4.0-macos-arm64.dmg](https://github.com/PubbleUp/CodexSkin/releases/download/v2.4.0/CodexSkin-2.4.0-macos-arm64.dmg) |
| macOS | Intel 芯片 | [CodexSkin-2.4.0-macos-x64.dmg](https://github.com/PubbleUp/CodexSkin/releases/download/v2.4.0/CodexSkin-2.4.0-macos-x64.dmg) |

已有用户可通过「关于与更新」检查并安装新版本。
```

上传完成后选择「最新发行版」（Latest），点击「保存草案」。重新打开草案，核对标题、标签、正文、三个下载链接及 7 个附件，分享保存后的草案链接供审阅。**收到用户发布确认后**，点击「发布发行版」（Publish release）。

## 5. 发布后验证

- [ ] [最新发行版](https://github.com/PubbleUp/CodexSkin/releases/latest) 指向本次标签，下载表格的三个链接分别打开对应安装包。
- [ ] 将 7 个发布附件下载到新的空目录，按第 3 步重新校验，确认 6 项均通过。
- [ ] [在线更新清单](https://github.com/PubbleUp/CodexSkin/releases/latest/download/latest.json) 的版本、三个平台的下载地址和签名与发布前核对的文件一致。
- [ ] 用相同更新公钥的上一版在「关于与更新」中安装更新，重启后核对版本号。

## 补签与手动重建

**原始标签构建成功，签名失败或跳过。** 在 Sign Updates 选择 **Run workflow**，分支选 `main`。`run_id` 填 Native Builds 运行地址中 `/runs/` 后的数字。签名工作流只接受本仓库成功的标签推送构建。标签提交须已合入 `main`，且以下命令应无差异。

```sh
git diff v2.4.0 main -- .github/workflows/native.yml package.json package-lock.json src-tauri/tauri.conf.json
```

签名步骤使用仓库机密 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，并用应用内置公钥验签。

**需要手动重建。** 在 Native Builds 选择 **Run workflow**，分支选 `main`，`tag` 填 `v2.4.0`。核对各平台构建日志中的源码提交与标签一致。手动重建的产物需本地签名。将同次构建的 5 个文件放入空目录，在对应标签的仓库根目录使用与应用公钥匹配的更新私钥运行以下命令。

```sh
node scripts/sign-update.mjs /path/to/release/CodexSkin-2.4.0-windows-x64-setup.exe /path/to/updater.key
```

确认三个平台都输出 `Verified`，再按第 3 步校验。更换任何安装包或更新包后，重新签名并生成 `latest.json` 和 `SHA256SUMS.txt`，同步替换草案中的对应附件。
