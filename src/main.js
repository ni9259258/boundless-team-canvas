'use strict';
/* Boundless Electron 主进程：窗口/托盘/开机自启/单实例/本地配置/主机模式/UDP 发现/IPC。
   零运行时依赖，只用 Electron 与 Node 内置模块。 */
const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, shell, clipboard, nativeImage, session } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const dgram = require('dgram');

/* 未捕获异常兜底：记录并提示渲染层，不弹 Electron 主进程崩溃框。
   流类错误（EMFILE/ECONNRESET 等）已在各调用点处理，这里是最后一道防线。 */
let lastCrashToastAt = 0;
function reportMainError(kind, err) {
  try { console.error('[boundless]', kind, err && err.stack ? err.stack : err); } catch (_) {}
  const now = Date.now();
  if (now - lastCrashToastAt < 10000) return;
  lastCrashToastAt = now;
  try {
    sendEvent({ type: 'main-error', message: '后台出了一点小问题，已自动恢复；如反复出现请重启 Boundless' });
  } catch (_) {}
}
process.on('uncaughtException', (err) => reportMainError('uncaughtException', err));
process.on('unhandledRejection', (err) => reportMainError('unhandledRejection', err));

const DISCOVER_PORT = 52778;
const DEFAULT_PORT = 52777;
let win = null;
let tray = null;
let host = null; // {start,stop,port}
let hostInfo = null;
let quitting = false;

/* ---------------- 配置 ---------------- */
function configPath() { return path.join(app.getPath('userData'), 'config.json'); }
function defaultCacheDir() { return path.join(app.getPath('documents'), 'BoundlessCache'); }
function defaultConfig() {
  return {
    onboarded: false,
    identity: { name: '', color: '#4f8cff', avatarId: 'orbit', avatarFileId: '' },
    identities: [],            // 多身份：[{name,color,avatarId,avatarFileId,memberIds:{spaceKey:memberId}}]
    activeIdentity: 0,
    cacheDir: defaultCacheDir(),
    cacheLimitMB: 5120,
    downloadDir: '',           // 空 = cacheDir/downloads
    spaces: [],                // [{host,port,spaceName,memberId,lastCanvasId,isHost}]
    lastSpaceKey: '',
    isHost: false,
    dataDir: '',
    spaceName: '',
    autoStart: true,
    cacheFallback: false,
  };
}
let config = defaultConfig();
function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    config = Object.assign(defaultConfig(), raw);
    config.identity = Object.assign(defaultConfig().identity, raw.identity || {});
  } catch (e) { /* 首次运行用默认 */ }
  ensureCacheDir();
}
function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    const tmp = configPath() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
    fs.renameSync(tmp, configPath());
  } catch (e) { console.error('保存配置失败', e); }
}
function dirWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.boundless-probe');
    fs.writeFileSync(probe, 'ok'); fs.unlinkSync(probe);
    return true;
  } catch (e) { return false; }
}
/* 缓存文件夹异常（不存在/不可写/盘被拔）自动切回默认并提示渲染层，不崩溃。 */
function ensureCacheDir() {
  if (!config.cacheDir || !dirWritable(config.cacheDir)) {
    const def = defaultCacheDir();
    if (config.cacheDir !== def) {
      config.cacheDir = def;
      config.cacheFallback = true;
    }
    dirWritable(def);
  }
  for (const sub of ['files', 'downloads', 'thumbs']) {
    try { fs.mkdirSync(path.join(config.cacheDir, sub), { recursive: true }); } catch (e) {}
  }
  return config.cacheDir;
}
function downloadDir() {
  const d = config.downloadDir || path.join(config.cacheDir, 'downloads');
  try { fs.mkdirSync(d, { recursive: true }); } catch (e) {}
  return d;
}

/* ---------------- 图标：默认白底版 logo（作者提供原图），红点徽标程序化绘制 ---------------- */
function appIcon() {
  try {
    const img = nativeImage.createFromDataURL(require('./icon-data.js'));
    if (!img.isEmpty()) return img;
  } catch (e) {}
  return makeIcon(64, false);
}
function makeIcon(size, badge) {
  const buf = Buffer.alloc(size * size * 4);
  const r = size * 0.22;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    const inRound = !((x < r && y < r && (r - x) ** 2 + (r - y) ** 2 > r * r) ||
      (x > size - r && y < r && (x - size + r) ** 2 + (r - y) ** 2 > r * r) ||
      (x < r && y > size - r && (r - x) ** 2 + (y - size + r) ** 2 > r * r) ||
      (x > size - r && y > size - r && (x - size + r) ** 2 + (y - size + r) ** 2 > r * r));
    if (!inRound) { buf[i + 3] = 0; continue; }
    const t = y / size;
    let R = Math.round(79 + (124 - 79) * t), G = Math.round(140 + (92 - 140) * t), B = 255;
    // 白色无限符号感：两个圆环
    const c1 = Math.hypot(x - size * 0.36, y - size * 0.5), c2 = Math.hypot(x - size * 0.64, y - size * 0.5);
    const ring = Math.abs(c1 - size * 0.16) < size * 0.055 || Math.abs(c2 - size * 0.16) < size * 0.055;
    if (ring) { R = 255; G = 255; B = 255; }
    if (badge && Math.hypot(x - size * 0.8, y - size * 0.2) < size * 0.17) { R = 255; G = 59; B = 48; }
    buf[i] = B; buf[i + 1] = G; buf[i + 2] = R; buf[i + 3] = 255; // BGRA
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

/* ---------------- 窗口与托盘 ---------------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 600,
    backgroundColor: '#17181c', title: 'Boundless 团队无限画布',
    icon: appIcon(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // 语音厅麦克风：只放行 media（音频）权限，其余权限一律拒绝
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const audioOnly = permission === 'media' &&
      (!details || !details.mediaTypes || details.mediaTypes.every((t) => t === 'audio'));
    callback(!!audioOnly);
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.once('did-finish-load', () => {
    rendererReady = true;
    while (pendingEvents.length) win.webContents.send('boundless:event', pendingEvents.shift());
  });
  // 安全：只允许本地页面，外链不打开、不跳转
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });
  win.on('close', (e) => {
    if (!quitting) { e.preventDefault(); win.hide(); } // 最小化到托盘，主机保持在线
  });
  win.on('show', () => setBadge(false));
  win.on('enter-full-screen', () => sendEvent({ type: 'fullscreen', on: true }));
  win.on('leave-full-screen', () => sendEvent({ type: 'fullscreen', on: false }));
}
function createTray() {
  tray = new Tray(appIcon().resize({ width: 32, height: 32 }));
  tray.setToolTip('Boundless 团队无限画布');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 Boundless', click: showWindow },
    { type: 'separator' },
    { label: '退出', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}
function showWindow() {
  if (!win) createWindow();
  win.show(); win.focus(); setBadge(false);
}
/* 托盘红点：Windows 用 setOverlayIcon，托盘图标同步换带红点版；其他平台闪烁任务栏。 */
function setBadge(on) {
  if (tray) tray.setImage(on ? makeIcon(32, true) : appIcon().resize({ width: 32, height: 32 }));
  if (win && !win.isDestroyed()) {
    if (process.platform === 'win32') win.setOverlayIcon(on ? makeIcon(32, true) : null, on ? '有新内容' : '');
    else if (on && !win.isVisible()) win.flashFrame(true);
  }
}
function applyAutoStart() {
  try {
    app.setLoginItemSettings({
      openAtLogin: !!config.autoStart,
      openAsHidden: true,
      args: ['--hidden'],
    });
  } catch (e) { /* 非打包环境可能不支持，忽略 */ }
}

/* ---------------- 主机模式 ---------------- */
async function startHost(opts) {
  if (host) return { ok: true, port: host.port, already: true };
  let createHost;
  try { createHost = require('./server.js').createHost; }
  catch (e) { return { ok: false, error: '主机服务模块加载失败：' + e.message }; }
  try {
    host = createHost({
      dataDir: opts.dataDir,
      spaceName: opts.spaceName,
      hostName: os.hostname(),
      port: opts.port || DEFAULT_PORT,
    });
    const r = await host.start();
    hostInfo = { dataDir: opts.dataDir, spaceName: opts.spaceName, port: (r && r.port) || host.port };
    return { ok: true, port: hostInfo.port };
  } catch (e) {
    host = null;
    return { ok: false, error: '空间启动失败：' + (e && e.message ? e.message : e) };
  }
}
async function stopHost() {
  if (host) { try { await host.stop(); } catch (e) {} host = null; hostInfo = null; }
  return { ok: true };
}

/* ---------------- UDP 发现 ---------------- */
function discoverHosts(timeoutMs) {
  return new Promise((resolve) => {
    const found = new Map();
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let done = false;
    const finish = () => { if (!done) { done = true; try { sock.close(); } catch (e) {} resolve([...found.values()]); } };
    sock.on('error', finish);
    sock.on('message', (msg, rinfo) => {
      try {
        const d = JSON.parse(msg.toString());
        if (d.t === 'boundless-host') {
          found.set(rinfo.address + ':' + d.port, {
            host: rinfo.address, port: d.port, spaceName: d.spaceName || '未命名空间',
            hostName: d.hostName || rinfo.address, online: d.online || 0, version: d.version || '',
          });
        }
      } catch (e) {}
    });
    sock.bind(0, () => {
      try { sock.setBroadcast(true); } catch (e) {}
      const payload = Buffer.from(JSON.stringify({ t: 'boundless-discover', v: 1 }));
      const targets = new Set(['255.255.255.255']);
      for (const ifaces of Object.values(os.networkInterfaces())) {
        for (const i of ifaces || []) {
          if (i.family === 'IPv4' && !i.internal && i.netmask) {
            const ip = i.address.split('.').map(Number), mask = i.netmask.split('.').map(Number);
            targets.add(ip.map((v, k) => (v & mask[k]) | (~mask[k] & 255)).join('.'));
          }
        }
      }
      for (const t of targets) sock.send(payload, DISCOVER_PORT, t, () => {});
      setTimeout(() => { for (const t of targets) sock.send(payload, DISCOVER_PORT, t, () => {}); }, 600);
    });
    setTimeout(finish, timeoutMs || 1800);
  });
}

/* ---------------- 下载 / 缓存 ---------------- */
function safeName(name) {
  return String(name || 'file').replace(/[\\/:*?"<>|]/g, '_').slice(0, 180) || 'file';
}
function uniquePath(dir, name) {
  let p = path.join(dir, name);
  if (!fs.existsSync(p)) return p;
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) { p = path.join(dir, `${base} (${i})${ext}`); if (!fs.existsSync(p)) return p; }
}
function httpGetBuffer(url, redirects) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    lib.get(url, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && (redirects || 0) < 5) {
        res.resume(); return resolve(httpGetBuffer(res.headers.location, (redirects || 0) + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('主机返回 ' + res.statusCode)); }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}
/* 流式下载到指定路径，进度事件发渲染层。
   同一目标并发下载去重（点卡片预缓存会反复触发），pipeline 保证
   出错/断开时写流句柄立即关闭，.part 残件清理掉。 */
const downloadsInFlight = new Map(); // destPath -> Promise
function downloadTo(url, destPath, progressId) {
  const existing = downloadsInFlight.get(destPath);
  if (existing) return existing;
  const job = downloadToInner(url, destPath, progressId)
    .finally(() => { downloadsInFlight.delete(destPath); });
  downloadsInFlight.set(destPath, job);
  return job;
}
function downloadToInner(url, destPath, progressId) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume(); return resolve(downloadToInner(res.headers.location, destPath, progressId));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('下载失败，主机返回 ' + res.statusCode)); }
      const total = parseInt(res.headers['content-length'] || '0', 10);
      let got = 0, lastSent = 0;
      const tmp = destPath + '.part';
      const { pipeline, Transform } = require('stream');
      const counter = new Transform({
        transform(chunk, _enc, cb) {
          got += chunk.length;
          const now = Date.now();
          if (progressId && now - lastSent > 150) {
            lastSent = now;
            sendEvent({ type: 'download-progress', id: progressId, got, total });
          }
          cb(null, chunk);
        },
      });
      pipeline(res, counter, fs.createWriteStream(tmp), (err) => {
        if (err) {
          try { fs.unlinkSync(tmp); } catch (_) {}
          return reject(err);
        }
        try { fs.renameSync(tmp, destPath); } catch (e) { return reject(e); }
        if (progressId) sendEvent({ type: 'download-progress', id: progressId, got, total, done: true });
        resolve({ path: destPath, size: got });
      });
    });
    req.on('error', (e) => reject(new Error('连不上主机，下载没开始：' + e.message)));
  });
}
function cacheFilePath(fileId, fileName) {
  return path.join(config.cacheDir, 'files', safeName(fileId) + '_' + safeName(fileName));
}
async function ensureCached(url, fileId, fileName) {
  ensureCacheDir();
  const dest = cacheFilePath(fileId || 'file', fileName);
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) return dest;
  await downloadTo(url, dest, null);
  pruneCache();
  return dest;
}
function dirStats(dir) {
  let size = 0, count = 0;
  try {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      try {
        const st = fs.statSync(p);
        if (st.isDirectory()) { const s = dirStats(p); size += s.size; count += s.count; }
        else { size += st.size; count++; }
      } catch (e) {}
    }
  } catch (e) {}
  return { size, count };
}
/* 超缓存上限时删最旧的缓存副本（不动主机原文件、不动下载目录）。 */
function pruneCache() {
  const limit = (config.cacheLimitMB || 5120) * 1024 * 1024;
  const dir = path.join(config.cacheDir, 'files');
  try {
    const files = fs.readdirSync(dir).map(n => {
      const p = path.join(dir, n);
      try { const st = fs.statSync(p); return { p, size: st.size, mtime: st.mtimeMs }; } catch (e) { return null; }
    }).filter(Boolean).sort((a, b) => a.mtime - b.mtime);
    let total = files.reduce((s, f) => s + f.size, 0);
    for (const f of files) {
      if (total <= limit) break;
      try { fs.unlinkSync(f.p); total -= f.size; } catch (e) {}
    }
  } catch (e) {}
}
let rendererReady = false;
const pendingEvents = [];
function sendEvent(data) {
  if (win && !win.isDestroyed() && rendererReady) win.webContents.send('boundless:event', data);
  else pendingEvents.push(data);
}

/* ---------------- IPC ---------------- */
function registerIpc() {
  ipcMain.handle('config:get', () => {
    ensureCacheDir();
    return { config, defaultCacheDir: defaultCacheDir(), hostname: os.hostname(), version: app.getVersion() };
  });
  ipcMain.handle('config:set', (e, patch) => {
    const prevAuto = config.autoStart;
    config = Object.assign(config, patch || {});
    if (patch && patch.cacheDir !== undefined) ensureCacheDir();
    saveConfig();
    if (config.autoStart !== prevAuto) applyAutoStart();
    return { ok: true, config };
  });
  ipcMain.handle('dialog:pickFolder', async (e, opts) => {
    const r = await dialog.showOpenDialog(win, {
      title: (opts && opts.title) || '选择文件夹',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: (opts && opts.defaultPath) || undefined,
    });
    return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
  });
  ipcMain.handle('folder:open', (e, p) => { if (p) shell.openPath(p); return { ok: true }; });
  ipcMain.handle('cache:stats', () => {
    ensureCacheDir();
    const files = dirStats(path.join(config.cacheDir, 'files'));
    const thumbs = dirStats(path.join(config.cacheDir, 'thumbs'));
    const downloads = dirStats(downloadDir());
    return {
      cacheDir: config.cacheDir, downloadDir: downloadDir(),
      cacheBytes: files.size + thumbs.size, cacheCount: files.count + thumbs.count,
      downloadBytes: downloads.size, limitMB: config.cacheLimitMB,
    };
  });
  ipcMain.handle('cache:clear', () => {
    for (const sub of ['files', 'thumbs']) {
      const dir = path.join(config.cacheDir, sub);
      try { for (const n of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, n)); } catch (e) {} } } catch (e) {}
    }
    return { ok: true };
  });
  ipcMain.handle('host:start', async (e, opts) => {
    const r = await startHost(opts || {});
    if (r.ok) {
      config.isHost = true; config.dataDir = opts.dataDir; config.spaceName = opts.spaceName;
      if (config.autoStart === undefined) config.autoStart = true; // 主机模式默认开机自启
      saveConfig(); applyAutoStart();
    }
    return r;
  });
  ipcMain.handle('host:stop', async () => {
    const r = await stopHost();
    config.isHost = false; saveConfig();
    return r;
  });
  ipcMain.handle('host:status', () => ({ running: !!host, info: hostInfo }));
  ipcMain.handle('discover', () => discoverHosts(1800));
  ipcMain.handle('download', async (e, opts) => {
    ensureCacheDir();
    const dir = opts.to === 'cache' ? path.join(config.cacheDir, 'files') : downloadDir();
    const dest = opts.to === 'cache'
      ? cacheFilePath(opts.fileId || 'file', opts.fileName)
      : uniquePath(dir, safeName(opts.fileName));
    if (opts.to === 'cache' && fs.existsSync(dest) && fs.statSync(dest).size > 0) {
      return { ok: true, path: dest, cached: true };
    }
    try {
      const r = await downloadTo(opts.url, dest, opts.progressId || null);
      if (opts.to === 'cache') pruneCache();
      return { ok: true, path: r.path, size: r.size };
    } catch (err) { return { ok: false, error: err.message }; }
  });
  /* 拖出文件到桌面/文件夹：先确保原文件在缓存，再 startDrag。 */
  ipcMain.handle('drag:start', async (e, opts) => {
    try {
      const p = await ensureCached(opts.url, opts.fileId, opts.fileName);
      e.sender.startDrag({ file: p, icon: appIcon().resize({ width: 64, height: 64 }) });
      return { ok: true, path: p };
    } catch (err) { return { ok: false, error: '拖出前下载原文件失败：' + err.message }; }
  });
  ipcMain.handle('clipboard:image', async (e, opts) => {
    try {
      let img;
      if (opts.dataUrl) img = nativeImage.createFromDataURL(opts.dataUrl);
      else img = nativeImage.createFromBuffer(await httpGetBuffer(opts.url));
      if (img.isEmpty()) return { ok: false, error: '这张图读不出来，没法复制' };
      clipboard.writeImage(img);
      return { ok: true };
    } catch (err) { return { ok: false, error: '复制图片失败：' + err.message }; }
  });
  ipcMain.handle('autostart:set', (e, on) => {
    config.autoStart = !!on; saveConfig(); applyAutoStart();
    return { ok: true, autoStart: config.autoStart };
  });
  ipcMain.handle('tray:badge', (e, on) => { setBadge(!!on); return { ok: true }; });
  ipcMain.handle('fullscreen:set', (e, on) => {
    if (win && !win.isDestroyed()) win.setFullScreen(!!on);
    return { ok: true, fullscreen: !!(win && win.isFullScreen()) };
  });
}

/* ---------------- 启动 ---------------- */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(async () => {
    loadConfig();
    registerIpc();
    createWindow();
    createTray();
    applyAutoStart();
    if (process.argv.includes('--hidden') && config.onboarded) win.hide();
    // 主机模式：开机自启后自动把空间服务拉起来
    if (config.isHost && config.dataDir) {
      const r = await startHost({ dataDir: config.dataDir, spaceName: config.spaceName, port: DEFAULT_PORT });
      sendEvent({ type: 'host-autostart', ok: r.ok, port: r.port, error: r.error });
    }
    if (config.cacheFallback) {
      sendEvent({ type: 'cache-fallback', cacheDir: config.cacheDir });
      config.cacheFallback = false; saveConfig();
    }
    app.on('activate', showWindow);
  });
  app.on('window-all-closed', () => { /* 常驻托盘，不退出 */ });
  app.on('before-quit', async () => { quitting = true; await stopHost(); });
}
