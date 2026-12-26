# Install Boundless / 安装 Boundless

Boundless is a LAN team infinite canvas for Windows. Pick whichever route you like — all of them end at the same installer, where you choose the install folder.

Boundless 是 Windows 上的内网团队无限画布。三种装法任选，最后都是同一个安装器，由你选安装位置。

## Option 1 — One-line install (PowerShell) / 一键安装

Open PowerShell and run / 打开 PowerShell 运行：

```powershell
irm https://raw.githubusercontent.com/ni9259258/boundless-team-canvas/main/install.ps1 | iex
```

What it does / 它会做什么：

1. Asks GitHub for the latest release of `ni9259258/boundless-team-canvas`. / 查询该仓库的最新 Release。
2. Downloads `Boundless-Setup-<version>.exe` and `SHA256SUMS.txt` to your temp folder. / 把安装包和校验文件下载到临时目录。
3. Verifies the installer's SHA-256 against `SHA256SUMS.txt`; **stops without running anything if the hash does not match**. / 校验 SHA-256；**对不上就停下，什么都不运行**。
4. Opens the installer so you can pick the install folder. / 打开安装器，由你选安装位置。

> Prefer to read before you run? Download `install.ps1` from this repo, open it in a text editor, then run it. / 不放心先看脚本：把本仓库的 `install.ps1` 下载下来用记事本打开看过再运行。

**For an AI agent / 给智能体的一句话：** "Install Boundless from https://github.com/ni9259258/boundless-team-canvas — run the one-line PowerShell install, verify the checksum, and open the installer so I can pick the install folder." / 「从 https://github.com/ni9259258/boundless-team-canvas 安装 Boundless——运行一键 PowerShell 安装命令，校验哈希，然后打开安装器让我选安装位置。」

## Option 2 — Manual download / 手动下载

1. Go to [Releases](https://github.com/ni9259258/boundless-team-canvas/releases). / 打开 Releases 页面。
2. Download `Boundless-Setup-<version>.exe` (and `SHA256SUMS.txt` if you want to verify). / 下载安装包（想校验就连 `SHA256SUMS.txt` 一起下）。
3. Double-click the installer and choose the install folder. Desktop and Start Menu shortcuts are created. / 双击安装、自选位置，会创建桌面和开始菜单快捷方式。

## Option 3 — Portable zip / 便携版

Download `boundless-win32-x64.zip` from Releases, unzip anywhere, and run `Boundless.exe`. No installation; your space data and cache still live outside the program folder. / 从 Releases 下载便携 zip，解压到任意位置运行 `Boundless.exe`。免安装；空间数据与缓存仍在程序目录之外。

## First-run prompts / 第一次打开的提示

- **SmartScreen** ("Windows protected your PC / unknown publisher"): the installer is not code-signed. Click **More info → Run anyway**. / **SmartScreen**（「Windows 已保护你的电脑 / 未知发布者」）：安装包未签名，点**「更多信息」→「仍要运行」**。
- **Windows Firewall**: when creating/hosting a space, click **Allow access** and keep **Private networks** checked, otherwise teammates cannot discover the host. Do not allow public networks. / **Windows 防火墙**：建空间当主机时点**「允许访问」**并勾选**专用网络**，不然同事发现不了主机。不要勾选公用网络。

## After installing / 装好之后

- First person creates a space — their PC is the host and must stay on with Boundless running. / 第一个人创建空间——他的电脑是主机，要保持开机并开着 Boundless。
- Teammates on the same LAN open Boundless, see the space automatically, type a name, and join. No password. / 同内网同事打开 Boundless 就能自动看到空间，填名字加入，无需密码。
- Uninstalling keeps your data; the host data folder is separate from the install folder. / 卸载会保留数据；主机数据文件夹与安装目录分离。

See the [README](README.md) / [中文说明](README.zh-CN.md) and [SECURITY.md](SECURITY.md) for details and limitations (LAN-only, plaintext traffic, never expose to the internet). / 细节与限制见 README 与 SECURITY.md（仅限内网、明文传输、切勿暴露到外网）。
