'use strict';
// Boundless 主机服务：零运行时依赖，只用 Node 内置模块。
// HTTP API + WebSocket 同端口，UDP 局域网发现，数据落在独立数据目录。
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const dgram = require('dgram');
const { pipeline, Transform } = require('stream');
const { handleUpgrade } = require('./ws');
const { writeZip } = require('./zip');
const { initials } = require('./pinyin');
const { APP_VERSION } = require('./version');

const DEFAULT_PORT = 52777;
const UDP_PORT = 52778;
const DAY_MS = 24 * 60 * 60 * 1000;
const MEMBER_KEEP_DAYS = 30;

const COLOR_PALETTE = [
  '#e74c3c', '#e67e22', '#f1c40f', '#2ecc71', '#1abc9c', '#3498db',
  '#9b59b6', '#e91e63', '#00bcd4', '#8bc34a', '#ff9800', '#795548',
];

const MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml', '.avif': 'image/avif', '.apng': 'image/apng',
  '.heic': 'image/heic', '.heif': 'image/heif', '.tiff': 'image/tiff',
  '.tif': 'image/tiff', '.psd': 'image/vnd.adobe.photoshop',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.m4v': 'video/x-m4v',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.aac': 'audio/aac',
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.zip': 'application/zip',
};
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.svg', '.avif', '.apng', '.heic', '.heif', '.tiff', '.tif', '.psd']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.mkv', '.avi', '.m4v']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac']);
const DOC_EXTS = new Set(['.txt', '.docx', '.xlsx']);
// 可直接预览的格式；其余（heic/tiff/psd/mov/mkv 等）标为仅下载
const PREVIEWABLE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.mp4', '.webm', '.mp3', '.wav', '.txt', '.docx', '.xlsx']);

function kindOfExt(ext) {
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (DOC_EXTS.has(ext)) return 'doc';
  return 'other';
}

let idCounter = 0;
function newId(prefix) {
  idCounter = (idCounter + 1) % 0xffffff;
  return `${prefix}_${Date.now().toString(36)}${idCounter.toString(36)}${crypto.randomBytes(4).toString('hex')}`;
}

function majorOf(version) {
  const m = String(version || '').match(/^(\d+)/);
  return m ? Number(m[1]) : null;
}

function createHost(options = {}) {
  const dataDir = path.resolve(options.dataDir || path.join(process.cwd(), 'boundless-data'));
  const hostName = options.hostName || os.hostname();
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
  const now = () => nowFn();
  const iso = (t) => new Date(t == null ? now() : t).toISOString();

  const paths = {
    space: path.join(dataDir, 'space.json'),
    members: path.join(dataDir, 'members.json'),
    projects: path.join(dataDir, 'projects.json'),
    canvasesDir: path.join(dataDir, 'canvases'),
    filesDir: path.join(dataDir, 'files'),
    filesMeta: path.join(dataDir, 'files-meta.json'),
    thumbsDir: path.join(dataDir, 'thumbs'),
    trash: path.join(dataDir, 'trash.json'),
    oplog: path.join(dataDir, 'oplog.jsonl'),
    assets: path.join(dataDir, 'assets.json'),
  };

  // 内存状态（权威副本，落盘为异步串行化原子写）
  let space = null;
  let members = [];
  let projects = [];
  const canvases = new Map(); // id -> canvas
  let filesMeta = {}; // fileId -> meta
  let trash = [];
  let assets = [];

  const clients = new Set(); // WS 客户端 {conn, memberId, canvasId, selectCardIds}
  const rooms = new Map(); // canvasId -> Set<client>
  const watchRooms = new Map(); // roomId -> room

  let httpServer = null;
  let udpSocket = null;
  let announceTimer = null;
  let cleanupTimer = null;
  let heartbeatTimer = null;
  let actualPort = null;
  let started = false;

  // ---------- 持久化：按文件串行、合并写入、临时文件+rename 原子替换 ----------
  // 拖卡等高频 op 会在一秒内触发几十次 persistCanvas。写前先等一个
  // 合并窗口，把窗口内的多次请求并成一次落盘；写入期间新到的请求也
  // 同样合并，避免 Windows 上 write+rename 被杀毒软件逐次扫描拖垮
  // 事件循环（CI 慢机器上曾把广播延迟顶爆）。flushPersists 可立即落盘。
  const PERSIST_COALESCE_MS = 80;
  const persistState = new Map(); // key -> {filePath, getData, waiters, writing, timer, runPromise}
  function persist(key, filePath, getData) {
    let entry = persistState.get(key);
    if (!entry) {
      entry = { filePath, getData, waiters: [], writing: false, timer: null, runPromise: null };
      persistState.set(key, entry);
    }
    entry.filePath = filePath;
    entry.getData = getData;
    return new Promise((resolve, reject) => {
      entry.waiters.push({ resolve, reject });
      if (!entry.writing && !entry.timer) {
        // 不 unref：启动期 await persist 时可能还没有其他句柄，
        // unref 会让进程在落盘前直接退出
        entry.timer = setTimeout(() => { entry.timer = null; startPersist(entry); },
          PERSIST_COALESCE_MS);
      }
    });
  }
  function startPersist(entry) {
    if (entry.writing) return entry.runPromise;
    entry.writing = true;
    entry.runPromise = (async () => {
      let firstBatch = true;
      while (entry.waiters.length) {
        if (!firstBatch) {
          // 写入期间攒下的请求再合并一个窗口，别背靠背连写
          await new Promise((r) => setTimeout(r, PERSIST_COALESCE_MS));
        }
        firstBatch = false;
        const batch = entry.waiters.splice(0, entry.waiters.length);
        const tmp = `${entry.filePath}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
        try {
          const text = JSON.stringify(entry.getData(), null, 2);
          await fs.promises.writeFile(tmp, text, 'utf8');
          await fs.promises.rename(tmp, entry.filePath);
          for (const w of batch) w.resolve();
        } catch (err) {
          try { await fs.promises.unlink(tmp); } catch (_) {}
          for (const w of batch) w.reject(err);
        }
      }
      entry.writing = false;
      entry.runPromise = null;
    })();
    return entry.runPromise;
  }
  const persistSpace = () => persist('space', paths.space, () => space);
  const persistMembers = () => persist('members', paths.members, () => members);
  const persistProjects = () => persist('projects', paths.projects, () => projects);
  const persistFilesMeta = () => persist('filesMeta', paths.filesMeta, () => filesMeta);
  const persistTrash = () => persist('trash', paths.trash, () => trash);
  const persistAssets = () => persist('assets', paths.assets, () => assets);
  const persistCanvas = (canvas) =>
    persist(`canvas:${canvas.id}`, path.join(paths.canvasesDir, `${canvas.id}.json`), () => canvas);
  async function flushPersists() {
    const jobs = [];
    for (const entry of persistState.values()) {
      if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
      if (entry.waiters.length || entry.writing) {
        jobs.push(startPersist(entry).catch(() => {}));
      }
    }
    await Promise.all(jobs);
    await flushOplog();
  }

  // ---------- 操作记录 oplog（批量追加） ----------
  let oplogBuffer = [];
  let oplogTimer = null;
  let oplogChain = Promise.resolve();
  function logOp(entry) {
    oplogBuffer.push(JSON.stringify({ at: iso(), ...entry }));
    if (oplogBuffer.length >= 500) flushOplog();
    else if (!oplogTimer) {
      oplogTimer = setTimeout(() => { oplogTimer = null; flushOplog(); }, 100);
      if (oplogTimer.unref) oplogTimer.unref();
    }
  }
  function flushOplog() {
    if (oplogTimer) { clearTimeout(oplogTimer); oplogTimer = null; }
    if (!oplogBuffer.length) return oplogChain;
    const text = oplogBuffer.join('\n') + '\n';
    oplogBuffer = [];
    oplogChain = oplogChain.then(async () => {
      try {
        const st = await fs.promises.stat(paths.oplog).catch(() => null);
        if (st && st.size > 8 * 1024 * 1024) {
          await fs.promises.rename(paths.oplog, paths.oplog + '.1').catch(() => {});
        }
      } catch (_) {}
      await fs.promises.appendFile(paths.oplog, text, 'utf8');
    }).catch(() => {});
    return oplogChain;
  }

  // ---------- 基础查询 ----------
  const memberById = (id) => members.find((m) => m.id === id) || null;
  const onlineMemberIds = () => {
    const set = new Set();
    for (const c of clients) if (c.memberId) set.add(c.memberId);
    return set;
  };
  function membersView() {
    const online = onlineMemberIds();
    return members.map((m) => {
      const meta = m.avatarFileId && !String(m.avatarFileId).startsWith('builtin:')
        ? filesMeta[m.avatarFileId] : null;
      return {
        ...m,
        online: online.has(m.id),
        avatarExt: meta ? (meta.ext || '') : (m.avatarExt || ''),
        avatarKind: meta ? (meta.kind || '') : (m.avatarKind || ''),
      };
    });
  }
  function canvasSummary(canvas) {
    const room = rooms.get(canvas.id);
    return {
      id: canvas.id,
      projectId: canvas.projectId,
      name: canvas.name,
      archived: !!canvas.archived,
      admins: canvas.admins || [],
      createdBy: canvas.createdBy,
      createdAt: canvas.createdAt,
      updatedAt: canvas.updatedAt || canvas.createdAt,
      cardCount: (canvas.cards || []).length,
      onlineCount: room ? room.size : 0,
    };
  }
  const canvasesView = () => [...canvases.values()].map(canvasSummary);
  const isSpaceAdmin = (memberId) => {
    const m = memberById(memberId);
    return !!(m && m.isSpaceAdmin);
  };
  const isCanvasAdmin = (canvas, memberId) =>
    isSpaceAdmin(memberId) || (canvas.admins || []).includes(memberId);

  function uniqueName(name, exceptId) {
    const base = String(name || '').trim() || '成员';
    const taken = new Set(members.filter((m) => m.id !== exceptId).map((m) => m.name));
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) {
      const candidate = `${base}${i}`;
      if (!taken.has(candidate)) return candidate;
    }
  }
  function pickColor(requested) {
    if (requested && /^#[0-9a-fA-F]{3,8}$/.test(requested)) return requested;
    const used = new Set(members.map((m) => m.color));
    return COLOR_PALETTE.find((c) => !used.has(c)) || COLOR_PALETTE[members.length % COLOR_PALETTE.length];
  }

  // ---------- 初始化数据目录 ----------
  function readJsonSafe(filePath, fallback) {
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (_) {
      return fallback;
    }
  }
  function exampleCanvas(projectId) {
    const notes = [
      ['欢迎来到 Boundless', '这是示例画布，看完可以删掉。把图片、视频、音频文件直接拖进画布，就能上传给全队看。'],
      ['摆放与缩放', '拖动卡片摆位置，拖卡片右下角改大小。空格+拖动平移画布，滚轮缩放。'],
      ['选中框就是在场', '谁选中了哪张卡，卡片边框就会变成他的颜色并标上名字；点空白处取消选中。'],
      ['下载原文件', '右键卡片可以下载原文件，永远是上传时的原始文件，不压缩、不降画质。'],
      ['一起看', '在视频卡上发起「一起看」，同画布的同事会收到邀请，加入后播放进度由发起人统一控制。'],
      ['搜索', '顶部搜索支持拼音首字母：搜画布、卡片、资产和成员，输入首字母就能找到。'],
    ];
    const cards = notes.map(([title, text], i) => ({
      id: newId('card'),
      kind: 'note',
      text: `${title}\n${text}`,
      x: 80 + (i % 3) * 380,
      y: 140 + Math.floor(i / 3) * 280,
      w: 340,
      h: 220,
      z: i + 1,
      locked: false,
      createdBy: null,
      createdAt: iso(),
      updatedBy: null,
      updatedAt: iso(),
    }));
    return {
      id: newId('canvas'),
      projectId,
      name: '示例画布（看完可删）',
      archived: false,
      admins: [],
      createdBy: null,
      createdAt: iso(),
      updatedAt: iso(),
      cards,
      frames: [{
        id: newId('frame'), title: '操作说明', x: 40, y: 80, w: 1180, h: 600,
        color: '#3498db', locked: false, createdBy: null,
      }],
      bookmarks: [],
    };
  }
  async function initData() {
    for (const dir of [dataDir, paths.canvasesDir, paths.filesDir, paths.thumbsDir]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const existingSpace = readJsonSafe(paths.space, null);
    members = readJsonSafe(paths.members, []);
    projects = readJsonSafe(paths.projects, []);
    filesMeta = readJsonSafe(paths.filesMeta, {});
    trash = readJsonSafe(paths.trash, []);
    assets = readJsonSafe(paths.assets, []);
    canvases.clear();
    for (const file of fs.readdirSync(paths.canvasesDir)) {
      if (!file.endsWith('.json')) continue;
      const canvas = readJsonSafe(path.join(paths.canvasesDir, file), null);
      if (canvas && canvas.id) {
        canvas.cards = canvas.cards || [];
        canvas.frames = canvas.frames || [];
        canvas.bookmarks = canvas.bookmarks || [];
        canvas.admins = canvas.admins || [];
        canvases.set(canvas.id, canvas);
      }
    }
    if (!existingSpace) {
      space = {
        id: newId('space'),
        name: options.spaceName || '团队空间',
        createdBy: null,
        createdAt: iso(),
        version: APP_VERSION,
        backupDir: null,
        trashDays: 30,
      };
      if (!projects.length) {
        projects = [{
          id: newId('project'), name: '默认项目', archived: false,
          createdBy: null, createdAt: iso(),
        }];
      }
      if (!canvases.size) {
        const example = exampleCanvas(projects[0].id);
        canvases.set(example.id, example);
        await persistCanvas(example);
      }
      await Promise.all([
        persistSpace(), persistMembers(), persistProjects(),
        persistFilesMeta(), persistTrash(), persistAssets(),
      ]);
      if (!fs.existsSync(paths.oplog)) fs.writeFileSync(paths.oplog, '', 'utf8');
      logOp({ action: 'space.create', spaceName: space.name });
    } else {
      space = existingSpace;
      if (space.trashDays == null) space.trashDays = 30;
      if (!('backupDir' in space)) space.backupDir = null;
    }
  }

  // ---------- 广播 ----------
  function sendTo(client, obj) {
    try { client.conn.send(JSON.stringify(obj)); } catch (_) {}
  }
  function broadcastAll(obj, exceptClient) {
    const text = JSON.stringify(obj);
    for (const c of clients) {
      if (c === exceptClient || !c.memberId) continue;
      try { c.conn.send(text); } catch (_) {}
    }
  }
  function broadcastRoom(canvasId, obj, exceptClient) {
    const room = rooms.get(canvasId);
    if (!room) return;
    const text = JSON.stringify(obj);
    for (const c of room) {
      if (c === exceptClient) continue;
      try { c.conn.send(text); } catch (_) {}
    }
  }
  // 成员/画布/项目列表广播做 200ms 合并，避免多人同时进出时全量列表刷爆带宽
  const listBroadcastTimers = {};
  function scheduleListBroadcast(kind, makeMsg) {
    if (listBroadcastTimers[kind]) return;
    listBroadcastTimers[kind] = setTimeout(() => {
      listBroadcastTimers[kind] = null;
      broadcastAll(makeMsg());
    }, 200);
    if (listBroadcastTimers[kind].unref) listBroadcastTimers[kind].unref();
  }
  const broadcastMembers = () =>
    scheduleListBroadcast('members', () => ({ t: 'members', members: membersView() }));
  const broadcastCanvases = () =>
    scheduleListBroadcast('canvases', () => ({ t: 'canvases', canvases: canvasesView() }));
  const broadcastProjects = () =>
    scheduleListBroadcast('projects', () => ({ t: 'projects', projects }));

  // ---------- HTTP 基础 ----------
  function sendJson(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Access-Control-Allow-Origin': '*',
    });
    res.end(body);
  }
  const sendError = (res, status, message) => sendJson(res, status, { error: message });

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > 10 * 1024 * 1024) {
          reject(Object.assign(new Error('请求内容太大'), { status: 413 }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (!chunks.length) return resolve({});
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (_) {
          reject(Object.assign(new Error('请求格式不对'), { status: 400 }));
        }
      });
      req.on('error', reject);
    });
  }

  function diskInfo() {
    try {
      const st = fs.statfsSync(dataDir);
      return { diskFree: st.bavail * st.bsize, diskTotal: st.blocks * st.bsize };
    } catch (_) {
      return { diskFree: 0, diskTotal: 0 };
    }
  }
  function storageUsed() {
    let total = 0;
    for (const meta of Object.values(filesMeta)) total += meta.size || 0;
    return total;
  }
  function checkVersion(res, version) {
    if (version == null || version === '') return true;
    const major = majorOf(version);
    if (major != null && major !== majorOf(APP_VERSION)) {
      sendError(res, 400, '版本太旧，请更新');
      return false;
    }
    return true;
  }
  function touchMember(memberId) {
    const m = memberById(memberId);
    if (m) {
      m.lastSeen = iso();
      persistMembers().catch(() => {});
    }
    return m;
  }

  // 拼音首字母匹配：原文包含，或首字母串包含查询（查询为字母数字时）
  function textMatches(text, q) {
    if (!text) return false;
    const t = String(text).toLowerCase();
    if (t.includes(q)) return true;
    if (/^[a-z0-9]+$/.test(q) && initials(text).includes(q)) return true;
    return false;
  }

  // ---------- HTTP 路由 ----------
  async function handleHttp(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    const method = req.method;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Range');
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    try {
      // 文件下载 / 缩略图（流式，支持 Range）
      let m = pathname.match(/^\/files\/([^/]+)$/);
      if (m && (method === 'GET' || method === 'HEAD')) return serveFile(req, res, m[1], url);
      m = pathname.match(/^\/(?:thumbs|api\/thumb)\/([^/]+?)(?:\.jpg)?$/);
      if (m && method === 'GET') return serveThumb(req, res, m[1]);
      m = pathname.match(/^\/api\/thumb\/([^/]+)$/);
      if (m && method === 'PUT') return await handleThumbUpload(req, res, m[1]);
      m = pathname.match(/^\/api\/canvas\/([^/]+)$/);
      if (m && method === 'GET') {
        const canvas = canvases.get(m[1]);
        if (!canvas) return sendError(res, 404, '画布不存在，可能已被删除');
        return sendJson(res, 200, canvas);
      }
      m = pathname.match(/^\/api\/export\/canvas\/([^/]+?)(?:\.zip)?$/);
      if (m && method === 'GET') return await handleExport(req, res, m[1]);

      if (method === 'GET' && pathname === '/api/info') {
        return sendJson(res, 200, {
          spaceName: space.name,
          hostName,
          version: APP_VERSION,
          online: onlineMemberIds().size,
          ...diskInfo(),
          storageUsed: storageUsed(),
        });
      }
      if (method === 'GET' && pathname === '/api/members') {
        return sendJson(res, 200, membersView());
      }
      if (method === 'GET' && pathname === '/api/projects') {
        return sendJson(res, 200, projects);
      }
      if (method === 'GET' && pathname === '/api/canvases') {
        return sendJson(res, 200, canvasesView());
      }
      if (method === 'GET' && pathname === '/api/file-exists') {
        const hash = url.searchParams.get('hash') || '';
        const found = Object.values(filesMeta).find((f) => f.hash === hash);
        return sendJson(res, 200, found
          ? { exists: true, fileId: found.fileId, meta: found }
          : { exists: false });
      }
      if (method === 'GET' && pathname === '/api/assets') {
        const q = (url.searchParams.get('q') || '').trim().toLowerCase();
        const list = assets
          .filter((a) => !q || textMatches(a.name, q))
          .map((a) => ({ ...a, meta: filesMeta[a.fileId] || null }));
        return sendJson(res, 200, list);
      }
      if (method === 'GET' && pathname === '/api/search') {
        return sendJson(res, 200, doSearch(url.searchParams.get('q') || ''));
      }
      if (method === 'GET' && pathname === '/api/trash') {
        return sendJson(res, 200, trash);
      }
      if (method === 'GET' && pathname === '/api/oplog') {
        await flushOplog();
        const limit = Math.min(5000, Math.max(1, Number(url.searchParams.get('limit')) || 200));
        let lines = [];
        try {
          lines = fs.readFileSync(paths.oplog, 'utf8').split('\n').filter(Boolean);
        } catch (_) {}
        const items = lines.slice(-limit).map((line) => {
          try { return JSON.parse(line); } catch (_) { return { raw: line }; }
        });
        return sendJson(res, 200, items);
      }
      if (method === 'PUT' && pathname === '/api/upload') {
        return await handleUpload(req, res, url);
      }

      if (method === 'POST') {
        const body = await readJsonBody(req);
        switch (pathname) {
          case '/api/join': return await apiJoin(res, body);
          case '/api/hello': return await apiHello(res, body);
          case '/api/member/update': return await apiMemberUpdate(res, body);
          case '/api/member/admin': return await apiMemberAdmin(res, body);
          case '/api/projects': return await apiProjectCreate(res, body);
          case '/api/project/update': return await apiProjectUpdate(res, body);
          case '/api/canvases': return await apiCanvasCreate(res, body);
          case '/api/canvas/update': return await apiCanvasUpdate(res, body);
          case '/api/canvas/duplicate': return await apiCanvasDuplicate(res, body);
          case '/api/canvas/delete': return await apiCanvasDelete(res, body);
          case '/api/assets': return await apiAssetCreate(res, body);
          case '/api/assets/delete': return await apiAssetDelete(res, body);
          case '/api/trash/restore': return await apiTrashRestore(res, body);
          case '/api/trash/purge': return await apiTrashPurge(res, body);
          case '/api/backup': return await apiBackup(res, body);
          case '/api/space/update': return await apiSpaceUpdate(res, body);
          default: return sendError(res, 404, '找不到这个接口');
        }
      }
      return sendError(res, 404, '找不到这个接口');
    } catch (err) {
      if (!res.headersSent) {
        sendError(res, err.status || 500, err.status ? err.message : '主机出错了，请稍后再试');
      } else {
        try { res.end(); } catch (_) {}
      }
    }
  }

  function doSearch(rawQ) {
    const q = String(rawQ || '').trim().toLowerCase();
    if (!q) return { canvases: [], cards: [], assets: [], members: [] };
    const foundCanvases = [...canvases.values()]
      .filter((c) => textMatches(c.name, q))
      .slice(0, 100)
      .map(canvasSummary);
    const foundCards = [];
    for (const canvas of canvases.values()) {
      for (const card of canvas.cards || []) {
        const meta = card.fileId ? filesMeta[card.fileId] : null;
        if (textMatches(card.text, q) || (meta && (textMatches(meta.name, q) || textMatches(meta.uploaderName, q)))) {
          foundCards.push({ canvasId: canvas.id, canvasName: canvas.name, card });
          if (foundCards.length >= 100) break;
        }
      }
      if (foundCards.length >= 100) break;
    }
    const foundAssets = assets
      .filter((a) => textMatches(a.name, q))
      .slice(0, 100)
      .map((a) => ({ ...a, meta: filesMeta[a.fileId] || null }));
    const online = onlineMemberIds();
    const foundMembers = members
      .filter((mem) => textMatches(mem.name, q))
      .slice(0, 100)
      .map((mem) => ({ ...mem, online: online.has(mem.id) }));
    return { canvases: foundCanvases, cards: foundCards, assets: foundAssets, members: foundMembers };
  }

  // ---------- 成员 ----------
  async function apiJoin(res, body) {
    if (!checkVersion(res, body.version)) return;
    const name = String(body.name || '').trim();
    if (!name) return sendError(res, 400, '请先填名字');
    const member = {
      id: newId('member'),
      name: uniqueName(name),
      color: pickColor(body.color),
      avatarFileId: body.avatarFileId || null,
      createdAt: iso(),
      lastSeen: iso(),
      isSpaceAdmin: members.length === 0,
    };
    members.push(member);
    if (!space.createdBy) {
      space.createdBy = member.id;
      // 示例画布与默认项目归首位成员管理
      for (const canvas of canvases.values()) {
        if (!canvas.createdBy) {
          canvas.createdBy = member.id;
          if (!canvas.admins.includes(member.id)) canvas.admins.push(member.id);
          persistCanvas(canvas).catch(() => {});
        }
      }
      for (const p of projects) if (!p.createdBy) p.createdBy = member.id;
      persistSpace().catch(() => {});
      persistProjects().catch(() => {});
    }
    await persistMembers();
    logOp({ action: 'member.join', actorId: member.id, actorName: member.name });
    broadcastMembers();
    return sendJson(res, 200, { member: membersView().find((m) => m.id === member.id) || member });
  }

  async function apiHello(res, body) {
    if (!checkVersion(res, body.version)) return;
    const member = memberById(body.memberId);
    if (!member) return sendError(res, 404, '身份不存在，请重新加入');
    member.lastSeen = iso();
    await persistMembers();
    return sendJson(res, 200, { member: membersView().find((m) => m.id === member.id) || member });
  }

  async function apiMemberUpdate(res, body) {
    const member = memberById(body.memberId);
    if (!member) return sendError(res, 404, '身份不存在，请重新加入');
    if (body.name != null && String(body.name).trim()) {
      member.name = uniqueName(String(body.name).trim(), member.id);
    }
    if (body.color != null) member.color = pickColor(body.color);
    if ('avatarFileId' in body) {
      const fid = body.avatarFileId || null;
      if (fid && !String(fid).startsWith('builtin:') && !filesMeta[fid]) {
        // 头像文件不存在（主机数据重置/文件被清理）：解绑回内置头像，不留破图
        member.avatarFileId = null; member.avatarExt = ''; member.avatarKind = '';
      } else {
        member.avatarFileId = fid;
        const meta = fid && !String(fid).startsWith('builtin:') ? filesMeta[fid] : null;
        member.avatarExt = meta ? (meta.ext || '') : '';
        member.avatarKind = meta ? (meta.kind || '') : '';
      }
    }
    member.lastSeen = iso();
    await persistMembers();
    broadcastMembers();
    return sendJson(res, 200, { member: membersView().find((m) => m.id === member.id) || member });
  }

  async function apiMemberAdmin(res, body) {
    if (!isSpaceAdmin(body.actorId)) return sendError(res, 403, '只有空间管理员能管理成员');
    const target = memberById(body.memberId);
    if (!target) return sendError(res, 404, '这个成员不存在');
    const action = body.action;
    if (action === 'rename') {
      const name = String(body.value || '').trim();
      if (!name) return sendError(res, 400, '新名字不能为空');
      target.name = uniqueName(name, target.id);
    } else if (action === 'delete') {
      members = members.filter((m) => m.id !== target.id);
      for (const c of [...clients]) {
        if (c.memberId === target.id) {
          sendTo(c, { t: 'notice', text: '你的身份已被管理员移除' });
          c.conn.close(4001, '身份已被移除');
        }
      }
    } else if (action === 'resetAvatar') {
      target.avatarFileId = null;
    } else if (action === 'setSpaceAdmin') {
      target.isSpaceAdmin = body.value == null ? true : !!body.value;
    } else if (action === 'merge') {
      const intoId = typeof body.value === 'string'
        ? body.value
        : body.value && (body.value.targetId || body.value.intoId || body.value.memberId);
      const into = memberById(intoId);
      if (!into || into.id === target.id) return sendError(res, 400, '请选择要合并到的成员');
      // 把旧身份的归属全部转到新身份，旧身份删除（文件与内容保留）
      for (const canvas of canvases.values()) {
        let changed = false;
        if (canvas.createdBy === target.id) { canvas.createdBy = into.id; changed = true; }
        if ((canvas.admins || []).includes(target.id)) {
          canvas.admins = [...new Set(canvas.admins.map((a) => (a === target.id ? into.id : a)))];
          changed = true;
        }
        for (const card of canvas.cards || []) {
          if (card.createdBy === target.id) { card.createdBy = into.id; changed = true; }
          if (card.updatedBy === target.id) { card.updatedBy = into.id; changed = true; }
        }
        if (changed) persistCanvas(canvas).catch(() => {});
      }
      for (const p of projects) if (p.createdBy === target.id) p.createdBy = into.id;
      for (const meta of Object.values(filesMeta)) {
        if (meta.uploadedBy === target.id) meta.uploadedBy = into.id;
      }
      for (const a of assets) if (a.uploadedBy === target.id) a.uploadedBy = into.id;
      members = members.filter((m) => m.id !== target.id);
      await Promise.all([persistProjects(), persistFilesMeta(), persistAssets()]);
      logOp({ action: 'member.merge', actorId: body.actorId, fromId: target.id, intoId: into.id });
    } else {
      return sendError(res, 400, '不认识这个管理操作');
    }
    await persistMembers();
    logOp({ action: `member.admin.${action}`, actorId: body.actorId, memberId: target.id });
    broadcastMembers();
    broadcastCanvases();
    return sendJson(res, 200, { ok: true, member: memberById(target.id) });
  }

  // ---------- 项目 ----------
  async function apiProjectCreate(res, body) {
    const name = String(body.name || '').trim();
    if (!name) return sendError(res, 400, '项目名字不能为空');
    const project = {
      id: newId('project'), name, archived: false,
      createdBy: body.memberId || null, createdAt: iso(),
    };
    projects.push(project);
    await persistProjects();
    logOp({ action: 'project.create', actorId: body.memberId, projectId: project.id, name });
    broadcastProjects();
    return sendJson(res, 200, { project });
  }
  async function apiProjectUpdate(res, body) {
    const project = projects.find((p) => p.id === body.id);
    if (!project) return sendError(res, 404, '项目不存在');
    if (body.name != null && String(body.name).trim()) project.name = String(body.name).trim();
    if (body.archived != null) project.archived = !!body.archived;
    await persistProjects();
    broadcastProjects();
    return sendJson(res, 200, { project });
  }

  // ---------- 画布 ----------
  async function apiCanvasCreate(res, body) {
    const name = String(body.name || '').trim() || '未命名画布';
    let projectId = body.projectId;
    if (!projects.some((p) => p.id === projectId)) {
      projectId = projects.length ? projects[0].id : null;
    }
    const canvas = {
      id: newId('canvas'),
      projectId,
      name,
      archived: false,
      admins: body.memberId ? [body.memberId] : [],
      createdBy: body.memberId || null,
      createdAt: iso(),
      updatedAt: iso(),
      cards: [],
      frames: [],
      bookmarks: [],
    };
    canvases.set(canvas.id, canvas);
    await persistCanvas(canvas);
    logOp({ action: 'canvas.create', actorId: body.memberId, canvasId: canvas.id, name });
    broadcastCanvases();
    return sendJson(res, 200, canvas);
  }

  async function apiCanvasUpdate(res, body) {
    const canvas = canvases.get(body.id);
    if (!canvas) return sendError(res, 404, '画布不存在，可能已被删除');
    if (!isCanvasAdmin(canvas, body.actorId)) {
      return sendError(res, 403, '只有画布管理员或空间管理员能改这张画布');
    }
    if (body.name != null && String(body.name).trim()) canvas.name = String(body.name).trim();
    if (body.archived != null) canvas.archived = !!body.archived;
    if (Array.isArray(body.admins)) canvas.admins = body.admins.filter((id) => memberById(id));
    if (body.projectId && projects.some((p) => p.id === body.projectId)) canvas.projectId = body.projectId;
    canvas.updatedAt = iso();
    await persistCanvas(canvas);
    broadcastCanvases();
    return sendJson(res, 200, { canvas: canvasSummary(canvas) });
  }

  async function apiCanvasDuplicate(res, body) {
    const src = canvases.get(body.id);
    if (!src) return sendError(res, 404, '画布不存在，可能已被删除');
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = newId('canvas');
    copy.name = `${src.name} 副本`;
    copy.archived = false;
    copy.createdBy = body.actorId || src.createdBy;
    copy.createdAt = iso();
    copy.updatedAt = iso();
    copy.admins = [...new Set([body.actorId, ...(src.admins || [])].filter(Boolean))];
    canvases.set(copy.id, copy);
    await persistCanvas(copy);
    logOp({ action: 'canvas.duplicate', actorId: body.actorId, canvasId: copy.id, fromId: src.id });
    broadcastCanvases();
    return sendJson(res, 200, copy);
  }

  async function apiCanvasDelete(res, body) {
    const canvas = canvases.get(body.id);
    if (!canvas) return sendError(res, 404, '画布不存在，可能已被删除');
    if (!isCanvasAdmin(canvas, body.actorId)) {
      return sendError(res, 403, '只有画布管理员或空间管理员能删除这张画布');
    }
    canvases.delete(canvas.id);
    trash.push({
      id: newId('trash'), kind: 'canvas', canvasId: canvas.id, canvas,
      deletedBy: body.actorId || null, deletedAt: iso(),
    });
    // 房间里的人收到画布已删除通知并退出房间
    const room = rooms.get(canvas.id);
    if (room) {
      for (const c of [...room]) {
        sendTo(c, { t: 'notice', text: `画布「${canvas.name}」已被删除` });
        leaveRoom(c);
      }
    }
    await Promise.all([
      persistTrash(),
      fs.promises.unlink(path.join(paths.canvasesDir, `${canvas.id}.json`)).catch(() => {}),
    ]);
    logOp({ action: 'canvas.delete', actorId: body.actorId, canvasId: canvas.id, name: canvas.name });
    broadcastCanvases();
    return sendJson(res, 200, { ok: true });
  }

  // ---------- 文件上传 / 下载 / 缩略图 ----------
  function metaByFileId(rawId) {
    if (filesMeta[rawId]) return filesMeta[rawId];
    const stripped = String(rawId).replace(/\.[^.]+$/, '');
    return filesMeta[stripped] || null;
  }


  /* 文件流并发闸门：同时最多开 MAX_FILE_STREAMS 个文件流，其余排队。
     视频 Range 请求、几十张卡同屏加载时句柄数有上限，不再 EMFILE。
     pipeline 负责在客户端断开/出错时 destroy 两端，句柄立即释放。 */
  const MAX_FILE_STREAMS = 24;
  const MAX_STREAM_QUEUE = 512;
  let activeFileStreams = 0;
  const fileStreamQueue = [];
  function acquireFileStream(req) {
    return new Promise((resolve) => {
      if (activeFileStreams < MAX_FILE_STREAMS) { activeFileStreams++; return resolve(true); }
      if (fileStreamQueue.length >= MAX_STREAM_QUEUE) return resolve(false);
      const waiter = { resolve, done: false };
      waiter.onClose = () => {
        if (waiter.done) return;
        waiter.done = true;
        const i = fileStreamQueue.indexOf(waiter);
        if (i >= 0) fileStreamQueue.splice(i, 1);
        resolve(false);
      };
      if (req) req.once('close', waiter.onClose);
      fileStreamQueue.push(waiter);
    });
  }
  function releaseFileStream() {
    activeFileStreams = Math.max(0, activeFileStreams - 1);
    while (fileStreamQueue.length && activeFileStreams < MAX_FILE_STREAMS) {
      const waiter = fileStreamQueue.shift();
      if (waiter.done) continue;
      waiter.done = true;
      activeFileStreams++;
      waiter.resolve(true);
    }
  }
  async function streamFileToResponse(req, res, filePath, status, headers, rangeOpts) {
    const ok = await acquireFileStream(req);
    if (!ok) {
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(503, { 'Retry-After': '1', 'Access-Control-Allow-Origin': '*' });
        res.end();
      }
      return;
    }
    try {
      if (res.destroyed || req.destroyed) return;
      res.writeHead(status, headers);
      if (req.method === 'HEAD') { res.end(); return; }
      const rs = fs.createReadStream(filePath, rangeOpts || {});
      await new Promise((resolve) => {
        pipeline(rs, res, () => resolve()); // 断开/出错都走这里，句柄已关
      });
    } catch (_) {
      try { res.destroy(); } catch (_) {}
    } finally {
      releaseFileStream();
    }
  }

  async function handleUpload(req, res, url) {
    const name = url.searchParams.get('name') || '未命名文件';
    const memberId = url.searchParams.get('memberId') || null;
    const expectedHash = url.searchParams.get('hash') || '';
    const contentLength = Number(req.headers['content-length']) || 0;
    // 磁盘空间预检：不够提前报错，不传一半才失败
    const { diskFree } = diskInfo();
    if (contentLength > 0 && diskFree > 0 && contentLength > diskFree) {
      req.resume();
      return sendError(res, 507, '主机磁盘空间不够了，请清理后再上传');
    }
    const tmpPath = path.join(paths.filesDir, `.upload-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
    const hash = crypto.createHash('sha256');
    let size = 0;
    try {
      const counter = new Transform({
        transform(chunk, _enc, cb) { hash.update(chunk); size += chunk.length; cb(null, chunk); },
      });
      await new Promise((resolve, reject) => {
        pipeline(req, counter, fs.createWriteStream(tmpPath), (err) => (err ? reject(err) : resolve()));
      });
    } catch (err) {
      await fs.promises.unlink(tmpPath).catch(() => {});
      return sendError(res, 500, '上传中断，请重试');
    }
    const digest = hash.digest('hex');
    if (expectedHash && expectedHash.toLowerCase() !== digest) {
      await fs.promises.unlink(tmpPath).catch(() => {});
      return sendError(res, 400, '文件校验失败，请重新上传');
    }
    // 相同文件去重：只存一份
    const existing = Object.values(filesMeta).find((f) => f.hash === digest);
    if (existing) {
      await fs.promises.unlink(tmpPath).catch(() => {});
      touchMember(memberId);
      return sendJson(res, 200, { ...existing, exists: true, deduped: true });
    }
    const ext = path.extname(name).toLowerCase().replace(/[^.a-z0-9]/g, '');
    const fileId = newId('file');
    const dest = path.join(paths.filesDir, `${fileId}${ext}`);
    await fs.promises.rename(tmpPath, dest);
    const uploader = memberById(memberId);
    const numParam = (key) => {
      const v = Number(url.searchParams.get(key));
      return Number.isFinite(v) && v > 0 ? v : null;
    };
    const meta = {
      fileId,
      id: fileId,
      name,
      ext,
      size,
      hash: digest,
      mime: MIME[ext] || 'application/octet-stream',
      kind: kindOfExt(ext),
      uploadedBy: memberId,
      uploaderName: uploader ? uploader.name : '',
      uploadedAt: iso(),
      width: numParam('width'),
      height: numParam('height'),
      duration: numParam('duration'),
      previewable: PREVIEWABLE_EXTS.has(ext),
      thumbOf: null,
    };
    filesMeta[fileId] = meta;
    await persistFilesMeta();
    touchMember(memberId);
    logOp({ action: 'file.upload', actorId: memberId, fileId, name, size });
    broadcastAll({ t: 'notice', text: `${meta.uploaderName || '有人'} 上传了 ${name}` });
    return sendJson(res, 200, { ...meta, exists: false, deduped: false });
  }

  async function serveFile(req, res, rawId, url) {
    const meta = metaByFileId(rawId);
    if (!meta) return sendError(res, 404, '文件不存在，可能已被清理');
    const filePath = path.join(paths.filesDir, `${meta.fileId}${meta.ext}`);
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch (_) {
      return sendError(res, 404, '文件不存在，可能已被清理');
    }
    const download = url.searchParams.get('download') === '1';
    const headers = {
      'Content-Type': meta.mime || 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=86400, immutable',
      'ETag': `"${meta.fileId}-${stat.size}"`,
    };
    if (!download && req.headers['if-none-match'] === headers['ETag']) {
      res.writeHead(304, headers);
      return res.end();
    }
    if (download) {
      const fallback = meta.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
      headers['Content-Disposition'] =
        `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(meta.name)}`;
    }
    const range = req.headers.range;
    const m = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m && (m[1] !== '' || m[2] !== '')) {
      let start;
      let end;
      if (m[1] === '') {
        const suffix = Number(m[2]);
        start = Math.max(0, stat.size - suffix);
        end = stat.size - 1;
      } else {
        start = Number(m[1]);
        end = m[2] === '' ? stat.size - 1 : Math.min(Number(m[2]), stat.size - 1);
      }
      if (start > end || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        res.end();
        return;
      }
      headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
      headers['Content-Length'] = end - start + 1;
      return streamFileToResponse(req, res, filePath, 206, headers, { start, end });
    }
    headers['Content-Length'] = stat.size;
    return streamFileToResponse(req, res, filePath, 200, headers);
  }

  async function handleThumbUpload(req, res, rawId) {
    const meta = metaByFileId(rawId);
    if (!meta) {
      req.resume();
      return sendError(res, 404, '文件不存在');
    }
    const dest = path.join(paths.thumbsDir, `${meta.fileId}.jpg`);
    const tmp = `${dest}.tmp-${crypto.randomBytes(3).toString('hex')}`;
    let thumbSize = 0;
    try {
      const limiter = new Transform({
        transform(chunk, _enc, cb) {
          thumbSize += chunk.length;
          if (thumbSize > 8 * 1024 * 1024) return cb(new Error('缩略图太大'));
          cb(null, chunk);
        },
      });
      await new Promise((resolve, reject) => {
        pipeline(req, limiter, fs.createWriteStream(tmp), (err) => (err ? reject(err) : resolve()));
      });
      await fs.promises.rename(tmp, dest);
    } catch (_) {
      await fs.promises.unlink(tmp).catch(() => {});
      return sendError(res, 500, '缩略图上传失败');
    }
    return sendJson(res, 200, { ok: true, fileId: meta.fileId });
  }

  async function serveThumb(req, res, rawId) {
    const meta = metaByFileId(rawId);
    if (!meta) return sendError(res, 404, '还没有缩略图');
    const filePath = path.join(paths.thumbsDir, `${meta.fileId}.jpg`);
    let stat;
    try { stat = await fs.promises.stat(filePath); }
    catch (_) { return sendError(res, 404, '还没有缩略图'); }
    return streamFileToResponse(req, res, filePath, 200, {
      'Content-Type': 'image/jpeg',
      'Content-Length': stat.size,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=86400',
    });
  }

  // ---------- 资产库 ----------
  async function apiAssetCreate(res, body) {
    const meta = filesMeta[body.fileId];
    if (!meta) return sendError(res, 404, '文件不存在，先上传再加入资产库');
    const asset = {
      id: newId('asset'),
      fileId: body.fileId,
      name: String(body.name || meta.name).trim() || meta.name,
      uploadedBy: body.memberId || null,
      uploadedAt: iso(),
      tags: Array.isArray(body.tags) ? body.tags : [],
    };
    assets.push(asset);
    await persistAssets();
    logOp({ action: 'asset.create', actorId: body.memberId, assetId: asset.id, name: asset.name });
    return sendJson(res, 200, { asset: { ...asset, meta } });
  }
  async function apiAssetDelete(res, body) {
    const before = assets.length;
    assets = assets.filter((a) => a.id !== body.id);
    if (assets.length === before) return sendError(res, 404, '资产不存在');
    await persistAssets();
    return sendJson(res, 200, { ok: true });
  }

  // ---------- 回收站 ----------
  async function apiTrashRestore(res, body) {
    const idx = trash.findIndex((t) => t.id === body.id);
    if (idx < 0) return sendError(res, 404, '回收站里没有这一项，可能已被清理');
    const entry = trash[idx];
    if (entry.kind === 'canvas' && entry.canvas) {
      if (canvases.has(entry.canvas.id)) return sendError(res, 400, '这张画布已经恢复过了');
      canvases.set(entry.canvas.id, entry.canvas);
      await persistCanvas(entry.canvas);
      trash.splice(idx, 1);
      await persistTrash();
      logOp({ action: 'trash.restore.canvas', actorId: body.actorId, canvasId: entry.canvas.id });
      broadcastCanvases();
      return sendJson(res, 200, { ok: true, canvas: canvasSummary(entry.canvas) });
    }
    // 卡片恢复
    const canvas = canvases.get(entry.canvasId);
    if (!canvas) return sendError(res, 400, '原画布已不存在，无法恢复这张卡片');
    if (!canvas.cards.some((c) => c.id === entry.card.id)) {
      canvas.cards.push(entry.card);
      canvas.updatedAt = iso();
    }
    trash.splice(idx, 1);
    await Promise.all([persistCanvas(canvas), persistTrash()]);
    logOp({ action: 'trash.restore.card', actorId: body.actorId, canvasId: canvas.id, cardId: entry.card.id });
    broadcastRoom(canvas.id, {
      t: 'op', canvasId: canvas.id,
      op: { kind: 'card.add', card: entry.card },
      actorId: body.actorId || null, opId: null,
    });
    broadcastCanvases();
    return sendJson(res, 200, { ok: true, card: entry.card, canvasId: canvas.id });
  }

  async function apiTrashPurge(res, body) {
    // 一键清空（不带 id）：只有空间管理员能做，清空后不可恢复
    if (!body.id) {
      if (!isSpaceAdmin(body.actorId)) {
        return sendError(res, 403, '只有空间管理员能一键清空回收站');
      }
      const purged = trash.length;
      trash = [];
      await persistTrash();
      logOp({ action: 'trash.purgeAll', actorId: body.actorId, count: purged });
      return sendJson(res, 200, { ok: true, purged });
    }
    // 单条彻底删除：空间管理员 / 该画布管理员 / 删除者本人
    const entry = trash.find((t) => t.id === body.id);
    if (!entry) return sendError(res, 404, '回收站里没有这一项');
    const ownerCanvas = entry.kind === 'canvas' ? entry.canvas : canvases.get(entry.canvasId);
    const allowed = isSpaceAdmin(body.actorId)
      || (ownerCanvas && isCanvasAdmin(ownerCanvas, body.actorId))
      || (entry.deletedBy && entry.deletedBy === body.actorId);
    if (!allowed) {
      return sendError(res, 403, '只有画布管理员、空间管理员或删除者本人能彻底删除这一项');
    }
    trash = trash.filter((t) => t.id !== body.id);
    await persistTrash();
    logOp({ action: 'trash.purge', actorId: body.actorId, id: body.id });
    return sendJson(res, 200, { ok: true, purged: 1 });
  }

  // ---------- 导出 / 备份 / 空间设置 ----------
  async function handleExport(req, res, canvasId) {
    const canvas = canvases.get(canvasId);
    if (!canvas) return sendError(res, 404, '画布不存在，可能已被删除');
    const entries = [{ name: 'canvas.json', data: JSON.stringify(canvas, null, 2) }];
    const usedNames = new Set(['canvas.json']);
    const seenFiles = new Set();
    for (const card of canvas.cards || []) {
      if (!card.fileId || seenFiles.has(card.fileId)) continue;
      seenFiles.add(card.fileId);
      const meta = filesMeta[card.fileId];
      if (!meta) continue;
      const filePath = path.join(paths.filesDir, `${meta.fileId}${meta.ext}`);
      if (!fs.existsSync(filePath)) continue;
      let name = meta.name.replace(/[\\/:*?"<>|]/g, '_') || `${meta.fileId}${meta.ext}`;
      if (usedNames.has(name)) {
        const ext = path.extname(name);
        const base = name.slice(0, name.length - ext.length);
        let i = 2;
        while (usedNames.has(`${base} (${i})${ext}`)) i++;
        name = `${base} (${i})${ext}`;
      }
      usedNames.add(name);
      entries.push({ name: `files/${name}`, filePath });
    }
    const zipName = `${canvas.name.replace(/[\\/:*?"<>|]/g, '_')}.zip`;
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="canvas.zip"; filename*=UTF-8''${encodeURIComponent(zipName)}`,
      'Access-Control-Allow-Origin': '*',
    });
    try {
      await writeZip(res, entries);
      res.end();
      logOp({ action: 'canvas.export', canvasId: canvas.id });
    } catch (_) {
      try { res.destroy(); } catch (_) {}
    }
  }

  async function apiBackup(res, body) {
    if (!isSpaceAdmin(body.actorId)) return sendError(res, 403, '只有空间管理员能备份');
    if (!space.backupDir) return sendError(res, 400, '还没有设置备份位置，先在空间设置里填备份文件夹');
    await flushPersists();
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const safeName = String(space.name).replace(/[\\/:*?"<>|]/g, '_');
    const dest = path.join(space.backupDir, `${safeName}-${stamp}`);
    try {
      await fs.promises.mkdir(space.backupDir, { recursive: true });
      await fs.promises.cp(dataDir, dest, {
        recursive: true,
        filter: (src) => !path.basename(src).includes('.tmp-') && !path.basename(src).startsWith('.upload-'),
      });
    } catch (err) {
      return sendError(res, 500, `备份失败：${err.message}`);
    }
    logOp({ action: 'space.backup', actorId: body.actorId, dest });
    return sendJson(res, 200, { ok: true, path: dest });
  }

  async function apiSpaceUpdate(res, body) {
    if (!isSpaceAdmin(body.actorId)) return sendError(res, 403, '只有空间管理员能改空间设置');
    if (body.name != null && String(body.name).trim()) space.name = String(body.name).trim();
    if ('backupDir' in body) space.backupDir = body.backupDir || null;
    if (body.trashDays != null) {
      const days = Number(body.trashDays);
      if (Number.isFinite(days) && days >= 0) space.trashDays = days;
    }
    await persistSpace();
    broadcastAll({ t: 'space', space: { name: space.name, trashDays: space.trashDays } });
    return sendJson(res, 200, { ok: true, space });
  }

  // ---------- 团队语音厅（信令转发，音频点对点不经主机） ----------
  // 每客户端一份语音状态；名册按画布房间广播，信令只转发给同房间目标成员。
  function voiceRoster(canvasId) {
    const room = rooms.get(canvasId);
    const seen = new Map();
    if (room) {
      for (const c of room) {
        if (!c.memberId) continue;
        const v = c.voice || {};
        const prev = seen.get(c.memberId);
        // 同成员多端：任一端开麦/说话即算开
        seen.set(c.memberId, {
          memberId: c.memberId,
          micOn: !!(v.micOn || (prev && prev.micOn)),
          listenOn: v.listenOn !== false,
          speaking: !!(v.speaking || (prev && prev.speaking)),
        });
      }
    }
    return [...seen.values()];
  }
  function broadcastVoiceRoster(canvasId) {
    if (!canvasId) return;
    broadcastRoom(canvasId, { t: 'voice.roster', canvasId, members: voiceRoster(canvasId) });
  }

  // ---------- WebSocket 房间与同步 ----------
  function leaveRoom(client) {
    if (!client.canvasId) return;
    const room = rooms.get(client.canvasId);
    if (room) {
      room.delete(client);
      if (!room.size) rooms.delete(client.canvasId);
    }
    if (client.selectCardIds && client.selectCardIds.length) {
      broadcastRoom(client.canvasId, {
        t: 'select', canvasId: client.canvasId, memberId: client.memberId, cardIds: [],
      }, client);
    }
    const leftCanvasId = client.canvasId;
    client.canvasId = null;
    client.selectCardIds = [];
    client.voice = { micOn: false, listenOn: true, speaking: false };
    broadcastVoiceRoster(leftCanvasId);
  }

  function enterRoom(client, canvasId) {
    const canvas = canvases.get(canvasId);
    if (!canvas) {
      sendTo(client, { t: 'error', error: '画布不存在，可能已被删除' });
      return false;
    }
    if (client.canvasId !== canvasId) leaveRoom(client);
    client.canvasId = canvasId;
    client.voice = { micOn: false, listenOn: true, speaking: false }; // 默认闭麦进厅
    if (!rooms.has(canvasId)) rooms.set(canvasId, new Set());
    rooms.get(canvasId).add(client);
    sendTo(client, { t: 'canvas', canvas });
    broadcastVoiceRoster(canvasId);
    // 把房间里其他人当前的选中状态发给新进来的人
    for (const other of rooms.get(canvasId)) {
      if (other !== client && other.selectCardIds && other.selectCardIds.length) {
        sendTo(client, {
          t: 'select', canvasId, memberId: other.memberId, cardIds: other.selectCardIds,
        });
      }
    }
    // 正在进行的看片房间也同步过去，方便迟到者加入
    for (const room of watchRooms.values()) {
      if (room.canvasId === canvasId) sendTo(client, { t: 'watch.room', room: watchRoomView(room) });
    }
    broadcastCanvases();
    return true;
  }

  // 应用一个 op 到画布（同步修改内存，返回规范化 op 或 null 表示无效）
  function applyOp(canvas, op, actorId) {
    if (!op || !op.kind) return null;
    const stamp = iso();
    switch (op.kind) {
      case 'card.add': {
        if (!op.card) return null;
        const card = { ...op.card };
        if (!card.id) card.id = newId('card');
        if (canvas.cards.some((c) => c.id === card.id)) return null;
        card.kind = card.kind || 'text';
        card.x = card.x || 0; card.y = card.y || 0;
        card.w = card.w || 320; card.h = card.h || 240;
        card.z = card.z != null ? card.z : canvas.cards.length + 1;
        card.locked = !!card.locked;
        card.createdBy = card.createdBy || actorId;
        card.createdAt = card.createdAt || stamp;
        card.updatedBy = actorId;
        card.updatedAt = stamp;
        canvas.cards.push(card);
        return { kind: 'card.add', card };
      }
      case 'card.update': {
        const id = op.id || (op.card && op.card.id);
        const card = canvas.cards.find((c) => c.id === id);
        if (!card) return null;
        const patch = { ...(op.patch || op.card || {}) };
        delete patch.id;
        Object.assign(card, patch);
        card.updatedBy = actorId;
        card.updatedAt = stamp;
        return { kind: 'card.update', id, patch: { ...patch, updatedBy: actorId, updatedAt: stamp } };
      }
      case 'card.delete': {
        const id = op.id || (op.card && op.card.id);
        const idx = canvas.cards.findIndex((c) => c.id === id);
        if (idx < 0) return null;
        const [card] = canvas.cards.splice(idx, 1);
        trash.push({
          id: newId('trash'), kind: 'card', canvasId: canvas.id, card,
          deletedBy: actorId, deletedAt: stamp,
        });
        persistTrash().catch(() => {});
        return { kind: 'card.delete', id };
      }
      case 'frame.add': {
        if (!op.frame) return null;
        const frame = { ...op.frame };
        if (!frame.id) frame.id = newId('frame');
        if (canvas.frames.some((f) => f.id === frame.id)) return null;
        frame.createdBy = frame.createdBy || actorId;
        canvas.frames.push(frame);
        return { kind: 'frame.add', frame };
      }
      case 'frame.update': {
        const id = op.id || (op.frame && op.frame.id);
        const frame = canvas.frames.find((f) => f.id === id);
        if (!frame) return null;
        const patch = { ...(op.patch || op.frame || {}) };
        delete patch.id;
        Object.assign(frame, patch);
        return { kind: 'frame.update', id, patch };
      }
      case 'frame.delete': {
        const id = op.id || (op.frame && op.frame.id);
        const idx = canvas.frames.findIndex((f) => f.id === id);
        if (idx < 0) return null;
        canvas.frames.splice(idx, 1);
        return { kind: 'frame.delete', id };
      }
      case 'bookmark.add': {
        const bookmark = { ...(op.bookmark || op.patch || {}) };
        if (!bookmark.id) bookmark.id = newId('bookmark');
        if (canvas.bookmarks.some((b) => b.id === bookmark.id)) return null;
        bookmark.createdBy = bookmark.createdBy || actorId;
        bookmark.createdAt = bookmark.createdAt || stamp;
        canvas.bookmarks.push(bookmark);
        return { kind: 'bookmark.add', bookmark };
      }
      case 'bookmark.delete': {
        const id = op.id || (op.bookmark && op.bookmark.id);
        const idx = canvas.bookmarks.findIndex((b) => b.id === id);
        if (idx < 0) return null;
        canvas.bookmarks.splice(idx, 1);
        return { kind: 'bookmark.delete', id };
      }
      default:
        return null;
    }
  }

  function handleOp(client, msg) {
    const canvas = canvases.get(msg.canvasId);
    if (!canvas) {
      sendTo(client, { t: 'error', error: '画布不存在，可能已被删除' });
      return;
    }
    const normalized = applyOp(canvas, msg.op, client.memberId);
    if (!normalized) return;
    canvas.updatedAt = iso();
    logOp({
      action: `op.${normalized.kind}`, actorId: client.memberId,
      canvasId: canvas.id,
      targetId: normalized.id || (normalized.card && normalized.card.id) ||
        (normalized.frame && normalized.frame.id) || (normalized.bookmark && normalized.bookmark.id) || null,
    });
    // 先广播、后合并落盘。旧写法等 write+rename 完成才广播，Windows
    // 主机上杀毒软件逐次扫描会让拖卡同步延迟随磁盘速度漂移，高频 op
    // 时写入队列越积越长。落盘失败仍通知操作者；停机/备份走
    // flushPersists 立即落盘，崩溃最多丢合并窗口内最后一小段 op。
    broadcastRoom(canvas.id, {
      t: 'op', canvasId: canvas.id, op: normalized,
      actorId: client.memberId, opId: msg.opId != null ? msg.opId : null,
    }, client);
    persistCanvas(canvas)
      .catch(() => sendTo(client, { t: 'error', error: '保存失败，请稍后再试' }));
  }

  // ---------- 一起看（watch 房间） ----------
  function watchRoomView(room) {
    return {
      id: room.id,
      canvasId: room.canvasId,
      cardId: room.cardId,
      fileId: room.fileId,
      hostId: room.hostId,
      members: [...room.members],
      playing: room.playing,
      time: room.time,
      rate: room.rate,
      updatedAt: room.updatedAt,
    };
  }
  function broadcastWatchRoom(room, exceptClient) {
    const view = watchRoomView(room);
    for (const c of clients) {
      if (c === exceptClient || !room.members.has(c.memberId)) continue;
      sendTo(c, { t: 'watch.room', room: view });
    }
  }
  function leaveWatch(client) {
    const roomId = client.watchRoomId;
    if (!roomId) return;
    client.watchRoomId = null;
    const room = watchRooms.get(roomId);
    if (!room) return;
    // 同一成员可能多端在线，全部离开才算退出房间
    const stillIn = [...clients].some(
      (c) => c !== client && c.memberId === client.memberId && c.watchRoomId === roomId
    );
    if (stillIn) return;
    room.members.delete(client.memberId);
    if (!room.members.size) {
      watchRooms.delete(roomId);
      return;
    }
    if (room.hostId === client.memberId) {
      room.hostId = [...room.members][0]; // 房主退出，移交下一个人
      room.updatedAt = now();
    }
    broadcastWatchRoom(room);
  }

  function handleWatchInvite(client, msg) {
    const canvas = canvases.get(msg.canvasId);
    if (!canvas) return sendTo(client, { t: 'error', error: '画布不存在' });
    const card = canvas.cards.find((c) => c.id === msg.cardId);
    if (!card) return sendTo(client, { t: 'error', error: '卡片不存在' });
    leaveWatch(client);
    const room = {
      id: newId('watch'),
      canvasId: canvas.id,
      cardId: card.id,
      fileId: card.fileId || null,
      hostId: client.memberId,
      members: new Set([client.memberId]),
      playing: false,
      time: 0,
      rate: 1,
      updatedAt: now(),
    };
    watchRooms.set(room.id, room);
    client.watchRoomId = room.id;
    const invited = {
      t: 'watch.invited', roomId: room.id, canvasId: canvas.id,
      cardId: card.id, fromMemberId: client.memberId, fileId: room.fileId,
    };
    // 同画布在线者收到邀请；也可点名邀请空间内其他人
    const inviteeIds = new Set(
      [].concat(msg.inviteeIds || msg.memberIds || msg.toMemberId || []).filter(Boolean)
    );
    const notified = new Set();
    const roomClients = rooms.get(canvas.id);
    if (roomClients) {
      for (const c of roomClients) {
        if (c === client || !c.memberId || notified.has(c.memberId)) continue;
        notified.add(c.memberId);
        sendTo(c, invited);
      }
    }
    for (const c of clients) {
      if (c === client || !c.memberId || notified.has(c.memberId)) continue;
      if (inviteeIds.has(c.memberId)) {
        notified.add(c.memberId);
        sendTo(c, invited);
      }
    }
    sendTo(client, { t: 'watch.room', room: watchRoomView(room) });
    logOp({ action: 'watch.invite', actorId: client.memberId, canvasId: canvas.id, cardId: card.id });
  }

  function handleWsMessage(client, text) {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch (_) {
      return;
    }
    if (!msg || !msg.t) return;
    if (msg.t === 'hello') {
      const member = memberById(msg.memberId);
      if (!member) {
        sendTo(client, { t: 'error', error: '身份不存在，请重新加入' });
        return;
      }
      if (msg.version != null && majorOf(msg.version) != null &&
          majorOf(msg.version) !== majorOf(APP_VERSION)) {
        sendTo(client, { t: 'error', error: '版本太旧，请更新' });
        client.conn.close(4002, '版本太旧，请更新');
        return;
      }
      client.memberId = member.id;
      member.lastSeen = iso();
      persistMembers().catch(() => {});
      sendTo(client, {
        t: 'welcome', member, members: membersView(), projects, canvases: canvasesView(),
      });
      broadcastMembers();
      if (msg.canvasId) enterRoom(client, msg.canvasId);
      return;
    }
    if (!client.memberId) {
      sendTo(client, { t: 'error', error: '请先加入空间' });
      return;
    }
    switch (msg.t) {
      case 'enter':
        enterRoom(client, msg.canvasId);
        break;
      case 'leave':
        leaveRoom(client);
        broadcastCanvases();
        break;
      case 'op':
        handleOp(client, msg);
        break;
      case 'select': {
        const canvasId = msg.canvasId || client.canvasId;
        if (!canvasId) break;
        client.selectCardIds = Array.isArray(msg.cardIds) ? msg.cardIds : [];
        const member = memberById(client.memberId);
        broadcastRoom(canvasId, {
          t: 'select', canvasId, memberId: client.memberId,
          cardIds: client.selectCardIds,
          member: member
            ? { id: member.id, name: member.name, color: member.color, avatarFileId: member.avatarFileId }
            : null,
        }, client);
        break;
      }
      case 'watch.invite':
        handleWatchInvite(client, msg);
        break;
      case 'watch.join': {
        const room = watchRooms.get(msg.roomId);
        if (!room) {
          sendTo(client, { t: 'error', error: '看片房间已结束' });
          break;
        }
        if (client.watchRoomId && client.watchRoomId !== room.id) leaveWatch(client);
        room.members.add(client.memberId);
        client.watchRoomId = room.id;
        // 迟到加入直接拿到当前房间状态（含进度）
        sendTo(client, { t: 'watch.room', room: watchRoomView(room) });
        broadcastWatchRoom(room, client);
        break;
      }
      case 'watch.leave':
        leaveWatch(client);
        sendTo(client, { t: 'watch.left', roomId: msg.roomId || null });
        break;
      case 'watch.state': {
        const room = watchRooms.get(msg.roomId || client.watchRoomId);
        if (!room || room.hostId !== client.memberId) break; // 仅房主能同步进度
        if (msg.playing != null) room.playing = !!msg.playing;
        if (msg.time != null) room.time = Number(msg.time) || 0;
        if (msg.rate != null) room.rate = Number(msg.rate) || 1;
        room.updatedAt = now();
        broadcastWatchRoom(room, client);
        break;
      }
      case 'voice.state': {
        if (!client.canvasId || msg.canvasId !== client.canvasId) break;
        client.voice = {
          micOn: !!msg.micOn,
          listenOn: msg.listenOn !== false,
          speaking: !!(msg.speaking && msg.micOn),
        };
        broadcastVoiceRoster(client.canvasId);
        break;
      }
      case 'voice.signal': {
        // WebRTC 信令只转发给同画布房间的目标成员，限大小防滥用
        if (!client.canvasId || msg.canvasId !== client.canvasId || !msg.to) break;
        const raw = JSON.stringify(msg.signal || {});
        if (raw.length > 65536) break;
        const room = rooms.get(client.canvasId);
        if (!room) break;
        for (const c of room) {
          if (c !== client && c.memberId === msg.to) {
            sendTo(c, {
              t: 'voice.signal', canvasId: client.canvasId,
              from: client.memberId, signal: msg.signal,
            });
          }
        }
        break;
      }
      default:
        break;
    }
  }

  function onWsConnection(conn) {
    const client = {
      conn, memberId: null, canvasId: null, selectCardIds: [], watchRoomId: null,
      voice: { micOn: false, listenOn: true, speaking: false },
    };
    clients.add(client);
    conn.on('message', (data, isBinary) => {
      if (!isBinary) { try { handleWsMessage(client, data); } catch (_) {} }
    });
    conn.on('error', () => {});
    conn.on('close', () => {
      clients.delete(client);
      leaveWatch(client);
      leaveRoom(client);
      if (client.memberId) {
        const member = memberById(client.memberId);
        if (member) {
          member.lastSeen = iso();
          persistMembers().catch(() => {});
        }
        broadcastMembers();
        broadcastCanvases();
      }
    });
  }

  // ---------- 身份清理 + 回收站到期清理 ----------
  // 30 天未上线且非空间/画布管理员的身份自动删除（文件与内容保留）
  async function cleanupMembers(nowMs) {
    const t = nowMs == null ? now() : nowMs;
    const canvasAdminIds = new Set();
    for (const canvas of canvases.values()) {
      for (const id of canvas.admins || []) canvasAdminIds.add(id);
    }
    const removed = [];
    members = members.filter((m) => {
      const last = Date.parse(m.lastSeen || m.createdAt || 0) || 0;
      const expired = t - last > MEMBER_KEEP_DAYS * DAY_MS;
      if (expired && !m.isSpaceAdmin && !canvasAdminIds.has(m.id)) {
        removed.push(m.id);
        return false;
      }
      return true;
    });
    const trashDays = space && space.trashDays != null ? space.trashDays : 30;
    const beforeTrash = trash.length;
    trash = trash.filter((entry) => {
      const deleted = Date.parse(entry.deletedAt || 0) || 0;
      return t - deleted <= trashDays * DAY_MS;
    });
    if (removed.length) {
      await persistMembers();
      logOp({ action: 'member.cleanup', removed });
      broadcastMembers();
    }
    if (trash.length !== beforeTrash) await persistTrash();
    return removed;
  }

  // ---------- UDP 局域网发现 ----------
  function hostAnnouncePayload() {
    return JSON.stringify({
      t: 'boundless-host',
      spaceName: space ? space.name : '',
      hostName,
      port: actualPort,
      online: onlineMemberIds().size,
      version: APP_VERSION,
    });
  }
  function startUdp() {
    if (options.discovery === false) return Promise.resolve(false);
    const udpPort = options.udpPort || UDP_PORT;
    udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => { if (!settled) { settled = true; resolve(ok); } };
      udpSocket.on('error', () => {
        // 发现端口被占用等不影响主机服务本身
        try { udpSocket.close(); } catch (_) {}
        udpSocket = null;
        done(false);
      });
      udpSocket.on('message', (buf, rinfo) => {
        let msg;
        try { msg = JSON.parse(buf.toString('utf8')); } catch (_) { return; }
        if (msg && msg.t === 'boundless-discover') {
          const reply = Buffer.from(hostAnnouncePayload(), 'utf8');
          udpSocket.send(reply, rinfo.port, rinfo.address, () => {});
        }
      });
      udpSocket.bind(udpPort, () => {
        try { udpSocket.setBroadcast(true); } catch (_) {}
        if (options.announce !== false) {
          const announceMs = options.announceMs || 5000;
          const sendAnnounce = () => {
            if (!udpSocket) return;
            const payload = Buffer.from(hostAnnouncePayload(), 'utf8');
            udpSocket.send(payload, udpPort, '255.255.255.255', () => {});
          };
          sendAnnounce();
          announceTimer = setInterval(sendAnnounce, announceMs);
          if (announceTimer.unref) announceTimer.unref();
        }
        done(true);
      });
    });
  }

  // ---------- 启停 ----------
  async function start() {
    if (started) return host;
    await initData();
    httpServer = http.createServer((req, res) => {
      handleHttp(req, res).catch(() => {
        if (!res.headersSent) sendError(res, 500, '主机出错了，请稍后再试');
      });
    });
    httpServer.on('upgrade', (req, socket, head) => {
      handleUpgrade(req, socket, head, (conn) => onWsConnection(conn));
    });
    // 坏连接/客户端中途断开只关 socket，不让异常冒泡成主进程崩溃框
    httpServer.on('clientError', (err, socket) => { try { socket.destroy(); } catch (_) {} });
    httpServer.on('error', () => {});
    httpServer.maxConnections = 512;
    httpServer.headersTimeout = 30000;
    httpServer.requestTimeout = 0; // 大文件上传/下载不限时，靠流闸门控句柄
    const basePort = options.port == null ? DEFAULT_PORT : options.port;
    const attempts = basePort === 0 ? 1 : 20;
    let lastErr = null;
    for (let i = 0; i < attempts; i++) {
      const port = basePort === 0 ? 0 : basePort + i;
      try {
        await new Promise((resolve, reject) => {
          const onError = (err) => {
            httpServer.removeListener('listening', onListening);
            reject(err);
          };
          const onListening = () => {
            httpServer.removeListener('error', onError);
            resolve();
          };
          httpServer.once('error', onError);
          httpServer.once('listening', onListening);
          httpServer.listen(port, '0.0.0.0');
        });
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (err.code !== 'EADDRINUSE') throw err;
      }
    }
    if (lastErr) throw new Error(`端口 ${basePort} 起连续 20 个都被占用，请关掉占用端口的软件再试`);
    actualPort = httpServer.address().port;
    started = true;
    await startUdp();
    const cleanupMs = options.cleanupIntervalMs == null ? 60 * 60 * 1000 : options.cleanupIntervalMs;
    if (cleanupMs > 0) {
      cleanupTimer = setInterval(() => cleanupMembers().catch(() => {}), cleanupMs);
      if (cleanupTimer.unref) cleanupTimer.unref();
      cleanupMembers().catch(() => {});
    }
    const heartbeatMs = options.heartbeatMs == null ? 30000 : options.heartbeatMs;
    if (heartbeatMs > 0) {
      heartbeatTimer = setInterval(() => {
        const t = Date.now();
        for (const c of [...clients]) {
          if (t - c.conn.lastPongAt > heartbeatMs * 2.5) c.conn.terminate();
          else c.conn.ping();
        }
      }, heartbeatMs);
      if (heartbeatTimer.unref) heartbeatTimer.unref();
    }
    logOp({ action: 'host.start', port: actualPort });
    return host;
  }

  async function stop() {
    if (!started) return;
    started = false;
    for (const key of Object.keys(listBroadcastTimers)) {
      if (listBroadcastTimers[key]) clearTimeout(listBroadcastTimers[key]);
      listBroadcastTimers[key] = null;
    }
    if (announceTimer) clearInterval(announceTimer);
    if (cleanupTimer) clearInterval(cleanupTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    announceTimer = cleanupTimer = heartbeatTimer = null;
    if (udpSocket) {
      try { udpSocket.close(); } catch (_) {}
      udpSocket = null;
    }
    for (const c of [...clients]) c.conn.terminate();
    clients.clear();
    rooms.clear();
    watchRooms.clear();
    await flushPersists();
    if (httpServer) {
      await new Promise((resolve) => {
        httpServer.close(() => resolve());
        if (httpServer.closeAllConnections) httpServer.closeAllConnections();
        setTimeout(resolve, 2000).unref();
      });
      httpServer = null;
    }
    actualPort = null;
  }

  const host = {
    start,
    stop,
    cleanupMembers,
    dataDir,
    get port() { return actualPort; },
    get space() { return space; },
    get version() { return APP_VERSION; },
    get streamStats() { return { active: activeFileStreams, queued: fileStreamQueue.length, max: MAX_FILE_STREAMS }; },
  };
  return host;
}

module.exports = { createHost, APP_VERSION };

// 直接运行：node src/server.js [数据目录] [端口]
if (require.main === module) {
  const host = createHost({
    dataDir: process.argv[2] || process.env.BOUNDLESS_DATA_DIR ||
      path.join(process.cwd(), 'boundless-data'),
    port: process.argv[3] ? Number(process.argv[3])
      : process.env.BOUNDLESS_PORT ? Number(process.env.BOUNDLESS_PORT) : DEFAULT_PORT,
    spaceName: process.env.BOUNDLESS_SPACE_NAME || undefined,
    discovery: process.env.BOUNDLESS_DISCOVERY !== '0',
  });
  host.start()
    .then(() => {
      console.log(`Boundless 主机已启动：端口 ${host.port}，数据目录 ${host.dataDir}`);
    })
    .catch((err) => {
      console.error(`启动失败：${err.message}`);
      process.exit(1);
    });
}
