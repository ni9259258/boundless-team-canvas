'use strict';
/* Boundless 团队语音厅：每个画布房间一个厅。
   信令走现有 WebSocket（主机只转发，不存音频）；音频 WebRTC 点对点，
   iceServers 为空数组——只用内网 host 候选，不连任何 STUN/TURN 外网服务。
   默认闭麦进厅；话筒开关与音频（听）开关互相独立。 */
(function () {
  const Logic = window.BoundlessLogic;
  const V = {
    state: Logic.voiceInitialState(),
    canvasId: null,
    peers: new Map(),      // memberId -> {pc, audioEl, stream}
    roster: new Map(),     // memberId -> {micOn, listenOn, speaking}
    localStream: null,
    analyser: null, analyserTimer: null, speakingSent: false,
  };

  function myId() { return B.me && B.me.id; }
  function sendState() {
    if (!V.canvasId) return;
    B.wsSend({
      t: 'voice.state', canvasId: V.canvasId,
      micOn: V.state.micOn, listenOn: V.state.listenOn, speaking: V.state.speaking,
    });
  }
  function applyState(action) {
    V.state = Logic.voiceReduce(V.state, action);
    renderButtons();
    renderBadges();
  }

  /* ---------- 顶栏按钮与头像状态 ---------- */
  function renderButtons() {
    const mic = $('#btnVoiceMic'), spk = $('#btnVoiceListen');
    if (!mic || !spk) return;
    const inCanvas = !!B.canvas;
    mic.disabled = !inCanvas;
    spk.disabled = !inCanvas;
    mic.classList.toggle('on', V.state.micOn);
    mic.classList.toggle('speaking', V.state.speaking);
    mic.title = V.state.micOn ? '话筒开着，点击闭麦' : '话筒关着，点击开麦说话';
    mic.innerHTML = (V.state.micOn ? ICONS.mic : ICONS.micOff) +
      '<span>' + (V.state.micOn ? '说话中' : '闭麦') + '</span>';
    spk.classList.toggle('on', V.state.listenOn);
    spk.title = V.state.listenOn ? '能听见别人，点击静音不听' : '已静音，点击恢复收听';
    spk.innerHTML = (V.state.listenOn ? ICONS.speaker : ICONS.speakerOff) +
      '<span>' + (V.state.listenOn ? '收听' : '静音') + '</span>';
  }
  function renderBadges() {
    // 头像旁说话/闭麦状态：给在线头像容器打标，CSS 画小圆点/光圈
    $$('#onlineAvatars .avatar-wrap').forEach((wrap) => {
      const id = wrap.dataset.member;
      const st = id === myId() ? V.state : V.roster.get(id);
      wrap.classList.toggle('voice-speaking', !!(st && st.speaking && st.micOn));
      wrap.classList.toggle('voice-mic-on', !!(st && st.micOn && !st.speaking));
      const badge = wrap.querySelector('.voice-badge');
      if (badge) {
        badge.textContent = st && st.micOn ? '🎤' : '';
        badge.title = st && st.micOn ? (st.speaking ? '正在说话' : '话筒开着') : '闭麦';
      }
    });
  }

  /* ---------- 本地麦克风 ---------- */
  async function ensureMic() {
    if (V.localStream) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      B.toast('这台电脑没有可用的麦克风设备');
      return false;
    }
    try {
      V.localStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
      startSpeakingDetector();
      return true;
    } catch (e) {
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      B.toast(denied
        ? '麦克风权限被拒绝了：在系统设置里允许 Boundless 使用麦克风后再开麦'
        : '打不开麦克风：' + ((e && e.message) || e));
      applyState({ type: 'mic-denied' });
      sendState();
      return false;
    }
  }
  function startSpeakingDetector() {
    stopSpeakingDetector();
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC || !V.localStream) return;
      const ctx = new AC();
      const src = ctx.createMediaStreamSource(V.localStream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      V.analyser = { ctx, analyser };
      const buf = new Uint8Array(analyser.frequencyBinCount);
      V.analyserTimer = setInterval(() => {
        if (!V.state.micOn) return;
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const d = (buf[i] - 128) / 128; sum += d * d; }
        const rms = Math.sqrt(sum / buf.length);
        const speaking = rms > 0.035;
        if (speaking !== V.speakingSent) {
          V.speakingSent = speaking;
          applyState({ type: 'speaking', value: speaking });
          sendState();
        }
      }, 180);
    } catch (e) { /* 检测失败不影响通话本身 */ }
  }
  function stopSpeakingDetector() {
    if (V.analyserTimer) clearInterval(V.analyserTimer);
    V.analyserTimer = null;
    if (V.analyser && V.analyser.ctx) V.analyser.ctx.close().catch(() => {});
    V.analyser = null;
    V.speakingSent = false;
  }

  /* ---------- WebRTC 点对点（内网 host 候选，无外网 ICE） ---------- */
  function ensurePeer(peerId) {
    let peer = V.peers.get(peerId);
    if (peer) return peer;
    const pc = new RTCPeerConnection({ iceServers: [] });
    const audioEl = document.createElement('audio');
    audioEl.autoplay = true;
    audioEl.muted = !V.state.listenOn;
    audioEl.style.display = 'none';
    document.body.appendChild(audioEl);
    peer = { pc, audioEl, makingOffer: false };
    V.peers.set(peerId, peer);
    pc.ontrack = (ev) => {
      if (ev.streams && ev.streams[0]) audioEl.srcObject = ev.streams[0];
      audioEl.muted = !V.state.listenOn;
      audioEl.play().catch(() => {});
    };
    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        B.wsSend({ t: 'voice.signal', canvasId: V.canvasId, to: peerId, signal: { candidate: ev.candidate.toJSON() } });
      }
    };
    pc.onnegotiationneeded = async () => {
      if (!Logic.voiceInitiator(myId(), peerId) && pc.signalingState === 'stable' && !peer.remoteSet) {
        // 非发起方等对方 offer；但本地新加轨道时仍需发 offer 才能把声音送出去，
        // 用 perfect-negotiation 的礼貌方回滚处理撞车。
      }
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        B.wsSend({ t: 'voice.signal', canvasId: V.canvasId, to: peerId, signal: { description: pc.localDescription } });
      } catch (e) { /* 下次状态变化再试 */ }
      finally { peer.makingOffer = false; }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') closePeer(peerId);
    };
    if (V.localStream && V.state.micOn) {
      for (const track of V.localStream.getAudioTracks()) pc.addTrack(track, V.localStream);
    }
    return peer;
  }
  function closePeer(peerId) {
    const peer = V.peers.get(peerId);
    if (!peer) return;
    V.peers.delete(peerId);
    try { peer.pc.close(); } catch (e) {}
    if (peer.audioEl) { peer.audioEl.srcObject = null; peer.audioEl.remove(); }
  }
  function syncPeers() {
    // 厅里有人开麦或我开麦时，与厅内每人建连接（听的人也要连上才能收到）
    const anyoneMic = V.state.micOn || [...V.roster.values()].some((s) => s.micOn);
    if (!V.canvasId || !anyoneMic) {
      for (const id of [...V.peers.keys()]) closePeer(id);
      return;
    }
    for (const peerId of V.roster.keys()) {
      if (peerId !== myId()) ensurePeer(peerId);
    }
    for (const peerId of [...V.peers.keys()]) {
      if (!V.roster.has(peerId)) closePeer(peerId);
    }
  }
  async function onSignal(msg) {
    if (!msg || msg.canvasId !== V.canvasId || !msg.from || msg.from === myId()) return;
    const peer = ensurePeer(msg.from);
    const pc = peer.pc;
    const signal = msg.signal || {};
    try {
      if (signal.description) {
        const polite = !Logic.voiceInitiator(myId(), msg.from);
        const collision = signal.description.type === 'offer' &&
          (peer.makingOffer || pc.signalingState !== 'stable');
        if (collision && !polite) return; // 非礼貌方忽略撞车 offer
        if (collision) await pc.setLocalDescription({ type: 'rollback' });
        await pc.setRemoteDescription(signal.description);
        peer.remoteSet = true;
        if (V.localStream && V.state.micOn && !pc.getSenders().some((s) => s.track)) {
          for (const track of V.localStream.getAudioTracks()) pc.addTrack(track, V.localStream);
        }
        if (signal.description.type === 'offer') {
          await pc.setLocalDescription();
          B.wsSend({ t: 'voice.signal', canvasId: V.canvasId, to: msg.from, signal: { description: pc.localDescription } });
        }
      } else if (signal.candidate) {
        try { await pc.addIceCandidate(signal.candidate); } catch (e) { /* 迟到候选忽略 */ }
      }
    } catch (e) { /* 单次信令失败不拖垮语音厅 */ }
  }

  /* ---------- 开关动作 ---------- */
  async function toggleMic() {
    if (!B.canvas) return B.toast('先打开一张画布再开麦');
    if (V.state.micOn) {
      applyState({ type: 'mic-off' });
      if (V.localStream) V.localStream.getAudioTracks().forEach((t) => { t.enabled = false; });
      sendState();
      syncPeers();
      return;
    }
    if (!await ensureMic()) return;
    V.localStream.getAudioTracks().forEach((t) => { t.enabled = true; });
    applyState({ type: 'mic-on' });
    sendState();
    // 把轨道加到已有连接；没有连接的由 syncPeers 新建（建时自动带轨道）
    for (const peer of V.peers.values()) {
      if (!peer.pc.getSenders().some((s) => s.track)) {
        for (const track of V.localStream.getAudioTracks()) peer.pc.addTrack(track, V.localStream);
      }
    }
    syncPeers();
  }
  function toggleListen() {
    applyState({ type: V.state.listenOn ? 'listen-off' : 'listen-on' });
    for (const peer of V.peers.values()) peer.audioEl.muted = !V.state.listenOn;
    sendState();
  }

  /* ---------- 房间进出与名册 ---------- */
  function enterCanvas(canvasId) {
    if (V.canvasId === canvasId) { renderButtons(); return; }
    leaveCanvas();
    V.canvasId = canvasId;
    V.roster.clear();
    applyState({ type: 'join' }); // 默认闭麦进厅
    sendState();
    renderButtons();
  }
  function leaveCanvas() {
    if (!V.canvasId) return;
    applyState({ type: 'leave' });
    if (V.localStream) V.localStream.getAudioTracks().forEach((t) => { t.enabled = false; });
    for (const id of [...V.peers.keys()]) closePeer(id);
    V.roster.clear();
    V.canvasId = null;
    renderButtons();
    renderBadges();
  }
  function onRoster(msg) {
    if (!msg || msg.canvasId !== V.canvasId) return;
    V.roster = new Map((msg.members || []).map((m) => [m.memberId, {
      micOn: !!m.micOn, listenOn: m.listenOn !== false, speaking: !!m.speaking,
    }]));
    renderBadges();
    syncPeers();
  }

  function init() {
    const mic = $('#btnVoiceMic'), spk = $('#btnVoiceListen');
    if (mic) mic.onclick = toggleMic;
    if (spk) spk.onclick = toggleListen;
    renderButtons();
  }

  window.Voice = {
    init, enterCanvas, leaveCanvas, onRoster, onSignal, renderButtons, renderBadges,
    state: () => V.state,
  };
})();
