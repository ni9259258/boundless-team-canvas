# Boundless — LAN Team Infinite Canvas

<p align="center"><img src="https://github.com/ni9259258/boundless-team-canvas/releases/latest/download/logo.png" alt="Boundless logo" width="220"></p>

![How to use Boundless](https://github.com/ni9259258/boundless-team-canvas/releases/latest/download/how-to-use.png)

[中文说明](README.zh-CN.md) · [Install guide / 安装说明](INSTALL.md) · [Security](SECURITY.md)

Boundless is a free, open-source **infinite canvas for a team on the same office network (LAN)**. Drag images, video, audio and documents onto a shared canvas, see who is looking at what, watch a clip together, and download the **original file** — byte for byte, never recompressed.

The first person who creates a space becomes the **host**: their PC stores the files and serves the team. Everyone else on the same network is **auto-discovered** — type your name and you're in. No account, no password, no cloud.

## What it is / what it is not

**It is:**

- A shared infinite canvas for a small team on one local network
- Upload / preview / download of **original files** (images, video, audio, txt/docx/xlsx documents, text notes)
- Real-time sync: cards, frames, selections and presence, per canvas room
- Self-hosted by design — the host PC *is* the server

**It is not:**

- ❌ No AI generation, no credits, no top-ups, nothing to buy
- ❌ No cloud, no account system, no internet connection required or used
- ❌ No telemetry, no analytics, no ads, no tracking of any kind
- ❌ Not a public/internet service — never expose its ports to the internet

## Features

- **Zero-config joining** — hosts are auto-discovered on the LAN (UDP broadcast); teammates just type a name and pick a color/avatar. No passwords.
- **Infinite canvas, many rooms** — multiple projects and canvases; each canvas is its own sync room, so a big team doesn't flood each other.
- **Original files, always** — uploads are stored as-is with hash de-duplication; downloads return the exact original bytes and filename. Video streams with Range support for smooth seeking.
- **Presence** — animated avatars (upload GIF/WebP/APNG/short MP4, ≤10 MB, ≤10 s), name + color identity, live selection outlines showing who has what selected.
- **Fullscreen immersive mode** — F11 or the top-bar Fullscreen button hides the sidebar and top bar, leaving only the canvas; Esc or the floating button exits.
- **Watch together** — invite teammates into a watch room; play/pause/seek stay in sync with the host of the room.
- **Groups (ComfyUI-style)** — nearly transparent frames (border + title only, never obscuring the art); cards sit freely inside, dragging the title moves the whole group; frames resize from all edges/corners; the group title scales separately so its font grows; frame and title colors are switchable. Dragging a card shows dashed alignment guides that vanish on drop (no forced snapping).
- **Team voice hall** — one voice room per canvas with independent mic (speak/mute) and speaker (listen/mute) toggles in the top bar, muted by default on entry, speaking state shown by avatars. Audio is peer-to-peer on the LAN — no internet, nothing stored on the host.
- **Document cards** — drop txt/docx/xlsx onto the canvas: txt full text, docx headings/paragraphs/tables/images, xlsx with sheet tabs. Two freely switchable views: fit-all (whole document shrunk into the card, small but complete) and paginated (page-by-page, large and clear). Originals always download unchanged; no Office editing.
- **Organize** — bookmarks, an asset library, full-text + pinyin-initial search across canvases, cards, assets and members.
- **Safety nets** — trash with restore (emptying it needs three confirmations; emptying is irreversible), operation log, one-click canvas export as a zip (originals + canvas data), and scheduled/manual backup of the whole data folder to a second location.
- **Install ≠ data** — the app, the host data folder and the local cache are separate. Reinstalling or uninstalling the app does not delete your space data.

## Quick start

1. **Download** `Boundless-Setup-<version>.exe` from [Releases](https://github.com/ni9259258/boundless-team-canvas/releases) and double-click to install (you can choose the install folder). A portable zip is also provided.
2. **First person:** open Boundless and create a space. Your PC is now the host — keep Boundless running while the team works. If Windows Firewall asks, click **Allow access** (private networks), otherwise teammates cannot discover you.
3. **Everyone else:** open Boundless on the same network; the space appears automatically. Type your name, pick a color/avatar, and join.
4. **Work:** drag files onto the canvas, arrange them, double-click to preview, download originals, or start a watch-together room from any video card.

> **SmartScreen:** the installer is not code-signed, so Windows may show "Windows protected your PC / unknown publisher". Click **More info → Run anyway**. This is expected for unsigned open-source builds; verify the SHA-256 in `SHA256SUMS.txt` if you want to be sure the file is intact.

### One-line install (for humans and AI agents)

In PowerShell:

```powershell
irm https://raw.githubusercontent.com/ni9259258/boundless-team-canvas/main/install.ps1 | iex
```

This downloads the latest `Boundless-Setup` from GitHub Releases, verifies its SHA-256 against `SHA256SUMS.txt`, then opens the installer. See [INSTALL.md](INSTALL.md).

**For an AI agent:** "Install Boundless from https://github.com/ni9259258/boundless-team-canvas — run the one-line PowerShell install above, verify the checksum, and open the installer so I can pick the install folder."

## Where is my data?

- **Host data** (space, members, canvases, original files, thumbnails, trash, logs) lives in a standalone data folder chosen when the space is created — outside the install directory. Back it up by copying the whole folder, or use the built-in backup to a second location.
- **Client cache** (previews/thumbnails on each teammate's PC) is separate from both the install folder and the host data, and can be cleared without losing anything.
- **Uninstalling** Boundless keeps app data (`deleteAppDataOnUninstall: false`) and never touches the host data folder.

## No telemetry

Boundless makes **no outbound internet connections**. There is no analytics, crash reporting, update check phoning home, or account server. All traffic is between PCs on your LAN: UDP discovery, HTTP/WebSocket to the host PC, and peer-to-peer voice audio (no STUN/TURN internet services). If you unplug the internet, Boundless keeps working.

## What's new in v1.0.3 (2026-12-28)

- Groups reworked: nearly transparent fill, resize from all edges/corners, drag title to move the group, separately scalable title font, switchable frame/title colors; dashed alignment guides while dragging (gone on drop, no snapping).
- Team voice hall: real-time voice per canvas, independent mic/speaker toggles, muted by default, speaking state by avatars; peer-to-peer on the LAN.
- Document cards: txt/docx/xlsx preview on canvas with fit-all / paginated views, mode synced with the card; originals unchanged.
- Emptying the trash and permanent deletion now require three confirmations.
- Upgrading from v1.0.2: install over the old version; space data is untouched. Everyone should run the same version (voice needs both sides on v1.0.3).

## What's new in v1.0.2 (2026-12-27)

- Fixed the host crashing with "too many open files" (EMFILE) after long runs: file streams are concurrency-capped, handles are released immediately when a client disconnects, and main-process errors no longer pop a crash dialog.
- Video cards no longer autoplay: they sit on their poster until you click ▶ (muted), click ⏸ to pause. Multiple videos only play when you start them.
- Cards resize freely from all four edges and corners; width and height are independent (hold Shift to lock aspect) and sync to everyone.
- Images load in tiers (thumbnail for overview, original file when the card is displayed larger than the thumbnail), including old low-res thumbnails.
- Fixed avatars occasionally showing only one corner of the circle.
- Upgrading from v1.0.1: install over the old version; space data, members, canvases and original files live in a separate data folder and are untouched. Everyone on the team should run the same version.

## Known limitations

- **LAN only, plaintext traffic.** Traffic between teammates and the host is unencrypted HTTP/WebSocket on your local network. Anyone on the same network who can reach the host could in principle observe or join — see [SECURITY.md](SECURITY.md). Do not port-forward or otherwise expose Boundless to the internet.
- **No passwords by design.** Identity is name + color + avatar, for a trusted office network. It is a collaboration tool, not an access-control system.
- **Host must be on.** If the host PC is off, asleep, or Boundless is closed, nobody can enter the space. Pick a reasonably always-on PC as host, and keep backups.
- **Unsigned installer.** Expect the SmartScreen prompt described above.
- **Windows first.** The packaged build targets Windows x64 (NSIS installer + portable zip).
- **Document preview is read-only rendering.** Complex layout (special fonts, comments, formula results, macros) may differ from Office; very large documents are truncated in preview while the original stays complete and downloadable. Edit by downloading and using Office.
- **Voice is LAN peer-to-peer.** It may not connect across subnets or isolated Wi-Fi; with many people each PC carries several audio streams, so it suits small teams.

## Development

```bash
npm ci
npm start        # run the Electron app
npm run check    # syntax-check all JS under src/
npm test         # simulation / stress test (test/simulate.js)
npm run dist:win # NSIS installer -> dist-installer/
npm run pack:win # portable win32-x64 folder -> dist/
```

Zero runtime dependencies: the server uses only Node built-ins (http/net/dgram/crypto/fs) with a hand-written RFC 6455 WebSocket implementation.

## License

[MIT](LICENSE). Logo and diagrams are original artwork for this project — see [assets/CREDITS.md](assets/CREDITS.md).

---

**Keywords:** infinite canvas, team canvas, LAN collaboration, local network whiteboard, self-hosted, original file sharing, watch together, Electron, open source, no cloud, no telemetry, 团队无限画布, 内网协作, 原文件共享

## App icon variants

The default icon is the author's original artwork on white, shown directly by `Boundless.exe` and its shortcuts. Three `.ico` variants are installed into the `resources\icons\` folder inside the install directory (also attached to every release and in `assets/icons/` in the repo): `boundless-white.ico` (white background, default), `boundless-black-transparent.ico` (black line art, transparent), `boundless-white-transparent.ico` (white line art, transparent — used inside the dark UI). To change the desktop shortcut icon on Windows: right-click the shortcut → Properties → Change Icon → Browse → open the `resources\icons` folder in the install directory → pick the `.ico` file → OK. (Portable zip: `resources\app\assets\icons` in the extracted folder.)
