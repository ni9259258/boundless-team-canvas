'use strict';
/* Boundless 纯逻辑：对齐虚线计算、组框缩放、组内成员判定、三次确认、语音状态机。
   浏览器（window.BoundlessLogic）与 Node 测试共用同一份，无 DOM 依赖。 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BoundlessLogic = api;
})(typeof self !== 'undefined' ? self : this, function () {

  /* ---------- 对齐虚线 ----------
     moving: 正在拖动的包围盒 {x,y,w,h}；others: 其它卡/组框数组。
     threshold: 世界坐标容差（调用方按 6/缩放 传入，屏幕上约 6px）。
     返回 {v:[x...], h:[y...]} 需要画的竖/横虚线世界坐标。
     只出参照线，不改坐标（无强制吸附）。 */
  function alignmentGuides(moving, others, threshold) {
    const t = threshold == null ? 6 : threshold;
    const mV = [moving.x, moving.x + moving.w / 2, moving.x + moving.w];
    const mH = [moving.y, moving.y + moving.h / 2, moving.y + moving.h];
    const v = [], h = [];
    const seenV = new Set(), seenH = new Set();
    for (const o of others || []) {
      const oV = [o.x, o.x + o.w / 2, o.x + o.w];
      const oH = [o.y, o.y + o.h / 2, o.y + o.h];
      for (const mv of mV) for (const ov of oV) {
        if (Math.abs(mv - ov) <= t) {
          const key = Math.round(ov * 10);
          if (!seenV.has(key)) { seenV.add(key); v.push(ov); }
        }
      }
      for (const mh of mH) for (const oh of oH) {
        if (Math.abs(mh - oh) <= t) {
          const key = Math.round(oh * 10);
          if (!seenH.has(key)) { seenH.add(key); h.push(oh); }
        }
      }
    }
    return { v, h };
  }

  /* ---------- 矩形八向缩放（卡片与组框共用） ----------
     start: {x,y,w,h} 起始矩形；dir: 'nw'|'n'|'ne'|'e'|'se'|'s'|'sw'|'w'；
     dx,dy: 世界坐标位移；opts: {minW,minH,lockRatio}。 */
  function resizeRect(start, dir, dx, dy, opts) {
    const o = opts || {};
    const minW = o.minW || 60, minH = o.minH || 40;
    let x = start.x, y = start.y, w = start.w, h = start.h;
    if (dir.includes('e')) w = start.w + dx;
    if (dir.includes('w')) { w = start.w - dx; x = start.x + dx; }
    if (dir.includes('s')) h = start.h + dy;
    if (dir.includes('n')) { h = start.h - dy; y = start.y + dy; }
    if (o.lockRatio && dir.length === 2) {
      const ratio = start.h / start.w;
      if (Math.abs(dx) >= Math.abs(dy)) h = w * ratio; else w = h / ratio;
      if (dir.includes('w')) x = start.x + start.w - w;
      if (dir.includes('n')) y = start.y + start.h - h;
    }
    if (w < minW) { if (dir.includes('w')) x -= (minW - w); w = minW; }
    if (h < minH) { if (dir.includes('n')) y -= (minH - h); h = minH; }
    return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
  }

  /* ---------- 组内成员：卡片中心落在组框内即算组内 ----------
     拖组时整组移动；卡片可自由摆进摆出，不锁死。 */
  function frameMembers(frame, cards) {
    return (cards || []).filter((c) => {
      const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
      return cx >= frame.x && cx <= frame.x + frame.w && cy >= frame.y && cy <= frame.y + frame.h;
    });
  }

  /* 组名字号：titleScale 存的是世界坐标字号 px，夹在 11..96。 */
  function clampTitleScale(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 15;
    return Math.min(96, Math.max(11, Math.round(n)));
  }

  /* ---------- 三次确认 ----------
     不可逆清除必须连确认三次才执行；任一步取消即中止。
     confirmFn(step, total) 返回 Promise<boolean>。返回是否三步全过。 */
  const CONFIRM_STEPS = 3;
  async function tripleConfirm(confirmFn) {
    for (let step = 1; step <= CONFIRM_STEPS; step++) {
      const ok = await confirmFn(step, CONFIRM_STEPS);
      if (!ok) return false;
    }
    return true;
  }
  function confirmStepText(step, total, what) {
    if (step === 1) return `确定${what}？删掉后不可恢复。`;
    if (step === 2) return `再确认一次（第 ${step}/${total} 次）：${what}后，里面的内容全部找不回来了。`;
    return `最后一次确认（第 ${step}/${total} 次）：真的${what}？点下去立刻执行，没有后悔药。`;
  }

  /* ---------- 语音厅状态机 ----------
     状态：{micOn, listenOn, speaking, joined}
     默认闭麦进厅、默认能听。mic 与 listen 两个开关互相独立：
     关听不影响自己说话，闭麦不影响听别人。 */
  function voiceInitialState() {
    return { micOn: false, listenOn: true, speaking: false, joined: false };
  }
  function voiceReduce(state, action) {
    const s = Object.assign({}, state);
    switch (action && action.type) {
      case 'join': s.joined = true; s.micOn = false; s.speaking = false; break;
      case 'leave': s.joined = false; s.micOn = false; s.speaking = false; break;
      case 'mic-on': if (s.joined) s.micOn = true; break;
      case 'mic-off': s.micOn = false; s.speaking = false; break;
      case 'mic-denied': s.micOn = false; s.speaking = false; break;
      case 'listen-on': s.listenOn = true; break;
      case 'listen-off': s.listenOn = false; break;
      case 'speaking': s.speaking = !!(action.value && s.micOn && s.joined); break;
      default: break;
    }
    return s;
  }
  /* 谁来发起 WebRTC offer：memberId 字典序小的一方，避免双方同时 offer 撞车。 */
  function voiceInitiator(myId, peerId) {
    return String(myId) < String(peerId);
  }

  return {
    alignmentGuides, resizeRect, frameMembers, clampTitleScale,
    CONFIRM_STEPS, tripleConfirm, confirmStepText,
    voiceInitialState, voiceReduce, voiceInitiator,
  };
});
