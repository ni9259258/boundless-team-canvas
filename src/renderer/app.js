'use strict';
/* Boundless 渲染层核心：状态、HTTP API、WebSocket、引导、侧栏/面板、上传队列、一起看。
   画布交互在 canvas.js。零依赖，图标为内联 SVG 原创绘制。 */
const $ = (s, el) => (el || document).querySelector(s);
const $$ = (s, el) => [...(el || document).querySelectorAll(s)];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const COLORS = ['#4f8cff', '#ff6b81', '#ffb347', '#3ddc84', '#b388ff', '#4dd0e1', '#ff8a65', '#aed581', '#f06292', '#7986cb', '#ffd54f', '#4db6ac'];
const ICONS = {
  logo: '<svg viewBox="0 0 48 48" fill="none" stroke="#fff" stroke-width="4"><circle cx="17" cy="24" r="8"/><circle cx="31" cy="24" r="8"/></svg>',
  cursor: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 3l13 9-7.5 1.5L8 21z"/></svg>',
  hand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M8 12V5.5a1.5 1.5 0 013 0V11m0-6.5v-1a1.5 1.5 0 013 0V11m0-6a1.5 1.5 0 013 0v7m0-4a1.5 1.5 0 013 0v5a7 7 0 01-7 7h-1c-3 0-4.5-1.2-6-3.5L4 13c-.6-1 .8-2.2 1.8-1.4L8 13.5"/></svg>',
  note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 15l5 5M8 9h8M8 12.5h5"/></svg>',
  text: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 6V4h14v2M12 4v16M9 20h6"/></svg>',
  frame: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-dasharray="4 3"><rect x="3.5" y="5" width="17" height="14" rx="2"/></svg>',
  upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 16V4m0 0L7 9m5-5l5 5M4 20h16"/></svg>',
  swap: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M4 8h13m0 0l-4-4m4 4l-4 4M20 16H7m0 0l4-4m-4 4l4 4"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6 2h8l5 5v15H6z"/><path d="M14 2v5h5"/></svg>',
  expand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  compress: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/></svg>',
  micOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3M4 4l16 16"/></svg>',
  speaker: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M4 10v4h3l5 4V6l-5 4H4z"/><path d="M15.5 9a4.5 4.5 0 010 6M18 6.5a8 8 0 010 11"/></svg>',
  speakerOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M4 10v4h3l5 4V6l-5 4H4z"/><path d="M16 9.5l5 5m0-5l-5 5"/></svg>',
  music: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>',
};

const B = {
  cfg: null, hostname: '', appVersion: '1.0.3',
  space: null,           // {host,port,spaceName,memberId,isHost}
  me: null, members: [], projects: [], canvases: [], assets: [],
  canvas: null,          // 当前画布完整数据
  cards: new Map(), frames: new Map(), bookmarks: [],
  fileMeta: JSON.parse(localStorage.getItem('boundless-filemeta') || '{}'),
  ws: null, wsRetry: 0, wsTimer: null, connected: false,
  remoteSelect: new Map(), // memberId -> [cardIds]
  pendingAvatarFile: null, // 引导时上传的头像 File，进空间后上传
  uploadQueue: [], uploading: 0,
  watch: null,           // {roomId,hostId,fileId,...}
  ob: { color: COLORS[0], avatarId: 'orbit' },
};
window.B = B;
const apiBase = () => `http://${B.space.host}:${B.space.port}`;
const fileUrl = (fileId, download) => `${apiBase()}/files/${encodeURIComponent(fileId)}${download ? '?download=1' : ''}`;
const thumbUrl = (fileId) => `${apiBase()}/thumbs/${encodeURIComponent(fileId)}.jpg`;
B.fileUrl = fileUrl; B.thumbUrl = thumbUrl; B.apiBase = apiBase;

function toast(text, actionLabel, actionFn) {
  const t = document.createElement('div');
  t.className = 'toast'; t.innerHTML = `<span>${esc(text)}</span>`;
  if (actionLabel) {
    const b = document.createElement('button'); b.textContent = actionLabel;
    b.onclick = () => { t.remove(); actionFn && actionFn(); };
    t.appendChild(b);
  }
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), actionLabel ? 9000 : 4200);
}
B.toast = toast;

/* 全屏沉浸模式：隐藏左侧任务框和顶部栏，只剩画布（底部工具条保留）。
   入口：顶栏「全屏」按钮 / 底部工具条按钮 / F11；退出：Esc / 右上悬浮按钮 / F11。 */
B.immersive = false;
function setImmersive(on, fromMain) {
  B.immersive = !!on;
  document.body.classList.toggle('immersive', B.immersive);
  $('#exitImmersive').classList.toggle('hidden', !B.immersive);
  const tb = $('#toolbar button[data-tool="fullscreen"]');
  if (tb) { tb.innerHTML = B.immersive ? ICONS.compress : ICONS.expand; tb.classList.toggle('on', B.immersive); }
  if (!fromMain && window.boundless.setFullscreen) window.boundless.setFullscreen(B.immersive).catch(() => {});
  window.dispatchEvent(new Event('resize')); // 画布区尺寸变了，触发重排
}
function toggleImmersive() { setImmersive(!B.immersive); }
B.setImmersive = setImmersive; B.toggleImmersive = toggleImmersive;

/* 通用弹窗：Electron 不支持 window.prompt，全部自绘。 */
function modal(html) {
  $('#modalCard').innerHTML = html;
  $('#modal').classList.remove('hidden');
  return $('#modalCard');
}
function closeModal() { $('#modal').classList.add('hidden'); $('#modalCard').innerHTML = ''; }
B.modal = modal; B.closeModal = closeModal;
function askText(title, value, placeholder) {
  return new Promise((resolve) => {
    const c = modal(`<h3>${esc(title)}</h3><input type="text" id="mInput" value="${esc(value || '')}" placeholder="${esc(placeholder || '')}">
      <div class="modal-actions"><button class="btn" id="mCancel">取消</button><button class="btn primary" id="mOk">确定</button></div>`);
    const input = $('#mInput', c); input.focus(); input.select();
    const done = (v) => { closeModal(); resolve(v); };
    $('#mOk', c).onclick = () => done(input.value.trim());
    $('#mCancel', c).onclick = () => done(null);
    input.onkeydown = (e) => { if (e.key === 'Enter') done(input.value.trim()); if (e.key === 'Escape') done(null); };
  });
}
function askConfirm(title, body, okLabel) {
  return new Promise((resolve) => {
    const c = modal(`<h3>${esc(title)}</h3><p class="hint" style="font-size:13.5px">${esc(body)}</p>
      <div class="modal-actions"><button class="btn" id="mCancel">取消</button><button class="btn primary" id="mOk">${esc(okLabel || '确定')}</button></div>`);
    $('#mOk', c).onclick = () => { closeModal(); resolve(true); };
    $('#mCancel', c).onclick = () => { closeModal(); resolve(false); };
  });
}
function askChoice(title, items) { // items: [{label, sub, value}]
  return new Promise((resolve) => {
    const c = modal(`<h3>${esc(title)}</h3><div class="choice-list">${items.map((it, i) =>
      `<button data-i="${i}">${esc(it.label)}${it.sub ? `<div class="hint">${esc(it.sub)}</div>` : ''}</button>`).join('')}</div>
      <div class="modal-actions"><button class="btn" id="mCancel">取消</button></div>`);
    $$('.choice-list button', c).forEach(b => b.onclick = () => { closeModal(); resolve(items[+b.dataset.i].value); });
    $('#mCancel', c).onclick = () => { closeModal(); resolve(null); };
  });
}
/* 不可逆清除三次确认：连弹三次，后果逐次说清，三次都确认才执行。
   点了三次还删，那就不是软件的缺陷了。 */
async function askConfirmTriple(what, detail) {
  return window.BoundlessLogic.tripleConfirm((step, total) => askConfirm(
    step === 1 ? what : `${what}（第 ${step}/${total} 次确认）`,
    window.BoundlessLogic.confirmStepText(step, total, what) + (detail ? ' ' + detail : ''),
    step === total ? '确认执行' : '继续确认'));
}
B.askText = askText; B.askConfirm = askConfirm; B.askChoice = askChoice; B.askConfirmTriple = askConfirmTriple;

function fmtSize(n) {
  if (!n && n !== 0) return '';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}
function fmtDur(s) {
  if (!s && s !== 0) return '';
  s = Math.round(s);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay ? d.toTimeString().slice(0, 5)
    : `${d.getMonth() + 1}月${d.getDate()}日 ${d.toTimeString().slice(0, 5)}`;
}
B.fmtSize = fmtSize; B.fmtDur = fmtDur; B.fmtTime = fmtTime;

async function api(path, opts) {
  const r = await fetch(apiBase() + path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {}));
  let data = null;
  try { data = await r.json(); } catch (e) {}
  if (!r.ok) throw new Error((data && data.error) || ('请求失败（' + r.status + '）'));
  return data;
}
B.api = api;

/* ---------------- 头像 ---------------- */
/* avatarFileId 约定：'builtin:<id>' = 内置动态头像；否则是主机文件 id（GIF/WebP/APNG/MP4）。 */
function avatarHTML(member, size) {
  const online = member.online !== false;
  const fid = member.avatarFileId || '';
  let inner;
  if (fid && !fid.startsWith('builtin:') && B.space) {
    const url = fileUrl(fid);
    const fb = `onerror="B.avatarMediaError(this,'${online ? 1 : 0}')"`;
    inner = /\.(mp4|webm)$/i.test(member.avatarExt || '') || member.avatarKind === 'video'
      ? `<video src="${url}" ${online ? 'autoplay' : ''} loop muted playsinline ${online ? '' : 'data-offline="1"'} ${fb}></video>`
      : `<img src="${url}" alt="" decoding="async" ${fb}>`;
  } else {
    const id = fid.startsWith('builtin:') ? fid.slice(8) : (member.avatarId || 'orbit');
    inner = window.BoundlessAvatars.avatarSVG(id, online);
  }
  return `<span class="avatar ${online ? '' : 'offline'}" style="width:${size}px;height:${size}px" title="${esc(member.name)}">${inner}</span>`;
}
B.avatarHTML = avatarHTML;
/* 头像媒体失败兜底走事件委托：内联 onerror 被 CSP script-src 'self' 拦截，
   必须用捕获阶段委托才能真正触发。 */
document.addEventListener('error', (e) => {
  const el = e.target;
  if (el && (el.tagName === 'IMG' || el.tagName === 'VIDEO') && el.closest && el.closest('.avatar')) {
    B.avatarMediaError(el, el.dataset.offline ? '0' : '1');
  }
}, true);
/* 头像媒体加载失败兜底：图片失败先按视频重试（扩展名/类型标错时），
   视频失败再按图片重试，都不行换内置头像，绝不留破图图标。 */
B.avatarMediaError = function (el, onlineFlag) {
  const online = onlineFlag !== '0';
  const tried = el.dataset.fbTried || '';
  const src = el.currentSrc || el.src || '';
  if (el.tagName === 'IMG' && !tried.includes('v')) {
    const v = document.createElement('video');
    v.src = src; v.autoplay = true; v.loop = true; v.muted = true; v.playsInline = true;
    v.dataset.fbTried = tried + 'v';
    v.onerror = () => B.avatarMediaError(v, onlineFlag);
    el.replaceWith(v);
    return;
  }
  if (el.tagName === 'VIDEO' && !tried.includes('i')) {
    const img = document.createElement('img');
    img.src = src; img.alt = ''; img.decoding = 'async';
    img.dataset.fbTried = tried + 'i';
    img.onerror = () => B.avatarMediaError(img, onlineFlag);
    el.replaceWith(img);
    return;
  }
  const wrap = el.closest('.avatar');
  if (wrap) wrap.innerHTML = window.BoundlessAvatars.avatarSVG('orbit', online);
};
/* 上传动态头像校验：≤10MB（不卡分辨率）；MP4 时长 ≤10 秒。返回错误文案，null=通过。 */
const AVATAR_MAX_BYTES = 10 * 1024 * 1024;
const AVATAR_MAX_SECONDS = 10;
function checkAvatarFile(f) {
  return new Promise((resolve) => {
    if (f.size > AVATAR_MAX_BYTES) return resolve('头像文件超过 10MB，换个小点的');
    if (!/video\/mp4|\.mp4$/i.test(f.type + ' ' + f.name)) {
      // 图片头像先解码校验：文件损坏/格式标错时当场拦下，不存进去显示破图
      if (typeof createImageBitmap === 'function') {
        createImageBitmap(f).then((bmp) => { if (bmp.close) bmp.close(); resolve(null); })
          .catch(() => resolve('这个头像文件读不出来，换一张 GIF / WebP / PNG 试试'));
      } else resolve(null);
      return;
    }
    const v = document.createElement('video');
    const url = URL.createObjectURL(f);
    const done = (err) => { URL.revokeObjectURL(url); resolve(err); };
    v.onloadedmetadata = () => done(v.duration > AVATAR_MAX_SECONDS ? '头像视频超过 10 秒，剪短一点' : null);
    v.onerror = () => done('这个视频读不出来，换个文件试试');
    v.src = url;
  });
}
function memberById(id) { return B.members.find(m => m.id === id); }
B.memberById = memberById;
function saveFileMeta(meta) {
  if (!meta || !(meta.fileId || meta.id)) return;
  B.fileMeta[meta.fileId || meta.id] = Object.assign({}, B.fileMeta[meta.fileId || meta.id], meta);
  try { localStorage.setItem('boundless-filemeta', JSON.stringify(B.fileMeta)); } catch (e) {}
}
B.saveFileMeta = saveFileMeta;
function metaOf(card) {
  const m = Object.assign({}, B.fileMeta[card.fileId] || {});
  for (const k of ['name', 'fileName', 'width', 'height', 'duration', 'size', 'previewable', 'kind', 'uploaderName']) {
    if (card[k] !== undefined) m[k] = card[k];
  }
  return m;
}
B.metaOf = metaOf;

/* ---------------- 配置与身份 ---------------- */
async function saveCfg(patch) {
  Object.assign(B.cfg, patch);
  const r = await window.boundless.setConfig(patch);
  if (r && r.config) B.cfg = r.config;
}
B.saveCfg = saveCfg;
function currentIdentity() {
  const list = B.cfg.identities && B.cfg.identities.length ? B.cfg.identities : [B.cfg.identity];
  return list[Math.min(B.cfg.activeIdentity || 0, list.length - 1)];
}
function spaceKey(host, port, spaceName) { return `${host}:${port}:${spaceName || ''}`; }

/* ---------------- 引导 ---------------- */
function obStep(n) {
  [1, 2, 3].forEach(i => $('#obStep' + i).classList.toggle('hidden', i !== n));
  $$('.steps span').forEach(s => s.classList.toggle('on', +s.dataset.step === n));
  if (n === 3) discoverInto();
}
function renderObPickers() {
  $('#obColors').innerHTML = COLORS.map(c =>
    `<button class="color-dot ${c === B.ob.color ? 'on' : ''}" data-c="${c}" style="background:${c}"></button>`).join('');
  $$('#obColors .color-dot').forEach(d => d.onclick = () => { B.ob.color = d.dataset.c; renderObPickers(); });
  $('#obAvatars').innerHTML = window.BoundlessAvatars.list.map(a =>
    `<button class="avatar-pick ${a.id === B.ob.avatarId && !B.pendingAvatarFile ? 'on' : ''}" data-a="${a.id}" title="${a.name}">${window.BoundlessAvatars.avatarSVG(a.id, true)}</button>`).join('');
  $$('#obAvatars .avatar-pick').forEach(d => d.onclick = () => {
    B.ob.avatarId = d.dataset.a; B.pendingAvatarFile = null; $('#obAvatarHint').textContent = '支持 GIF / 动态 WebP / APNG / 短 MP4，≤10MB、≤10 秒';
    renderObPickers();
  });
}
async function discoverInto() {
  const box = $('#obHosts');
  box.innerHTML = '<div class="hint">正在查找同网段的空间…</div>';
  let hosts = [];
  try { hosts = await window.boundless.discover(); } catch (e) {}
  if (!hosts.length) {
    box.innerHTML = '<div class="hint">没找到。确认主机电脑开着、软件在运行、连的是同一个公司网络；也可以在下面手动填 IP。</div>';
    return;
  }
  box.innerHTML = hosts.map((h, i) =>
    `<button class="host-item" data-i="${i}"><b>${esc(h.spaceName)}</b>
     <span class="hint">主机 ${esc(h.hostName)} · ${esc(h.host)} · 在线 ${h.online} 人</span></button>`).join('');
  $$('.host-item', box).forEach(b => b.onclick = () => joinSpace(hosts[+b.dataset.i].host, hosts[+b.dataset.i].port));
}
function obError(msg) { $('#obError').textContent = msg || ''; if (msg) toast(msg); }

async function collectIdentityFromOb() {
  const name = $('#obName').value.trim();
  if (!name) { obError('先填个名字吧'); return null; }
  const identities = (B.cfg.identities && B.cfg.identities.length) ? B.cfg.identities.slice() : [];
  const exist = identities.findIndex(i => i.name === name);
  const identity = { name, color: B.ob.color, avatarId: B.ob.avatarId,
    avatarFileId: (!B.pendingAvatarFile && exist >= 0) ? (identities[exist].avatarFileId || '') : '', memberIds: {} };
  if (exist >= 0) identities[exist] = Object.assign(identities[exist], identity, { memberIds: identities[exist].memberIds || {} });
  else identities.push(identity);
  await saveCfg({ identity, identities, activeIdentity: exist >= 0 ? exist : identities.length - 1, onboarded: true });
  return identity;
}

async function createSpace() {
  const spaceName = $('#obSpaceName').value.trim();
  const dataDir = $('#obDataDir').value.trim();
  if (!spaceName) return obError('给空间起个名字吧');
  if (!dataDir) return obError('先选数据文件夹（原文件都存那儿）');
  if (!await collectIdentityFromOb()) return;
  obError('正在启动空间…');
  const r = await window.boundless.startHost({ dataDir, spaceName });
  if (!r.ok) return obError(r.error || '空间启动失败');
  await saveCfg({ autoStart: true });
  await window.boundless.setAutoStart(true); // 主机默认开机自启
  joinSpace('127.0.0.1', r.port, true);
}

async function joinSpace(host, port, isHost) {
  if ($('#onboard') && !$('#onboard').classList.contains('hidden')) {
    if (!await collectIdentityFromOb()) return;
  }
  const identity = currentIdentity();
  B.space = { host, port, spaceName: '', memberId: '', isHost: !!isHost };
  try {
    const info = await api('/api/info');
    B.space.spaceName = info.spaceName || '空间';
    const key = spaceKey(host, port, B.space.spaceName);
    const knownId = (identity.memberIds && identity.memberIds[key]) ||
      (B.cfg.spaces.find(s => spaceKey(s.host, s.port, s.spaceName) === key) || {}).memberId;
    let member = null;
    if (knownId) {
      try { const r = await api('/api/hello', { method: 'POST', body: JSON.stringify({ memberId: knownId }) }); member = r.member || r; }
      catch (e) { member = null; }
    }
    if (!member || !member.id) {
      const r = await api('/api/join', { method: 'POST', body: JSON.stringify({ name: identity.name, color: identity.color, version: B.appVersion }) });
      member = r.member || r;
    }
    B.me = member;
    B.space.memberId = member.id;
    if (member.name !== identity.name) toast(`名字被占用，你在空间里叫「${member.name}」`);
    // 头像：上传的动态头像先传文件再绑定；内置头像用 builtin: 约定同步给全空间
    let avatarFileId = identity.avatarFileId || ('builtin:' + (identity.avatarId || 'orbit'));
    if (B.pendingAvatarFile) {
      try {
        const meta = await uploadFileRaw(B.pendingAvatarFile, null);
        avatarFileId = meta.fileId || meta.id;
        identity.avatarFileId = avatarFileId;
      } catch (e) { toast('头像上传失败，先用内置头像：' + e.message); }
      B.pendingAvatarFile = null;
    }
    try {
      const upd = await api('/api/member/update', { method: 'POST', body: JSON.stringify({ memberId: member.id, name: member.name, color: identity.color, avatarFileId }) });
      const um = (upd && upd.member) || {};
      B.me.avatarFileId = ('avatarFileId' in um) ? um.avatarFileId : avatarFileId;
      B.me.avatarExt = um.avatarExt || ''; B.me.avatarKind = um.avatarKind || '';
      B.me.color = identity.color;
    } catch (e) { /* 服务端不支持也不阻塞进空间 */ }
    // 记住空间与身份绑定，下次自动连回
    identity.memberIds = identity.memberIds || {};
    identity.memberIds[key] = member.id;
    const spaces = B.cfg.spaces.filter(s => spaceKey(s.host, s.port, s.spaceName) !== key);
    spaces.unshift({ host, port, spaceName: B.space.spaceName, memberId: member.id, isHost: !!isHost, lastCanvasId: (B.cfg.spaces.find(s => spaceKey(s.host, s.port, s.spaceName) === key) || {}).lastCanvasId || '' });
    const identities = B.cfg.identities && B.cfg.identities.length ? B.cfg.identities : [identity];
    identities[B.cfg.activeIdentity || 0] = identity;
    await saveCfg({ spaces, lastSpaceKey: key, identities, identity });
    enterApp();
  } catch (e) {
    obError('进空间失败：' + friendlyError(e));
    B.space = null;
  }
}
function friendlyError(e) {
  const m = (e && e.message) || String(e);
  if (/Failed to fetch|NetworkError|ECONNREFUSED/i.test(m)) return '连不上主机，确认主机电脑开着、软件在运行、网络是同一个';
  return m;
}
B.friendlyError = friendlyError;

function enterApp() {
  $('#onboard').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#spaceName').textContent = B.space.spaceName;
  connectWS();
  refreshMembers(); refreshProjectsAndCanvases(); refreshAssets('');
  renderMeChip();
}
function showOnboard(step) {
  $('#app').classList.add('hidden');
  $('#onboard').classList.remove('hidden');
  $('#obCacheDir').value = B.cfg.cacheDir || '';
  const idn = currentIdentity();
  if (idn.name) $('#obName').value = idn.name;
  B.ob.color = idn.color || COLORS[0];
  B.ob.avatarId = idn.avatarId || 'orbit';
  if (B.cfg.spaceName) $('#obSpaceName').value = B.cfg.spaceName;
  if (B.cfg.dataDir) $('#obDataDir').value = B.cfg.dataDir;
  renderObPickers();
  obStep(step || (B.cfg.onboarded ? 3 : 1));
}

/* ---------------- WebSocket ---------------- */
function connectWS() {
  if (B.ws) { B.ws._intentional = true; try { B.ws.close(); } catch (e) {} }
  const ws = new WebSocket(`ws://${B.space.host}:${B.space.port}/`);
  B.ws = ws;
  ws.onopen = () => {
    B.connected = true; B.wsRetry = 0;
    $('#connState').textContent = B.space.isHost ? '主机 · 已连接' : '已连接';
    const lastCanvas = (B.canvas && B.canvas.id) ||
      (B.cfg.spaces.find(s => spaceKey(s.host, s.port, s.spaceName) === B.cfg.lastSpaceKey) || {}).lastCanvasId;
    wsSend({ t: 'hello', memberId: B.space.memberId, canvasId: lastCanvas || undefined });
  };
  ws.onmessage = (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
    handleWs(msg);
  };
  ws.onclose = () => {
    if (ws._intentional || B.ws !== ws) return;
    B.connected = false;
    if (!B.space) return;
    $('#connState').textContent = '断线了，正在重连…';
    const delay = Math.min(15000, 1000 * Math.pow(1.6, B.wsRetry++));
    clearTimeout(B.wsTimer);
    B.wsTimer = setTimeout(() => { if (B.space) connectWS(); }, delay);
  };
  ws.onerror = () => { try { ws.close(); } catch (e) {} };
}
function wsSend(obj) {
  if (B.ws && B.ws.readyState === 1) B.ws.send(JSON.stringify(obj));
}
B.wsSend = wsSend;
function handleWs(msg) {
  switch (msg.t) {
    case 'welcome':
      if (msg.member) B.me = Object.assign({}, B.me, msg.member);
      if (msg.members) { B.members = msg.members; renderMembers(); renderOnline(); }
      if (msg.projects) B.projects = msg.projects;
      if (msg.canvases) { B.canvases = msg.canvases; renderCanvasTree(); }
      renderMeChip();
      break;
    case 'members':
      B.members = msg.members || [];
      renderMembers(); renderOnline();
      if (B.me) { const m = memberById(B.me.id); if (m) B.me = Object.assign({}, B.me, m); renderMeChip(); }
      window.Canvas && Canvas.renderRemoteSelects();
      break;
    case 'canvases':
      B.canvases = msg.canvases || [];
      renderCanvasTree();
      break;
    case 'canvas':
      setCurrentCanvas(msg.canvas);
      break;
    case 'op':
      if (B.canvas && msg.canvasId === B.canvas.id) window.Canvas && Canvas.applyRemoteOp(msg.op, msg.actorId);
      break;
    case 'select':
      if (B.canvas && msg.canvasId === B.canvas.id) {
        B.remoteSelect.set(msg.memberId, msg.cardIds || []);
        window.Canvas && Canvas.renderRemoteSelects();
      }
      break;
    case 'voice.roster':
      window.Voice && Voice.onRoster(msg);
      break;
    case 'voice.signal':
      window.Voice && Voice.onSignal(msg);
      break;
    case 'watch.invited':
      onWatchInvited(msg);
      break;
    case 'watch.room':
      onWatchRoom(msg.room);
      break;
    case 'watch.left':
      closeWatch();
      break;
    case 'error':
      toast(msg.error || '主机返回了一个错误');
      break;
    case 'notice':
      toast(msg.text || '有新内容');
      if (document.hidden) window.boundless.setBadge(true);
      break;
  }
}

/* ---------------- 画布切换 ---------------- */
async function openCanvas(canvasId) {
  try {
    const canvas = await api('/api/canvas/' + encodeURIComponent(canvasId));
    wsSend({ t: 'enter', canvasId });
    setCurrentCanvas(canvas);
    const spaces = B.cfg.spaces.map(s =>
      spaceKey(s.host, s.port, s.spaceName) === B.cfg.lastSpaceKey ? Object.assign({}, s, { lastCanvasId: canvasId }) : s);
    saveCfg({ spaces });
  } catch (e) { toast('打开画布失败：' + friendlyError(e)); }
}
B.openCanvas = openCanvas;
function setCurrentCanvas(canvas) {
  if (!canvas) return;
  const sameCanvas = B.canvas && B.canvas.id === canvas.id;
  B.canvas = canvas;
  B.cards = new Map((canvas.cards || []).map(c => [c.id, c]));
  B.frames = new Map((canvas.frames || []).map(f => [f.id, f]));
  B.bookmarks = canvas.bookmarks || [];
  if (canvas.files) Object.values(canvas.files).forEach(saveFileMeta);
  (canvas.cards || []).forEach(c => { if (c.fileId && (c.name || c.fileName)) saveFileMeta(Object.assign({ fileId: c.fileId }, c)); });
  B.remoteSelect.clear();
  $('#canvasTitle').textContent = canvas.name || '画布';
  renderCanvasTree();
  window.Canvas && Canvas.onCanvasChanged(sameCanvas);
  window.Voice && Voice.enterCanvas(canvas.id);
}
B.setCurrentCanvas = setCurrentCanvas;

/* ---------------- 侧栏：项目/画布 ---------------- */
async function refreshProjectsAndCanvases() {
  try {
    const [projects, canvases] = await Promise.all([api('/api/projects'), api('/api/canvases')]);
    B.projects = Array.isArray(projects) ? projects : (projects.projects || []);
    B.canvases = Array.isArray(canvases) ? canvases : (canvases.canvases || []);
    renderCanvasTree();
    if (!B.canvas && B.canvases.length) {
      const last = (B.cfg.spaces.find(s => spaceKey(s.host, s.port, s.spaceName) === B.cfg.lastSpaceKey) || {}).lastCanvasId;
      const target = B.canvases.find(c => c.id === last && !c.archived) || B.canvases.find(c => !c.archived);
      if (target) openCanvas(target.id);
    }
  } catch (e) { /* WS welcome 也会带列表 */ }
}
function isSpaceAdmin() { return !!(B.me && B.me.isSpaceAdmin); }
function isCanvasAdmin(canvas) {
  return isSpaceAdmin() || (canvas && (canvas.admins || []).includes(B.me && B.me.id));
}
B.isSpaceAdmin = isSpaceAdmin; B.isCanvasAdmin = isCanvasAdmin;
function renderCanvasTree() {
  const showArchived = $('#showArchived').checked;
  const tree = $('#canvasTree');
  const projects = B.projects.filter(p => showArchived || !p.archived);
  let html = '';
  const renderCanvas = (c) => `
    <div class="canvas-item ${B.canvas && B.canvas.id === c.id ? 'on' : ''} ${c.archived ? 'archived' : ''}" data-canvas="${esc(c.id)}">
      <span class="nm">${esc(c.name)}</span>
      <span class="meta">${c.cardCount != null ? c.cardCount + ' 张' : ''}${c.onlineCount ? ' · ' + c.onlineCount + ' 人在看' : ''}</span>
      <span class="ops">
        <button class="mini-btn" data-act="rename" title="重命名">✎</button>
        <button class="mini-btn" data-act="dup" title="复制">⧉</button>
        <button class="mini-btn" data-act="archive" title="${c.archived ? '取消归档' : '归档'}">${c.archived ? '↩' : '▤'}</button>
        <button class="mini-btn" data-act="admins" title="画布管理员">♟</button>
        <button class="mini-btn" data-act="del" title="删除">✕</button>
      </span>
    </div>`;
  for (const p of projects) {
    const list = B.canvases.filter(c => c.projectId === p.id && (showArchived || !c.archived));
    html += `<div class="project-name"><span>${esc(p.name)}${p.archived ? '（已归档）' : ''}</span>
      <span><button class="mini-btn" data-proj-rename="${esc(p.id)}" title="项目重命名">✎</button>
      <button class="mini-btn" data-proj-archive="${esc(p.id)}" title="${p.archived ? '取消归档' : '归档项目'}">${p.archived ? '↩' : '▤'}</button></span></div>`;
    html += list.map(renderCanvas).join('') || '<div class="hint" style="padding:2px 9px">还没有画布</div>';
  }
  const orphans = B.canvases.filter(c => !B.projects.some(p => p.id === c.projectId) && (showArchived || !c.archived));
  if (orphans.length) html += `<div class="project-name"><span>未分组</span></div>` + orphans.map(renderCanvas).join('');
  if (!html) html = '<div class="hint" style="padding:8px 2px">还没有项目，点上面「+ 项目」建一个。</div>';
  tree.innerHTML = html;
  $$('.canvas-item', tree).forEach(el => {
    el.onclick = (e) => {
      const act = e.target.dataset && e.target.dataset.act;
      const c = B.canvases.find(x => x.id === el.dataset.canvas);
      if (!c) return;
      if (!act) { openCanvas(c.id); return; }
      e.stopPropagation();
      canvasAction(act, c);
    };
  });
  $$('[data-proj-rename]', tree).forEach(b => b.onclick = async () => {
    const p = B.projects.find(x => x.id === b.dataset.projRename);
    const name = await askText('项目重命名', p.name);
    if (name) { await api('/api/project/update', { method: 'POST', body: JSON.stringify({ id: p.id, name }) }).catch(e => toast(e.message)); refreshProjectsAndCanvases(); }
  });
  $$('[data-proj-archive]', tree).forEach(b => b.onclick = async () => {
    const p = B.projects.find(x => x.id === b.dataset.projArchive);
    await api('/api/project/update', { method: 'POST', body: JSON.stringify({ id: p.id, archived: !p.archived }) }).catch(e => toast(e.message));
    refreshProjectsAndCanvases();
  });
}
async function canvasAction(act, c) {
  try {
    if (act === 'rename') {
      const name = await askText('画布重命名', c.name);
      if (name) await api('/api/canvas/update', { method: 'POST', body: JSON.stringify({ id: c.id, actorId: B.me.id, name }) });
    } else if (act === 'dup') {
      await api('/api/canvas/duplicate', { method: 'POST', body: JSON.stringify({ id: c.id, actorId: B.me.id }) });
      toast('已复制画布');
    } else if (act === 'archive') {
      await api('/api/canvas/update', { method: 'POST', body: JSON.stringify({ id: c.id, actorId: B.me.id, archived: !c.archived }) });
    } else if (act === 'del') {
      if (!await askConfirm('删除画布', `「${c.name}」会进回收站，保留期内可恢复。`, '删除')) return;
      await api('/api/canvas/delete', { method: 'POST', body: JSON.stringify({ id: c.id, actorId: B.me.id }) });
      if (B.canvas && B.canvas.id === c.id) { B.canvas = null; B.cards.clear(); B.frames.clear(); $('#canvasTitle').textContent = '还没打开画布'; window.Canvas && Canvas.onCanvasChanged(); }
    } else if (act === 'admins') {
      if (!isCanvasAdmin(c)) return toast('只有画布管理员或空间管理员能加管理员');
      const candidates = B.members.filter(m => !(c.admins || []).includes(m.id));
      if (!candidates.length) return toast('所有人都已经是这张画布的管理员了');
      const picked = await askChoice('添加画布管理员', candidates.map(m => ({ label: m.name, sub: m.online ? '在线' : '离线', value: m.id })));
      if (picked) await api('/api/canvas/update', { method: 'POST', body: JSON.stringify({ id: c.id, actorId: B.me.id, admins: [...(c.admins || []), picked] }) });
    }
    refreshProjectsAndCanvases();
  } catch (e) { toast('操作失败：' + friendlyError(e)); }
}

/* ---------------- 成员 ---------------- */
async function refreshMembers() {
  try { const r = await api('/api/members'); B.members = Array.isArray(r) ? r : (r.members || []); renderMembers(); renderOnline(); }
  catch (e) {}
}
function renderOnline() {
  const online = B.members.filter(m => m.online);
  const show = online.slice(0, 8);
  $('#onlineAvatars').innerHTML = show.map(m =>
    `<span class="avatar-wrap" data-member="${esc(m.id)}" title="${esc(m.name)}">${avatarHTML(m, 30)}<span class="voice-badge"></span></span>`).join('') +
    (online.length > 8 ? `<span class="online-more">+${online.length - 8}</span>` : '');
  $$('#onlineAvatars video[data-offline]').forEach(v => v.pause());
  window.Voice && Voice.renderBadges();
}
function renderMembers() {
  $('#memberCount').textContent = `${B.members.filter(m => m.online).length} 在线 / 共 ${B.members.length}`;
  const sorted = B.members.slice().sort((a, b) => (b.online - a.online) || String(a.name).localeCompare(String(b.name), 'zh'));
  $('#memberList').innerHTML = sorted.map(m => `
    <div class="member-row">
      ${avatarHTML(m, 38)}
      <div class="who"><b>${esc(m.name)}${m.isSpaceAdmin ? '<span class="tag admin">空间管理员</span>' : ''}${B.me && m.id === B.me.id ? '<span class="tag">我</span>' : ''}</b>
      <span class="hint">${m.online ? '在线' : '离线 · 最后上线 ' + fmtTime(m.lastSeen)}</span></div>
      <span class="dot" style="background:${esc(m.color || '#888')}"></span>
      ${isSpaceAdmin() && (!B.me || m.id !== B.me.id) ? `<button class="mini-btn" data-member-admin="${esc(m.id)}" title="管理">···</button>` : ''}
    </div>`).join('');
  $$('#memberList video[data-offline]').forEach(v => v.pause());
  $$('[data-member-admin]').forEach(b => b.onclick = () => memberAdminMenu(b.dataset.memberAdmin, b));
}
function memberAdminMenu(memberId, anchor) {
  const m = memberById(memberId);
  if (!m) return;
  showContextMenu(anchor.getBoundingClientRect().left - 170, anchor.getBoundingClientRect().bottom, [
    { label: '改名', fn: async () => { const v = await askText('给成员改名', m.name); if (v) memberAdmin('rename', m, v); } },
    { label: '合并到另一个身份…', fn: async () => {
        const others = B.members.filter(x => x.id !== m.id);
        const target = await askChoice(`把「${m.name}」合并到`, others.map(x => ({ label: x.name, value: x.id })));
        if (target) memberAdmin('merge', m, target);
      } },
    { label: '重置头像', fn: () => memberAdmin('resetAvatar', m) },
    { label: m.isSpaceAdmin ? '取消空间管理员' : '设为空间管理员', fn: () => memberAdmin('setSpaceAdmin', m, !m.isSpaceAdmin) },
    { sep: true },
    { label: '删除这个身份', danger: true, fn: async () => {
        if (await askConfirm('删除身份', `删除「${m.name}」的身份记录，他上传的文件和画布内容保留。`, '删除')) memberAdmin('delete', m);
      } },
  ]);
}
async function memberAdmin(action, m, value) {
  try {
    await api('/api/member/admin', { method: 'POST', body: JSON.stringify({ actorId: B.me.id, memberId: m.id, action, value }) });
    toast('已处理');
    refreshMembers();
  } catch (e) { toast('操作失败：' + friendlyError(e)); }
}
function renderMeChip() {
  if (!B.me) return;
  const me = Object.assign({ online: true }, B.me);
  $('#meChip').innerHTML = `${avatarHTML(me, 34)}<div style="min-width:0"><b style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(B.me.name)}</b>
    <span class="hint">${isSpaceAdmin() ? '空间管理员' : '成员'} · 点这里改身份</span></div>`;
}

/* ---------------- 资产库 ---------------- */
async function refreshAssets(q) {
  try {
    const r = await api('/api/assets' + (q ? '?q=' + encodeURIComponent(q) : ''));
    B.assets = Array.isArray(r) ? r : (r.assets || []);
    renderAssets();
  } catch (e) {}
}
function renderAssets() {
  const grid = $('#assetGrid');
  if (!B.assets.length) { grid.innerHTML = '<div class="hint">资产库是空的，上传角色/场景/道具进来，拖进任意画布复用。</div>'; return; }
  grid.innerHTML = B.assets.map(a => {
    const meta = a.meta || B.fileMeta[a.fileId] || {};
    if (a.meta) saveFileMeta(a.meta);
    const kind = a.kind || meta.kind || '';
    const thumb = (kind === 'video' || kind === 'image')
      ? `<img class="asset-thumb" loading="lazy" decoding="async" data-file="${esc(a.fileId)}" data-kind="${esc(kind)}" src="${thumbUrl(a.fileId)}">`
      : `<div style="height:74px;display:flex;align-items:center;justify-content:center;color:#9a9ba8">${kind === 'audio' ? '音频' : kind === 'doc' ? '文档' : '文件'}</div>`;
    const up = memberById(a.uploadedBy);
    return `<div class="asset-item" draggable="true" data-asset="${esc(a.id)}" title="拖进画布，或双击放到画布中心">
      ${thumb}<div class="an">${esc(a.name || meta.name || '资产')}${up ? ' · ' + esc(up.name) : ''}</div>
      <button class="del" data-asset-del="${esc(a.id)}" title="从资产库移除">✕</button></div>`;
  }).join('');
  $$('.asset-thumb', grid).forEach(img => {
    img.onerror = () => {
      if (img.dataset.kind === 'image' && !img.dataset.fb) { img.dataset.fb = '1'; img.src = fileUrl(img.dataset.file); }
      else img.outerHTML = '<div style="height:74px;display:flex;align-items:center;justify-content:center;color:#9a9ba8">视频</div>';
    };
  });
  $$('.asset-item', grid).forEach(el => {
    el.addEventListener('dragstart', (e) => {
      const a = B.assets.find(x => x.id === el.dataset.asset);
      e.dataTransfer.setData('application/x-boundless-asset', JSON.stringify(a));
      e.dataTransfer.effectAllowed = 'copy';
    });
    el.addEventListener('dblclick', () => {
      const a = B.assets.find(x => x.id === el.dataset.asset);
      if (a && window.Canvas) Canvas.addAssetCard(a, null);
    });
  });
  $$('[data-asset-del]', grid).forEach(b => b.onclick = async (e) => {
    e.stopPropagation();
    await api('/api/assets/delete', { method: 'POST', body: JSON.stringify({ id: b.dataset.assetDel, actorId: B.me.id }) }).catch(err => toast(err.message));
    refreshAssets($('#assetSearch').value.trim());
  });
}

/* ---------------- 上传（限流：同时最多 3 个） ---------------- */
function kindOfFile(file) {
  const t = file.type || '', n = file.name.toLowerCase();
  if (t.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|svg|heic|tiff?|psd)$/.test(n)) return 'image';
  if (t.startsWith('video/') || /\.(mp4|mov|mkv|webm|avi)$/.test(n)) return 'video';
  if (t.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|flac)$/.test(n)) return 'audio';
  if (/\.(txt|docx|xlsx)$/.test(n)) return 'doc';
  return 'file';
}
function previewableOf(file, kind) {
  const n = file.name.toLowerCase();
  if (kind === 'image') return /\.(jpe?g|png|webp|gif|bmp|svg)$/.test(n);
  if (kind === 'video') return /\.(mp4|webm)$/.test(n) || file.type === 'video/mp4';
  if (kind === 'audio') return /\.(mp3|wav|ogg|m4a)$/.test(n);
  if (kind === 'doc') return /\.(txt|docx|xlsx)$/.test(n);
  return false;
}
B.kindOfFile = kindOfFile; B.previewableOf = previewableOf;

async function sha256Hex(file) {
  if (file.size > 300 * 1024 * 1024 || !crypto.subtle) return '';
  const buf = await file.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}
/* 原始字节 PUT 上传，带进度回调。返回 file meta。 */
function uploadFileRaw(file, onProgress) {
  return new Promise(async (resolve, reject) => {
    let hash = '';
    try { hash = await sha256Hex(file); } catch (e) {}
    if (hash) {
      try {
        const ex = await api('/api/file-exists?hash=' + hash);
        if (ex.exists && ex.fileId) {
          const meta = Object.assign({ fileId: ex.fileId, name: file.name, size: file.size, kind: kindOfFile(file), dedup: true }, B.fileMeta[ex.fileId] || {});
          saveFileMeta(meta);
          if (onProgress) onProgress(1);
          return resolve(meta);
        }
      } catch (e) { /* 查不到就正常传，服务端也会去重 */ }
    }
    const xhr = new XMLHttpRequest();
    const qs = `?name=${encodeURIComponent(file.name)}&memberId=${encodeURIComponent(B.me ? B.me.id : '')}&hash=${hash}`;
    xhr.open('PUT', apiBase() + '/api/upload' + qs);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let data = null; try { data = JSON.parse(xhr.responseText); } catch (e) {}
      if (xhr.status >= 200 && xhr.status < 300 && data) {
        const meta = Object.assign({}, data, { fileId: data.fileId || data.id, name: data.name || file.name });
        saveFileMeta(meta);
        resolve(meta);
      } else reject(new Error((data && data.error) || ('上传失败（' + xhr.status + '）')));
    };
    xhr.onerror = () => reject(new Error('上传时连不上主机'));
    xhr.send(file);
  });
}
B.uploadFileRaw = uploadFileRaw;

/* 渲染层生成缩略图：图片缩放 / 视频截第一帧，PUT /api/thumb。 */
async function makeAndUploadThumb(file, fileId, kind) {
  try {
    let blob = null, w = 0, h = 0, duration = 0;
    if (kind === 'image' && previewableOf(file, kind)) {
      const bmp = await createImageBitmap(file);
      w = bmp.width; h = bmp.height;
      const scale = Math.min(1, 1600 / Math.max(w, h));
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(w * scale)); cv.height = Math.max(1, Math.round(h * scale));
      cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
      if (bmp.close) bmp.close();
      blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.88));
    } else if (kind === 'video') {
      const url = URL.createObjectURL(file);
      const v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.src = url;
      await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = rej; setTimeout(rej, 8000); });
      w = v.videoWidth; h = v.videoHeight; duration = v.duration || 0;
      v.currentTime = Math.min(0.1, (v.duration || 1) / 2);
      await new Promise(res => { v.onseeked = res; setTimeout(res, 3000); });
      if (w && h) {
        const scale = Math.min(1, 1600 / Math.max(w, h));
        const cv = document.createElement('canvas');
        cv.width = Math.round(w * scale); cv.height = Math.round(h * scale);
        cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
        blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.88));
      }
      v.removeAttribute('src'); v.load();
      URL.revokeObjectURL(url);
    } else if (kind === 'audio') {
      const url = URL.createObjectURL(file);
      const a = document.createElement('audio');
      a.src = url;
      await new Promise(res => { a.onloadedmetadata = res; a.onerror = res; setTimeout(res, 5000); });
      duration = a.duration || 0;
      URL.revokeObjectURL(url);
    }
    if (blob && fileId) await uploadThumbBlob(fileId, blob);
    return { width: w, height: h, duration, blob };
  } catch (e) { return { width: 0, height: 0, duration: 0, blob: null }; }
}
B.makeAndUploadThumb = makeAndUploadThumb;
async function uploadThumbBlob(fileId, blob) {
  if (!fileId || !blob) return;
  await fetch(apiBase() + '/api/thumb/' + encodeURIComponent(fileId), { method: 'PUT', body: blob }).catch(() => {});
}
B.uploadThumbBlob = uploadThumbBlob;

/* 上传队列：job = {file, run(progress01)->Promise}，同时最多 3 个。 */
function enqueueUpload(job) {
  B.uploadQueue.push(job);
  renderUploadQueue();
  pumpUploads();
}
function pumpUploads() {
  while (B.uploading < 3 && B.uploadQueue.length) {
    const job = B.uploadQueue.shift();
    B.uploading++;
    renderUploadQueue();
    job.run().catch(e => toast('上传失败：' + friendlyError(e))).finally(() => {
      B.uploading--;
      renderUploadQueue();
      pumpUploads();
    });
  }
}
function renderUploadQueue() {
  const box = $('#uploadQueue');
  const waiting = B.uploadQueue.length;
  if (!B.uploading && !waiting) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  box.innerHTML = `<div class="uq-row"><b>上传中 ${B.uploading} 个</b><span class="hint">${waiting ? '排队 ' + waiting + ' 个' : ''}</span></div>` +
    B.uploadQueue.slice(0, 5).map(j => `<div class="uq-row"><span>${esc(j.file.name)}</span><span class="hint">排队</span></div>`).join('');
}
B.enqueueUpload = enqueueUpload;

/* ---------------- 上下文菜单 ---------------- */
function showContextMenu(x, y, items) {
  const menu = $('#contextMenu');
  menu.innerHTML = items.map((it, i) => it.sep ? '<div class="cm-sep"></div>'
    : it.head ? `<div class="cm-head">${esc(it.head)}</div>`
    : `<button data-i="${i}" class="${it.danger ? 'danger' : ''}"><span>${esc(it.label)}</span>${it.kbd ? `<span class="kbd">${esc(it.kbd)}</span>` : ''}</button>`).join('');
  menu.classList.remove('hidden');
  menu.style.left = Math.min(x, innerWidth - menu.offsetWidth - 8) + 'px';
  menu.style.top = Math.min(y, innerHeight - menu.offsetHeight - 8) + 'px';
  $$('button', menu).forEach(b => b.onclick = () => { hideContextMenu(); const fn = items[+b.dataset.i].fn; fn && fn(); });
}
function hideContextMenu() { $('#contextMenu').classList.add('hidden'); }
B.showContextMenu = showContextMenu; B.hideContextMenu = hideContextMenu;
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#contextMenu')) hideContextMenu();
});

/* ---------------- 抽屉面板 ---------------- */
function openDrawer(title, html) {
  $('#drawerTitle').textContent = title;
  $('#drawerBody').innerHTML = html;
  $('#drawer').classList.remove('hidden');
  return $('#drawerBody');
}
B.openDrawer = openDrawer;

async function showTrash() {
  const body = openDrawer('回收站', '<div class="hint">加载中…</div>');
  try {
    const r = await api('/api/trash');
    const items = Array.isArray(r) ? r : (r.trash || r.items || []);
    if (!items.length) { body.innerHTML = '<div class="hint">回收站是空的。</div>'; return; }
    const clearBar = isSpaceAdmin()
      ? `<div class="row-between" style="margin-bottom:10px"><span class="hint">共 ${items.length} 项</span>
         <button class="btn small danger" id="trashClearAll">一键清空</button></div>`
      : `<div class="hint" style="margin-bottom:10px">共 ${items.length} 项（只有空间管理员能一键清空）</div>`;
    body.innerHTML = clearBar + items.map(it => {
      const card = it.card || {};
      const meta = card.fileId ? (B.fileMeta[card.fileId] || {}) : {};
      const name = it.kind === 'canvas' ? ('画布「' + ((it.canvas || {}).name || '') + '」')
        : (card.name || meta.name || (card.text ? card.text.slice(0, 30) : '卡片'));
      const by = memberById(it.deletedBy);
      return `<div class="list-row"><div class="grow"><b>${esc(name)}</b>
        <span class="hint">${esc(it.canvasName || '')} · ${by ? esc(by.name) : ''} 删除于 ${fmtTime(it.deletedAt)}</span></div>
        <button class="btn small" data-restore="${esc(it.id)}">恢复</button>
        <button class="btn small danger" data-purge="${esc(it.id)}">彻底删除</button></div>`;
    }).join('');
    const clearBtn = $('#trashClearAll', body);
    if (clearBtn) clearBtn.onclick = async () => {
      if (!await askConfirmTriple('一键清空回收站',
        `回收站里共 ${items.length} 项，删掉的画布和卡片都找不回来了。`)) return;
      try {
        const r = await api('/api/trash/purge', { method: 'POST', body: JSON.stringify({ actorId: B.me.id }) });
        toast(`回收站已清空（${r.purged != null ? r.purged : items.length} 项）`);
      } catch (e) { toast('清空失败：' + friendlyError(e)); }
      showTrash();
    };
    $$('[data-restore]', body).forEach(b => b.onclick = async () => {
      await api('/api/trash/restore', { method: 'POST', body: JSON.stringify({ id: b.dataset.restore, actorId: B.me.id }) }).catch(e => toast(e.message));
      toast('已恢复'); showTrash();
    });
    $$('[data-purge]', body).forEach(b => b.onclick = async () => {
      if (!await askConfirmTriple('彻底删除这一项', '删了就恢复不回来了。')) return;
      await api('/api/trash/purge', { method: 'POST', body: JSON.stringify({ id: b.dataset.purge, actorId: B.me.id }) }).catch(e => toast(e.message));
      showTrash();
    });
  } catch (e) { body.innerHTML = `<div class="hint">加载失败：${esc(friendlyError(e))}</div>`; }
}
async function showOplog() {
  const body = openDrawer('操作记录', '<div class="hint">加载中…</div>');
  try {
    const r = await api('/api/oplog?limit=100');
    const items = Array.isArray(r) ? r : (r.oplog || r.items || []);
    body.innerHTML = items.length ? items.map(it => {
      const who = it.actorName || (memberById(it.actorId) || {}).name || '';
      const what = it.text || it.action || it.kind || it.op || '';
      return `<div class="list-row"><div class="grow"><b>${esc(who)} ${esc(what)}</b>
        <span class="hint">${esc(it.canvasName || '')} ${fmtTime(it.at || it.createdAt || it.ts)}</span></div></div>`;
    }).join('') : '<div class="hint">还没有操作记录。</div>';
  } catch (e) { body.innerHTML = `<div class="hint">加载失败：${esc(friendlyError(e))}</div>`; }
}
async function showStorage() {
  const body = openDrawer('存储占用', '<div class="hint">加载中…</div>');
  try {
    const [info, cache] = await Promise.all([api('/api/info'), window.boundless.cacheStats()]);
    const pct = info.diskTotal ? Math.round((1 - info.diskFree / info.diskTotal) * 100) : 0;
    body.innerHTML = `
      <div class="set-group"><h4>主机空间</h4>
        <div class="set-row"><span>空间文件占用</span><b>${fmtSize(info.storageUsed)}</b></div>
        <div class="set-row"><span>主机磁盘剩余</span><b>${fmtSize(info.diskFree)} / ${fmtSize(info.diskTotal)}（已用 ${pct}%）</b></div>
        <div class="set-row"><span>在线人数</span><b>${info.online}</b></div></div>
      <div class="set-group"><h4>本机缓存</h4>
        <div class="set-row"><span>缓存占用</span><b>${fmtSize(cache.cacheBytes)}（${cache.cacheCount} 个文件）</b></div>
        <div class="set-row"><span>缓存位置</span><span class="hint">${esc(cache.cacheDir)}</span></div>
        <div class="set-row"><span>下载目录占用</span><b>${fmtSize(cache.downloadBytes)}</b></div>
        <div class="path-row"><button class="btn" id="stOpenCache">打开缓存文件夹</button>
        <button class="btn" id="stOpenDl">打开下载文件夹</button>
        <button class="btn danger" id="stClear">清缓存</button></div>
        <p class="hint">清缓存只删本机副本，不动主机上的原文件。</p></div>`;
    $('#stOpenCache', body).onclick = () => window.boundless.openFolder(cache.cacheDir);
    $('#stOpenDl', body).onclick = () => window.boundless.openFolder(cache.downloadDir);
    $('#stClear', body).onclick = async () => { await window.boundless.clearCache(); toast('缓存已清'); showStorage(); };
  } catch (e) { body.innerHTML = `<div class="hint">加载失败：${esc(friendlyError(e))}</div>`; }
}
async function showSearch(q) {
  const body = openDrawer('搜索', '<div class="hint">搜索中…</div>');
  try {
    const r = await api('/api/search?q=' + encodeURIComponent(q));
    let html = '';
    if ((r.cards || []).length) {
      html += '<div class="side-label">卡片</div>' + r.cards.map((it, i) => {
        const card = it.card || {};
        const meta = card.fileId ? (B.fileMeta[card.fileId] || {}) : {};
        return `<button class="search-result" data-card="${i}"><b>${esc(card.name || meta.name || card.text || '卡片')}</b>
          <span class="hint">在画布「${esc(it.canvasName || '')}」· 点击跳过去</span></button>`;
      }).join('');
    }
    if ((r.assets || []).length) {
      html += '<div class="side-label" style="margin-top:14px">资产</div>' + r.assets.map(a =>
        `<div class="list-row"><div class="grow"><b>${esc(a.name)}</b><span class="hint">资产库</span></div></div>`).join('');
    }
    if ((r.members || []).length) {
      html += '<div class="side-label" style="margin-top:14px">成员</div>' + r.members.map(m =>
        `<div class="list-row">${avatarHTML(Object.assign({ online: !!m.online }, m), 32)}<div class="grow"><b>${esc(m.name)}</b>
         <span class="hint">${m.online ? '在线' : '离线'}</span></div></div>`).join('');
    }
    if ((r.canvases || []).length) {
      html += '<div class="side-label" style="margin-top:14px">画布</div>' + r.canvases.map(c =>
        `<button class="search-result" data-canvas="${esc(c.id)}"><b>${esc(c.name)}</b><span class="hint">点击打开</span></button>`).join('');
    }
    body.innerHTML = html || '<div class="hint">没搜到，换个关键词试试（支持拼音首字母）。</div>';
    $$('[data-card]', body).forEach(b => b.onclick = async () => {
      const it = r.cards[+b.dataset.card];
      $('#drawer').classList.add('hidden');
      if (!B.canvas || B.canvas.id !== it.canvasId) await openCanvas(it.canvasId);
      window.Canvas && Canvas.jumpToCard(it.card.id);
    });
    $$('[data-canvas]', body).forEach(b => b.onclick = () => { $('#drawer').classList.add('hidden'); openCanvas(b.dataset.canvas); });
  } catch (e) { body.innerHTML = `<div class="hint">搜索失败：${esc(friendlyError(e))}</div>`; }
}

/* ---------------- 设置 ---------------- */
async function showSettings() {
  const cache = await window.boundless.cacheStats().catch(() => ({}));
  const identity = currentIdentity();
  const body = openDrawer('设置', `
    <div class="set-group"><h4>我的身份（共用电脑可切换）</h4>
      <div id="setIdentities"></div>
      <div class="path-row"><button class="btn" id="setAddIdentity">+ 新身份</button>
      <button class="btn" id="setEditIdentity">改当前身份的名字/颜色/头像</button></div></div>
    <div class="set-group"><h4>缓存与下载（与安装位置分离）</h4>
      <div class="set-row"><span>缓存文件夹</span><span class="hint">${esc(B.cfg.cacheDir)}</span></div>
      <div class="path-row"><button class="btn" id="setPickCache">更换缓存文件夹</button>
      <button class="btn" id="setOpenCache">打开</button></div>
      <div class="set-row"><span>缓存上限（MB，超了自动清旧缓存）</span>
        <input type="number" id="setCacheLimit" value="${B.cfg.cacheLimitMB || 5120}" min="200"></div>
      <div class="set-row"><span>缓存占用</span><b>${fmtSize(cache.cacheBytes || 0)}</b></div>
      <div class="path-row"><button class="btn danger" id="setClearCache">一键清缓存</button></div>
      <div class="set-row"><span>下载落点</span><span class="hint">${esc(cache.downloadDir || '')}</span></div>
      <div class="path-row"><button class="btn" id="setPickDownload">更换下载文件夹</button>
      <button class="btn" id="setOpenDownload">打开</button></div></div>
    <div class="set-group"><h4>启动</h4>
      <label class="check-row"><input type="checkbox" id="setAutoStart" ${B.cfg.autoStart ? 'checked' : ''}> 开机自动启动（最小化到托盘）${B.space && B.space.isHost ? '，主机建议开着' : ''}</label></div>
    <div class="set-group"><h4>空间</h4>
      <div class="set-row"><span>当前空间</span><b>${esc(B.space ? B.space.spaceName : '')}</b></div>
      <div class="set-row"><span>主机地址</span><span class="hint">${B.space ? esc(B.space.host + ':' + B.space.port) : ''}</span></div>
      ${isSpaceAdmin() ? `<div class="path-row"><button class="btn" id="setRenameSpace">空间改名</button></div>
      <div class="set-row"><span>备份位置</span><span class="hint" id="setBackupDir">${esc(B.cfg.backupDir || '还没设')}</span></div>
      <div class="path-row"><button class="btn" id="setPickBackup">选备份文件夹</button>
      <button class="btn" id="setBackupNow">立即备份</button></div>` : ''}
      ${B.space && B.space.isHost ? `<div class="set-row"><span>本机是主机，数据文件夹</span><span class="hint">${esc(B.cfg.dataDir || '')}</span></div>
      <div class="path-row"><button class="btn" id="setOpenData">打开数据文件夹</button>
      <button class="btn danger" id="setStopHost">停止主机服务</button></div>` : ''}
      <div class="path-row"><button class="btn" id="setSwitchSpace">切换 / 加入其他空间</button></div></div>`);
  const renderIdentities = () => {
    const list = B.cfg.identities && B.cfg.identities.length ? B.cfg.identities : [identity];
    $('#setIdentities', body).innerHTML = list.map((idn, i) => `
      <div class="list-row">${avatarHTML({ name: idn.name, color: idn.color, avatarId: idn.avatarId, avatarFileId: idn.avatarFileId, online: true }, 34)}
        <div class="grow"><b>${esc(idn.name)}${i === (B.cfg.activeIdentity || 0) ? '<span class="tag">当前</span>' : ''}</b></div>
        ${i !== (B.cfg.activeIdentity || 0) ? `<button class="btn small" data-switch-id="${i}">切换</button>` : ''}</div>`).join('');
    $$('[data-switch-id]', body).forEach(b => b.onclick = async () => {
      await saveCfg({ activeIdentity: +b.dataset.switchId });
      toast('已切换身份，重新进入空间…');
      $('#drawer').classList.add('hidden');
      joinSpace(B.space.host, B.space.port, B.space.isHost);
    });
  };
  renderIdentities();
  $('#setAddIdentity', body).onclick = async () => {
    const name = await askText('新身份名字', '', '比如同事的名字');
    if (!name) return;
    const list = (B.cfg.identities && B.cfg.identities.length ? B.cfg.identities : [identity]).slice();
    list.push({ name, color: COLORS[list.length % COLORS.length], avatarId: 'blob', avatarFileId: '', memberIds: {} });
    await saveCfg({ identities: list, activeIdentity: list.length - 1 });
    $('#drawer').classList.add('hidden');
    joinSpace(B.space.host, B.space.port, B.space.isHost);
  };
  $('#setEditIdentity', body).onclick = () => editMyIdentity();
  $('#setPickCache', body).onclick = async () => {
    const dir = await window.boundless.pickFolder({ title: '选择缓存文件夹', defaultPath: B.cfg.cacheDir });
    if (dir) { await saveCfg({ cacheDir: dir }); toast('缓存位置已改'); showSettings(); }
  };
  $('#setOpenCache', body).onclick = () => window.boundless.openFolder(B.cfg.cacheDir);
  $('#setCacheLimit', body).onchange = (e) => saveCfg({ cacheLimitMB: Math.max(200, +e.target.value || 5120) });
  $('#setClearCache', body).onclick = async () => { await window.boundless.clearCache(); toast('缓存已清'); showSettings(); };
  $('#setPickDownload', body).onclick = async () => {
    const dir = await window.boundless.pickFolder({ title: '选择下载文件夹' });
    if (dir) { await saveCfg({ downloadDir: dir }); toast('下载落点已改'); showSettings(); }
  };
  $('#setOpenDownload', body).onclick = () => window.boundless.openFolder(cache.downloadDir);
  $('#setAutoStart', body).onchange = async (e) => {
    await window.boundless.setAutoStart(e.target.checked);
    await saveCfg({ autoStart: e.target.checked });
  };
  const renameBtn = $('#setRenameSpace', body);
  if (renameBtn) renameBtn.onclick = async () => {
    const name = await askText('空间改名', B.space.spaceName);
    if (!name) return;
    try {
      await api('/api/space/update', { method: 'POST', body: JSON.stringify({ actorId: B.me.id, name }) });
      B.space.spaceName = name; $('#spaceName').textContent = name; toast('空间已改名');
    } catch (e) { toast(e.message); }
  };
  const pickBackup = $('#setPickBackup', body);
  if (pickBackup) pickBackup.onclick = async () => {
    const dir = await window.boundless.pickFolder({ title: '选择备份文件夹（建议另一块盘/NAS）' });
    if (!dir) return;
    await saveCfg({ backupDir: dir });
    await api('/api/space/update', { method: 'POST', body: JSON.stringify({ actorId: B.me.id, backupDir: dir }) }).catch(e => toast(e.message));
    $('#setBackupDir', body).textContent = dir;
    toast('备份位置已设');
  };
  const backupNow = $('#setBackupNow', body);
  if (backupNow) backupNow.onclick = async () => {
    try { await api('/api/backup', { method: 'POST', body: JSON.stringify({ actorId: B.me.id }) }); toast('备份完成'); }
    catch (e) { toast('备份失败：' + friendlyError(e)); }
  };
  const openData = $('#setOpenData', body);
  if (openData) openData.onclick = () => window.boundless.openFolder(B.cfg.dataDir);
  const stopHost = $('#setStopHost', body);
  if (stopHost) stopHost.onclick = async () => {
    if (!await askConfirm('停止主机服务', '停了之后所有人都进不了这个空间，直到你重新创建/接管。', '停止')) return;
    await window.boundless.stopHost();
    toast('主机服务已停止');
  };
  $('#setSwitchSpace', body).onclick = () => { $('#drawer').classList.add('hidden'); showOnboard(3); };
}
async function editMyIdentity() {
  const identity = currentIdentity();
  let color = identity.color || COLORS[0];
  let avatarId = identity.avatarId || 'orbit';
  let avatarFile = null;
  const c = modal(`<h3>改我的身份</h3>
    <label class="fld">名字<input id="eiName" maxlength="24" value="${esc(B.me ? B.me.name : identity.name)}"></label>
    <label class="fld">专属颜色<div class="color-row" id="eiColors"></div></label>
    <label class="fld">动态头像<div class="avatar-grid" id="eiAvatars"></div></label>
    <div class="path-row"><button class="btn" id="eiUpload">上传动态头像</button><span class="hint" id="eiHint">GIF / 动态 WebP / APNG / 短 MP4，≤10MB、≤10 秒</span></div>
    <input type="file" id="eiFile" accept="image/gif,image/webp,image/png,video/mp4" class="hidden">
    <div class="modal-actions"><button class="btn" id="eiCancel">取消</button><button class="btn primary" id="eiOk">保存</button></div>`);
  const render = () => {
    $('#eiColors', c).innerHTML = COLORS.map(x => `<button class="color-dot ${x === color ? 'on' : ''}" data-c="${x}" style="background:${x}"></button>`).join('');
    $$('#eiColors .color-dot', c).forEach(d => d.onclick = () => { color = d.dataset.c; render(); });
    $('#eiAvatars', c).innerHTML = window.BoundlessAvatars.list.map(a =>
      `<button class="avatar-pick ${a.id === avatarId && !avatarFile ? 'on' : ''}" data-a="${a.id}" title="${a.name}">${window.BoundlessAvatars.avatarSVG(a.id, true)}</button>`).join('');
    $$('#eiAvatars .avatar-pick', c).forEach(d => d.onclick = () => { avatarId = d.dataset.a; avatarFile = null; render(); });
  };
  render();
  $('#eiUpload', c).onclick = () => $('#eiFile', c).click();
  $('#eiFile', c).onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const err = await checkAvatarFile(f);
    if (err) { toast(err); return; }
    avatarFile = f; $('#eiHint', c).textContent = '已选：' + f.name; render();
  };
  $('#eiCancel', c).onclick = closeModal;
  $('#eiOk', c).onclick = async () => {
    const name = $('#eiName', c).value.trim();
    if (!name) return toast('名字不能为空');
    let avatarFileId = avatarFile ? '' : ('builtin:' + avatarId);
    if (avatarFile) {
      try { const meta = await uploadFileRaw(avatarFile, null); avatarFileId = meta.fileId || meta.id; }
      catch (e) { return toast('头像上传失败：' + e.message); }
    }
    try {
      const r = await api('/api/member/update', { method: 'POST', body: JSON.stringify({ memberId: B.me.id, name, color, avatarFileId }) });
      const m = (r && r.member) || {};
      B.me = Object.assign({}, B.me, m, { name: m.name || name, color,
        avatarFileId: ('avatarFileId' in m) ? m.avatarFileId : avatarFileId });
      identity.name = B.me.name; identity.color = color; identity.avatarId = avatarId; identity.avatarFileId = avatarFile ? avatarFileId : '';
      const list = B.cfg.identities && B.cfg.identities.length ? B.cfg.identities : [identity];
      list[B.cfg.activeIdentity || 0] = identity;
      await saveCfg({ identities: list, identity });
      closeModal(); renderMeChip(); refreshMembers();
      toast('身份已更新，全空间同步');
    } catch (e) { toast('保存失败：' + friendlyError(e)); }
  };
}

/* ---------------- 一起看 ---------------- */
function onWatchInvited(msg) {
  if (B.watch) return;
  const from = memberById(msg.fromMemberId);
  const c = modal(`<h3>一起看邀请</h3><p class="hint" style="font-size:13.5px">${esc(from ? from.name : '同事')} 邀请你一起看一个视频，画面同步，声音各从自己电脑出。</p>
    <div class="modal-actions"><button class="btn" id="wNo">不去了</button><button class="btn primary" id="wYes">加入</button></div>`);
  $('#wNo', c).onclick = closeModal;
  $('#wYes', c).onclick = () => { closeModal(); wsSend({ t: 'watch.join', roomId: msg.roomId }); };
}
function onWatchRoom(room) {
  if (!room) { closeWatch(); return; }
  const amIn = (room.members || []).includes(B.me.id);
  if (!amIn) { if (B.watch && B.watch.roomId === room.id) closeWatch(); return; }
  const isNew = !B.watch || B.watch.roomId !== room.id;
  B.watch = room;
  const box = $('#watchRoom');
  if (isNew) {
    box.innerHTML = `<div class="watch-box">
      <div class="row-between"><b>一起看</b><span class="hint" id="watchHostHint"></span>
      <button class="btn" id="watchLeave">退出房间</button></div>
      <video id="watchVideo" src="${fileUrl(room.fileId)}" playsinline></video>
      <div class="watch-members" id="watchMembers"></div>
      <div class="row-between"><span class="hint">房主控制播放/暂停/进度；声音从你自己电脑出。</span>
      <span><button class="btn small" id="watchPlay">播放</button>
      <input type="range" id="watchSeek" min="0" max="100" value="0" style="width:220px;vertical-align:middle"></span></div>
    </div>`;
    box.classList.remove('hidden');
    pauseAllBoardVideos();
    const v = $('#watchVideo');
    v.volume = 1;
    $('#watchLeave').onclick = () => { wsSend({ t: 'watch.leave' }); closeWatch(); };
    $('#watchPlay').onclick = () => { if (isWatchHost()) { v.paused ? v.play() : v.pause(); sendWatchState(); } };
    $('#watchSeek').onchange = (e) => {
      if (!isWatchHost() || !v.duration) return;
      v.currentTime = v.duration * e.target.value / 100;
      sendWatchState();
    };
    v.onplay = v.onpause = v.onseeked = () => { if (isWatchHost()) sendWatchState(); updateWatchBar(); };
    v.ontimeupdate = updateWatchBar;
    clearInterval(B.watchTimer);
    B.watchTimer = setInterval(() => { if (isWatchHost()) sendWatchState(); }, 3000);
  }
  renderWatchMembers();
  applyWatchState(room);
}
function isWatchHost() { return B.watch && B.watch.hostId === B.me.id; }
function sendWatchState() {
  const v = $('#watchVideo');
  if (!v || !B.watch) return;
  wsSend({ t: 'watch.state', roomId: B.watch.roomId, playing: !v.paused, time: v.currentTime, rate: v.playbackRate || 1 });
}
function applyWatchState(room) {
  const v = $('#watchVideo');
  if (!v) return;
  $('#watchHostHint').textContent = isWatchHost() ? '你是房主，控制播放' : `房主：${(memberById(room.hostId) || {}).name || ''}`;
  $('#watchPlay').disabled = !isWatchHost();
  $('#watchSeek').disabled = !isWatchHost();
  if (isWatchHost()) return;
  const target = room.time + (room.playing ? Math.max(0, (Date.now() - (room.updatedAt || Date.now())) / 1000) : 0);
  if (Math.abs(v.currentTime - target) > 0.6) v.currentTime = target;
  if (room.rate && v.playbackRate !== room.rate) v.playbackRate = room.rate;
  if (room.playing && v.paused) v.play().catch(() => {});
  if (!room.playing && !v.paused) v.pause();
}
function renderWatchMembers() {
  const el = $('#watchMembers');
  if (!el || !B.watch) return;
  el.innerHTML = (B.watch.members || []).map(id => {
    const m = memberById(id) || { name: '成员', online: true };
    return `<span class="watch-member">${avatarHTML(Object.assign({}, m, { online: true }), 34)}${esc(m.name)}${id === B.watch.hostId ? '<span class="tag admin">房主</span>' : ''}</span>`;
  }).join('');
}
function updateWatchBar() {
  const v = $('#watchVideo');
  if (!v) return;
  $('#watchPlay').textContent = v.paused ? '播放' : '暂停';
  if (v.duration) $('#watchSeek').value = Math.round(v.currentTime / v.duration * 100);
}
function closeWatch() {
  B.watch = null;
  clearInterval(B.watchTimer);
  const box = $('#watchRoom');
  box.classList.add('hidden'); box.innerHTML = '';
  if (window.Canvas && Canvas.cullAndPlay) Canvas.cullAndPlay();
}
function pauseAllBoardVideos() {
  $$('#cardLayer video, #cardLayer audio').forEach(v => v.pause());
}
B.pauseAllBoardVideos = pauseAllBoardVideos;

/* ---------------- 快捷键速查 ---------------- */
function showHelp() {
  openDrawer('快捷键速查', `<div class="help-grid">
    <span>平移画布</span><span>空格拖动 / H 抓手 / 中键拖动</span>
    <span>缩放</span><span>滚轮 / Ctrl+滚轮 / Ctrl + −</span>
    <span>看全板</span><span>Ctrl+0 或点左下角百分比</span>
    <span>新建</span><span>双击空白处</span>
    <span>上传</span><span>拖文件进来 / Ctrl+V 粘贴图片</span>
    <span>框选 / 加选 / 全选</span><span>拖空白 / Shift+点击 / Ctrl+A</span>
    <span>复制 / 粘贴 / 复制一份</span><span>Ctrl+C / Ctrl+V / Ctrl+D</span>
    <span>撤销自己的操作</span><span>Ctrl+Z</span>
    <span>打组 / 解组</span><span>Ctrl+G / Ctrl+Shift+G</span>
    <span>删除</span><span>Delete</span>
    <span>微移</span><span>方向键（Shift 加大步）</span>
    <span>选择 / 抓手 / 便签 / 文字 / 分组框</span><span>V / H / N / T / F</span>
    <span>全屏预览</span><span>双击卡片</span>
    <span>全屏沉浸（藏侧栏顶栏）</span><span>F11 / 顶栏「全屏」，Esc 退出</span>
    <span>下载原文件</span><span>右键卡片，或拖卡片标题出软件</span>
    <span>分组框</span><span>拖标题整组移动，四边四角拉大小，标题角拖动改字号</span>
    <span>团队语音</span><span>顶栏话筒开麦/闭麦，喇叭开关收听（默认闭麦）</span>
    <span>文档卡</span><span>txt/docx/xlsx 拖进来预览，全览/翻页两种看法可切换</span>
    <span>这张速查表</span><span>?</span>
  </div><p class="hint" style="margin-top:16px">视频卡默认静音预览，点开才出声；一起看时房主控制进度。</p>`);
}

/* ---------------- 顶栏/侧栏事件 ---------------- */
function bindChrome() {
  $('#logoMark').innerHTML = '<img src="'+window.LOGO_WHITE+'" alt="Boundless">';
  $('#logoMark2').innerHTML = '<img src="'+window.LOGO_WHITE+'" alt="Boundless">';
  $('#btnSwitchSpace').innerHTML = ICONS.swap;
  $('#btnSettings').innerHTML = ICONS.gear;
  $$('#toolbar button[data-tool="select"]').forEach(b => b.innerHTML = ICONS.cursor);
  $$('#toolbar button[data-tool="hand"]').forEach(b => b.innerHTML = ICONS.hand);
  $$('#toolbar button[data-tool="note"]').forEach(b => b.innerHTML = ICONS.note);
  $$('#toolbar button[data-tool="text"]').forEach(b => b.innerHTML = ICONS.text);
  $$('#toolbar button[data-tool="frame"]').forEach(b => b.innerHTML = ICONS.frame);
  $$('#toolbar button[data-tool="upload"]').forEach(b => b.innerHTML = ICONS.upload);

  // 引导
  $('#obPickCache').onclick = async () => {
    const dir = await window.boundless.pickFolder({ title: '选择缓存文件夹', defaultPath: $('#obCacheDir').value });
    if (dir) { $('#obCacheDir').value = dir; await saveCfg({ cacheDir: dir }); }
  };
  $('#obTo2').onclick = async () => { await saveCfg({ cacheDir: $('#obCacheDir').value }); obStep(2); };
  $('#obBack1').onclick = () => obStep(1);
  $('#obBack2').onclick = () => obStep(2);
  $('#obTo3').onclick = () => { if (!$('#obName').value.trim()) return obError('先填个名字吧'); obStep(3); };
  $('#obUploadAvatar').onclick = () => $('#obAvatarFile').click();
  $('#obAvatarFile').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const err = await checkAvatarFile(f);
    if (err) return obError(err);
    B.pendingAvatarFile = f;
    $('#obAvatarHint').textContent = '已选：' + f.name;
    renderObPickers();
  };
  $('#obPickData').onclick = async () => {
    const dir = await window.boundless.pickFolder({ title: '选择空间数据文件夹（原文件存这里）' });
    if (dir) $('#obDataDir').value = dir;
  };
  $('#obCreate').onclick = createSpace;
  $('#obDiscover').onclick = discoverInto;
  $('#obManualJoin').onclick = () => {
    const raw = $('#obManualIp').value.trim();
    if (!raw) return obError('填一下主机 IP');
    const [host, port] = raw.split(':');
    joinSpace(host, port ? +port : 52777);
  };

  // 侧栏
  $$('.side-tabs button').forEach(b => b.onclick = () => {
    $$('.side-tabs button').forEach(x => x.classList.toggle('on', x === b));
    ['canvases', 'assets', 'members'].forEach(t =>
      $('#tab' + t[0].toUpperCase() + t.slice(1)).classList.toggle('hidden', t !== b.dataset.tab));
    if (b.dataset.tab === 'assets') refreshAssets($('#assetSearch').value.trim());
    if (b.dataset.tab === 'members') refreshMembers();
  });
  $('#showArchived').onchange = renderCanvasTree;
  $('#btnNewProject').onclick = async () => {
    const name = await askText('新建项目', '', '比如：《某剧》第二季');
    if (!name) return;
    try {
      await api('/api/projects', { method: 'POST', body: JSON.stringify({ name, memberId: B.me.id }) });
      refreshProjectsAndCanvases();
    } catch (e) { toast('建项目失败：' + friendlyError(e)); }
  };
  $('#btnNewCanvas').onclick = async () => {
    const projects = B.projects.filter(p => !p.archived);
    if (!projects.length) return toast('先建一个项目');
    let projectId = projects[0].id;
    if (projects.length > 1) {
      projectId = await askChoice('画布建在哪个项目', projects.map(p => ({ label: p.name, value: p.id })));
      if (!projectId) return;
    }
    const name = await askText('新建画布', '', '比如：EP10 场景资产');
    if (!name) return;
    try {
      const c = await api('/api/canvases', { method: 'POST', body: JSON.stringify({ projectId, name, memberId: B.me.id }) });
      await refreshProjectsAndCanvases();
      openCanvas((c.canvas || c).id);
    } catch (e) { toast('建画布失败：' + friendlyError(e)); }
  };
  $('#btnUploadAsset').onclick = () => $('#assetFile').click();
  $('#assetFile').onchange = (e) => {
    for (const file of e.target.files) {
      enqueueUpload({ file, run: async () => {
        const meta = await uploadFileRaw(file, null);
        await makeAndUploadThumb(file, meta.fileId, kindOfFile(file));
        await api('/api/assets', { method: 'POST', body: JSON.stringify({ fileId: meta.fileId, name: file.name, memberId: B.me.id }) });
        refreshAssets($('#assetSearch').value.trim());
      } });
    }
    e.target.value = '';
  };
  let assetTimer = null;
  $('#assetSearch').oninput = (e) => { clearTimeout(assetTimer); assetTimer = setTimeout(() => refreshAssets(e.target.value.trim()), 300); };
  let searchTimer = null;
  $('#globalSearch').oninput = (e) => {
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    if (!q) return;
    searchTimer = setTimeout(() => showSearch(q), 350);
  };
  $('#meChip').onclick = editMyIdentity;
  $('#btnSettings').onclick = showSettings;
  $('#btnSwitchSpace').onclick = () => showOnboard(3);
  $('#btnTrash').onclick = showTrash;
  $('#btnOplog').onclick = showOplog;
  $('#btnStorage').onclick = showStorage;
  $('#btnHelp').onclick = showHelp;
  $('#btnFullscreen').onclick = toggleImmersive;
  $('#exitImmersive').onclick = () => setImmersive(false);
  $$('#toolbar button[data-tool="fullscreen"]').forEach(b => b.innerHTML = ICONS.expand);
  $('#drawerClose').onclick = () => $('#drawer').classList.add('hidden');
  $('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
  window.Voice && Voice.init();
  $('#btnBookmarks').onclick = (e) => window.Canvas && Canvas.bookmarkMenu(e);
  $('#btnExport').onclick = (e) => window.Canvas && Canvas.exportMenu(e);

  window.boundless.onEvent((data) => {
    if (data.type === 'cache-fallback') toast('原来的缓存文件夹找不到了，已自动切回默认位置：' + data.cacheDir);
    if (data.type === 'download-progress') window.Canvas && Canvas.onDownloadProgress(data);
    if (data.type === 'host-autostart' && !data.ok) toast('主机服务自动启动失败：' + (data.error || ''));
    if (data.type === 'fullscreen') setImmersive(!!data.on, true);
    if (data.type === 'main-error') toast(data.message || '后台出了一点小问题，已自动恢复');
  });
}

/* ---------------- 启动 ---------------- */
document.addEventListener('DOMContentLoaded', async () => {
  bindChrome();
  window.Canvas && Canvas.init();
  try {
    const r = await window.boundless.getConfig();
    B.cfg = r.config; B.hostname = r.hostname; B.appVersion = r.version || B.appVersion;
  } catch (e) {
    B.cfg = { identities: [], identity: { name: '', color: COLORS[0], avatarId: 'orbit' }, spaces: [], cacheDir: '', cacheLimitMB: 5120, autoStart: true };
  }
  if (!B.cfg.identities || !B.cfg.identities.length) {
    B.cfg.identities = B.cfg.identity && B.cfg.identity.name ? [Object.assign({ memberIds: {} }, B.cfg.identity)] : [];
  }
  const last = B.cfg.spaces.find(s => spaceKey(s.host, s.port, s.spaceName) === B.cfg.lastSpaceKey) || B.cfg.spaces[0];
  if (B.cfg.onboarded && last && currentIdentity().name) {
    // 开机自启后自动连回上次空间；主机模式先确保服务在跑
    if (last.isHost && B.cfg.isHost && B.cfg.dataDir) {
      const st = await window.boundless.hostStatus().catch(() => ({}));
      if (!st.running) await window.boundless.startHost({ dataDir: B.cfg.dataDir, spaceName: B.cfg.spaceName });
    }
    joinSpace(last.host, last.port, last.isHost);
  } else {
    showOnboard(B.cfg.onboarded ? 3 : 1);
  }
});
