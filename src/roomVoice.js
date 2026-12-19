// Same-room, opt-in voice. The server relays signaling only; no audio is recorded.
// 공용 STUN 서버: NAT 뒤 모바일 기기끼리도 P2P 음성 후보(ICE)가 수집되도록 한다.
// (빈 ICE 목록이었을 때는 같은 NAT·회사/학교 Wi-Fi에서 ICE 후보가 하나도 없어 연결이 안 됐다.)
export const VOICE_ICE_SERVERS = Object.freeze([
  {urls: 'stun:stun.l.google.com:19302'},
  {urls: 'stun:stun1.l.google.com:19302'},
  {urls: 'stun:stun.cloudflare.com:3478'},
]);

export function initRoomVoice({ onlineClient }) {
  const open = document.getElementById('voiceOpenBtn');
  const resultOpen = document.getElementById('voiceResultOpenBtn');
  const modal = document.getElementById('voiceModal');
  const close = document.getElementById('voiceCloseBtn');
  const join = document.getElementById('voiceJoinBtn');
  const mute = document.getElementById('voiceMuteBtn');
  const leave = document.getElementById('voiceLeaveBtn');
  const status = document.getElementById('voiceStatus');
  const notice = document.getElementById('voiceNotice');
  const peersNode = document.getElementById('voicePeerList');
  const reason = document.getElementById('voiceReportReason');
  const audioNode = document.getElementById('voiceRemoteAudio');
  if (![open, resultOpen, modal, close, join, mute, leave, status, notice, peersNode, reason, audioNode].every(Boolean)) {
    return { updateRoomState() {} };
  }

  let available = false, players = [], presentSlots = null, joining = false, stream = null, sessionId = null;
  let context = null, muted = false, generation = 0, timer = null, pollToken = null, cursor = 0;
  let statusText = '음성 꺼짐', noticeText = '', peerSignature = '';
  let remoteStates = [], blockedSlots = new Set();
  const connections = new Map();

  function currentRoom() {
    return onlineClient.roomId && onlineClient.token && Number.isInteger(onlineClient.slot)
      ? {roomId: onlineClient.roomId, token: onlineClient.token, slot: onlineClient.slot} : null;
  }
  function sameRoom(ctx) {
    const current = currentRoom();
    return Boolean(current && ctx && current.roomId === ctx.roomId && current.token === ctx.token && current.slot === ctx.slot);
  }
  function nextEpoch(ctx) {
    const key = `boltaengi_voice_epoch_v1:${ctx.roomId}:${ctx.slot}`;
    const next = Math.max(0, Number(sessionStorage.getItem(key)) || 0) + 1;
    sessionStorage.setItem(key, String(next));
    return next;
  }
  async function request(ctx, body, after = 0, keepalive = false) {
    const att = typeof onlineClient?._getAppAttestationHeader === 'function' ? onlineClient._getAppAttestationHeader() : null;
    const url = `/api/battle/rooms/${encodeURIComponent(ctx.roomId)}/voice` + (body ? '' : `?after=${after}`);
    const response = await fetch(url, {method: body ? 'POST' : 'GET', cache: 'no-store', keepalive,
      headers: {Authorization: `Bearer ${ctx.token}`, ...(att ? {'X-App-Attestation': att} : {}), ...(body ? {'Content-Type': 'application/json'} : {})},
      ...(body ? {body: JSON.stringify(body)} : {})});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP_${response.status}`);
    return data;
  }
  function stopTracks(target) { for (const track of target?.getTracks?.() || []) track.stop(); }
  function closePeer(slot) {
    const peer = connections.get(slot);
    if (!peer) return;
    connections.delete(slot);
    peer.pc.onicecandidate = peer.pc.ontrack = peer.pc.onconnectionstatechange = null;
    peer.pc.close();
    if (peer.audio) { peer.audio.srcObject = null; peer.audio.remove(); }
  }
  function stopLocal(message = '음성 꺼짐') {
    const wasJoining = joining;
    generation++;
    if (timer) clearInterval(timer);
    timer = null; pollToken = null; joining = false;
    for (const slot of [...connections.keys()]) closePeer(slot);
    stopTracks(stream); stream = null; sessionId = null; context = null;
    remoteStates = []; muted = false; cursor = 0; statusText = message;
    if (wasJoining) window.AndroidBridge?.cancelVoicePermission?.();
    render();
  }
  function leaveVoice() {
    const old = context, oldSession = sessionId;
    let epoch = null;
    if (old) { try { epoch = nextEpoch(old); } catch {} }
    stopLocal();
    if (old && epoch) void request(old, {action: 'leave', clientEpoch: epoch,
      ...(oldSession ? {sessionId: oldSession} : {})}, 0, true).catch(() => {});
  }

  function render() {
    open.classList.toggle('hidden', !available);
    resultOpen.classList.toggle('hidden', !available);
    if (!available) modal.classList.add('hidden');
    status.textContent = statusText;
    notice.textContent = noticeText;
    join.disabled = !available || joining || Boolean(stream);
    mute.disabled = !stream || !sessionId;
    leave.disabled = !joining && !stream;
    mute.textContent = muted ? '마이크 켜기' : '마이크 끄기';
    open.textContent = stream ? (muted ? '🔇' : '🎙️') : '🎙️';
    open.title = stream ? (muted ? '음성: 마이크 꺼짐' : '음성 참여 중') : '음성 대화';
    const connectionStates = [...connections.entries()].map(([slot, peer]) => [slot, peer.pc.connectionState]);
    const signature = JSON.stringify({players, remoteStates, connectionStates, blocked: [...blockedSlots], slot: currentRoom()?.slot});
    if (signature === peerSignature) return;
    peerSignature = signature;
    const me = currentRoom()?.slot;
    peersNode.replaceChildren(...players.filter(p => p.slot !== me).map(p => {
      const row = document.createElement('div'); row.className = 'voice-peer-row'; row.dataset.voiceSlot = String(p.slot);
      const label = document.createElement('span'); label.className = 'voice-peer-label';
      const remote = remoteStates.find(item => item.slot === p.slot);
      const connection = connections.get(p.slot)?.pc.connectionState;
      const state = blockedSlots.has(p.slot) ? '차단됨' : !remote ? '음성 미참여'
        : remote.muted ? '마이크 꺼짐' : connection === 'connected' ? '연결됨'
        : connection === 'failed' || connection === 'disconnected' ? '연결 실패' : '연결 중';
      label.textContent = `${p.name || '친구'} · ${state}`;
      const block = document.createElement('button'); block.type = 'button'; block.className = 'secondary-btn'; block.dataset.action = 'block';
      block.textContent = blockedSlots.has(p.slot) ? '차단 해제' : '차단';
      block.addEventListener('click', async () => {
        const ctx = currentRoom(); if (!ctx) return;
        const action = blockedSlots.has(p.slot) ? 'unblock' : 'block';
        try {
          await request(ctx, {action, targetSlot: p.slot});
          if (!sameRoom(ctx)) return;
          if (action === 'block') { blockedSlots.add(p.slot); closePeer(p.slot); }
          else blockedSlots.delete(p.slot);
          noticeText = action === 'block' ? '상대를 차단했습니다.' : '차단을 해제했습니다.';
          peerSignature = ''; render(); void poll(generation);
        } catch { noticeText = '차단 상태를 변경하지 못했습니다.'; render(); }
      });
      const report = document.createElement('button'); report.type = 'button'; report.className = 'secondary-btn'; report.dataset.action = 'report'; report.textContent = '신고';
      report.addEventListener('click', async () => {
        const ctx = currentRoom(); if (!ctx) return;
        if (!reason.value) { noticeText = '신고 사유를 선택해 주세요.'; render(); return; }
        try {
          await request(ctx, {action: 'report', targetSlot: p.slot, reason: reason.value});
          if (sameRoom(ctx)) { noticeText = '신고가 접수되었습니다.'; render(); }
        } catch { noticeText = '신고를 접수하지 못했습니다. 다시 시도해 주세요.'; render(); }
      });
      row.append(label, block, report); return row;
    }));
  }

  async function sendSignal(peer, message, gen) {
    if (gen !== generation || !context || !sessionId || connections.get(peer.slot) !== peer) return;
    await request(context, {action: 'signal', sessionId, targetSlot: peer.slot,
      targetSessionId: peer.sessionId, message});
  }
  async function ensurePeer(remote, gen) {
    let peer = connections.get(remote.slot);
    if (peer && peer.sessionId === remote.sessionId) return peer;
    if (peer) closePeer(remote.slot);
    if (gen !== generation || !stream || !context) return null;
    const pc = new RTCPeerConnection({iceServers: VOICE_ICE_SERVERS});
    peer = {slot: remote.slot, sessionId: remote.sessionId, pc, pendingIce: [], audio: null};
    connections.set(remote.slot, peer);
    for (const track of stream.getAudioTracks()) pc.addTrack(track, stream);
    pc.onicecandidate = event => {
      if (event.candidate) void sendSignal(peer, {kind: 'ice', candidate: event.candidate.toJSON()}, gen).catch(() => {});
    };
    pc.ontrack = event => {
      if (gen !== generation || connections.get(peer.slot) !== peer) return;
      if (!peer.audio) {
        peer.audio = document.createElement('audio'); peer.audio.autoplay = true; peer.audio.playsInline = true;
        audioNode.append(peer.audio);
      }
      peer.audio.srcObject = event.streams[0] || new MediaStream([event.track]);
      void peer.audio.play().catch(() => { noticeText = '상대 음성 재생을 시작하지 못했습니다.'; render(); });
    };
    pc.onconnectionstatechange = () => { if (gen === generation) { updateConnectionStatus(); render(); } };
    if (context.slot < remote.slot) {
      await pc.setLocalDescription(await pc.createOffer());
      await sendSignal(peer, {kind: 'offer', sdp: pc.localDescription.sdp}, gen);
    }
    return peer;
  }
  function updateConnectionStatus() {
    if (!sessionId) return;
    const states = [...connections.values()].map(peer => peer.pc.connectionState);
    if (states.some(state => state === 'connected')) statusText = '상대와 음성 연결됨';
    else if (states.some(state => state === 'failed' || state === 'disconnected')) statusText = '상대와 음성 연결을 확인해 주세요.';
    else statusText = remoteStates.length ? '상대와 음성 연결 중...' : '음성 참여 중 · 상대 대기';
  }
  async function receive(message, gen) {
    const peer = connections.get(message.fromSlot);
    if (!peer || peer.sessionId !== message.fromSessionId || gen !== generation) return;
    const data = message.message, pc = peer.pc;
    if (data.kind === 'offer') {
      await pc.setRemoteDescription({type: 'offer', sdp: data.sdp});
      for (const candidate of peer.pendingIce.splice(0)) await pc.addIceCandidate(candidate);
      await pc.setLocalDescription(await pc.createAnswer());
      await sendSignal(peer, {kind: 'answer', sdp: pc.localDescription.sdp}, gen);
    } else if (data.kind === 'answer') {
      if (pc.signalingState !== 'have-local-offer') return;
      await pc.setRemoteDescription({type: 'answer', sdp: data.sdp});
      for (const candidate of peer.pendingIce.splice(0)) await pc.addIceCandidate(candidate);
    } else if (data.kind === 'ice') {
      if (pc.remoteDescription) await pc.addIceCandidate(data.candidate);
      else peer.pendingIce.push(data.candidate);
    }
  }
  async function poll(gen) {
    if (pollToken || gen !== generation || !context || !sessionId) return;
    const activePoll = {};
    pollToken = activePoll;
    const ctx = context, own = sessionId;
    try {
      const data = await request(ctx, null, cursor);
      if (gen !== generation || !sameRoom(ctx) || sessionId !== own) return;
      if (!data.joined || data.sessionId !== own) { stopLocal('음성 연결이 종료되었습니다.'); return; }
      blockedSlots = new Set(data.blockedSlots || []);
      remoteStates = data.peers || [];
      const slots = new Set(remoteStates.map(p => p.slot));
      for (const slot of [...connections.keys()]) if (!slots.has(slot)) closePeer(slot);
      for (const remote of remoteStates) await ensurePeer(remote, gen);
      for (const message of data.messages || []) {
        try { await receive(message, gen); } catch { noticeText = '상대와 음성 연결을 확인해 주세요.'; }
        cursor = Math.max(cursor, message.seq);
      }
      if (gen === generation) { updateConnectionStatus(); render(); }
    } catch (error) {
      if (gen !== generation) return;
      if (error?.message === 'UNAUTHORIZED' || error?.message === 'ROOM_NOT_FOUND') stopLocal('음성 연결이 종료되었습니다.');
      else { statusText = '음성 연결을 다시 확인하는 중입니다.'; render(); }
    } finally { if (pollToken === activePoll) pollToken = null; }
  }

  async function joinVoice() {
    if (!available || joining || stream) return;
    const ctx = currentRoom(); if (!ctx) return;
    let epoch;
    try { epoch = nextEpoch(ctx); } catch { statusText = '음성 설정을 저장할 수 없습니다.'; render(); return; }
    const gen = ++generation; context = ctx; joining = true; noticeText = '';
    statusText = '마이크 권한 확인 중...'; render();
    let acquired = null;
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) throw new Error('VOICE_UNAVAILABLE');
      window.AndroidBridge?.beginVoicePermission?.();
      try { acquired = await navigator.mediaDevices.getUserMedia({audio: true, video: false}); }
      finally { window.AndroidBridge?.cancelVoicePermission?.(); }
      if (gen !== generation || !sameRoom(ctx)) { stopTracks(acquired); return; }
      stream = acquired;
      const response = await request(ctx, {action: 'join', clientEpoch: epoch});
      if (gen !== generation || !sameRoom(ctx)) {
        stopTracks(acquired);
        try { await request(ctx, {action: 'leave', clientEpoch: nextEpoch(ctx), sessionId: response.sessionId}, 0, true); } catch {}
        return;
      }
      sessionId = response.sessionId; joining = false; cursor = 0; statusText = '음성 참여 중'; render();
      void poll(gen); timer = setInterval(() => { void poll(gen); }, 800);
    } catch (error) {
      stopTracks(acquired);
      if (gen !== generation) return;
      stream = null; sessionId = null; context = null; joining = false;
      statusText = error?.name === 'NotAllowedError' || error?.name === 'SecurityError'
        ? '마이크 권한을 허용하지 않았습니다.' : '음성에 참여하지 못했습니다. 연결과 마이크를 확인해 주세요.';
      render();
    }
  }

  open.addEventListener('click', () => { if (available) { noticeText = ''; modal.classList.remove('hidden'); render(); } });
  resultOpen.addEventListener('click', () => { if (available) { noticeText = ''; modal.classList.remove('hidden'); render(); } });
  close.addEventListener('click', () => modal.classList.add('hidden'));
  join.addEventListener('click', () => { void joinVoice(); });
  mute.addEventListener('click', () => {
    if (!stream || !context || !sessionId) return;
    muted = !muted;
    for (const track of stream.getAudioTracks()) track.enabled = !muted;
    void request(context, {action: 'mute', sessionId, muted}).catch(() => {});
    render();
  });
  leave.addEventListener('click', leaveVoice);
  window.addEventListener('pagehide', leaveVoice);
  onlineClient.onSessionEnding = () => {
    leaveVoice(); available = false; players = []; presentSlots = null;
    blockedSlots.clear(); noticeText = ''; peerSignature = ''; render();
  };

  function updateRoomState(res) {
    if (res?.connectionError) {
      if (res.disconnected) { leaveVoice(); available = false; render(); }
      return;
    }
    const ctx = currentRoom();
    if (Array.isArray(res?.players)) players = res.players;
    if (Array.isArray(res?.presentSlots)) presentSlots = new Set(res.presentSlots);
    const presentCount = presentSlots ? players.filter(player => presentSlots.has(player.slot)).length : players.length;
    const nextAvailable = Boolean(ctx && ['ACTIVE', 'FINISHED'].includes(res?.status) && presentCount >= 2);
    if (!nextAvailable && (stream || joining)) leaveVoice();
    available = nextAvailable; render();
  }
  render();
  return {updateRoomState};
}
