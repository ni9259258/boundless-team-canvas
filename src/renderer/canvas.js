'use strict';
/* Boundless 画布：无限平移/缩放、卡片与分组框、框选、拖拽缩放、对齐、撤销、
   在场选中框、预览、右键菜单、导出、小地图、书签、视口裁剪渲染。 */
(function () {
  const Logic = window.BoundlessLogic;
  const vp = () => $('#viewport');
  const world = () => $('#world');
  const C = {
    scale: 1, tx: 0, ty: 0,
    tool: 'select', spaceDown: false,
    selected: new Set(), selectedFrame: null,
    els: new Map(), frameEls: new Map(),
    undoStack: [], clipboard: [],
    drag: null, hoverCard: null,
    tempCards: new Map(), // 上传中占位卡 id -> {progress}
    fullLoaded: new Set(), // 已加载过原图的文件 id（浏览器缓存里，换回原图不用重下）
    fullQueue: [], fullActive: 0, fullQueued: new Set(), fullRetries: new Map(),
    lastTransformAt: 0, settleTimer: null,
    playingVideos: new Set(), // 用户点了播放的视频卡 id；没点的永远不自动播
    docCache: new Map(), // fileId -> {status, doc, error, objectUrls:[]}
    docLocal: new Map(), // cardId -> {page, sheet} 本地翻页状态（模式本身随卡同步）
    forceFull: new Set(), // 缩略图缺失的文件 id：走原图队列加载，不直连风暴
  };

  /* ---------- 坐标与视图 ---------- */
  function toWorld(clientX, clientY) {
    const r = vp().getBoundingClientRect();
    return { x: (clientX - r.left - C.tx) / C.scale, y: (clientY - r.top - C.ty) / C.scale };
  }
  function applyTransform() {
    C.lastTransformAt = Date.now();
    // 拖动/缩放过程中不批量换原图，停稳 260ms 后再评估换图
    clearTimeout(C.settleTimer);
    C.settleTimer = setTimeout(() => cullAndPlay(), 260);
    world().style.transform = `translate(${C.tx}px,${C.ty}px) scale(${C.scale})`;
    vp().style.backgroundPosition = `${C.tx}px ${C.ty}px`;
    vp().style.backgroundSize = `${26 * C.scale}px ${26 * C.scale}px`;
    $('#zoomPct').textContent = Math.round(C.scale * 100) + '%';
    // 缩放把手反缩放：屏幕上保持约 14px，画布缩小时也抓得住
    vp().style.setProperty('--rh', Math.min(56, Math.max(8, 14 / C.scale)) + 'px');
    cullAndPlay();
    drawMinimap();
    positionSelToolbar();
  }
  function zoomAt(clientX, clientY, factor) {
    const r = vp().getBoundingClientRect();
    const px = clientX - r.left, py = clientY - r.top;
    const next = Math.min(8, Math.max(0.05, C.scale * factor));
    const k = next / C.scale;
    C.tx = px - (px - C.tx) * k;
    C.ty = py - (py - C.ty) * k;
    C.scale = next;
    applyTransform();
  }
  function zoomCenter(factor) {
    const r = vp().getBoundingClientRect();
    zoomAt(r.left + r.width / 2, r.top + r.height / 2, factor);
  }
  function fitAll() {
    const items = [...B.cards.values(), ...B.frames.values()];
    const r = vp().getBoundingClientRect();
    if (!items.length) { C.scale = 1; C.tx = r.width / 2; C.ty = r.height / 2; applyTransform(); return; }
    const minX = Math.min(...items.map(i => i.x)), minY = Math.min(...items.map(i => i.y));
    const maxX = Math.max(...items.map(i => i.x + i.w)), maxY = Math.max(...items.map(i => i.y + i.h));
    const w = Math.max(1, maxX - minX), h = Math.max(1, maxY - minY);
    C.scale = Math.min(2, Math.max(0.05, Math.min((r.width - 120) / w, (r.height - 160) / h)));
    C.tx = (r.width - w * C.scale) / 2 - minX * C.scale;
    C.ty = (r.height - h * C.scale) / 2 - minY * C.scale;
    applyTransform();
  }
  function centerOn(x, y, scale) {
    const r = vp().getBoundingClientRect();
    if (scale) C.scale = scale;
    C.tx = r.width / 2 - x * C.scale;
    C.ty = r.height / 2 - y * C.scale;
    applyTransform();
  }
  function viewRect(margin) {
    const r = vp().getBoundingClientRect();
    const m = (margin || 0) / C.scale;
    return {
      x: -C.tx / C.scale - m, y: -C.ty / C.scale - m,
      w: r.width / C.scale + m * 2, h: r.height / C.scale + m * 2,
    };
  }

  /* ---------- op 发送与撤销（只撤自己的） ---------- */
  function sendOp(op, inverse) {
    if (!B.canvas) return;
    B.wsSend({ t: 'op', canvasId: B.canvas.id, op, opId: uid() });
    if (inverse) {
      C.undoStack.push(inverse);
      if (C.undoStack.length > 100) C.undoStack.shift();
    }
  }
  function applyOpLocal(op) {
    const card = op.card, frame = op.frame;
    switch (op.kind) {
      case 'card.add': B.cards.set(card.id, card); break;
      case 'card.update': { const c = B.cards.get(op.id); if (c) Object.assign(c, op.patch); break; }
      case 'card.delete': B.cards.delete(op.id); C.selected.delete(op.id); break;
      case 'frame.add': B.frames.set(frame.id, frame); break;
      case 'frame.update': { const f = B.frames.get(op.id); if (f) Object.assign(f, op.patch); break; }
      case 'frame.delete': B.frames.delete(op.id); break;
      case 'bookmark.add': if (op.bookmark && !B.bookmarks.some(b => b.id === op.bookmark.id)) B.bookmarks.push(op.bookmark); break;
      case 'bookmark.delete': B.bookmarks = B.bookmarks.filter(b => b.id !== op.id); break;
    }
    renderAll();
  }
  function doOp(op, inverse) { applyOpLocal(op); sendOp(op, inverse); }
  function undo() {
    const inv = C.undoStack.pop();
    if (!inv) return B.toast('没有可撤销的自己的操作');
    applyOpLocal(inv);
    B.wsSend({ t: 'op', canvasId: B.canvas.id, op: inv, opId: uid() });
  }
  function patchCard(card, patch, recordUndo) {
    const before = {};
    for (const k of Object.keys(patch)) before[k] = card[k];
    patch.updatedBy = B.me.id; patch.updatedAt = Date.now();
    doOp({ kind: 'card.update', id: card.id, patch },
      recordUndo ? { kind: 'card.update', id: card.id, patch: before } : null);
  }
  function patchFrame(frame, patch, recordUndo) {
    const before = {};
    for (const k of Object.keys(patch)) before[k] = frame[k];
    doOp({ kind: 'frame.update', id: frame.id, patch },
      recordUndo ? { kind: 'frame.update', id: frame.id, patch: before } : null);
  }

  /* ---------- 卡片渲染 ---------- */
  function cardTitle(card) {
    const meta = B.metaOf(card);
    if (card.kind === 'note') return '便签';
    if (card.kind === 'text') return '文字';
    return meta.name || meta.fileName || '文件';
  }
  function cardSub(card) {
    const meta = B.metaOf(card);
    const parts = [];
    if (meta.width && meta.height) parts.push(`${meta.width}×${meta.height}`);
    if (meta.duration) parts.push(B.fmtDur(meta.duration));
    if (meta.size) parts.push(B.fmtSize(meta.size));
    const up = B.memberById(card.createdBy);
    parts.push(meta.uploaderName || (up ? up.name : ''));
    return parts.filter(Boolean).join(' · ');
  }
  function isPreviewable(card) {
    const meta = B.metaOf(card);
    if (meta.previewable !== undefined) return !!meta.previewable;
    const name = (meta.name || '').toLowerCase();
    if (card.kind === 'image') return /\.(jpe?g|png|webp|gif|bmp|svg)$/.test(name);
    if (card.kind === 'video') return /\.(mp4|webm)$/.test(name);
    if (card.kind === 'audio') return /\.(mp3|wav|ogg|m4a)$/.test(name);
    if (card.kind === 'doc') return /\.(txt|docx|xlsx)$/.test(name);
    return false;
  }
  function cardBodyHTML(card) {
    const meta = B.metaOf(card);
    const temp = C.tempCards.get(card.id);
    if (temp) {
      return `<div class="up-label">${esc(temp.label || '上传中')} ${Math.round((temp.progress || 0) * 100)}%</div>
        <div class="progress"><i style="width:${Math.round((temp.progress || 0) * 100)}%"></i></div>`;
    }
    if (card.kind === 'note') {
      return `<div class="note-box" style="background:${esc(card.color || '#3a3520')}">${esc(card.text || '')}</div>`;
    }
    if (card.kind === 'text') return `<div class="text-box">${esc(card.text || '')}</div>`;
    if (card.kind === 'doc') return docCardHTML(card);
    if (!card.fileId || !isPreviewable(card)) {
      return `<div class="only-dl">${ICONS.file}<div>${esc(cardTitle(card))}</div>
        <div class="hint">这个格式不能在线预览，右键下载原文件看</div><span class="tag">仅下载</span></div>`;
    }
    if (card.kind === 'image') {
      // 已加载过原图且当前显示够大：重渲染直接用原图，不回退缩略图闪糊
      const useFull = C.fullLoaded.has(card.fileId) && needsFullImage(card);
      return `<img class="card-thumb" decoding="async" ${useFull ? 'data-full="1"' : ''} src="${useFull ? B.fileUrl(card.fileId) : B.thumbUrl(card.fileId)}" data-file="${esc(card.fileId)}">`;
    }
    if (card.kind === 'video') {
      const playing = C.playingVideos.has(card.id);
      return `<video src="${B.fileUrl(card.fileId)}" poster="${B.thumbUrl(card.fileId)}" muted loop playsinline preload="none"></video>
        ${meta.duration ? `<span class="dur">${B.fmtDur(meta.duration)}</span>` : ''}
        <button class="play-toggle" title="${playing ? '暂停' : '播放（静音）'}">${playing ? '⏸' : '▶'}</button>
        <span class="play-hint">${playing ? '静音播放中 · 双击出声看' : '点 ▶ 播放 · 双击出声看'}</span>`;
    }
    if (card.kind === 'audio') {
      return `<div class="audio-box"><span style="width:42px;height:42px;color:#9a9ba8">${ICONS.music}</span>
        <audio src="${B.fileUrl(card.fileId)}" controls preload="metadata"></audio></div>`;
    }
    return `<div class="only-dl">${ICONS.file}<div>${esc(cardTitle(card))}</div></div>`;
  }
  /* ---------- 文档卡（txt/docx/xlsx）：全览 / 翻页双模式 ---------- */
  function docModeOf(card) { return card.docMode === 'page' ? 'page' : 'fit'; }
  function docLocalOf(card) {
    if (!C.docLocal.has(card.id)) C.docLocal.set(card.id, { page: 0, sheet: 0 });
    return C.docLocal.get(card.id);
  }
  function ensureDocLoaded(card) {
    if (!card.fileId || C.docCache.has(card.fileId)) return;
    const entry = { status: 'loading', doc: null, error: null, objectUrls: [] };
    C.docCache.set(card.fileId, entry);
    (async () => {
      try {
        const meta = B.metaOf(card);
        if (meta.size && meta.size > window.BoundlessDoc.LIMITS.fileBytes) {
          entry.status = 'toolarge';
        } else {
          const r = await fetch(B.fileUrl(card.fileId));
          if (!r.ok) throw new Error('下载文档失败（' + r.status + '）');
          const buf = await r.arrayBuffer();
          entry.doc = await window.BoundlessDoc.parseDocument(new Uint8Array(buf), meta.name || card.name || '');
          entry.status = entry.doc.tooLarge ? 'toolarge' : 'ready';
          // docx 内嵌图片转 blob URL（只在本机内存，不出内网）
          for (const b of entry.doc.blocks || []) {
            if (b.kind === 'image' && b.bytes) {
              b.url = URL.createObjectURL(new Blob([b.bytes], { type: b.mime }));
              entry.objectUrls.push(b.url);
              delete b.bytes;
            }
          }
        }
      } catch (e) {
        entry.status = 'error';
        entry.error = (e && e.message) || String(e);
      }
      // 只重渲染用到这个文件的卡
      for (const c of B.cards.values()) {
        if (c.fileId === card.fileId) { const el = C.els.get(c.id); if (el) el._sig = ''; }
      }
      renderAll();
      const pv = $('#preview');
      if (pv && !pv.classList.contains('hidden') && pv.querySelector('.preview-doc')) previewCard(card);
    })();
  }
  function docBlockHTML(b) {
    if (b.kind === 'h') return `<div class="doc-h doc-h${b.level || 1}">${esc(b.text)}</div>`;
    if (b.kind === 'image') return b.url ? `<img class="doc-img" src="${esc(b.url)}" alt="">` : '';
    if (b.kind === 'table' || b.kind === 'sheet') {
      const rows = b.rows || [];
      if (!rows.length) return '<div class="doc-empty">（空表）</div>';
      return `<table class="doc-table">${rows.map((row, i) =>
        `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('')}</table>`;
    }
    return `<div class="doc-p">${esc(b.text || '') || '&nbsp;'}</div>`;
  }
  function docCardHTML(card) {
    const mode = docModeOf(card);
    const local = docLocalOf(card);
    const entry = card.fileId ? C.docCache.get(card.fileId) : null;
    const head = `<div class="doc-bar">
        <button class="doc-btn" data-doc-act="mode" title="切换全览/翻页">${mode === 'fit' ? '全览' : '翻页'}</button>
        <span class="doc-type">${esc((card.docType || '').toUpperCase() || '文档')}</span>
      </div>`;
    if (!entry || entry.status === 'loading') {
      ensureDocLoaded(card);
      return head + '<div class="doc-msg">正在打开文档…</div>';
    }
    if (entry.status === 'toolarge') {
      return head + '<div class="doc-msg">文档太大，不在线预览，右键下载原文件看</div>';
    }
    if (entry.status === 'error') {
      return head + `<div class="doc-msg">打开失败：${esc(entry.error)}<br>可右键下载原文件看</div>`;
    }
    const doc = entry.doc;
    let body = '';
    let foot = '';
    if (doc.type === 'xlsx') {
      const sheets = doc.sheets || [];
      local.sheet = Math.min(local.sheet, Math.max(0, sheets.length - 1));
      const sheet = sheets[local.sheet] || { name: '', rows: [] };
      foot = `<div class="doc-foot">${sheets.map((sh, i) =>
        `<button class="doc-btn ${i === local.sheet ? 'on' : ''}" data-doc-act="sheet" data-i="${i}">${esc(sh.name)}</button>`).join('')}</div>`;
      if (mode === 'fit') {
        body = `<div class="doc-fit"><div class="doc-fit-inner">${docBlockHTML({ kind: 'sheet', rows: sheet.rows })}</div></div>`;
      } else {
        const pages = window.BoundlessDoc.paginate([{ kind: 'sheet', name: sheet.name, rows: sheet.rows }]);
        local.page = Math.min(local.page, pages.length - 1);
        body = `<div class="doc-page">${pages[local.page].map(docBlockHTML).join('')}</div>`;
        foot += docPagerHTML(local.page, pages.length);
      }
    } else if (mode === 'fit') {
      body = `<div class="doc-fit"><div class="doc-fit-inner">${(doc.blocks || []).map(docBlockHTML).join('')}</div></div>`;
    } else {
      const pages = window.BoundlessDoc.paginate(doc.blocks || []);
      local.page = Math.min(local.page, pages.length - 1);
      body = `<div class="doc-page">${pages[local.page].map(docBlockHTML).join('')}</div>`;
      foot = docPagerHTML(local.page, pages.length);
    }
    const trunc = doc.truncated ? '<div class="doc-trunc">内容过长，预览已截断，原文件完整</div>' : '';
    return head + body + trunc + foot;
  }
  function docPagerHTML(page, total) {
    return `<div class="doc-foot doc-pager">
      <button class="doc-btn" data-doc-act="prev" ${page <= 0 ? 'disabled' : ''}>上一页</button>
      <span>${page + 1} / ${total}</span>
      <button class="doc-btn" data-doc-act="next" ${page >= total - 1 ? 'disabled' : ''}>下一页</button>
    </div>`;
  }
  /* 全览模式：把整篇内容缩进卡里（字小但全有）。渲染后按实际尺寸算缩放。 */
  function fitDocCards() {
    for (const card of B.cards.values()) {
      if (card.kind !== 'doc' || docModeOf(card) !== 'fit') continue;
      const el = C.els.get(card.id);
      if (!el || el.style.display === 'none') continue;
      const fit = el.querySelector('.doc-fit');
      const inner = el.querySelector('.doc-fit-inner');
      if (!fit || !inner) continue;
      inner.style.transform = 'none';
      const iw = inner.scrollWidth, ih = inner.scrollHeight;
      if (!iw || !ih) continue;
      const scale = Math.min(1, fit.clientWidth / iw, fit.clientHeight / ih);
      inner.style.transform = `scale(${scale})`;
      inner.style.width = (fit.clientWidth / scale) + 'px';
    }
  }
  function bindDocButtons(card, el) {
    $$('[data-doc-act]', el).forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => e.stopPropagation());
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const local = docLocalOf(card);
        const act = btn.dataset.docAct;
        if (act === 'mode') {
          patchCard(card, { docMode: docModeOf(card) === 'fit' ? 'page' : 'fit' }, true);
        } else if (act === 'prev') { local.page = Math.max(0, local.page - 1); el._sig = ''; renderAll(); }
        else if (act === 'next') { local.page += 1; el._sig = ''; renderAll(); }
        else if (act === 'sheet') { local.sheet = Number(btn.dataset.i) || 0; local.page = 0; el._sig = ''; renderAll(); }
      });
    });
  }

  function renderCard(card) {
    let el = C.els.get(card.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'card';
      el.dataset.id = card.id;
      $('#cardLayer').appendChild(el);
      C.els.set(card.id, el);
      el._sig = '';
    }
    const docLocal = card.kind === 'doc' ? docLocalOf(card) : null;
    const sig = [card.kind, card.fileId, card.text, card.color, card.locked, card.name,
      card.docMode, docLocal ? docLocal.page + ':' + docLocal.sheet : '',
      card.kind === 'doc' && card.fileId && C.docCache.get(card.fileId) ? C.docCache.get(card.fileId).status : '',
      C.tempCards.has(card.id) ? Math.round((C.tempCards.get(card.id).progress || 0) * 20) : ''].join('|');
    el.style.left = card.x + 'px'; el.style.top = card.y + 'px';
    el.style.width = card.w + 'px'; el.style.height = card.h + 'px';
    el.style.zIndex = card.z || 1;
    el.classList.toggle('selected', C.selected.has(card.id));
    if (el._sig !== sig) {
      el._sig = sig;
      el.innerHTML = `
        <div class="card-head" draggable="${card.fileId ? 'true' : 'false'}" title="拖标题可把原文件拖出软件">
          <span class="fn">${esc(cardTitle(card))}</span><span class="fm">${esc(cardSub(card))}</span></div>
        <div class="card-body">${cardBodyHTML(card)}${card.locked ? '<span class="lock-badge">🔒 已锁定</span>' : ''}</div>
        ${['nw','n','ne','e','se','s','sw','w'].map(d => `<div class="resize-handle rh-${d}" data-dir="${d}"></div>`).join('')}
        <div class="remote-slot"></div>`;
      const thumb = $('.card-thumb', el);
      if (thumb) thumb.onload = () => { // 合并多次 onload，避免每张图全板扫描
        clearTimeout(C.thumbScanTimer);
        C.thumbScanTimer = setTimeout(() => cullAndPlay(), 120);
      };
      if (thumb) thumb.onerror = () => {
        if (!thumb.dataset.fb) {
          thumb.dataset.fb = '1';
          C.forceFull.add(thumb.dataset.file);
          cullAndPlay(); // 进原图限并发队列，几十张缺缩略图也不会同时拉爆
        }
      };
      const toggle = $('.play-toggle', el);
      if (toggle) {
        toggle.addEventListener('pointerdown', (e) => e.stopPropagation());
        toggle.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleVideoCard(card);
        });
      }
      if (card.kind === 'doc') bindDocButtons(card, el);
      const head = $('.card-head', el);
      head.addEventListener('dragstart', (e) => {
        e.preventDefault();
        if (!card.fileId) return;
        const meta = B.metaOf(card);
        window.boundless.dragFile({ url: B.fileUrl(card.fileId), fileId: card.fileId, fileName: meta.name || cardTitle(card) })
          .then(r => { if (!r.ok) B.toast(r.error); });
      });
    }
    return el;
  }
  function hexA(hex, alpha) {
    const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return 'rgba(79,140,255,' + alpha + ')';
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  function renderFrame(frame) {
    let el = C.frameEls.get(frame.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'frame';
      el.dataset.id = frame.id;
      $('#frameLayer').appendChild(el);
      C.frameEls.set(frame.id, el);
    }
    const color = frame.color || '#4f8cff';
    const titleColor = frame.titleColor || color;
    const titleScale = Logic.clampTitleScale(frame.titleScale);
    el.style.left = frame.x + 'px'; el.style.top = frame.y + 'px';
    el.style.width = frame.w + 'px'; el.style.height = frame.h + 'px';
    el.style.borderColor = color;
    // 填充非常透：只留边框+名字，不挡观感
    el.style.background = hexA(color, 0.05);
    el.classList.toggle('locked', !!frame.locked);
    el.classList.toggle('selected', C.selectedFrame === frame.id);
    el.innerHTML = `<div class="frame-title" style="background:${esc(titleColor)};color:#fff;font-size:${titleScale}px;top:${-titleScale - 12}px" title="拖动标题移动整组；拖右下角改字号">${esc(frame.title || '分组')}<span class="frame-title-resize" title="拖动改组名字号"></span></div>
      ${['nw','n','ne','e','se','s','sw','w'].map(d => `<div class="resize-handle frame-handle rh-${d}" data-dir="${d}"></div>`).join('')}`;
    return el;
  }
  function renderAll() {
    const seen = new Set();
    for (const frame of B.frames.values()) { renderFrame(frame); seen.add('f' + frame.id); }
    for (const [id, el] of C.frameEls) if (!B.frames.has(id)) { el.remove(); C.frameEls.delete(id); }
    for (const card of B.cards.values()) { renderCard(card); seen.add(card.id); }
    for (const [id, el] of C.els) if (!B.cards.has(id)) { el.remove(); C.els.delete(id); C.playingVideos.delete(id); }
    $('#emptyHint').classList.toggle('hidden', B.cards.size > 0 || !B.canvas);
    cullAndPlay();
    fitDocCards();
    drawMinimap();
    positionSelToolbar();
    renderRemoteSelects();
  }
  /* 清晰度与性能平衡（分档加载）：概览用缩略图（新图 1600px、老图可能 640px）；
     卡片实际屏幕显示尺寸超过当前缩略图的真实像素时才换原文件最高清，
     缩小/滚出视口释放回缩略图。原图限并发 2 张、停稳后才换，
     几十张卡同屏也不会一律拉原图卡死；放大到多大都清晰。 */
  function displayPx(card) {
    const dpr = window.devicePixelRatio || 1;
    return { w: card.w * C.scale * dpr, h: card.h * C.scale * dpr };
  }
  function needsFullImage(card, img) {
    if (card.fileId && C.forceFull.has(card.fileId)) return true;
    const d = displayPx(card);
    // 已知缩略图真实像素：显示超过它 10% 就换原图（老 640 缩略图同样生效）
    if (img && img.naturalWidth > 0 && !img.dataset.full) {
      return d.w > img.naturalWidth * 1.1 || d.h > img.naturalHeight * 1.1;
    }
    // 缩略图还没加载完/已是原图：用 1400 屏幕像素作保守阈值
    return Math.max(d.w, d.h) > 1400;
  }
  function shouldReleaseFull(card) {
    if (card.fileId && C.forceFull.has(card.fileId)) return false;
    const d = displayPx(card);
    return Math.max(d.w, d.h) < 1100; // 滞回，避免在阈值附近反复换图
  }
  function releaseFullImage(img) {
    if (!img || !img.dataset.full) return;
    delete img.dataset.full;
    img.src = B.thumbUrl(img.dataset.file);
  }
  function maybeUpgradeImage(card, el) {
    if (card.kind !== 'image' || !card.fileId) return;
    const img = el.querySelector('.card-thumb');
    if (!img) return;
    if (!needsFullImage(card, img)) { if (shouldReleaseFull(card)) releaseFullImage(img); return; }
    if (img.dataset.full) return;
    if (C.fullLoaded.has(card.fileId)) {
      img.dataset.full = '1';
      img.src = B.fileUrl(card.fileId);
      return;
    }
    if (C.fullQueued.has(card.fileId)) return;
    C.fullQueued.add(card.fileId);
    C.fullQueue.push({ cardId: card.id, fileId: card.fileId, prio: Math.max(card.w, card.h) * C.scale });
    C.fullQueue.sort((a, b) => b.prio - a.prio);
    processFullQueue();
  }
  function processFullQueue() {
    if (Date.now() - C.lastTransformAt < 250) {
      clearTimeout(C.settleTimer);
      C.settleTimer = setTimeout(() => cullAndPlay(), 260);
      return;
    }
    while (C.fullActive < 2 && C.fullQueue.length) {
      const job = C.fullQueue.shift();
      C.fullActive++;
      const full = new Image();
      full.decoding = 'async';
      full.onload = () => {
        C.fullActive--; C.fullQueued.delete(job.fileId); C.fullRetries.delete(job.fileId);
        C.fullLoaded.add(job.fileId);
        const card = B.cards.get(job.cardId);
        const el = C.els.get(job.cardId);
        const img = el && el.querySelector('.card-thumb');
        if (card && img && img.dataset.file === job.fileId && needsFullImage(card, null)) {
          img.dataset.full = '1';
          img.src = full.src;
        }
        processFullQueue();
      };
      full.onerror = () => {
        C.fullActive--; C.fullQueued.delete(job.fileId);
        const n = (C.fullRetries.get(job.fileId) || 0) + 1;
        C.fullRetries.set(job.fileId, n);
        if (n <= 3) setTimeout(() => cullAndPlay(), 1000 * n); // 失败可重试，不永久糊着
        processFullQueue();
      };
      full.src = B.fileUrl(job.fileId);
    }
  }
  /* 视频卡播放开关：只有用户点了 ▶ 的才播；多开互不影响，
     没点的保持封面暂停态（preload=none，不拉流、不占句柄）。 */
  function toggleVideoCard(card) {
    if (C.playingVideos.has(card.id)) C.playingVideos.delete(card.id);
    else C.playingVideos.add(card.id);
    const el = C.els.get(card.id);
    if (el) el._sig = ''; // 强制重渲染按钮状态
    renderAll();
  }
  function syncPlayToggle(card, el, v) {
    const btn = el.querySelector('.play-toggle');
    if (!btn) return;
    const on = C.playingVideos.has(card.id) && v && !v.paused;
    btn.textContent = on ? '⏸' : '▶';
    btn.title = on ? '暂停' : '播放（静音）';
    const hint = el.querySelector('.play-hint');
    if (hint) hint.textContent = on ? '静音播放中 · 双击出声看' : '点 ▶ 播放 · 双击出声看';
  }

  /* 视口裁剪：只显示视口内（含边距）卡片；视频只有用户点了播放的才播，滚出视口暂停。 */
  function cullAndPlay() {
    if (!B.canvas) return;
    const vr = viewRect(240);
    let playing = 0;
    for (const card of B.cards.values()) {
      const el = C.els.get(card.id);
      if (!el) continue;
      const visible = card.x + card.w > vr.x && card.x < vr.x + vr.w && card.y + card.h > vr.y && card.y < vr.y + vr.h;
      el.style.display = visible ? '' : 'none';
      if (visible) maybeUpgradeImage(card, el);
      else if (card.kind === 'image') releaseFullImage(el.querySelector('.card-thumb'));
      const v = el.querySelector('video');
      if (v) {
        const canPlay = visible && C.playingVideos.has(card.id) && !document.hidden &&
          $('#watchRoom').classList.contains('hidden') && $('#preview').classList.contains('hidden');
        if (canPlay) { if (v.paused) v.play().catch(() => {}); playing++; }
        else if (!v.paused) v.pause();
        syncPlayToggle(card, el, v);
      }
    }
    for (const frame of B.frames.values()) {
      const el = C.frameEls.get(frame.id);
      if (el) el.style.display =
        (frame.x + frame.w > vr.x && frame.x < vr.x + vr.w && frame.y + frame.h > vr.y && frame.y < vr.y + vr.h) ? '' : 'none';
    }
  }

  /* ---------- 在场选中框 ---------- */
  function broadcastSelect() {
    if (B.canvas) B.wsSend({ t: 'select', canvasId: B.canvas.id, cardIds: [...C.selected] });
  }
  function renderRemoteSelects() {
    for (const el of C.els.values()) {
      const body = $('.card-body', el);
      if (body) body.style.outline = '';
      const slot = $('.remote-slot', el);
      if (slot) slot.innerHTML = '';
    }
    for (const [memberId, cardIds] of B.remoteSelect) {
      if (B.me && memberId === B.me.id) continue;
      const m = B.memberById(memberId);
      if (!m) continue;
      for (const id of cardIds || []) {
        const el = C.els.get(id);
        if (!el) continue;
        const body = $('.card-body', el);
        if (body) { body.style.outline = `2.5px solid ${m.color || '#888'}`; body.style.outlineOffset = '1px'; }
        const slot = $('.remote-slot', el);
        if (slot) slot.innerHTML = `<div class="remote-label" style="background:${esc(m.color || '#888')}">
          ${B.avatarHTML(Object.assign({}, m, { online: true }), 20)}${esc(m.name)}</div>`;
      }
    }
  }
  function setSelected(ids, frameId) {
    C.selected = new Set(ids);
    C.selectedFrame = frameId || null;
    renderAll();
    broadcastSelect();
  }

  /* ---------- 选中浮动工具栏 ---------- */
  function positionSelToolbar() {
    const bar = $('#selToolbar');
    if (!C.selected.size && !C.selectedFrame) { bar.classList.add('hidden'); return; }
    let items = [];
    if (C.selectedFrame) {
      const f = B.frames.get(C.selectedFrame);
      if (!f) { bar.classList.add('hidden'); return; }
      items = [
        { label: '改标题', fn: () => renameFrame(f) },
        { label: '框色', fn: () => frameColorMenu(f, 'color') },
        { label: '字色', fn: () => frameColorMenu(f, 'titleColor') },
        { label: '字号+', fn: () => patchFrame(f, { titleScale: Logic.clampTitleScale((f.titleScale || 15) + 4) }, true) },
        { label: '字号−', fn: () => patchFrame(f, { titleScale: Logic.clampTitleScale((f.titleScale || 15) - 4) }, true) },
        { label: f.locked ? '解锁' : '锁定', fn: () => patchFrame(f, { locked: !f.locked }, true) },
        { label: '删除分组框', fn: () => doOp({ kind: 'frame.delete', id: f.id }, { kind: 'frame.add', frame: f }) },
      ];
      showSelBar(f, items);
      return;
    }
    const cards = [...C.selected].map(id => B.cards.get(id)).filter(Boolean);
    if (!cards.length) { bar.classList.add('hidden'); return; }
    if (cards.length === 1) {
      const card = cards[0];
      items = [
        { label: '预览', fn: () => previewCard(card) },
        ...(card.fileId ? [{ label: '下载原文件', fn: () => downloadCards([card]) }] : []),
        ...(card.kind === 'video' ? [{ label: '一起看', fn: () => inviteWatch(card) }] : []),
        { label: '复制', fn: copySelected },
        { label: card.locked ? '解锁' : '锁定', fn: () => patchCard(card, { locked: !card.locked }, true) },
        { label: '删除', fn: deleteSelected },
      ];
    } else {
      items = [
        { label: `已选 ${cards.length} 张`, fn: null },
        { label: '左对齐', fn: () => align('left') },
        { label: '顶对齐', fn: () => align('top') },
        { label: '横向等距', fn: () => align('distX') },
        { label: '统一高度', fn: () => align('sameH') },
        { label: '一键排整齐', fn: tidyGrid },
        { label: '批量下载', fn: () => downloadCards(cards) },
        { label: '删除', fn: deleteSelected },
      ];
    }
    const box = bbox(cards);
    showSelBar(box, items);
  }
  function showSelBar(box, items) {
    const bar = $('#selToolbar');
    bar.innerHTML = items.map((it, i) => `<button data-i="${i}">${esc(it.label)}</button>`).join('');
    bar.classList.remove('hidden');
    const r = vp().getBoundingClientRect();
    const sx = C.tx + (box.x + box.w / 2) * C.scale;
    const sy = C.ty + box.y * C.scale - 34;
    bar.style.left = Math.min(Math.max(sx, 120), r.width - 120) + 'px';
    bar.style.top = Math.max(sy, 52) + 'px';
    $$('button', bar).forEach(b => b.onclick = () => { const fn = items[+b.dataset.i].fn; fn && fn(); });
  }
  function bbox(cards) {
    const minX = Math.min(...cards.map(c => c.x)), minY = Math.min(...cards.map(c => c.y));
    const maxX = Math.max(...cards.map(c => c.x + c.w)), maxY = Math.max(...cards.map(c => c.y + c.h));
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }
  function align(mode) {
    const cards = [...C.selected].map(id => B.cards.get(id)).filter(c => c && !c.locked);
    if (cards.length < 2) return;
    const box = bbox(cards);
    const sorted = cards.slice().sort((a, b) => a.x - b.x);
    if (mode === 'distX') {
      const totalW = sorted.reduce((s, c) => s + c.w, 0);
      const gap = sorted.length > 1 ? (box.w - totalW) / (sorted.length - 1) : 0;
      let x = box.x;
      for (const c of sorted) { patchCard(c, { x: Math.round(x) }, true); x += c.w + gap; }
      return;
    }
    cards.forEach((card) => {
      if (mode === 'left') patchCard(card, { x: box.x }, true);
      else if (mode === 'top') patchCard(card, { y: box.y }, true);
      else if (mode === 'sameH') {
        const h = Math.round(cards.reduce((s, c) => s + c.h, 0) / cards.length);
        patchCard(card, { w: Math.round(card.w * h / card.h), h }, true);
      }
    });
  }
  function tidyGrid() {
    const cards = [...C.selected].map(id => B.cards.get(id)).filter(c => c && !c.locked)
      .sort((a, b) => (a.y - b.y) || (a.x - b.x));
    if (cards.length < 2) return;
    const box = bbox(cards);
    const cols = Math.ceil(Math.sqrt(cards.length));
    const cellW = Math.max(...cards.map(c => c.w)) + 28;
    const cellH = Math.max(...cards.map(c => c.h)) + 52;
    cards.forEach((card, i) => {
      patchCard(card, {
        x: Math.round(box.x + (i % cols) * cellW),
        y: Math.round(box.y + Math.floor(i / cols) * cellH),
      }, true);
    });
  }

  /* ---------- 卡片操作 ---------- */
  function nextZ() {
    return Math.max(0, ...[...B.cards.values()].map(c => c.z || 0)) + 1;
  }
  function addCard(card, recordUndo) {
    card.id = card.id || uid();
    card.z = card.z || nextZ();
    card.createdBy = B.me.id; card.createdAt = Date.now();
    card.updatedBy = B.me.id; card.updatedAt = Date.now();
    doOp({ kind: 'card.add', card }, recordUndo === false ? null : { kind: 'card.delete', id: card.id });
    return card;
  }
  async function deleteSelected() {
    const cards = [...C.selected].map(id => B.cards.get(id)).filter(Boolean);
    if (!cards.length) return;
    if (cards.length > 1 && !await B.askConfirm('批量删除', `确定删除选中的 ${cards.length} 张卡片？删掉的进回收站可恢复。`, '删除')) return;
    for (const card of cards) {
      doOp({ kind: 'card.delete', id: card.id }, { kind: 'card.add', card });
    }
    setSelected([]);
  }
  function copySelected() {
    C.clipboard = [...C.selected].map(id => B.cards.get(id)).filter(Boolean)
      .map(c => JSON.parse(JSON.stringify(c)));
    const img = C.clipboard.find(c => c.kind === 'image' && c.fileId);
    if (img) window.boundless.copyImage({ url: B.fileUrl(img.fileId) }).catch(() => {});
    B.toast(C.clipboard.length ? `已复制 ${C.clipboard.length} 张（图片也可直接粘到微信/PS）` : '没选中卡片');
  }
  function pasteCards(at) {
    if (!C.clipboard.length) return false;
    const box = bbox(C.clipboard);
    const base = at || { x: box.x + 36, y: box.y + 36 };
    const ids = [];
    for (const src of C.clipboard) {
      const card = Object.assign({}, src, {
        id: uid(), x: Math.round(base.x + (src.x - box.x)), y: Math.round(base.y + (src.y - box.y)),
      });
      delete card.groupId;
      addCard(card);
      ids.push(card.id);
    }
    setSelected(ids);
    return true;
  }
  function duplicateSelected() {
    copySelectedSilent();
    pasteCards(null);
  }
  function copySelectedSilent() {
    C.clipboard = [...C.selected].map(id => B.cards.get(id)).filter(Boolean)
      .map(c => JSON.parse(JSON.stringify(c)));
  }
  async function downloadCards(cards) {
    const files = cards.filter(c => c.fileId);
    if (!files.length) return B.toast('选中的卡片没有原文件可下载');
    let done = 0;
    for (const card of files) {
      const meta = B.metaOf(card);
      const r = await window.boundless.download({
        url: B.fileUrl(card.fileId, true), fileId: card.fileId,
        fileName: meta.name || cardTitle(card), to: 'download',
        progressId: 'dl-' + card.id,
      });
      if (r.ok) done++;
      else B.toast('下载失败：' + r.error);
    }
    if (done) {
      B.toast(`已下载 ${done} 个原文件到下载文件夹`, '打开文件夹', async () => {
        const s = await window.boundless.cacheStats();
        window.boundless.openFolder(s.downloadDir);
      });
    }
  }
  function inviteWatch(card) {
    B.wsSend({ t: 'watch.invite', canvasId: B.canvas.id, cardId: card.id });
    B.toast('已邀请同画布的人一起看，等他们加入…');
  }
  function previewCard(card) {
    const box = $('#preview');
    const meta = B.metaOf(card);
    let inner = '';
    if (card.kind === 'image' && card.fileId) inner = `<img src="${B.fileUrl(card.fileId)}">`;
    else if (card.kind === 'video' && card.fileId) inner = `<video src="${B.fileUrl(card.fileId)}" controls autoplay playsinline></video>`;
    else if (card.kind === 'audio' && card.fileId) inner = `<div class="preview-box"><div>${esc(cardTitle(card))}</div><audio src="${B.fileUrl(card.fileId)}" controls autoplay></audio></div>`;
    else if (card.kind === 'doc' && card.fileId) {
      ensureDocLoaded(card);
      const entry = C.docCache.get(card.fileId);
      let docInner = '<div class="doc-msg">正在打开文档…</div>';
      if (entry && entry.status === 'ready') {
        const doc = entry.doc;
        if (doc.type === 'xlsx') {
          docInner = (doc.sheets || []).map((sh) =>
            `<div class="doc-h doc-h2">${esc(sh.name)}</div>` + docBlockHTML({ kind: 'sheet', rows: sh.rows })).join('');
        } else {
          docInner = (doc.blocks || []).map(docBlockHTML).join('');
        }
      } else if (entry && entry.status === 'error') {
        docInner = `<div class="doc-msg">打开失败：${esc(entry.error)}</div>`;
      } else if (entry && entry.status === 'toolarge') {
        docInner = '<div class="doc-msg">文档太大，不在线预览，下载原文件看</div>';
      }
      inner = `<div class="preview-doc">${docInner}</div>`;
    }
    else if (card.kind === 'note' || card.kind === 'text') inner = `<div class="preview-box" style="background:#26272f;padding:34px;border-radius:14px;max-width:640px;white-space:pre-wrap">${esc(card.text || '')}</div>`;
    else { downloadCards([card]); return; }
    B.pauseAllBoardVideos();
    box.innerHTML = `<div class="preview-box">${inner}
      <div class="preview-bar"><span>${esc(cardTitle(card))} ${esc(cardSub(card))}</span>
      ${card.fileId ? '<button class="btn" id="pvDownload">下载原文件</button>' : ''}
      ${card.kind === 'image' && card.fileId ? '<button class="btn" id="pvCopy">复制图片</button>' : ''}
      ${card.kind === 'video' ? '<button class="btn" id="pvWatch">一起看</button>' : ''}
      <button class="btn" id="pvClose">关闭（Esc）</button></div></div>`;
    box.classList.remove('hidden');
    const v = box.querySelector('video');
    if (v) v.volume = 1; // 个人模式：声音只自己电脑，同时只一个出声
    $('#pvClose').onclick = closePreview;
    const dl = $('#pvDownload'); if (dl) dl.onclick = () => downloadCards([card]);
    const cp = $('#pvCopy'); if (cp) cp.onclick = async () => {
      const r = await window.boundless.copyImage({ url: B.fileUrl(card.fileId) });
      B.toast(r.ok ? '图片已复制，可粘到微信/PS' : r.error);
    };
    const w = $('#pvWatch'); if (w) w.onclick = () => { closePreview(); inviteWatch(card); };
    box.onclick = (e) => { if (e.target === box) closePreview(); };
    void meta;
  }
  function closePreview() {
    const box = $('#preview');
    box.classList.add('hidden'); box.innerHTML = '';
    cullAndPlay();
  }

  /* ---------- 新建卡片 ---------- */
  function centerWorld() {
    const r = vp().getBoundingClientRect();
    return toWorld(r.left + r.width / 2, r.top + r.height / 2);
  }
  function newNote(at, kind) {
    const p = at || centerWorld();
    const card = addCard({
      kind: kind || 'note', text: kind === 'text' ? '双击编辑文字' : '双击写便签',
      x: Math.round(p.x - 110), y: Math.round(p.y - 70), w: 220, h: kind === 'text' ? 64 : 140,
      color: '#3a3520', locked: false,
    });
    setSelected([card.id]);
    editCardText(card);
  }
  function newFrame(at) {
    const p = at || centerWorld();
    const frame = {
      id: uid(), title: '新分组', x: Math.round(p.x - 300), y: Math.round(p.y - 210),
      w: 600, h: 420, color: (B.me && B.me.color) || '#4f8cff',
      titleColor: (B.me && B.me.color) || '#4f8cff', titleScale: 15,
      locked: false, createdBy: B.me.id,
    };
    doOp({ kind: 'frame.add', frame }, { kind: 'frame.delete', id: frame.id });
    setSelected([], frame.id);
  }
  async function renameFrame(frame) {
    const title = await B.askText('分组框标题', frame.title);
    if (title) patchFrame(frame, { title }, true);
  }
  function frameColorMenu(frame, field) {
    const colors = ['#4f8cff', '#ff6b81', '#ffb347', '#3ddc84', '#b388ff', '#4dd0e1', '#ff8a65', '#ffd54f', '#f06292', '#ffffff'];
    B.showContextMenu(innerWidth / 2 - 90, 70, [
      { head: field === 'color' ? '组框颜色' : '组名颜色' },
      ...colors.map((c) => ({
        label: (frame[field] === c ? '● ' : '○ ') + c,
        fn: () => patchFrame(frame, { [field]: c }, true),
      })),
    ]);
  }
  function editCardText(card) {
    const el = C.els.get(card.id);
    if (!el) return;
    const body = $('.card-body', el);
    body.innerHTML = `<textarea class="edit">${esc(card.text || '')}</textarea>`;
    const ta = $('textarea', body);
    ta.focus(); ta.select();
    ta.onmousedown = (e) => e.stopPropagation();
    ta.onblur = () => {
      const text = ta.value;
      el._sig = '';
      if (text !== card.text) patchCard(card, { text }, true);
      else renderAll();
    };
  }

  /* ---------- 上传到画布 ---------- */
  function fitSize(kind, w, h) {
    if (kind === 'audio') return { w: 300, h: 150 };
    if (kind === 'doc') return { w: 430, h: 540 };
    if (!w || !h) return { w: 320, h: 240 };
    const width = 340;
    return { w: width, h: Math.max(90, Math.min(560, Math.round(width * h / w))) };
  }
  function uploadFilesToCanvas(files, at) {
    if (!B.canvas) return B.toast('先打开一张画布');
    const base = at || centerWorld();
    let i = 0;
    for (const file of files) {
      const kind = B.kindOfFile(file);
      const pos = { x: Math.round(base.x - 170 + (i % 4) * 370), y: Math.round(base.y - 120 + Math.floor(i / 4) * 330) };
      i++;
      const tempId = 'tmp-' + uid();
      const tempCard = {
        id: tempId, kind: kind === 'file' ? 'image' : kind, x: pos.x, y: pos.y,
        w: kind === 'doc' ? 430 : 340, h: kind === 'doc' ? 540 : 240,
        z: nextZ(), locked: false, createdBy: B.me.id, name: file.name,
      };
      B.cards.set(tempId, tempCard);
      C.tempCards.set(tempId, { progress: 0, label: '排队上传' });
      renderAll();
      B.enqueueUpload({
        file,
        run: async () => { try {
          C.tempCards.set(tempId, { progress: 0, label: '上传中' });
          renderAll();
          const dimsPromise = B.makeAndUploadThumb(file, null, kind); // 量尺寸+生成缩略图，与上传并行
          const meta = await B.uploadFileRaw(file, (p) => {
            C.tempCards.set(tempId, { progress: p, label: '上传中' });
            renderCard(tempCard);
          });
          const dims = await dimsPromise;
          B.uploadThumbBlob(meta.fileId, dims.blob); // 上传缩略图（不阻塞上板）
          const size = fitSize(kind, dims.width || meta.width, dims.height || meta.height);
          B.saveFileMeta(Object.assign({}, meta, {
            name: file.name, kind, width: dims.width || meta.width,
            height: dims.height || meta.height, duration: dims.duration || meta.duration,
            previewable: B.previewableOf(file, kind),
            uploaderName: B.me.name,
          }));
          B.cards.delete(tempId);
          C.tempCards.delete(tempId);
          const card = addCard({
            kind: kind === 'file' ? 'image' : kind, fileId: meta.fileId,
            x: pos.x, y: pos.y, w: size.w, h: size.h, locked: false,
            name: file.name, width: dims.width || meta.width, height: dims.height || meta.height,
            duration: dims.duration || meta.duration, size: file.size,
            previewable: B.previewableOf(file, kind),
            docType: kind === 'doc' ? window.BoundlessDoc.docTypeOf(file.name) : undefined,
            docMode: kind === 'doc' ? 'fit' : undefined,
          });
          setSelected([card.id]);
        } catch (e) {
          B.cards.delete(tempId); C.tempCards.delete(tempId); renderAll(); throw e;
        } },
      });
    }
  }
  function addAssetCard(asset, at) {
    if (!B.canvas) return B.toast('先打开一张画布');
    const meta = asset.meta || B.fileMeta[asset.fileId] || {};
    const kind = asset.kind || meta.kind || 'image';
    const size = fitSize(kind, meta.width, meta.height);
    const p = at || centerWorld();
    const card = addCard({
      kind, fileId: asset.fileId, name: asset.name,
      x: Math.round(p.x - size.w / 2), y: Math.round(p.y - size.h / 2),
      w: size.w, h: size.h, locked: false,
      width: meta.width, height: meta.height, duration: meta.duration,
      size: meta.size, previewable: meta.previewable,
      docType: kind === 'doc' ? window.BoundlessDoc.docTypeOf(asset.name || meta.name || '') : undefined,
      docMode: kind === 'doc' ? 'fit' : undefined,
    });
    setSelected([card.id]);
  }
  async function collectDroppedFiles(dataTransfer) {
    const files = [];
    const items = [...(dataTransfer.items || [])];
    const entries = items.map(it => it.webkitGetAsEntry && it.webkitGetAsEntry()).filter(Boolean);
    if (!entries.length) return [...(dataTransfer.files || [])];
    async function walk(entry) {
      if (entry.isFile) {
        const f = await new Promise(res => entry.file(res, () => res(null)));
        if (f) files.push(f);
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch;
        do {
          batch = await new Promise(res => reader.readEntries(res, () => res([])));
          for (const e of batch) await walk(e);
        } while (batch.length);
      }
    }
    for (const e of entries) await walk(e);
    return files;
  }

  /* ---------- 指针交互 ---------- */
  function cardAt(e) {
    const el = e.target.closest('.card');
    return el ? B.cards.get(el.dataset.id) : null;
  }
  function frameAt(e) {
    const el = e.target.closest('.frame');
    return el ? B.frames.get(el.dataset.id) : null;
  }
  function groupMembers(card) {
    if (!card.groupId) return [card];
    return [...B.cards.values()].filter(c => c.groupId === card.groupId);
  }
  /* 对齐虚线：拖动时与其它卡/组框边缘或中心对齐就画虚线参照，松手消失，不吸附。 */
  function drawGuides(movingBox, excludeIds) {
    const layer = $('#guideLayer');
    if (!layer) return;
    const others = [
      ...[...B.cards.values()].filter((c) => !excludeIds.has(c.id)),
      ...[...B.frames.values()].filter((f) => !excludeIds.has('f' + f.id)),
    ];
    const guides = Logic.alignmentGuides(movingBox, others, 6 / C.scale);
    const vr = viewRect(0);
    let html = '';
    for (const x of guides.v) {
      const sx = C.tx + x * C.scale;
      html += `<div class="guide guide-v" style="left:${sx}px"></div>`;
    }
    for (const y of guides.h) {
      const sy = C.ty + y * C.scale;
      html += `<div class="guide guide-h" style="top:${sy}px"></div>`;
    }
    layer.innerHTML = html;
    void vr;
  }
  function clearGuides() {
    const layer = $('#guideLayer');
    if (layer) layer.innerHTML = '';
  }
  function onPointerDown(e) {
    if (!B.canvas || e.target.closest('#toolbar,#zoomBar,#minimap,#selToolbar,#uploadQueue')) return;
    if (e.button === 2) return; // 右键走 contextmenu
    const p = toWorld(e.clientX, e.clientY);
    const wantPan = C.spaceDown || C.tool === 'hand' || e.button === 1;
    if (wantPan) {
      C.drag = { type: 'pan', startX: e.clientX, startY: e.clientY, tx: C.tx, ty: C.ty };
      vp().classList.add('panning');
      e.preventDefault();
      return;
    }
    if (e.button !== 0) return;
    const resizeEl = e.target.closest('.resize-handle');
    const frameEl = e.target.closest('.frame');
    if (resizeEl && frameEl && !e.target.closest('.card')) {
      const frame = B.frames.get(frameEl.dataset.id);
      if (frame && !frame.locked) {
        setSelected([], frame.id);
        C.drag = {
          type: 'frame-resize', frame, start: p, dir: resizeEl.dataset.dir || 'se',
          x: frame.x, y: frame.y, w: frame.w, h: frame.h, moved: false, lastSent: 0,
        };
        e.preventDefault();
        return;
      }
    }
    if (e.target.closest('.frame-title-resize') && frameEl) {
      const frame = B.frames.get(frameEl.dataset.id);
      if (frame && !frame.locked) {
        setSelected([], frame.id);
        C.drag = {
          type: 'frame-title-resize', frame, startClientY: e.clientY,
          titleScale: Logic.clampTitleScale(frame.titleScale), moved: false, lastSent: 0,
        };
        e.preventDefault();
        return;
      }
    }
    const card = cardAt(e);
    if (resizeEl && card && !card.locked) {
      C.drag = {
        type: 'resize', card, start: p, dir: resizeEl.dataset.dir || 'se',
        x: card.x, y: card.y, w: card.w, h: card.h, moved: false,
      };
      e.preventDefault();
      return;
    }
    if (card) {
      if (e.target.closest('audio,.play-toggle')) return;
      if (e.shiftKey) {
        const next = new Set(C.selected);
        next.has(card.id) ? next.delete(card.id) : next.add(card.id);
        setSelected([...next]);
      } else if (!C.selected.has(card.id)) {
        setSelected(groupMembers(card).map(c => c.id));
      }
      const moving = [...C.selected].map(id => B.cards.get(id)).filter(c => c && !c.locked && !C.tempCards.has(c.id));
      // Alt+拖动复制一份
      if (e.altKey && moving.length) {
        copySelectedSilent();
        pasteCards({ x: Math.min(...moving.map(c => c.x)), y: Math.min(...moving.map(c => c.y)) });
      }
      const dragCards = [...C.selected].map(id => B.cards.get(id)).filter(c => c && !c.locked);
      C.drag = {
        type: 'move', start: p, moved: false, lastSent: 0,
        items: dragCards.map(c => ({ card: c, x: c.x, y: c.y })),
      };
      // 预缓存原文件，拖标题出软件时能立刻拖
      if (card.fileId) {
        const meta = B.metaOf(card);
        window.boundless.download({ url: B.fileUrl(card.fileId), fileId: card.fileId, fileName: meta.name || cardTitle(card), to: 'cache' }).catch(() => {});
      }
      return;
    }
    const frame = frameAt(e);
    if (frame && e.target.closest('.frame-title')) {
      setSelected([], frame.id);
      if (!frame.locked) {
        const inside = Logic.frameMembers(frame, [...B.cards.values()]).filter(c => !c.locked);
        C.drag = {
          type: 'frame-move', start: p, moved: false, lastSent: 0, frame,
          fx: frame.x, fy: frame.y,
          items: inside.map(c => ({ card: c, x: c.x, y: c.y })),
        };
      }
      return;
    }
    // 空白：点空白取消选中（选中框立刻消失）+ 框选
    if (!e.shiftKey) setSelected([]);
    C.drag = { type: 'marquee', startClient: { x: e.clientX, y: e.clientY }, start: p, additive: e.shiftKey, base: new Set(C.selected) };
  }
  function onPointerMove(e) {
    const hover = cardAt(e);
    const hoverId = hover ? hover.id : null;
    if (hoverId !== C.hoverCard) { C.hoverCard = hoverId; cullAndPlay(); }
    if (!C.drag) return;
    const p = toWorld(e.clientX, e.clientY);
    const d = C.drag;
    if (d.type === 'pan') {
      C.tx = d.tx + (e.clientX - d.startX);
      C.ty = d.ty + (e.clientY - d.startY);
      applyTransform();
    } else if (d.type === 'move' || d.type === 'frame-move') {
      const dx = p.x - d.start.x, dy = p.y - d.start.y;
      if (Math.abs(dx) + Math.abs(dy) > 1) d.moved = true;
      if (!d.moved) return;
      for (const it of d.items) {
        it.card.x = Math.round(it.x + dx); it.card.y = Math.round(it.y + dy);
        const el = C.els.get(it.card.id);
        if (el) { el.style.left = it.card.x + 'px'; el.style.top = it.card.y + 'px'; }
      }
      if (d.type === 'frame-move') {
        d.frame.x = Math.round(d.fx + dx); d.frame.y = Math.round(d.fy + dy);
        renderFrame(d.frame);
      }
      // 对齐虚线参照（不吸附，坐标照常跟手）
      const movingItems = d.type === 'frame-move' ? [d.frame] : d.items.map((it) => it.card);
      if (movingItems.length) {
        const exclude = new Set(d.items.map((it) => it.card.id));
        if (d.type === 'frame-move') exclude.add('f' + d.frame.id);
        drawGuides(bbox(movingItems), exclude);
      }
      positionSelToolbar();
      // 拖动中合并发送，不刷爆主机
      const now = Date.now();
      if (now - d.lastSent > 120) {
        d.lastSent = now;
        for (const it of d.items) B.wsSend({ t: 'op', canvasId: B.canvas.id, op: { kind: 'card.update', id: it.card.id, patch: { x: it.card.x, y: it.card.y } }, opId: uid() });
        if (d.type === 'frame-move') B.wsSend({ t: 'op', canvasId: B.canvas.id, op: { kind: 'frame.update', id: d.frame.id, patch: { x: d.frame.x, y: d.frame.y } }, opId: uid() });
      }
    } else if (d.type === 'resize') {
      // 横竖自由缩放：四边改单维、四角改双维，宽高独立；按住 Shift 四角锁比例
      const dx = p.x - d.start.x, dy = p.y - d.start.y;
      d.moved = true;
      const card = d.card;
      const dir = d.dir || 'se';
      let x = d.x, y = d.y, w = d.w, h = d.h;
      if (dir.includes('e')) w = d.w + dx;
      if (dir.includes('w')) { w = d.w - dx; x = d.x + dx; }
      if (dir.includes('s')) h = d.h + dy;
      if (dir.includes('n')) { h = d.h - dy; y = d.y + dy; }
      if (e.shiftKey && dir.length === 2) {
        const ratio = d.h / d.w;
        if (Math.abs(dx) >= Math.abs(dy)) h = w * ratio; else w = h / ratio;
        if (dir.includes('w')) x = d.x + d.w - w;
        if (dir.includes('n')) y = d.y + d.h - h;
      }
      if (w < 60) { if (dir.includes('w')) x -= (60 - w); w = 60; }
      if (h < 40) { if (dir.includes('n')) y -= (40 - h); h = 40; }
      card.x = Math.round(x); card.y = Math.round(y);
      card.w = Math.round(w); card.h = Math.round(h);
      const el = C.els.get(card.id);
      if (el) {
        el.style.left = card.x + 'px'; el.style.top = card.y + 'px';
        el.style.width = card.w + 'px'; el.style.height = card.h + 'px';
      }
      positionSelToolbar();
    } else if (d.type === 'frame-resize') {
      const dx = p.x - d.start.x, dy = p.y - d.start.y;
      d.moved = true;
      const r = Logic.resizeRect({ x: d.x, y: d.y, w: d.w, h: d.h }, d.dir, dx, dy, { minW: 120, minH: 80 });
      Object.assign(d.frame, r);
      renderFrame(d.frame);
      drawGuides(d.frame, new Set(['f' + d.frame.id]));
      positionSelToolbar();
      const now = Date.now();
      if (now - d.lastSent > 120) {
        d.lastSent = now;
        B.wsSend({ t: 'op', canvasId: B.canvas.id, op: { kind: 'frame.update', id: d.frame.id, patch: r }, opId: uid() });
      }
    } else if (d.type === 'frame-title-resize') {
      const dy = e.clientY - d.startClientY;
      d.moved = true;
      d.frame.titleScale = Logic.clampTitleScale(d.titleScale + dy / Math.max(C.scale, 0.2));
      renderFrame(d.frame);
      positionSelToolbar();
      const now = Date.now();
      if (now - d.lastSent > 120) {
        d.lastSent = now;
        B.wsSend({ t: 'op', canvasId: B.canvas.id, op: { kind: 'frame.update', id: d.frame.id, patch: { titleScale: d.frame.titleScale } }, opId: uid() });
      }
    } else if (d.type === 'marquee') {
      const r = vp().getBoundingClientRect();
      const x1 = Math.min(d.startClient.x, e.clientX) - r.left, y1 = Math.min(d.startClient.y, e.clientY) - r.top;
      const x2 = Math.max(d.startClient.x, e.clientX) - r.left, y2 = Math.max(d.startClient.y, e.clientY) - r.top;
      const mq = $('#marquee');
      mq.classList.remove('hidden');
      mq.style.left = x1 + 'px'; mq.style.top = y1 + 'px';
      mq.style.width = (x2 - x1) + 'px'; mq.style.height = (y2 - y1) + 'px';
      const a = d.start, b = p;
      const rect = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
      const hit = [...B.cards.values()].filter(c =>
        c.x < rect.x + rect.w && c.x + c.w > rect.x && c.y < rect.y + rect.h && c.y + c.h > rect.y).map(c => c.id);
      C.selected = d.additive ? new Set([...d.base, ...hit]) : new Set(hit);
      renderAll();
    }
  }
  function onPointerUp() {
    const d = C.drag;
    C.drag = null;
    clearGuides();
    vp().classList.remove('panning');
    if (!d) return;
    if (d.type === 'marquee') {
      $('#marquee').classList.add('hidden');
      broadcastSelect();
      positionSelToolbar();
    } else if ((d.type === 'move' || d.type === 'frame-move') && d.moved) {
      for (const it of d.items) {
        sendOp({ kind: 'card.update', id: it.card.id, patch: { x: it.card.x, y: it.card.y, updatedBy: B.me.id, updatedAt: Date.now() } },
          { kind: 'card.update', id: it.card.id, patch: { x: it.x, y: it.y } });
      }
      if (d.type === 'frame-move') {
        sendOp({ kind: 'frame.update', id: d.frame.id, patch: { x: d.frame.x, y: d.frame.y } },
          { kind: 'frame.update', id: d.frame.id, patch: { x: d.fx, y: d.fy } });
      }
      renderAll();
    } else if (d.type === 'frame-resize' && d.moved) {
      sendOp({ kind: 'frame.update', id: d.frame.id, patch: { x: d.frame.x, y: d.frame.y, w: d.frame.w, h: d.frame.h } },
        { kind: 'frame.update', id: d.frame.id, patch: { x: d.x, y: d.y, w: d.w, h: d.h } });
      renderAll();
    } else if (d.type === 'frame-title-resize' && d.moved) {
      sendOp({ kind: 'frame.update', id: d.frame.id, patch: { titleScale: d.frame.titleScale } },
        { kind: 'frame.update', id: d.frame.id, patch: { titleScale: d.titleScale } });
      renderAll();
    } else if (d.type === 'resize' && d.moved) {
      sendOp({ kind: 'card.update', id: d.card.id, patch: { x: d.card.x, y: d.card.y, w: d.card.w, h: d.card.h, updatedBy: B.me.id, updatedAt: Date.now() } },
        { kind: 'card.update', id: d.card.id, patch: { x: d.x, y: d.y, w: d.w, h: d.h } });
      renderAll();
    }
  }
  function onDblClick(e) {
    if (!B.canvas) return;
    const card = cardAt(e);
    if (card) {
      if (card.kind === 'note' || card.kind === 'text') { setSelected([card.id]); editCardText(card); }
      else previewCard(card);
      return;
    }
    const frame = frameAt(e);
    if (frame && e.target.closest('.frame-title')) { renameFrame(frame); return; }
    const p = toWorld(e.clientX, e.clientY);
    newCardMenu(e.clientX, e.clientY, p);
  }
  function newCardMenu(x, y, at) {
    B.showContextMenu(x, y, [
      { head: '新建' },
      { label: '上传图片 / 视频 / 音频 / 文档', fn: () => pickFiles(at) },
      { label: '上传整个文件夹', fn: () => { pendingPickAt = at; $('#folderPicker').click(); } },
      { label: '便签', kbd: 'N', fn: () => newNote(at, 'note') },
      { label: '文字', kbd: 'T', fn: () => newNote(at, 'text') },
      { label: '分组框', kbd: 'F', fn: () => newFrame(at) },
      ...(C.clipboard.length ? [{ label: '粘贴卡片', kbd: 'Ctrl+V', fn: () => pasteCards(at) }] : []),
    ]);
  }
  let pendingPickAt = null;
  function pickFiles(at) {
    pendingPickAt = at || null;
    $('#filePicker').click();
  }
  function onContextMenu(e) {
    e.preventDefault();
    if (!B.canvas) return;
    const card = cardAt(e);
    const frame = frameAt(e);
    if (card) {
      if (!C.selected.has(card.id)) setSelected(groupMembers(card).map(c => c.id));
      const cards = [...C.selected].map(id => B.cards.get(id)).filter(Boolean);
      const items = [];
      if (cards.length === 1) {
        items.push({ label: '全屏预览', fn: () => previewCard(card) });
        if (card.kind === 'doc') {
          items.push({ label: docModeOf(card) === 'fit' ? '切到翻页模式' : '切到全览模式',
            fn: () => patchCard(card, { docMode: docModeOf(card) === 'fit' ? 'page' : 'fit' }, true) });
        }
        if (card.kind === 'video') items.push({ label: '一起看（邀请同画布的人）', fn: () => inviteWatch(card) });
      }
      items.push(
        { label: cards.length > 1 ? `批量下载原文件（${cards.filter(c => c.fileId).length} 个）` : '下载原文件', fn: () => downloadCards(cards) },
        { label: '复制', kbd: 'Ctrl+C', fn: copySelected },
        { label: '复制一份', kbd: 'Ctrl+D', fn: duplicateSelected },
        { label: card.locked ? '解锁' : '锁定（防误拖）', fn: () => cards.forEach(c => patchCard(c, { locked: !c.locked }, true)) },
        { label: '移到其他画布…', fn: () => moveToCanvas(cards) },
        { sep: true },
        { label: '删除', kbd: 'Delete', danger: true, fn: deleteSelected },
      );
      B.showContextMenu(e.clientX, e.clientY, items);
    } else if (frame && e.target.closest('.frame-title')) {
      setSelected([], frame.id);
      B.showContextMenu(e.clientX, e.clientY, [
        { label: '改标题', fn: () => renameFrame(frame) },
        { label: '组框颜色…', fn: () => frameColorMenu(frame, 'color') },
        { label: '组名颜色…', fn: () => frameColorMenu(frame, 'titleColor') },
        { label: frame.locked ? '解锁分组框' : '锁定分组框', fn: () => patchFrame(frame, { locked: !frame.locked }, true) },
        { label: '删除分组框（卡片保留）', danger: true, fn: () => doOp({ kind: 'frame.delete', id: frame.id }, { kind: 'frame.add', frame }) },
      ]);
    } else {
      const p = toWorld(e.clientX, e.clientY);
      B.showContextMenu(e.clientX, e.clientY, [
        { label: '新建…', fn: () => newCardMenu(e.clientX, e.clientY, p) },
        { label: '看全板', kbd: 'Ctrl+0', fn: fitAll },
        { label: '添加位置书签', fn: () => addBookmark(p) },
        ...(C.clipboard.length ? [{ label: '粘贴卡片', kbd: 'Ctrl+V', fn: () => pasteCards(p) }] : []),
      ]);
    }
  }
  async function moveToCanvas(cards) {
    const targets = B.canvases.filter(c => !c.archived && (!B.canvas || c.id !== B.canvas.id));
    if (!targets.length) return B.toast('没有其他画布可移');
    const targetId = await B.askChoice('移到哪张画布', targets.map(c => ({ label: c.name, value: c.id })));
    if (!targetId) return;
    for (const card of cards) {
      const moved = Object.assign({}, card, { id: uid() });
      B.wsSend({ t: 'op', canvasId: targetId, op: { kind: 'card.add', card: moved }, opId: uid() });
      doOp({ kind: 'card.delete', id: card.id }, { kind: 'card.add', card });
    }
    setSelected([]);
    B.toast('已移到目标画布');
  }

  /* ---------- 书签 / 导出 / 小地图 ---------- */
  async function addBookmark(at) {
    const p = at || centerWorld();
    const name = await B.askText('书签名字', '', '比如：导演看这里');
    if (!name) return;
    const bookmark = { id: uid(), name, x: Math.round(p.x), y: Math.round(p.y), scale: C.scale, createdBy: B.me.id };
    doOp({ kind: 'bookmark.add', bookmark }, { kind: 'bookmark.delete', id: bookmark.id });
    B.toast('书签已添加，在顶栏「书签」里跳');
  }
  function bookmarkMenu(e) {
    const items = [{ head: '位置书签' },
      { label: '+ 把当前位置加为书签', fn: () => addBookmark(null) }];
    for (const b of B.bookmarks) {
      items.push({ label: b.name, fn: () => centerOn(b.x, b.y, b.scale || C.scale) });
    }
    if (B.bookmarks.length) {
      items.push({ sep: true }, { label: '删除书签…', fn: async () => {
        const id = await B.askChoice('删哪个书签', B.bookmarks.map(b => ({ label: b.name, value: b.id })));
        if (id) doOp({ kind: 'bookmark.delete', id }, null);
      } });
    }
    B.showContextMenu(e.clientX - 120, e.clientY + 14, items);
  }
  function exportMenu(e) {
    if (!B.canvas) return B.toast('先打开一张画布');
    B.showContextMenu(e.clientX - 160, e.clientY + 14, [
      { head: '整板导出' },
      { label: '打包原文件 ZIP', fn: async () => {
          const r = await window.boundless.download({
            url: `${B.apiBase()}/api/export/canvas/${encodeURIComponent(B.canvas.id)}.zip`,
            fileName: (B.canvas.name || '画布') + '.zip', to: 'download', progressId: 'export-zip',
          });
          B.toast(r.ok ? 'ZIP 已下载到下载文件夹' : '导出失败：' + r.error);
        } },
      { label: '导出板面 PNG 长图', fn: exportPNG },
    ]);
  }
  async function exportPNG() {
    const cards = [...B.cards.values()].filter(c => !C.tempCards.has(c.id));
    if (!cards.length) return B.toast('画布是空的');
    const box = bbox([...cards, ...B.frames.values()]);
    const pad = 60;
    const scale = Math.min(1, 6000 / Math.max(box.w, box.h));
    const cv = document.createElement('canvas');
    cv.width = Math.round((box.w + pad * 2) * scale);
    cv.height = Math.round((box.h + pad * 2) * scale);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#1a1b20'; ctx.fillRect(0, 0, cv.width, cv.height);
    const X = (x) => (x - box.x + pad) * scale, Y = (y) => (y - box.y + pad) * scale;
    for (const f of B.frames.values()) {
      ctx.strokeStyle = f.color || '#4f8cff'; ctx.lineWidth = 2;
      ctx.strokeRect(X(f.x), Y(f.y), f.w * scale, f.h * scale);
      ctx.fillStyle = f.titleColor || f.color || '#4f8cff';
      ctx.font = `${Math.max(12, Logic.clampTitleScale(f.titleScale) * scale)}px sans-serif`;
      ctx.fillText(f.title || '', X(f.x) + 6, Y(f.y) - 8);
    }
    for (const card of cards.sort((a, b) => (a.z || 0) - (b.z || 0))) {
      ctx.fillStyle = '#cfd0da'; ctx.font = `${Math.max(11, 13 * scale)}px sans-serif`;
      ctx.fillText(cardTitle(card), X(card.x), Y(card.y) - 7);
      if ((card.kind === 'image' || card.kind === 'video') && card.fileId && isPreviewable(card)) {
        try {
          const blob = await (await fetch(card.kind === 'video' ? B.thumbUrl(card.fileId) : B.fileUrl(card.fileId))).blob();
          const bmp = await createImageBitmap(blob);
          ctx.drawImage(bmp, X(card.x), Y(card.y), card.w * scale, card.h * scale);
          continue;
        } catch (e) { /* 画占位 */ }
      }
      ctx.fillStyle = card.kind === 'note' ? (card.color || '#3a3520') : '#26272f';
      ctx.fillRect(X(card.x), Y(card.y), card.w * scale, card.h * scale);
      if (card.text) {
        ctx.fillStyle = '#ececf1'; ctx.font = `${Math.max(12, 15 * scale)}px sans-serif`;
        ctx.fillText(card.text.slice(0, 40), X(card.x) + 10, Y(card.y) + 26);
      }
    }
    cv.toBlob(async (blob) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = (B.canvas.name || '画布') + '.png';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      B.toast('PNG 已导出到下载文件夹');
    }, 'image/png');
  }
  function drawMinimap() {
    const mm = $('#minimap');
    if (!mm || !B.canvas) return;
    const ctx = mm.getContext('2d');
    ctx.clearRect(0, 0, mm.width, mm.height);
    const items = [...B.cards.values(), ...B.frames.values()];
    if (!items.length) return;
    const box = bbox(items);
    const pad = 200;
    const sx = mm.width / (box.w + pad * 2), sy = mm.height / (box.h + pad * 2);
    const s = Math.min(sx, sy);
    const ox = (mm.width - box.w * s) / 2 - box.x * s;
    const oy = (mm.height - box.h * s) / 2 - box.y * s;
    mm._map = { s, ox, oy };
    for (const f of B.frames.values()) {
      ctx.strokeStyle = f.color || '#4f8cff';
      ctx.strokeRect(f.x * s + ox, f.y * s + oy, f.w * s, f.h * s);
    }
    for (const c of B.cards.values()) {
      ctx.fillStyle = C.selected.has(c.id) ? '#ffd93d' : '#8b8c9c';
      ctx.fillRect(c.x * s + ox, c.y * s + oy, Math.max(2, c.w * s), Math.max(2, c.h * s));
    }
    const vr = viewRect(0);
    ctx.strokeStyle = '#4f8cff'; ctx.lineWidth = 1.5;
    ctx.strokeRect(vr.x * s + ox, vr.y * s + oy, vr.w * s, vr.h * s);
  }
  function jumpToCard(cardId) {
    const card = B.cards.get(cardId);
    if (!card) return B.toast('这张卡片不在当前画布数据里');
    centerOn(card.x + card.w / 2, card.y + card.h / 2, Math.max(C.scale, 0.8));
    setSelected([card.id]);
    const el = C.els.get(cardId);
    if (el) { el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 2200); }
  }

  /* ---------- 键盘 ---------- */
  function isTyping(e) {
    return /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.target.isContentEditable;
  }
  function onKeyDown(e) {
    if (e.key === 'F11') { e.preventDefault(); B.toggleImmersive(); return; }
    if (e.key === 'Escape') {
      const overlayOpen = !$('#preview').classList.contains('hidden')
        || !$('#watchRoom').classList.contains('hidden')
        || !$('#modal').classList.contains('hidden')
        || !$('#drawer').classList.contains('hidden');
      closePreview(); B.closeModal(); B.hideContextMenu();
      $('#drawer').classList.add('hidden');
      if (!overlayOpen && B.immersive) B.setImmersive(false);
      return;
    }
    if (isTyping(e) || !B.canvas || $('#app').classList.contains('hidden')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.code === 'Space') { C.spaceDown = true; vp().classList.add('hand'); e.preventDefault(); return; }
    if (ctrl && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    else if (ctrl && e.key.toLowerCase() === 'a') { e.preventDefault(); setSelected([...B.cards.keys()]); }
    else if (ctrl && e.key.toLowerCase() === 'c') { copySelected(); }
    else if (ctrl && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSelected(); }
    else if (ctrl && e.key.toLowerCase() === 'g') {
      e.preventDefault();
      const cards = [...C.selected].map(id => B.cards.get(id)).filter(Boolean);
      if (e.shiftKey) cards.forEach(c => patchCard(c, { groupId: null }, true));
      else if (cards.length > 1) {
        const gid = uid();
        cards.forEach(c => patchCard(c, { groupId: gid }, true));
        B.toast('已打组，拖一张整组一起动；Ctrl+Shift+G 解组');
      }
    }
    else if (ctrl && (e.key === '=' || e.key === '+')) { e.preventDefault(); zoomCenter(1.2); }
    else if (ctrl && e.key === '-') { e.preventDefault(); zoomCenter(1 / 1.2); }
    else if (ctrl && e.key === '0') { e.preventDefault(); fitAll(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { deleteSelected(); }
    else if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      const step = e.shiftKey ? 20 : 2;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      for (const id of C.selected) {
        const c = B.cards.get(id);
        if (c && !c.locked) patchCard(c, { x: c.x + dx, y: c.y + dy }, true);
      }
    }
    else if (!ctrl) {
      const k = e.key.toLowerCase();
      if (k === 'v') setTool('select');
      else if (k === 'h') setTool('hand');
      else if (k === 'n') newNote(null, 'note');
      else if (k === 't') newNote(null, 'text');
      else if (k === 'f') newFrame(null);
      else if (e.key === '?') $('#btnHelp').click();
    }
  }
  function setTool(tool) {
    C.tool = tool;
    $$('#toolbar button').forEach(b => b.classList.toggle('on', b.dataset.tool === tool));
    vp().classList.toggle('hand', tool === 'hand');
  }

  /* ---------- 初始化 ---------- */
  function init() {
    const el = vp();
    el.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    document.addEventListener('visibilitychange', () => cullAndPlay());
    el.addEventListener('dblclick', onDblClick);
    el.addEventListener('contextmenu', onContextMenu);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (!B.canvas) return;
      if (e.shiftKey && !e.ctrlKey) { C.tx -= e.deltaY; applyTransform(); return; }
      // 滚轮与 Ctrl+滚轮都缩放（以光标为中心），照顾 LibTV 习惯
      zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.0022 : 0.0012)));
    }, { passive: false });
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', (e) => {
      if (e.code === 'Space') { C.spaceDown = false; if (C.tool !== 'hand') vp().classList.remove('hand'); }
    });
    // 拖文件 / 资产进画布
    el.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    el.addEventListener('drop', async (e) => {
      e.preventDefault();
      if (!B.canvas) return;
      const at = toWorld(e.clientX, e.clientY);
      const assetJson = e.dataTransfer.getData('application/x-boundless-asset');
      if (assetJson) {
        try { addAssetCard(JSON.parse(assetJson), at); } catch (err) {}
        return;
      }
      const files = await collectDroppedFiles(e.dataTransfer);
      if (files.length) uploadFilesToCanvas(files, at);
    });
    // Ctrl+V 粘贴图片 / 卡片
    document.addEventListener('paste', (e) => {
      if (!B.canvas || isTyping(e)) return;
      const files = [...(e.clipboardData.files || [])];
      if (files.length) {
        e.preventDefault();
        const named = files.map((f, i) => f.name && f.name !== 'image.png' ? f
          : new File([f], `粘贴图片-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}-${i + 1}.png`, { type: f.type }));
        uploadFilesToCanvas(named, centerWorld());
        return;
      }
      if (C.clipboard.length) { e.preventDefault(); pasteCards(centerWorld()); }
    });
    $('#filePicker').onchange = (e) => {
      if (e.target.files.length) uploadFilesToCanvas([...e.target.files], pendingPickAt || centerWorld());
      e.target.value = ''; pendingPickAt = null;
    };
    $('#folderPicker').onchange = (e) => {
      if (e.target.files.length) uploadFilesToCanvas([...e.target.files], pendingPickAt || centerWorld());
      e.target.value = ''; pendingPickAt = null;
    };
    $$('#toolbar button').forEach(b => b.onclick = () => {
      const tool = b.dataset.tool;
      if (tool === 'add') {
        const r = b.getBoundingClientRect();
        newCardMenu(r.left, r.top - 10, centerWorld());
      } else if (tool === 'upload') pickFiles(null);
      else if (tool === 'note') newNote(null, 'note');
      else if (tool === 'text') newNote(null, 'text');
      else if (tool === 'frame') newFrame(null);
      else if (tool === 'fullscreen') B.toggleImmersive();
      else setTool(tool);
    });
    $('#zoomIn').onclick = () => zoomCenter(1.2);
    $('#zoomOut').onclick = () => zoomCenter(1 / 1.2);
    $('#zoomPct').onclick = fitAll;
    $('#minimap').onclick = (e) => {
      const mm = $('#minimap');
      if (!mm._map) return;
      const r = mm.getBoundingClientRect();
      const wx = (e.clientX - r.left - mm._map.ox) / mm._map.s;
      const wy = (e.clientY - r.top - mm._map.oy) / mm._map.s;
      centerOn(wx, wy);
    };
    window.addEventListener('resize', applyTransform);
  }

  window.Canvas = {
    init,
    cullAndPlay,
    onCanvasChanged(preserveView) {
      if (!preserveView) { C.selected.clear(); C.selectedFrame = null; C.undoStack = []; }
      for (const el of C.els.values()) {
        el.querySelectorAll('video,audio').forEach(v => {
          try { v.pause(); v.removeAttribute('src'); v.load(); } catch (_) {}
        });
        el.remove();
      }
      C.els.clear();
      C.playingVideos.clear();
      C.fullQueue = []; C.fullQueued.clear();
      for (const el of C.frameEls.values()) el.remove();
      C.frameEls.clear();
      renderAll();
      if (!preserveView) fitAll();
    },
    applyRemoteOp(op) { applyOpLocal(op); },
    renderRemoteSelects,
    addAssetCard,
    jumpToCard,
    bookmarkMenu,
    exportMenu,
    onDownloadProgress() { /* 进度在下载完成提示里汇总，单个进度不刷屏 */ },
  };
})();
