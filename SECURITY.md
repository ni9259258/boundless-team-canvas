# Security Policy

Boundless is a **LAN-only, trusted-network collaboration tool**. Its security model is deliberately simple; please read the boundaries below before deploying it, so you use it where it is safe and not where it isn't.

## 中文摘要

Boundless 是**仅限内网、可信网络**的协作工具，安全模型刻意简单：

- **无密码身份**：填名字+选颜色/头像就进，没有账号密码。它是协作工具，不是权限管控系统。
- **内网明文传输**：同事与主机之间是未加密的 HTTP/WebSocket；同一网络里能连到主机的人理论上能观察流量或加入空间。
- **绝对不要暴露到外网**：不要端口转发、不要映射到公网、不要在不可信网络（公共 Wi-Fi 等）里当主机。
- **无遥测、无外网连接**：软件不向互联网发送任何数据；所有流量只在内网电脑之间。
- **数据在主机电脑上**：原文件与空间数据存在主机选定的数据文件夹里，备份与磁盘安全由主机负责。
- **漏洞报告**：请通过 GitHub Issues 报告（见文末），不要在公开渠道贴出可直接利用的细节前先给维护者留修复时间。

## Trust model

- **Identity is a name, a color and an avatar.** There are no accounts and no passwords, by design: anyone on the same LAN who can reach the host can join the space under any name. Space/canvas admin roles are for housekeeping (renaming, cleanup, backup), not a security boundary against a malicious insider.
- **Use it on a network you trust** — an office LAN where everyone who can reach the host PC is someone you'd hand the files to anyway.

## Network exposure

- The host listens on the LAN (HTTP/WebSocket, default port 52777, auto-incrementing if busy; UDP 52778 for discovery).
- **Never port-forward, tunnel, or otherwise expose these ports to the internet.** Boundless has no authentication or encryption suitable for public networks.
- Traffic is **plaintext** (HTTP/WebSocket, no TLS). On a shared or hostile network, other devices could observe file contents and canvas activity in transit.
- Windows Firewall: allowing Boundless on **private** networks is required for discovery. Do not allow it on public networks.

## Data & privacy

- **No telemetry.** Boundless makes no outbound internet connections: no analytics, crash reports, update checks, or account servers.
- All space data (original files, canvases, member list, logs) lives in the host's chosen data folder. Whoever controls the host PC controls the data; protect that PC and its backups accordingly (disk encryption, OS accounts, backup location).
- Client PCs keep a local preview/thumbnail cache, separate from the install folder; clearing it loses nothing.
- Voice audio is peer-to-peer between teammates' PCs on the LAN (WebRTC with no STUN/TURN servers; the host only relays signaling and stores no audio). The microphone is only requested when a user turns their mic on, and the app grants only audio permission.
- Document previews (txt/docx/xlsx) are parsed locally in the renderer with size caps; document text is escaped before display and never executed. Originals are stored and served as-is.
- Uploaded files are stored and served as-is. Treat anything put on a canvas as visible to everyone who can join the space, and downloadable in original quality.

## Known limitations

- No authentication, authorization hardening, or transport encryption (see above).
- The Windows installer is **not code-signed**; SmartScreen will warn about an unknown publisher. Verify downloads against `SHA256SUMS.txt` from the same GitHub Release.
- Availability depends on the host PC being on and Boundless running; there is no failover.
- A malicious or careless member can delete cards/canvases (trash + operation log + backups mitigate, but do not prevent).

## Reporting a vulnerability

Please report security issues via **GitHub Issues** on this repository:
https://github.com/ni9259258/boundless-team-canvas/issues

Include: affected version, what an attacker on the LAN (or beyond, if you found a way) can do, and steps to reproduce. If the issue is easily exploitable beyond the LAN, please say so in the title so it can be prioritized, and avoid posting a full exploit until a fix is available.

## Supported versions

Only the latest release is supported. Please update before reporting.
