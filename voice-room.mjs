import crypto from 'node:crypto';

export class VoiceRoomError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

const fail = (status, code) => { throw new VoiceRoomError(status, code); };
const id = () => crypto.randomBytes(18).toString('base64url');

// Signaling only: audio travels peer-to-peer and is never stored here.
export class VoiceRoomRegistry {
  constructor({ now = Date.now, reportSink, sessionTtlMs = 20_000 } = {}) {
    this.now = now;
    this.reportSink = reportSink;
    this.sessionTtlMs = sessionTtlMs;
  }

  state(room) {
    if (!room.voiceState) room.voiceState = {sessions: new Map(), epochs: new Map(),
      blocks: new Map(), reportTimes: new Map(), messages: [], nextMessageId: 1};
    return room.voiceState;
  }

  expire(room) {
    const v = this.state(room), current = this.now();
    for (const [slot, session] of v.sessions) {
      if (room.tokens.get(session.memberToken) !== slot || current - session.lastSeen >= this.sessionTtlMs) v.sessions.delete(slot);
    }
    v.messages = v.messages.filter((m) => current - m.createdAt < this.sessionTtlMs
      && v.sessions.get(m.fromSlot)?.id === m.fromSessionId
      && v.sessions.get(m.targetSlot)?.id === m.targetSessionId
      && !this.isBlocked(v, m.fromSlot, m.targetSlot));
  }

  isBlocked(v, a, b) { return Boolean(v.blocks.get(a)?.has(b) || v.blocks.get(b)?.has(a)); }

  member(room, token) {
    const slot = room.tokens.get(token);
    if (slot === undefined) fail(401, 'UNAUTHORIZED');
    return slot;
  }

  target(room, slot, raw) {
    const target = Number(raw);
    if (!Number.isInteger(target) || target < 0 || target >= room.players.length || target === slot) fail(400, 'INVALID_VOICE_TARGET');
    return target;
  }

  view(room, token, after = 0) {
    const slot = this.member(room, token);
    this.expire(room);
    const v = this.state(room), own = v.sessions.get(slot);
    if (own?.memberToken === token) own.lastSeen = this.now();
    const joined = own?.memberToken === token;
    const peers = joined ? [...v.sessions.entries()].filter(([other]) => other !== slot && !this.isBlocked(v, slot, other))
      .map(([other, session]) => ({slot: other, sessionId: session.id, muted: session.muted})) : [];
    const cursor = Number.isSafeInteger(Number(after)) && Number(after) >= 0 ? Number(after) : 0;
    const messages = joined ? v.messages.filter((m) => m.targetSlot === slot && m.targetSessionId === own.id && m.seq > cursor)
      .map(({seq, fromSlot, fromSessionId, message}) => ({seq, fromSlot, fromSessionId, message})) : [];
    return {joined, sessionId: joined ? own.id : null, peers, messages, blockedSlots: [...(v.blocks.get(slot) || [])]};
  }

  cleanMessage(message) {
    if (!message || typeof message !== 'object') fail(400, 'INVALID_VOICE_SIGNAL');
    if ((message.kind === 'offer' || message.kind === 'answer') && typeof message.sdp === 'string'
        && message.sdp.length > 0 && message.sdp.length <= 12000) return {kind: message.kind, sdp: message.sdp};
    if (message.kind === 'ice' && message.candidate && typeof message.candidate.candidate === 'string'
        && message.candidate.candidate.length <= 2048) {
      const c = message.candidate;
      return {kind: 'ice', candidate: {candidate: c.candidate,
        sdpMid: typeof c.sdpMid === 'string' ? c.sdpMid.slice(0, 64) : null,
        sdpMLineIndex: Number.isInteger(c.sdpMLineIndex) ? c.sdpMLineIndex : null,
        usernameFragment: typeof c.usernameFragment === 'string' ? c.usernameFragment.slice(0, 256) : null}};
    }
    fail(400, 'INVALID_VOICE_SIGNAL');
  }

  async act(room, token, body) {
    const slot = this.member(room, token);
    this.expire(room);
    const v = this.state(room), action = String(body.action || '');
    const own = v.sessions.get(slot);
    if (action === 'join') {
      if (!['ACTIVE', 'FINISHED'].includes(room.status) || room.tokens.size < 2) fail(409, 'VOICE_NEEDS_PLAYERS');
      const epoch = Number(body.clientEpoch), previous = v.epochs.get(token) || 0;
      if (!Number.isSafeInteger(epoch) || epoch < 1 || epoch < previous) fail(409, 'STALE_VOICE_REQUEST');
      if (epoch === previous && own?.memberToken === token) return {sessionId: own.id};
      if (epoch === previous) fail(409, 'STALE_VOICE_REQUEST');
      v.epochs.set(token, epoch);
      const session = {id: id(), memberToken: token, muted: false, lastSeen: this.now()};
      v.sessions.set(slot, session);
      return {sessionId: session.id};
    }
    if (action === 'leave') {
      const epoch = Number(body.clientEpoch), previous = v.epochs.get(token) || 0;
      if (!Number.isSafeInteger(epoch) || epoch <= previous) fail(409, 'STALE_VOICE_REQUEST');
      if (own && body.sessionId && body.sessionId !== own.id) fail(409, 'STALE_VOICE_SESSION');
      v.epochs.set(token, epoch);
      if (own?.memberToken === token) v.sessions.delete(slot);
      this.expire(room);
      return {left: true};
    }
    if (action === 'report') {
      const targetSlot = this.target(room, slot, body.targetSlot);
      const reason = String(body.reason || '');
      if (!['HARASSMENT', 'HATE', 'OTHER'].includes(reason)) fail(400, 'INVALID_REPORT_REASON');
      if (typeof this.reportSink !== 'function') fail(503, 'REPORT_UNAVAILABLE');
      const lastReport = v.reportTimes.get(slot);
      if (lastReport !== undefined && this.now() - lastReport < 3000) fail(429, 'REPORT_RATE_LIMITED');
      try {
        await this.reportSink({createdAt: this.now(), roomId: room.id, matchNumber: room.matchNumber || 0,
          reporterSlot: slot, targetSlot, reporterAccountId: room.players[slot]?.accountId || null,
          targetAccountId: room.players[targetSlot]?.accountId || null, reason});
      } catch {
        fail(503, 'REPORT_UNAVAILABLE');
      }
      v.reportTimes.set(slot, this.now());
      return {reported: true};
    }
    if (action === 'block' || action === 'unblock') {
      const targetSlot = this.target(room, slot, body.targetSlot);
      const blocks = v.blocks.get(slot) || new Set();
      if (action === 'block') blocks.add(targetSlot); else blocks.delete(targetSlot);
      v.blocks.set(slot, blocks);
      this.expire(room);
      return {blocked: action === 'block'};
    }
    if (!own || own.memberToken !== token || body.sessionId !== own.id) fail(409, 'VOICE_NOT_JOINED');
    own.lastSeen = this.now();
    if (action === 'mute') {
      if (typeof body.muted !== 'boolean') fail(400, 'INVALID_MUTE_STATE');
      own.muted = body.muted;
      return {muted: own.muted};
    }
    if (action === 'signal') {
      const targetSlot = this.target(room, slot, body.targetSlot), target = v.sessions.get(targetSlot);
      if (!target || target.id !== body.targetSessionId || this.isBlocked(v, slot, targetSlot)) fail(409, 'VOICE_PEER_UNAVAILABLE');
      const message = this.cleanMessage(body.message);
      v.messages.push({seq: v.nextMessageId++, fromSlot: slot, fromSessionId: own.id,
        targetSlot, targetSessionId: target.id, message, createdAt: this.now()});
      if (v.messages.length > 256) v.messages.shift();
      return {accepted: true};
    }
    fail(400, 'INVALID_VOICE_ACTION');
  }
}
