# Codex Skin 发布流程

**推送标签 → Actions 原生构建 → Actions 签名 → 确认草稿 → 发布并验证**

以下以 `2.0.1` 为例。命令在仓库根目录执行，发布时换成实际版本号。

## 1. 更新版本并推送标签

1. 运行 `git fetch origin --tags`，确认新标签未被使用。已发布的版本有改动时，使用新版本号。
2. 同步更新 `package.json`、`package-lock.json`（顶层和根包）、`src-tauri/` 下的 `Cargo.toml`、`Cargo.lock`（仅 `codex-skin` 包）和 `tauri.conf.json`。README 版本栏写 `v2.0.1`。
3. 运行 `npm test` 和 `npm run build`。通过后提交改动，合入远程 `main`。
4. 同步本地 `main`，确认工作区干净、最新提交就是要发布的版本，再打标签：

```sh
git switch main
git pull --ff-only origin main
git status --short
git log -1 --oneline
git tag -a v2.0.1 -m "Codex Skin v2.0.1"
git push origin v2.0.1
```

## 2. 下载三平台构建产物

推送标签会触发 [Native Builds](https://github.com/PubbleUp/CodexSkin/actions/workflows/native.yml)。需要重建时，点 **Run workflow**，选择 `main`，在 `tag` 填 `v2.0.1`。

确认三个任务都成功，源码提交与 `git rev-parse 'v2.0.1^{commit}'` 一致。从**同一次运行**下载三个压缩包，将以下 **5 个文件**解压到同一空目录，保留原文件名。

| 原生构建平台 | 安装包 | 在线更新包 |
|---|---|---|
| Windows x64 | `windows-x64-setup.exe` | 复用安装包 |
| macOS Apple Silicon | `macos-arm64.dmg` | `macos-arm64.app.tar.gz` |
| macOS Intel | `macos-x64.dmg` | `macos-x64.app.tar.gz` |

表中省略了文件名前缀 `CodexSkin-2.0.1-`。

## 3. 签名并核对附件

推送版本标签后，三平台构建成功将自动触发 [Codex Skin Sign Updates](https://github.com/PubbleUp/CodexSkin/actions/workflows/sign-update.yml)。工作流仅在签名步骤读取仓库机密 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，并使用应用内置公钥验签。

补签时选 **Run workflow** → `main`，在 `run_id` 填写原始标签构建页面地址中 `/runs/` 后的数字。只接受当前版本标签推送触发且成功的 Native Builds，标签提交须已合入 `main`。手动重建的包请使用下面的本地签名方式。

确认三个平台均输出 `Verified`，下载 `CodexSkin-版本号-signed`，将 `latest.json` 和 `SHA256SUMS.txt` 解压到同一次原生构建的 5 个文件所在目录。

如需本地签名，使用与应用公钥匹配的更新私钥：

```sh
node scripts/sign-update.mjs /path/to/release/CodexSkin-2.0.1-windows-x64-setup.exe /path/to/updater.key
```

确认三个平台都输出 `Verified`。在产物目录运行 `shasum -a 256 -c SHA256SUMS.txt`，所有文件均应显示 `OK`。

**上传共 7 个文件**：上表的 5 个文件，加上 `latest.json` 和 `SHA256SUMS.txt`。签名已写入 `latest.json`，无需上传 `.sig`。更换任何安装包或更新包后，重新签名并生成清单。

## 4. 确认草稿并发布

用 `ego-browser` 打开 [GitHub Releases](https://github.com/PubbleUp/CodexSkin/releases)，选择本次标签并创建草稿。参考 [v2.0.0](https://github.com/PubbleUp/CodexSkin/releases/tag/v2.0.0)：

- **标题**：🚀 Codex Skin v2.0.1
- **正文**：一句话概述 → ✨ 功能优化 → 🐛 问题修复 → 🎨 界面优化 → 📦 下载安装。只写本次改动，下载表列出三个安装包。
- **设置**：上传 7 个附件，设为最新版（Latest），不勾选预发行版（Pre-release）。

保存草稿，**发布说明经用户确认后**，点击 **Publish release**。

## 5. 发布后验证

- [ ] [最新版](https://github.com/PubbleUp/CodexSkin/releases/latest) 指向本次标签，7 个附件均可下载，下载文件通过校验。
- [ ] [在线更新清单](https://github.com/PubbleUp/CodexSkin/releases/latest/download/latest.json) 版本正确，三个平台的链接均指向本次附件。
- [ ] 用签名公钥相同的上一版在「关于与更新」中安装更新，重启后核对版本号。
