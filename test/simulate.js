'use strict';
// Boundless 服务端自动化测试 + 压力模拟：node test/simulate.js 直接跑。
// 覆盖房间隔离、上传去重、回收站、选中在场、一起看、身份清理，
// 以及 50 画布 × 4 人 = 200 连接的压力模拟（独立子进程跑主机，量真实 RSS）。
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { createHost } = require('../src/server');
const { WSClient } = require('../src/ws-client');
const { initials } = require('../src/pinyin');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 轮询等条件成立（CI 慢机器上固定 sleep 不够、即时快照会误报）；
// 超时返回 false，断言照样会失败——等的是回收完成，不是放宽标准。
async function waitUntil(pred, timeoutMs = 15000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await pred()) return true;
    if (Date.now() >= deadline) return false;
    await sleep(intervalMs);
  }
}
// 清理临时目录：Windows 上杀毒/句柄释放慢会 EBUSY，重试后仍失败只警告，
// 不让清理问题掩盖测试本身的结论。
function rmTempDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (err) {
    console.log(`  警告：临时目录清理失败（不影响测试结论）${dir}: ${err.message}`);
  }
}
let passCount = 0;
let failCount = 0;
function check(name, cond, detail) {
  if (cond) {
    passCount++;
    console.log(`  PASS ${name}${detail ? `（${detail}）` : ''}`);
  } else {
    failCount++;
    console.log(`  FAIL ${name}${detail ? `（${detail}）` : ''}`);
  }
}
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// 带消息日志与等待能力的测试客户端
class TestClient {
  constructor(ws, member) {
    this.ws = ws;
    this.member = member;
    this.messages = [];
    this.waiters = [];
    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data); } catch (_) { return; }
      this.messages.push(msg);
      this.waiters = this.waiters.filter((w) => {
        if (w.pred(msg)) {
          clearTimeout(w.timer);
          w.resolve(msg);
          return false;
        }
        return true;
      });
    });
  }
  send(obj) { this.ws.send(obj); }
  waitFor(pred, desc, timeout = 15000) {
    const found = this.messages.find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const waiter = { pred, resolve, timer: null };
      waiter.timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error(`等待超时：${desc}`));
      }, timeout);
      this.waiters.push(waiter);
    });
  }
  count(pred) { return this.messages.filter(pred).length; }
  clear() { this.messages = []; }
  close() { this.ws.close(); }
}

function makeApi(base) {
  return {
    async get(p) {
      const r = await fetch(base + p);
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    async post(p, body) {
      const r = await fetch(base + p, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    async upload(name, memberId, data) {
      const q = new URLSearchParams({ name, memberId, hash: sha256(data) });
      const r = await fetch(`${base}/api/upload?${q}`, { method: 'PUT', body: data });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
  };
}

async function connectClient(port, member, canvasId) {
  const ws = await WSClient.connect(`ws://127.0.0.1:${port}/`);
  const client = new TestClient(ws, member);
  client.send({ t: 'hello', memberId: member.id, canvasId });
  await client.waitFor((m) => m.t === 'welcome', 'welcome');
  if (canvasId) await client.waitFor((m) => m.t === 'canvas' && m.canvas.id === canvasId, 'canvas 全量');
  return client;
}

async function main() {
  const startedAt = Date.now();
  console.log('== Boundless 服务端测试 ==');
  check('拼音首字母 示例资产->slzc', initials('示例资产') === 'slzc', initials('示例资产'));

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'boundless-test-'));
  const host = createHost({
    dataDir, spaceName: '测试空间', hostName: '测试主机', port: 0, discovery: false,
  });
  await host.start();
  const base = `http://127.0.0.1:${host.port}`;
  const api = makeApi(base);
  console.log(`主机已启动 port=${host.port} dataDir=${dataDir}`);

  try {
    // ---------- 1. 加入 + 房间隔离 ----------
    console.log('\n[1] 加入与房间隔离');
    const joinA = (await api.post('/api/join', { name: '甲' })).body.member;
    const joinB = (await api.post('/api/join', { name: '乙' })).body.member;
    const joinC = (await api.post('/api/join', { name: '丙' })).body.member;
    const dup = (await api.post('/api/join', { name: '甲' })).body.member;
    check('首位成员是空间管理员', joinA.isSpaceAdmin === true);
    check('重名自动加后缀', dup.name === '甲2', dup.name);
    const oldVersion = await api.post('/api/join', { name: '旧版', version: '0.9.0' });
    check('主版本不同拒绝加入', oldVersion.status === 400 && /版本太旧/.test(oldVersion.body.error));

    const canvas1 = (await api.post('/api/canvases', { name: '画布一', memberId: joinA.id })).body;
    const canvas2 = (await api.post('/api/canvases', { name: '画布二', memberId: joinA.id })).body;
    const clientA = await connectClient(host.port, joinA, canvas1.id);
    const clientB = await connectClient(host.port, joinB, canvas1.id);
    const clientC = await connectClient(host.port, joinC, canvas2.id);
    clientA.clear(); clientB.clear(); clientC.clear();

    const cardId = 'card_test_1';
    clientA.send({
      t: 'op', canvasId: canvas1.id, opId: 'add-1',
      op: { kind: 'card.add', card: { id: cardId, kind: 'note', text: '测试卡', x: 10, y: 10, w: 200, h: 120 } },
    });
    const addMsg = await clientB.waitFor(
      (m) => m.t === 'op' && m.op.kind === 'card.add' && m.op.card.id === cardId, 'B 收到 card.add');
    check('同画布 B 收到 A 的 card.add', !!addMsg && addMsg.actorId === joinA.id);
    clientA.send({
      t: 'op', canvasId: canvas1.id, opId: 'move-1',
      op: { kind: 'card.update', id: cardId, patch: { x: 500, y: 300 } },
    });
    const moveMsg = await clientB.waitFor(
      (m) => m.t === 'op' && m.op.kind === 'card.update' && m.opId === 'move-1', 'B 收到挪卡');
    check('同画布 B 收到 A 挪卡片', moveMsg.op.patch.x === 500 && moveMsg.op.patch.y === 300);
    await sleep(400);
    check('异画布 C 收不到画布一的 op（房间隔离）',
      clientC.count((m) => m.t === 'op') === 0,
      `C 收到 op 数=${clientC.count((m) => m.t === 'op')}`);
    const canvasNow = (await api.get(`/api/canvas/${canvas1.id}`)).body;
    const savedCard = canvasNow.cards.find((c) => c.id === cardId);
    check('op 已落盘', !!savedCard && savedCard.x === 500);

    // ---------- 2. 上传 / 下载 / 去重 / Range ----------
    console.log('\n[2] 上传下载与去重');
    const fileData = Buffer.alloc(256 * 1024);
    for (let i = 0; i < fileData.length; i++) fileData[i] = (i * 31 + 7) % 251;
    const up1 = await api.upload('场景图.png', joinA.id, fileData);
    check('上传成功且 kind/previewable 正确',
      up1.status === 200 && up1.body.kind === 'image' && up1.body.previewable === true,
      `fileId=${up1.body.fileId}`);
    check('meta 存上传者名字快照', up1.body.uploaderName === '甲');
    const dlRes = await fetch(`${base}/files/${up1.body.fileId}?download=1`);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    check('下载校验 sha256 一致', sha256(dlBuf) === sha256(fileData));
    check('下载带原文件名', /filename\*=UTF-8''/.test(dlRes.headers.get('content-disposition') || ''));
    const up2 = await api.upload('场景图副本.png', joinB.id, fileData);
    check('同文件再传去重（同一 fileId）',
      up2.body.fileId === up1.body.fileId && up2.body.deduped === true);
    const exists = await api.get(`/api/file-exists?hash=${sha256(fileData)}`);
    check('file-exists 命中', exists.body.exists === true && exists.body.fileId === up1.body.fileId);
    const rangeRes = await fetch(`${base}/files/${up1.body.fileId}`, {
      headers: { Range: 'bytes=100-199' },
    });
    const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
    check('Range 分段下载正确',
      rangeRes.status === 206 && rangeBuf.equals(fileData.subarray(100, 200)));
    const heic = await api.upload('照片.heic', joinA.id, Buffer.from('heic-bytes'));
    check('heic 标仅下载', heic.body.kind === 'image' && heic.body.previewable === false);
    const mov = await api.upload('片段.mov', joinA.id, Buffer.from('mov-bytes'));
    check('mov 标仅下载', mov.body.kind === 'video' && mov.body.previewable === false);

    // 头像绑定：成员视图带 avatarExt/avatarKind（视频头像靠它选 <video>，缺了就破图）
    const avatarUp = await api.upload('头像.mp4', joinA.id, Buffer.from('mp4-avatar-bytes'));
    const avatarSet = await api.post('/api/member/update',
      { memberId: joinA.id, avatarFileId: avatarUp.body.fileId });
    check('头像绑定返回 avatarExt/avatarKind',
      avatarSet.body.member.avatarExt === '.mp4' && avatarSet.body.member.avatarKind === 'video',
      `ext=${avatarSet.body.member.avatarExt} kind=${avatarSet.body.member.avatarKind}`);
    const membersNow = (await api.get('/api/members')).body;
    const memberA = membersNow.find((m) => m.id === joinA.id);
    check('成员列表同步 avatarExt/avatarKind',
      memberA.avatarExt === '.mp4' && memberA.avatarKind === 'video');
    const staleAvatar = await api.post('/api/member/update',
      { memberId: joinA.id, avatarFileId: 'file_not_exist' });
    check('失效头像文件自动解绑不留破图', staleAvatar.body.member.avatarFileId === null);
    // 渲染层静态断言：头像不破图、清晰度阈值换原图、限并发
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
    const canvasJs = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'canvas.js'), 'utf8');
    const styleCss = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'style.css'), 'utf8');
    check('头像 span 是 inline-block 且居中裁切',
      /\.avatar \{ display: inline-block/.test(styleCss) && /object-position: center/.test(styleCss));
    check('头像媒体失败有兜底不留破图', appJs.includes('avatarMediaError'));
    check('分档换原图（按缩略图真实像素+屏幕尺寸含 DPR）',
      canvasJs.includes('naturalWidth') && canvasJs.includes('devicePixelRatio') &&
      canvasJs.includes('needsFullImage'));
    check('原图加载限并发 2 且停稳再换',
      canvasJs.includes('C.fullActive < 2') && canvasJs.includes('lastTransformAt'));
    check('缩小释放回缩略图', canvasJs.includes('releaseFullImage'));
    check('视频卡默认不自动播（preload=none+点击开关）',
      canvasJs.includes('preload="none"') && canvasJs.includes('play-toggle') &&
      canvasJs.includes('playingVideos') && !canvasJs.includes('playing < 6'));
    check('卡片八向自由缩放（四边四角+宽高独立同步）',
      canvasJs.includes("['nw','n','ne','e','se','s','sw','w']") &&
      canvasJs.includes('patch: { x: d.card.x, y: d.card.y, w: d.card.w, h: d.card.h') &&
      styleCss.includes('.rh-n') && styleCss.includes('.rh-w'));
    check('头像媒体绝对定位铺满圆圈（不只显示一角）',
      /\.avatar svg, \.avatar img, \.avatar video \{ position: absolute; inset: 0/.test(styleCss));

    // ---------- 3. 删除进回收站并恢复 ----------
    console.log('\n[3] 回收站');
    clientB.clear();
    clientA.send({ t: 'op', canvasId: canvas1.id, opId: 'del-1', op: { kind: 'card.delete', id: cardId } });
    await clientB.waitFor((m) => m.t === 'op' && m.op.kind === 'card.delete', 'B 收到删卡');
    const trashList = (await api.get('/api/trash')).body;
    const trashEntry = trashList.find((t) => t.kind === 'card' && t.card.id === cardId);
    check('删除卡片进入回收站', !!trashEntry);
    const afterDelete = (await api.get(`/api/canvas/${canvas1.id}`)).body;
    check('画布里卡片已消失', !afterDelete.cards.some((c) => c.id === cardId));
    clientB.clear();
    const restore = await api.post('/api/trash/restore', { id: trashEntry.id, actorId: joinA.id });
    check('回收站恢复成功', restore.status === 200 && restore.body.ok === true);
    await clientB.waitFor(
      (m) => m.t === 'op' && m.op.kind === 'card.add' && m.op.card.id === cardId, 'B 收到恢复广播');
    const afterRestore = (await api.get(`/api/canvas/${canvas1.id}`)).body;
    check('恢复后卡片回到画布', afterRestore.cards.some((c) => c.id === cardId));

    // 一键清空：非空间管理员拒绝，空间管理员可清空
    clientA.send({
      t: 'op', canvasId: canvas1.id, opId: 'add-trash-1',
      op: { kind: 'card.add', card: { id: 'card_trash_1', kind: 'note', text: '待清空', x: 0, y: 0, w: 200, h: 120 } },
    });
    await clientB.waitFor(
      (m) => m.t === 'op' && m.op.kind === 'card.add' && m.op.card.id === 'card_trash_1',
      'B 收到待清空卡');
    clientA.send({ t: 'op', canvasId: canvas1.id, opId: 'del-trash-1', op: { kind: 'card.delete', id: 'card_trash_1' } });
    let clearEntry = null;
    await waitUntil(async () => {
      const trashBeforeClear = (await api.get('/api/trash')).body;
      clearEntry = trashBeforeClear.find((t) => t.kind === 'card' && t.card.id === 'card_trash_1');
      return !!clearEntry;
    }, 10000);
    check('待清空卡片已进回收站', !!clearEntry);
    const purgeByOther = await api.post('/api/trash/purge', { id: clearEntry.id, actorId: joinB.id });
    check('非管理员不能彻底删除别人删的项', purgeByOther.status === 403, `status=${purgeByOther.status}`);
    const clearByOther = await api.post('/api/trash/purge', { actorId: joinB.id });
    check('非空间管理员不能一键清空回收站', clearByOther.status === 403, `status=${clearByOther.status}`);
    const clearByAdmin = await api.post('/api/trash/purge', { actorId: joinA.id });
    check('空间管理员一键清空回收站', clearByAdmin.status === 200 && clearByAdmin.body.purged >= 1,
      `purged=${clearByAdmin.body && clearByAdmin.body.purged}`);
    const trashAfterClear = (await api.get('/api/trash')).body;
    check('清空后回收站为空', Array.isArray(trashAfterClear) && trashAfterClear.length === 0);

    // ---------- 4. select 在场 ----------
    console.log('\n[4] select 在场（颜色+名字选中框）');
    clientB.clear(); clientC.clear();
    clientA.send({ t: 'select', canvasId: canvas1.id, cardIds: [cardId] });
    const selectMsg = await clientB.waitFor(
      (m) => m.t === 'select' && m.memberId === joinA.id && m.cardIds.includes(cardId), 'B 收到 select');
    check('同房间收到 select', !!selectMsg && selectMsg.member && selectMsg.member.name === '甲');
    await sleep(300);
    check('异房间收不到 select', clientC.count((m) => m.t === 'select') === 0);
    clientA.send({ t: 'select', canvasId: canvas1.id, cardIds: [] });
    await clientB.waitFor(
      (m) => m.t === 'select' && m.memberId === joinA.id && m.cardIds.length === 0, 'B 收到取消选中');
    check('取消选中同步消失', true);

    // ---------- 5. 一起看 ----------
    console.log('\n[5] 一起看（watch）');
    const videoData = Buffer.from('fake-mp4-'.repeat(2000));
    const videoMeta = (await api.upload('样片.mp4', joinA.id, videoData)).body;
    const videoCardId = 'card_video_1';
    clientA.send({
      t: 'op', canvasId: canvas1.id, opId: 'add-video',
      op: { kind: 'card.add', card: { id: videoCardId, kind: 'video', fileId: videoMeta.fileId, x: 0, y: 400, w: 480, h: 270 } },
    });
    await clientB.waitFor((m) => m.t === 'op' && m.op.card && m.op.card.id === videoCardId, 'B 收到视频卡');
    clientA.clear(); clientB.clear(); clientC.clear();
    clientA.send({ t: 'watch.invite', canvasId: canvas1.id, cardId: videoCardId });
    const invited = await clientB.waitFor((m) => m.t === 'watch.invited', 'B 收到看片邀请');
    check('同画布在线者收到邀请', invited.fromMemberId === joinA.id && invited.fileId === videoMeta.fileId);
    const hostRoom = await clientA.waitFor((m) => m.t === 'watch.room', '房主拿到房间');
    check('发起人是房主', hostRoom.room.hostId === joinA.id);
    await sleep(300);
    check('异画布 C 没收到邀请', clientC.count((m) => m.t === 'watch.invited') === 0);
    clientB.send({ t: 'watch.join', roomId: invited.roomId });
    const joinedRoom = await clientB.waitFor(
      (m) => m.t === 'watch.room' && m.room.members.includes(joinB.id), 'B 加入房间');
    check('第二人加入房间', joinedRoom.room.members.length === 2);
    clientB.clear();
    clientA.send({ t: 'watch.state', roomId: invited.roomId, playing: true, time: 12.5, rate: 1 });
    const stateMsg = await clientB.waitFor(
      (m) => m.t === 'watch.room' && m.room.playing === true && m.room.time === 12.5, 'B 同步到播放状态');
    check('房主 state 同步到成员', !!stateMsg);
    // 迟到加入拿到当前状态
    clientC.send({ t: 'watch.join', roomId: invited.roomId });
    const lateRoom = await clientC.waitFor(
      (m) => m.t === 'watch.room' && m.room.members.includes(joinC.id), 'C 迟到加入');
    check('迟到加入拿到当前进度', lateRoom.room.playing === true && lateRoom.room.time === 12.5);
    // 房主退出移交
    clientB.clear();
    clientA.send({ t: 'watch.leave' });
    const handover = await clientB.waitFor(
      (m) => m.t === 'watch.room' && m.room.hostId === joinB.id, '房主移交');
    check('房主退出移交下一人', !!handover && !handover.room.members.includes(joinA.id));
    clientC.clear();
    clientB.send({ t: 'watch.state', roomId: invited.roomId, playing: false, time: 20, rate: 1 });
    await clientC.waitFor(
      (m) => m.t === 'watch.room' && m.room.time === 20 && m.room.playing === false, '新房主同步状态');
    check('新房主可控制进度', true);

    // 搜索（拼音首字母）顺带验证
    await api.post('/api/assets', { fileId: up1.body.fileId, name: '示例资产', memberId: joinA.id });
    const search = (await api.get('/api/search?q=slzc')).body;
    check('搜索支持拼音首字母 slzc', search.assets.some((a) => a.name === '示例资产'));

    clientA.close(); clientB.close(); clientC.close();
    await sleep(200);

    // ---------- 7. 身份清理 ----------
    console.log('\n[7] 身份清理（30 天规则）');
    const oldMember = (await api.post('/api/join', { name: '老成员' })).body.member;
    const removed = await host.cleanupMembers(Date.now() + 31 * 24 * 3600 * 1000);
    check('31 天未上线成员被清理', removed.includes(oldMember.id));
    check('空间管理员豁免清理', !removed.includes(joinA.id));
    const membersAfter = (await api.get('/api/members')).body;
    check('清理后成员表无老成员、管理员仍在',
      !membersAfter.some((m) => m.id === oldMember.id) &&
      membersAfter.some((m) => m.id === joinA.id));
    const fresh = (await api.post('/api/join', { name: '新成员' })).body.member;
    const removed2 = await host.cleanupMembers(Date.now());
    check('刚上线成员不被清理', !removed2.includes(fresh.id));

    // ---------- 8. 媒体流压力：并发+中途断开不漏句柄（EMFILE 回归） ----------
    console.log('\n[8] 媒体流压力与句柄回收');
    const bigData = Buffer.alloc(8 * 1024 * 1024, 0x5a);
    const bigUp = await api.upload('大视频.mp4', joinA.id, bigData);
    const bigId = bigUp.body.fileId;
    const thumbPut = await fetch(`${base}/api/thumb/${bigId}`, {
      method: 'PUT', body: Buffer.alloc(64 * 1024, 0xff),
    });
    check('缩略图上传成功', thumbPut.status === 200);
    const thumbGet = await fetch(`${base}/thumbs/${bigId}.jpg`);
    check('缩略图下载正确', thumbGet.status === 200 &&
      (await thumbGet.arrayBuffer()).byteLength === 64 * 1024);
    const trav = await fetch(`${base}/thumbs/..%5C..%5Cspace.json.jpg`);
    check('缩略图路径穿越被拒', trav.status === 404, `status=${trav.status}`);
    const headRes = await fetch(`${base}/files/${bigId}`, { method: 'HEAD' });
    check('HEAD 不开流且带长度', headRes.status === 200 &&
      Number(headRes.headers.get('content-length')) === bigData.length);
    const suffix = await fetch(`${base}/files/${bigId}`, { headers: { Range: 'bytes=-100' } });
    check('后缀 Range 正确', suffix.status === 206 &&
      (await suffix.arrayBuffer()).byteLength === 100);
    const badRange = await fetch(`${base}/files/${bigId}`, {
      headers: { Range: `bytes=${bigData.length + 10}-` },
    });
    check('越界 Range 回 416', badRange.status === 416);
    const etag = headRes.headers.get('etag');
    const notMod = await fetch(`${base}/files/${bigId}`, { headers: { 'If-None-Match': etag } });
    check('ETag 命中回 304 省流量', !!etag && notMod.status === 304);

    const fdCount = () => {
      try { return fs.readdirSync('/proc/self/fd').length; } catch (_) { return -1; }
    };
    await sleep(300);
    const fdBefore = fdCount();
    // 300 个并发请求：一半 Range 拉大文件、一半缩略图；一半中途 abort
    const jobs = [];
    for (let i = 0; i < 300; i++) {
      const ctrl = new AbortController();
      const url = i % 2 ? `${base}/thumbs/${bigId}.jpg` : `${base}/files/${bigId}`;
      const opts = { signal: ctrl.signal, headers: { Connection: 'close' } };
      if (!(i % 2)) opts.headers.Range = `bytes=${(i * 977) % (bigData.length - 1000)}-`;
      const job = fetch(url, opts)
        .then(async (r) => { await r.arrayBuffer().catch(() => {}); return r.status; })
        .catch(() => 0);
      if (i % 2 === 0) setTimeout(() => ctrl.abort(), 5 + (i % 40));
      jobs.push(job);
    }
    const statuses = await Promise.all(jobs);
    // 客户端 abort 后服务端回收是异步的：等流闸门排空 + fd 回落再断言。
    // （旧写法靠 fd 轮询顺带等待，Windows 无 /proc 时轮询直接跳过，
    // 拿即时快照断言 active===0，慢机器上必误报。真泄漏会在这里超时。）
    const drainStart = Date.now();
    const drained = await waitUntil(() => {
      const s = host.streamStats;
      const fdOk = fdBefore < 0 || fdCount() <= fdBefore + 12;
      return s.active === 0 && s.queued === 0 && fdOk;
    }, 20000, 100);
    const drainMs = Date.now() - drainStart;
    const stats = host.streamStats;
    const fdAfter = fdCount();
    check('300 并发媒体请求无 5xx（503 排队溢出除外）',
      statuses.every((st) => st === 0 || st === 200 || st === 206 || st === 503),
      `200/206=${statuses.filter((x) => x === 200 || x === 206).length} abort=${statuses.filter((x) => x === 0).length} 503=${statuses.filter((x) => x === 503).length}`);
    check('文件流并发有上限且全部回收', drained && stats.active === 0 && stats.queued === 0 && stats.max === 24,
      `active=${stats.active} queued=${stats.queued} max=${stats.max} 排空耗时=${drainMs}ms`);
    if (fdBefore >= 0 && fdAfter >= 0) {
      check('句柄数回落到基线附近（不漏 fd）', fdAfter <= fdBefore + 12,
        `fd ${fdBefore} -> ${fdAfter}`);
    }
    const alive = await api.get('/api/info');
    check('压力后服务端仍正常响应', alive.status === 200);

    // 导出中途断开不挂起
    const expCtrl = new AbortController();
    const expJob = fetch(`${base}/api/export/canvas/${canvas1.id}.zip`, { signal: expCtrl.signal })
      .then(async (r) => { await r.arrayBuffer().catch(() => {}); return r.status; })
      .catch(() => 0);
    setTimeout(() => expCtrl.abort(), 30);
    await expJob;
    const exportDrained = await waitUntil(
      () => host.streamStats.active === 0 && host.streamStats.queued === 0, 10000, 100);
    const alive2 = await api.get('/api/info');
    check('导出中途断开后服务端无挂起', alive2.status === 200 && exportDrained);
  } finally {
    await host.stop();
  }

  // ---------- 6. 压力模拟 ----------
  console.log('\n[6] 压力模拟：50 画布 × 4 人 = 200 连接');
  await pressureTest();

  console.log(`\n== 结果：PASS ${passCount} / FAIL ${failCount}，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s ==`);
  rmTempDir(dataDir);
  process.exit(failCount ? 1 : 0);
}

async function pressureTest() {
  const CANVASES = 50;
  const PER_CANVAS = 4;
  const DURATION_MS = Number(process.env.BOUNDLESS_PRESSURE_MS) || 5000;
  const INTERVAL_MS = 100;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'boundless-pressure-'));
  // 独立子进程跑主机，量到的是服务端进程自己的 RSS
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: {
      ...process.env,
      BOUNDLESS_DATA_DIR: dataDir,
      BOUNDLESS_PORT: '0',
      BOUNDLESS_DISCOVERY: '0',
      BOUNDLESS_SPACE_NAME: '压力测试空间',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let childLog = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`主机子进程启动超时：${childLog}`)), 15000);
    child.stdout.on('data', (d) => {
      childLog += d.toString();
      const m = childLog.match(/端口 (\d+)/);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
    child.stderr.on('data', (d) => { childLog += d.toString(); });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`主机子进程提前退出 code=${code}：${childLog}`));
    });
  });
  const base = `http://127.0.0.1:${port}`;
  const api = makeApi(base);
  console.log(`  主机子进程 pid=${child.pid} port=${port}`);

  const readRss = () => {
    try {
      const status = fs.readFileSync(`/proc/${child.pid}/status`, 'utf8');
      const m = status.match(/VmRSS:\s*(\d+)\s*kB/);
      if (m) return Number(m[1]) * 1024;
    } catch (_) {}
    return null;
  };

  try {
    // 建 50 张画布 + 200 个成员（分批并发）
    const admin = (await api.post('/api/join', { name: '压力管理员' })).body.member;
    const canvasIds = [];
    for (let i = 0; i < CANVASES; i++) {
      const c = (await api.post('/api/canvases', { name: `压力画布${i + 1}`, memberId: admin.id })).body;
      canvasIds.push(c.id);
    }
    const members = [];
    for (let i = 0; i < CANVASES * PER_CANVAS; i += 25) {
      const batch = await Promise.all(
        Array.from({ length: Math.min(25, CANVASES * PER_CANVAS - i) }, (_, k) =>
          api.post('/api/join', { name: `成员${i + k + 1}` }).then((r) => r.body.member))
      );
      members.push(...batch);
    }
    check('200 成员加入', members.length === 200);

    // 200 个 WS 连接分批建立并进入各自画布
    const clients = [];
    const stats = { sent: 0, received: 0, latencies: [] };
    for (let i = 0; i < members.length; i += 50) {
      const batch = await Promise.all(members.slice(i, i + 50).map(async (member, k) => {
        const idx = i + k;
        const canvasId = canvasIds[Math.floor(idx / PER_CANVAS)];
        const ws = await WSClient.connect(`ws://127.0.0.1:${port}/`);
        const client = { ws, member, canvasId, idx, cardId: `card_p_${idx}` };
        ws.on('message', (data) => {
          let msg;
          try { msg = JSON.parse(data); } catch (_) { return; }
          if (msg.t === 'op' && typeof msg.opId === 'string' && msg.opId.startsWith('p-')) {
            stats.received++;
            const sentAt = Number(msg.opId.split('-')[2]);
            if (sentAt) stats.latencies.push(Date.now() - sentAt);
          }
        });
        ws.send({ t: 'hello', memberId: member.id, canvasId });
        return client;
      }));
      clients.push(...batch);
    }
    await sleep(1000); // 等 welcome/canvas/列表广播落定
    check('200 个 WS 连接已建立', clients.length === 200);
    const rssBefore = readRss();

    // 每人先加一张自己的卡
    for (const c of clients) {
      c.ws.send({
        t: 'op', canvasId: c.canvasId, opId: `setup-${c.idx}`,
        op: { kind: 'card.add', card: { id: c.cardId, kind: 'note', text: `卡${c.idx}`, x: 0, y: 0, w: 200, h: 120 } },
      });
    }
    await sleep(1000);
    stats.sent = 0; stats.received = 0; stats.latencies = [];

    // 持续挪卡：每人每 100ms 一次 op，opId 带发送时间戳测送达延迟
    const timers = clients.map((c, i) => {
      let seq = 0;
      const startDelay = (i % 10) * 10;
      let interval = null;
      const timeout = setTimeout(() => {
        interval = setInterval(() => {
          seq++;
          stats.sent++;
          c.ws.send({
            t: 'op', canvasId: c.canvasId,
            opId: `p-${c.idx}-${Date.now()}-${seq}`,
            op: { kind: 'card.update', id: c.cardId, patch: { x: seq * 2, y: seq } },
          });
        }, INTERVAL_MS);
      }, startDelay);
      return () => { clearTimeout(timeout); if (interval) clearInterval(interval); };
    });
    const pressureStart = Date.now();
    await sleep(DURATION_MS);
    for (const stop of timers) stop();
    const pressureMs = Date.now() - pressureStart;

    // 等在途消息送达
    const expected = stats.sent * (PER_CANVAS - 1);
    const drainDeadline = Date.now() + 20000;
    while (stats.received < expected && Date.now() < drainDeadline) await sleep(100);
    const rssAfter = readRss();

    // ping 往返延迟抽样
    const rtts = [];
    await Promise.all(clients.slice(0, 20).map((c) => new Promise((resolve) => {
      const t0 = Date.now();
      const onPong = () => { rtts.push(Date.now() - t0); resolve(); };
      c.ws.once('pong', onPong);
      c.ws.ping();
      setTimeout(resolve, 2000);
    })));

    const lat = stats.latencies.slice().sort((a, b) => a - b);
    const avg = lat.length ? lat.reduce((s, v) => s + v, 0) / lat.length : 0;
    const p95 = lat.length ? lat[Math.floor(lat.length * 0.95)] : 0;
    const p99 = lat.length ? lat[Math.floor(lat.length * 0.99)] : 0;
    const deliveryRate = expected ? (stats.received / expected) * 100 : 0;
    console.log(`  持续 ${(pressureMs / 1000).toFixed(1)}s，每人每 ${INTERVAL_MS}ms 一次 op`);
    console.log(`  发送 op 总数：${stats.sent}（约 ${Math.round(stats.sent / (pressureMs / 1000))} op/s）`);
    console.log(`  送达消息总数：${stats.received} / 期望 ${expected}（送达率 ${deliveryRate.toFixed(2)}%）`);
    console.log(`  op 送达延迟：平均 ${avg.toFixed(1)}ms，p95 ${p95}ms，p99 ${p99}ms，最大 ${lat.length ? lat[lat.length - 1] : 0}ms`);
    console.log(`  ping 往返延迟（20 连接抽样）：平均 ${rtts.length ? (rtts.reduce((s, v) => s + v, 0) / rtts.length).toFixed(1) : '-'}ms`);
    if (rssAfter != null) {
      console.log(`  服务端进程 RSS：压力前 ${rssBefore != null ? (rssBefore / 1048576).toFixed(1) : '-'}MB → 压力后 ${(rssAfter / 1048576).toFixed(1)}MB`);
    } else {
      console.log(`  服务端进程 RSS：本平台读不到 /proc，测试进程 RSS ${(process.memoryUsage().rss / 1048576).toFixed(1)}MB（含 200 模拟客户端）`);
    }
    check('压力下 op 送达率 >= 99%', deliveryRate >= 99, `${deliveryRate.toFixed(2)}%`);
    check('压力下平均送达延迟 < 200ms', avg < 200, `${avg.toFixed(1)}ms`);

    // 抽查落盘：随机一张画布应有 4 张卡且位置已更新
    const sample = (await api.get(`/api/canvas/${canvasIds[0]}`)).body;
    check('压力后画布数据完整落盘',
      sample.cards.length === PER_CANVAS && sample.cards.every((c) => c.x > 0),
      `卡数=${sample.cards.length}`);

    for (const c of clients) c.ws.terminate();
  } finally {
    // 等子进程真退出再删目录：Windows 上进程没退干净就 rm 会 EBUSY
    const exited = new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
    });
    child.kill('SIGTERM');
    const graceful = await Promise.race([
      exited.then(() => true),
      sleep(5000).then(() => false),
    ]);
    if (!graceful) {
      try { child.kill('SIGKILL'); } catch (_) {}
      await Promise.race([exited, sleep(5000)]);
    }
    rmTempDir(dataDir);
  }
}

main().catch((err) => {
  console.error(`\n测试异常：${err.stack || err.message}`);
  process.exit(1);
});
