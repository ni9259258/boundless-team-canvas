# Boundless — 团队无限画布（内网版）

<p align="center"><img src="https://github.com/ni9259258/boundless-team-canvas/releases/latest/download/logo.png" alt="Boundless logo" width="220"></p>

![Boundless 使用说明](https://github.com/ni9259258/boundless-team-canvas/releases/latest/download/how-to-use.png)

[English](README.md) · [安装说明 / Install guide](INSTALL.md) · [安全说明](SECURITY.md)

Boundless 是一个免费开源的**公司内网团队无限画布**：把图片、视频、音频拖到一块大家共享的画布上，能看到谁在看什么、可以一起看片，下载的永远是**原文件**——一字节不压缩、不转码。

第一个创建空间的人，电脑就是**主机**：文件存在他电脑上，由他给全队提供服务。其他人在同一内网里会被**自动发现**——填个名字就进。没有账号、没有密码、没有云端。

## 它是什么 / 不是什么

**它是：**

- 给同一局域网里小团队用的共享无限画布
- 原文件的上传 / 预览 / 下载（图片、视频、音频、文字便签）
- 实时同步：卡片、画框、选中状态、在线成员，按画布房间分开同步
- 天然自托管——主机电脑就是服务器

**它不是：**

- ❌ 没有 AI 生成、没有积分、没有充值、没有任何付费项
- ❌ 没有云端、没有账号系统、不需要也不使用外网
- ❌ 没有遥测、没有统计、没有广告、没有任何追踪
- ❌ 不是公网服务——绝对不要把它的端口暴露到互联网

## 功能

- **零配置加入**——主机在内网自动被发现（UDP 广播）；同事填名字、选颜色/头像就能进，无需密码。
- **无限画布，多房间**——多个项目、多张画布；每张画布是独立同步房间，人多也不会互相刷屏。
- **永远是原文件**——上传原样保存、按哈希去重；下载是原始字节+原文件名。视频支持 Range 流式播放，拖进度条顺滑。
- **在场感**——动态头像（可上传 GIF/WebP/APNG/短 MP4，≤10MB、≤10 秒）、名字+颜色身份、实时选中框，能看到谁选中了什么。
- **全屏沉浸**——F11 或顶栏「全屏」隐藏左侧任务框和顶部栏，只剩画布；Esc 或右上悬浮按钮退出。
- **一起看片**——从任意视频卡片发起一起看，播放/暂停/进度跟房主同步。
- **整理工具**——画框、书签、素材库，以及跨画布/卡片/素材/成员的全文+拼音首字母搜索。
- **卡片自由缩放**——选中卡片后四边四角都能拖，宽高独立调整（按住 Shift 锁比例），尺寸实时同步给所有人。
- **视频默认不自动播**——视频卡停在封面，点卡片中间的 ▶ 才静音播放，点 ⏸ 暂停；多开互不影响，没点的绝不自己播。
- **图片分档加载**——概览用缩略图流畅浏览，卡片放大到超过缩略图清晰度时自动换原文件最高清，缩小自动释放；放大到多大都清晰，几十张卡同屏也不卡。
- **兜底机制**——回收站可恢复（空间管理员可一键清空，清空后不可恢复）、操作记录、一键导出画布 zip（原文件+画布数据）、整数据目录定时/手动备份到第二位置。
- **安装与数据分离**——软件、主机数据文件夹、本机缓存互不干扰。重装/卸载软件不会删空间数据。

## 快速开始

1. **下载** [Releases](https://github.com/ni9259258/boundless-team-canvas/releases) 里的 `Boundless-Setup-<版本>.exe`，双击安装（可自选安装位置）。也提供便携 zip 版。
2. **第一个人：**打开 Boundless 创建空间。你的电脑就是主机——团队干活时保持 Boundless 开着。Windows 防火墙弹窗时点**「允许访问」**（勾选专用网络），不然同事发现不了你。
3. **其他人：**在同一内网打开 Boundless，空间会自动出现。填名字、选颜色/头像，加入即可。
4. **开工：**把文件拖上画布排版，双击预览，下载原文件，或从视频卡片发起「一起看」。

> **SmartScreen：**安装包未做代码签名，Windows 可能提示「Windows 已保护你的电脑 / 未知发布者」。点**「更多信息」→「仍要运行」**。这是未签名开源软件的正常提示；不放心可用 `SHA256SUMS.txt` 校验文件完整性。

### 一键安装（给人，也给智能体）

在 PowerShell 里运行：

```powershell
irm https://raw.githubusercontent.com/ni9259258/boundless-team-canvas/main/install.ps1 | iex
```

它会从 GitHub Releases 下载最新版 `Boundless-Setup`、用 `SHA256SUMS.txt` 校验 SHA-256，然后打开安装器。详见 [INSTALL.md](INSTALL.md)。

**给智能体的一句话：**「从 https://github.com/ni9259258/boundless-team-canvas 安装 Boundless——运行上面的一键 PowerShell 安装命令，校验哈希，然后打开安装器让我选安装位置。」

## 数据存在哪？

- **主机数据**（空间、成员、画布、原文件、缩略图、回收站、日志）在建空间时选定的独立数据文件夹里，不在安装目录内。备份就是整目录复制，或用内置备份到第二位置。
- **本机缓存**（每个同事电脑上的预览/缩略图）与安装目录、主机数据都分开，清理缓存不丢任何东西。
- **卸载** Boundless 会保留应用数据（`deleteAppDataOnUninstall: false`），更不会动主机数据文件夹。

## 无遥测

Boundless **不发起任何外网连接**：没有统计、没有崩溃上报、没有联网查更新、没有账号服务器。所有流量只在内网电脑之间：UDP 发现 + 到主机电脑的 HTTP/WebSocket。把外网拔了，Boundless 照常工作。

## v1.0.2 更新（2026-12-27）

- 修复主机长时间运行后「打开的文件过多」（EMFILE）崩溃：文件流并发有上限、客户端断开立即释放句柄、主进程异常兜底不再弹崩溃框。
- 视频卡默认暂停、点击播放/暂停开关；不再一打开画布就多路自动播放。
- 卡片四边四角横竖自由缩放，宽高独立、同步持久化。
- 图片按显示尺寸分档加载（缩略图→原图），老画布的低清缩略图放大时也会自动换原图。
- 修复头像圆圈偶尔只显示一角。
- 从 v1.0.1 升级：直接覆盖安装新版即可，空间数据、成员、画布、原文件都在独立数据文件夹里，不受影响；全队建议都升到同一版。

## 已知限制

- **仅限内网，明文传输。**同事与主机之间是未加密的 HTTP/WebSocket。同一网络里能连到主机的人，理论上能观察或加入——见 [SECURITY.md](SECURITY.md)。不要做端口转发，不要把 Boundless 暴露到互联网。
- **设计上无密码。**身份就是名字+颜色+头像，面向可信的办公内网。它是协作工具，不是权限管控系统。
- **主机必须开着。**主机电脑关机、休眠或 Boundless 被关掉，所有人都进不去。选一台尽量常开的电脑当主机，并做好备份。
- **安装包未签名。**会出现上面说的 SmartScreen 提示。
- **Windows 优先。**打包目标为 Windows x64（NSIS 安装器 + 便携 zip）。

## 开发

```bash
npm ci
npm start        # 运行 Electron 应用
npm run check    # 检查 src/ 下全部 JS 语法
npm test         # 模拟/压力测试（test/simulate.js）
npm run dist:win # NSIS 安装器 -> dist-installer/
npm run pack:win # 便携 win32-x64 目录 -> dist/
```

零运行时依赖：服务端只用 Node 内置模块（http/net/dgram/crypto/fs），WebSocket 为手写 RFC 6455 实现。

## 许可证

[MIT](LICENSE)。Logo 与说明图均为本项目原创绘制——见 [assets/CREDITS.md](assets/CREDITS.md)。

---

**关键词：** 团队无限画布, 内网协作, 局域网白板, 原文件共享, 一起看片, 自托管, 无云端, 无遥测, infinite canvas, team canvas, LAN collaboration, self-hosted, Electron, open source

## 图标三版

默认图标是作者原图白底版，`Boundless.exe` 和快捷方式直接显示它。三份 `.ico` 随安装包一起装进安装目录的 `resources\icons\` 文件夹（每个 Release 也附带，仓库 `assets/icons/` 里也有）：`boundless-white.ico`（白底，默认）、`boundless-black-transparent.ico`（透明黑线）、`boundless-white-transparent.ico`（透明白线，应用内深色界面用这一版）。在 Windows 换桌面快捷方式图标：右键快捷方式 → 属性 → 更改图标 → 浏览 → 打开安装目录下的 `resources\icons` 文件夹 → 选 `.ico` 文件 → 确定。（便携 zip 版在解压目录的 `resources\app\assets\icons` 里。）
