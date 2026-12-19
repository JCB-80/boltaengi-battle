// 볼탱이 대전 — /battle/ 정적 호스팅 + /api/battle/* 권위형 온라인 대전 HTTP 서버 (127.0.0.1:8791)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { OnlineSimulation } from './server-sim.mjs';
import { BattlePersistentStore, StoreError } from './battle-store.mjs';
import { VoiceRoomRegistry, VoiceRoomError } from './voice-room.mjs';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.apk': 'application/vnd.android.package-archive',
};

const ALLOWED_HOSTS = new Set([
  '127.0.0.1',
  'localhost',
  '192.168.0.39',
  'boltangi.amazonlightsail.com',
  'dduemttk5ba8p.cloudfront.net',
  'ec2-43-203-70-197.ap-northeast-2.compute.amazonaws.com',
  '43.203.70.197.sslip.io',
  '43.203.70.197',
]);

function randomToken(bytes = 18) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function randomCode(len = 6) {
  return crypto.randomBytes(len).toString('hex').slice(0, len).toUpperCase();
}

export function startBattleServer(port = 8791, host = '127.0.0.1', options = {}) {
  const staticRoot = fs.realpathSync(path.resolve(options.staticRoot || ROOT_DIR));
  const store =
    options.store ||
    new BattlePersistentStore({
      dataDir: options.dataDir || path.join(ROOT_DIR, 'data'),
    });
  const rooms = new Map();
  const challenges = new Map();
  const MAX_ROOMS = 24;
  const now = options.now || Date.now;
  const ROOM_IDLE_MS = options.roomIdleMs ?? 90_000;
  const FINISHED_TTL_MS = options.finishedRoomTtlMs ?? 120_000;
  const REMATCH_WAIT_MS = options.rematchTimeoutMs ?? 20_000;
  const WAITING_MAX_MS = 10 * 60_000;
  const ACTIVE_MAX_MS = 30 * 60_000;
  const CHALLENGE_TTL_MS = 120_000;
  const reportSink = options.voiceReportSink === undefined ? (report) => {
    const dir = options.dataDir || store.dataDir || path.join(ROOT_DIR, 'data');
    fs.mkdirSync(dir, {recursive: true});
    const fd = fs.openSync(path.join(dir, 'voice-reports.jsonl'), 'a', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(report) + '\n', 'utf8'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
  } : options.voiceReportSink;
  const voice = new VoiceRoomRegistry({now, reportSink});

  function flushPendingRankResults(rm) {
    while (rm.pendingRankResults?.length) {
      try {
        store.recordVerifiedMatch(rm.pendingRankResults[0]);
        rm.pendingRankResults.shift();
      } catch {
        // Keep the result in this room and retry; do not silently drop it.
        break;
      }
    }
  }

  function finishRoomIfEnded(rm) {
    if (!rm.sim || rm.sim.phase !== 'GAME_OVER') return;
    if (rm.status !== 'FINISHED') {
      rm.status = 'FINISHED';
      rm.finishedAt = now();
      if (rm.tickTimer) clearInterval(rm.tickTimer);
      rm.tickTimer = null;
      const participants = rm.players.map((p, slot) => ({accountId: p?.accountId, slot}));
      if (typeof store.recordVerifiedMatch === 'function' && participants.length >= 2
          && participants.every((p) => p.accountId)
          && new Set(participants.map((p) => p.accountId)).size === participants.length) {
        rm.pendingRankResults ||= [];
        rm.pendingRankResults.push({matchKey: rm.rankedMatchKey, participants,
          winnerSlot: rm.sim.snapshot().winnerSlot});
      }
    }
    flushPendingRankResults(rm);
    if (!rm.matchRewarded) {
      rm.matchRewarded = true;
      const snap = rm.sim.snapshot();
      const winnerSlot = snap.winnerSlot;
      rm.players.forEach((p, idx) => {
        if (!p || !p.accountToken || !p.accountId) return;
        const isWinner = winnerSlot === idx;
        try {
          store.applyReward({
            accountToken: p.accountToken,
            accountId: p.accountId,
            idempotencyKey: `match:${rm.id}:slot:${idx}`,
            deltaXp: isWinner ? 120 : 35,
            win: isWinner,
            matchCompleted: true,
          });
        } catch {
          // 중복 정산 또는 만료 토큰 무시
        }
      });
    }
  }

  function startRoomMatch(rm) {
    if (!rm || rm.status === 'ACTIVE') return;
    rm.matchNumber = (rm.matchNumber || 0) + 1;
    rm.rankedMatchKey = randomToken();
    rm.rematch = null;
    rm.status = 'ACTIVE';
    rm.sim = new OnlineSimulation({ mapPreset: rm.mapPreset, players: rm.players });
    for (const token of rm.tokens.keys()) rm.lastSeen.set(token, now());
    rm.tickTimer = setInterval(() => {
      if (rm.sim) {
        rm.sim.tick();
        finishRoomIfEnded(rm);
      }
    }, 1000 / 60);
    rm.startedAt = now();
  }

  function cleanupExpiredRooms() {
    const current = now();
    for (const [cid, ch] of challenges) {
      if (current - ch.createdAt >= CHALLENGE_TTL_MS || !rooms.has(ch.roomId)) challenges.delete(cid);
    }
    for (const [id, rm] of rooms.entries()) {
      flushPendingRankResults(rm);
      if (rm.voiceState) voice.expire(rm);
      if (rm.status === 'FINISHED') {
        if (rm.rematch?.status === 'pending' && current >= rm.rematch.expiresAt) {
          rm.rematch.status = 'expired';
        }
        if (current - rm.finishedAt >= FINISHED_TTL_MS && !rm.pendingRankResults?.length) rooms.delete(id);
        continue;
      }
      const expired = [...rm.lastSeen.entries()]
        .filter(([, seen]) => current - seen >= ROOM_IDLE_MS)
        .map(([token]) => token);
      if (!rm.sim && (current - rm.createdAt >= WAITING_MAX_MS || expired.some((token) => rm.tokens.get(token) === 0))) {
        if (rm.tickTimer) clearInterval(rm.tickTimer);
        rooms.delete(id);
        continue;
      }
      if (!rm.sim) {
        // Remove inactive guests from a waiting room and reindex remaining slots.
        for (const token of expired) {
          const slot = rm.tokens.get(token);
          rm.tokens.delete(token); rm.sequences.delete(token); rm.lastSeen.delete(token);
          rm.players.splice(slot, 1);
          for (const [other, index] of rm.tokens) if (index > slot) rm.tokens.set(other, index - 1);
          rm.inviteConsumed = false;
        }
      } else if (rm.status === 'ACTIVE') {
        const timedOut = current - rm.startedAt >= ACTIVE_MAX_MS ? [...rm.tokens.keys()] : expired;
        const slots = timedOut.map((token) => rm.tokens.get(token)).filter((slot) => slot !== undefined);
        for (const token of timedOut) {
          rm.tokens.delete(token); rm.sequences.delete(token); rm.lastSeen.delete(token);
        }
        if (slots.length) rm.sim.forfeitSlots(slots);
        finishRoomIfEnded(rm);
      }
    }
  }

  function rematchView(rm) {
    if (rm.status !== 'FINISHED') return null;
    if (rm.tokens.size < rm.players.length) return { status: 'opponent_left' };
    if (!rm.rematch) return { status: 'ready' };
    return {
      id: rm.rematch.id,
      status: rm.rematch.status,
      requesterSlot: rm.rematch.requesterSlot,
      acceptedSlots: [...rm.rematch.acceptedSlots],
      remainingMs: rm.rematch.status === 'pending' ? Math.max(0, rm.rematch.expiresAt - now()) : 0,
    };
  }

  const maintenanceTimer = setInterval(cleanupExpiredRooms, options.maintenanceIntervalMs ?? 1000);

  function resolveBearer(req) {
    const auth = req.headers.authorization || '';
    return auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  }

  function isHostAllowed(req) {
    const rawHost = String(req.headers.host || '').split(':')[0].toLowerCase().trim();
    if (!rawHost) return true;
    const extra = process.env.BATTLE_ALLOWED_HOSTS
      ? new Set(process.env.BATTLE_ALLOWED_HOSTS.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean))
      : null;
    if (extra && extra.size > 0) return extra.has(rawHost);
    return /^[a-z0-9.-]+$/i.test(rawHost);
  }

  const STATIC_PREFIXES = ['styles/', 'src/', 'assets/', 'vendor/', 'docs/story/'];
  const STATIC_FILES = new Set(['index.html', 'privacy.html', 'boltaengi-battle.apk', 'favicon.ico']);

  const server = http.createServer(async (req, res) => {
    const sendJson = (status, data) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(JSON.stringify(data));
    };

    try {
      if (!isHostAllowed(req)) {
        return sendJson(403, { error: 'INVALID_HOST' });
      }

      const urlObj = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = urlObj.pathname;
      if (pathname.startsWith('/api/battle/')) cleanupExpiredRooms();

      // 1) /battle -> /battle/ 리다이렉트 & 정적 파일 서빙
      if (pathname === '/battle') {
        res.writeHead(302, { Location: '/battle/' });
        return res.end();
      }

      if (req.method === 'GET' && (pathname === '/' || pathname.startsWith('/battle/') || STATIC_PREFIXES.some((p) => pathname.slice(1).startsWith(p)) || STATIC_FILES.has(pathname.slice(1)))) {
        let rel = pathname === '/' || pathname === '/battle/' ? 'index.html' : pathname.startsWith('/battle/') ? pathname.slice('/battle/'.length) : pathname.slice(1);
        rel = decodeURIComponent(rel).replace(/^\/+/, '');
        if (rel.includes('\0') || rel.split(/[\\/]+/).some((part) => part === '..' || part === '.')) {
          return sendJson(404, { error: 'NOT_FOUND' });
        }
        if (!STATIC_FILES.has(rel) && !STATIC_PREFIXES.some((p) => rel.startsWith(p))) {
          return sendJson(404, { error: 'NOT_FOUND' });
        }
        const resolved = path.resolve(staticRoot, rel);
        const relative = path.relative(staticRoot, resolved);
        if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative) ||
            !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          return sendJson(404, { error: 'NOT_FOUND' });
        }
        // Do not serve a symlink/junction to private files, even when its
        // apparent URL is inside an allowed static directory.
        const realFile = fs.realpathSync(resolved);
        const normal = (p) => process.platform === 'win32' ? path.normalize(p).toLowerCase() : path.normalize(p);
        if (normal(realFile) !== normal(resolved)) return sendJson(404, { error: 'NOT_FOUND' });
        const ext = path.extname(resolved).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_MAP[ext] || 'application/octet-stream',
          'Cache-Control': ext === '.html' || ext === '.js' ? 'no-store' : 'public, max-age=60',
          'X-Content-Type-Options': 'nosniff',
        });
        return fs.createReadStream(resolved).pipe(res);
      }

      // 2) /api/battle/health
      if (req.method === 'GET' && pathname === '/api/battle/health') {
        const stats = store.getStats();
        return sendJson(200, {
          ok: true,
          service: 'boltaengi-battle',
          rooms: rooms.size,
          accounts: stats.accountCount,
          recoveredFromBackup: stats.recoveredFromBackup,
        });
      }

      // 2.2) 같은 네트워크 열린 대기방 목록 GET /api/battle/rooms/open
      if (req.method === 'GET' && pathname === '/api/battle/rooms/open') {
        cleanupExpiredRooms();
        const openRooms = [];
        for (const rm of rooms.values()) {
          if (
            !rm.inviteConsumed &&
            (rm.status === 'WAITING_GUEST' || rm.status === 'WAITING_APPROVAL') &&
            rm.players.length < (rm.maxPlayers || 2)
          ) {
            openRooms.push({
              roomId: rm.id,
              inviteCode: rm.inviteCode,
              roomTitle: rm.roomTitle || `${rm.players[0]?.name || '호스트'}의 방`,
              hostName: rm.players[0]?.name || '호스트',
              schoolName: rm.schoolName || '',
              className: rm.className || '',
              scope: rm.scope || 'all',
              mapPreset: rm.mapPreset,
              playersCount: rm.players.length,
              maxPlayers: rm.maxPlayers || 2,
            });
          }
        }
        return sendJson(200, { rooms: openRooms });
      }

      // 2.5) 내 계정 조회 GET /api/battle/accounts/me (타 계정 격리)
      if (req.method === 'GET' && pathname === '/api/battle/accounts/me') {
        const accountToken = resolveBearer(req);
        const requestedId = urlObj.searchParams.get('accountId') || null;
        const account = store.authenticateAccount(accountToken, requestedId);
        return sendJson(200, { account });
      }

      if (req.method === 'DELETE' && pathname === '/api/battle/accounts/me') {
        const account = store.deleteAccount(resolveBearer(req));
        // Remove live state containing the account as well as its persisted record.
        const removedRoomIds = new Set();
        for (const [id, rm] of rooms) {
          if (rm.players.some(p => p && p.accountId === account.accountId)) {
            if (rm.tickTimer) clearInterval(rm.tickTimer);
            rooms.delete(id);
            removedRoomIds.add(id);
          }
        }
        for (const [id, ch] of challenges) {
          if (ch.targetUserId === account.userId.toLowerCase() ||
              String(ch.from?.userId || '').toLowerCase() === account.userId.toLowerCase() ||
              removedRoomIds.has(ch.roomId)) challenges.delete(id);
        }
        return sendJson(200, { deleted: true });
      }

      // 2.6) 실시간 점수 · 승률 · 계급 순위표 GET /api/battle/leaderboard
      if (req.method === 'GET' && pathname === '/api/battle/leaderboard') {
        const scope = String(urlObj.searchParams.get('scope') || 'all');
        const schoolName = String(urlObj.searchParams.get('schoolName') || '').trim();
        const className = String(urlObj.searchParams.get('className') || '').trim();
        const accountToken = resolveBearer(req);
        const viewer = accountToken ? store.authenticateAccount(accountToken) : null;
        const { leaderboard, schoolTop, classTop, myRank } = store.getLeaderboard({
          scope,
          schoolName,
          className,
          viewerAccountId: viewer?.accountId || null,
          limit: 20,
        });
        return sendJson(200, {
          leaderboard,
          schoolTop,
          classTop,
          myRank: myRank || null,
          rankedRewardsEnabled: true,
        });
      }

      // 2.7) 대기 중인 대결 요청 조회 GET /api/battle/challenges/pending?userId=...
      if (req.method === 'GET' && pathname === '/api/battle/challenges/pending') {
        const account = store.authenticateAccount(resolveBearer(req));
        const uid = String(urlObj.searchParams.get('userId') || '').trim().toLowerCase();
        if (uid && uid !== String(account.userId).toLowerCase()) return sendJson(403, { error: 'FORBIDDEN_ACCOUNT' });
        const targetId = String(account.userId).toLowerCase();
        let found = null;
        for (const [cid, ch] of challenges.entries()) {
          if (ch.targetUserId === targetId && ch.status === 'PENDING') {
            found = ch;
            break;
          }
        }
        return sendJson(200, { challenge: found });
      }

      const voiceMatch = pathname.match(/^\/api\/battle\/rooms\/([A-Za-z0-9_-]+)\/voice$/);
      if (req.method === 'GET' && voiceMatch) {
        cleanupExpiredRooms();
        const rm = rooms.get(voiceMatch[1]);
        if (!rm) return sendJson(404, { error: 'ROOM_NOT_FOUND' });
        return sendJson(200, voice.view(rm, resolveBearer(req), urlObj.searchParams.get('after') || 0));
      }

      // 3) 방 상태 조회 GET /api/battle/rooms/:roomId/state
      const stateMatch = pathname.match(/^\/api\/battle\/rooms\/([A-Za-z0-9_-]+)\/state$/);
      if (req.method === 'GET' && stateMatch) {
        cleanupExpiredRooms();
        const rm = rooms.get(stateMatch[1]);
        if (!rm) return sendJson(404, { error: 'ROOM_NOT_FOUND' });
        const token = resolveBearer(req);
        const slot = rm.tokens.get(token);
        if (slot === undefined) return sendJson(401, { error: 'UNAUTHORIZED' });
        rm.lastSeen.set(token, now());
        return sendJson(200, {
          roomId: rm.id,
          roomTitle: rm.roomTitle || `${rm.players[0]?.name || '호스트'}의 방`,
          status: rm.status,
          matchNumber: rm.matchNumber || 0,
          slot,
          maxPlayers: rm.maxPlayers,
          presentSlots: [...rm.tokens.values()],
          rankedRewardsEnabled: false,
          verifiedRankingEligible: rm.players.length >= 2 && rm.players.every((p) => Boolean(p?.accountId))
            && new Set(rm.players.map((p) => p.accountId)).size === rm.players.length,
          verifiedRankingPending: Boolean(rm.pendingRankResults?.length),
          inviteCode: rm.inviteCode,
          approvalCode: slot === 0 && rm.status === 'WAITING_APPROVAL' ? rm.approvalCode : undefined,
          players: rm.players.map((p, idx) => ({ slot: idx, name: p.name, charKey: p.charKey })),
          rematch: rematchView(rm),
          snapshot: rm.sim ? rm.sim.snapshot() : null,
        });
      }

      if (req.method !== 'POST') {
        return sendJson(404, { error: 'NOT_FOUND' });
      }

      // JSON Body 파싱 (최대 4KB)
      let rawBody = '';
      for await (const chunk of req) {
        rawBody += chunk;
        if (Buffer.byteLength(rawBody) > (voiceMatch ? 16384 : 4096)) return sendJson(413, { error: 'BODY_TOO_LARGE' });
      }
      const body = rawBody ? JSON.parse(rawBody) : {};
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendJson(400, { error: 'INVALID_JSON' });
      }

      if (voiceMatch) {
        cleanupExpiredRooms();
        const rm = rooms.get(voiceMatch[1]);
        if (!rm) return sendJson(404, { error: 'ROOM_NOT_FOUND' });
        return sendJson(200, await voice.act(rm, resolveBearer(req), body));
      }

      // 3.5) 계정 등록/로그인 POST /api/battle/accounts
      if (pathname === '/api/battle/accounts') {
        const result = store.registerOrLoginAccount({
          userId: body.userId,
          nickname: body.nickname,
          schoolName: body.schoolName,
          className: body.className,
          accountToken: resolveBearer(req),
        });
        return sendJson(result.created ? 201 : 200, result);
      }

      // 3.6) 멱등 전적/XP 보상 POST /api/battle/accounts/reward
      if (pathname === '/api/battle/accounts/reward') {
        return sendJson(403, { error: 'SERVER_MATCH_REWARDS_ONLY' });
      }

      // 3.7) 기존 localStorage 진행도 1회 멱등 이관 POST /api/battle/accounts/migrate-local
      if (pathname === '/api/battle/accounts/migrate-local') {
        return sendJson(403, { error: 'UNVERIFIED_LOCAL_PROGRESS_DISABLED' });
      }

      // 4) 방 생성 POST /api/battle/rooms
      if (pathname === '/api/battle/rooms') {
        cleanupExpiredRooms();
        if (rooms.size >= MAX_ROOMS) return sendJson(429, { error: 'SERVER_FULL' });

        const roomId = `rm_${randomCode(6)}`;
        const inviteCode = randomCode(6);
        const hostToken = randomToken();
        const mapPreset = String(body.mapPreset || 'archipelago');
        let hostAccount = null;
        const hostAccountToken = body.accountToken ? String(body.accountToken) : '';
        if (hostAccountToken) {
          hostAccount = store.authenticateAccount(hostAccountToken);
        }
        const hostPlayer = {
          charKey: String(body.charKey || 'M01_MOCHI'),
          name: String(body.name || (hostAccount && hostAccount.nickname) || '호스트').slice(0, 18),
          accountId: hostAccount ? hostAccount.accountId : null,
          accountToken: hostAccount ? hostAccountToken : null,
        };

        const maxPlayers = Number(body.maxPlayers) === 3 ? 3 : 2;
        const roomTitle = String(body.roomTitle || `${hostPlayer.name}의 방`).trim().slice(0, 28) || `${hostPlayer.name}의 방`;
        const schoolName = String(body.schoolName || (hostAccount && hostAccount.schoolName) || '').slice(0, 32);
        const className = String(body.className || (hostAccount && hostAccount.className) || '').slice(0, 24);
        const scope = body.scope === 'class' || body.scope === 'school' ? body.scope : 'all';
        const rm = {
          id: roomId,
          inviteCode,
          roomTitle,
          inviteConsumed: false,
          maxPlayers,
          schoolName,
          className,
          scope,
          approvalCode: randomCode(4),
          status: 'WAITING_GUEST',
          mapPreset,
          players: [hostPlayer],
          tokens: new Map([[hostToken, 0]]),
          sequences: new Map([[hostToken, 0]]),
          sim: null,
          tickTimer: null,
          createdAt: now(),
          lastSeen: new Map([[hostToken, now()]]),
        };
        rooms.set(roomId, rm);

        return sendJson(201, {
          roomId,
          inviteCode,
          memberToken: hostToken,
          slot: 0,
          maxPlayers,
          status: rm.status,
        });
      }

      // 5) 방 참가 POST /api/battle/rooms/join
      if (pathname === '/api/battle/rooms/join') {
        cleanupExpiredRooms();
        const code = String(body.inviteCode || '').trim().toUpperCase();
        if (!code) return sendJson(400, { error: 'MISSING_INVITE_CODE' });

        let targetRoom = null;
        for (const rm of rooms.values()) {
          if (
            rm.inviteCode === code &&
            !rm.inviteConsumed &&
            (rm.status === 'WAITING_GUEST' || rm.status === 'WAITING_APPROVAL') &&
            rm.players.length < (rm.maxPlayers || 2)
          ) {
            targetRoom = rm;
            break;
          }
        }
        if (!targetRoom) return sendJson(404, { error: 'INVALID_OR_USED_INVITE' });

        const assignedSlot = targetRoom.players.length;
        const guestToken = randomToken();
        let guestAccount = null;
        const guestAccountToken = body.accountToken ? String(body.accountToken) : '';
        if (guestAccountToken) {
          guestAccount = store.authenticateAccount(guestAccountToken);
        }
        if (guestAccount && targetRoom.players.some(p => p.accountId === guestAccount.accountId)) {
          return sendJson(409, { error: 'ACCOUNT_ALREADY_IN_ROOM' });
        }
        targetRoom.tokens.set(guestToken, assignedSlot);
        targetRoom.sequences.set(guestToken, 0);
        targetRoom.lastSeen.set(guestToken, now());
        const newPlayer = {
          charKey: String(body.charKey || (assignedSlot === 1 ? 'M05_SODAPIN' : 'M02_PUDDING')),
          name: String(body.name || (guestAccount && guestAccount.nickname) || `플레이어${assignedSlot + 1}`).slice(0, 18),
          accountId: guestAccount ? guestAccount.accountId : null,
          accountToken: guestAccount ? guestAccountToken : null,
        };
        targetRoom.players.push(newPlayer);
        targetRoom.inviteConsumed = targetRoom.players.length >= (targetRoom.maxPlayers || 2);

        if (targetRoom.inviteConsumed && targetRoom.status !== 'ACTIVE') {
          startRoomMatch(targetRoom);
        }

        return sendJson(200, {
          roomId: targetRoom.id,
          memberToken: guestToken,
          slot: assignedSlot,
          maxPlayers: targetRoom.maxPlayers,
          status: targetRoom.status,
          matchNumber: targetRoom.matchNumber || 0,
          snapshot: targetRoom.sim ? targetRoom.sim.snapshot() : null,
        });
      }

      // 6) 방 시작 승인 POST /api/battle/rooms/:roomId/approve
      const approveMatch = pathname.match(/^\/api\/battle\/rooms\/([A-Za-z0-9_-]+)\/approve$/);
      if (approveMatch) {
        const rm = rooms.get(approveMatch[1]);
        if (!rm) return sendJson(404, { error: 'ROOM_NOT_FOUND' });
        const token = resolveBearer(req);
        if (rm.tokens.get(token) !== 0) return sendJson(403, { error: 'HOST_ONLY' });
        if (rm.status !== 'WAITING_APPROVAL') return sendJson(409, { error: 'INVALID_ROOM_STATE' });

        startRoomMatch(rm);

        return sendJson(200, {
          roomId: rm.id,
          status: rm.status,
          matchNumber: rm.matchNumber,
          snapshot: rm.sim.snapshot(),
        });
      }

      // 7) 게임 액션 POST /api/battle/rooms/:roomId/action
      const actionMatch = pathname.match(/^\/api\/battle\/rooms\/([A-Za-z0-9_-]+)\/action$/);
      if (actionMatch) {
        const rm = rooms.get(actionMatch[1]);
        if (!rm) return sendJson(404, { error: 'ROOM_NOT_FOUND' });
        const token = resolveBearer(req);
        const slot = rm.tokens.get(token);
        if (slot === undefined) return sendJson(401, { error: 'UNAUTHORIZED' });
        if (rm.status !== 'ACTIVE' || !rm.sim) return sendJson(409, { error: 'MATCH_NOT_ACTIVE' });
        if (Number(body.matchNumber ?? 1) !== rm.matchNumber) return sendJson(409, { error: 'STALE_MATCH' });

        const seq = Number(body.seq);
        const prevSeq = rm.sequences.get(token) || 0;
        if (!Number.isSafeInteger(seq) || seq <= prevSeq) {
          return sendJson(409, { error: 'STALE_OR_REPLAY_SEQUENCE' });
        }

        const result = rm.sim.act(slot, body);
        rm.sequences.set(token, seq);
        rm.lastSeen.set(token, now());
        return sendJson(200, { accepted: true, seq, ...result });
      }

      // A rematch keeps the same room and starts only after every participant agrees.
      const rematchMatch = pathname.match(/^\/api\/battle\/rooms\/([A-Za-z0-9_-]+)\/rematch$/);
      if (rematchMatch) {
        cleanupExpiredRooms();
        const rm = rooms.get(rematchMatch[1]);
        if (!rm) return sendJson(404, { error: 'ROOM_NOT_FOUND' });
        const token = resolveBearer(req);
        const slot = rm.tokens.get(token);
        if (slot === undefined) return sendJson(401, { error: 'UNAUTHORIZED' });
        if (rm.status !== 'FINISHED') return sendJson(409, { error: 'MATCH_NOT_FINISHED' });
        if (body.matchNumber !== undefined && Number(body.matchNumber) !== rm.matchNumber) {
          return sendJson(409, { error: 'STALE_MATCH' });
        }
        if (rm.tokens.size < rm.players.length) return sendJson(409, { error: 'OPPONENT_LEFT' });
        rm.lastSeen.set(token, now());
        const action = String(body.action || '');
        if (action === 'request') {
          if (rm.rematch?.status === 'pending') {
            if (rm.rematch.requesterSlot !== slot) return sendJson(409, { error: 'REMATCH_ALREADY_REQUESTED' });
          } else {
            rm.rematch = { id: randomCode(10), status: 'pending', requesterSlot: slot,
              acceptedSlots: new Set([slot]), expiresAt: now() + REMATCH_WAIT_MS };
          }
        } else {
          if (!rm.rematch || rm.rematch.status !== 'pending') return sendJson(409, { error: 'REMATCH_NOT_PENDING' });
          if (!body.offerId || body.offerId !== rm.rematch.id) return sendJson(409, { error: 'STALE_REMATCH' });
          if (action === 'cancel' && slot === rm.rematch.requesterSlot) {
            rm.rematch.status = 'cancelled';
          } else if (action === 'decline' && slot !== rm.rematch.requesterSlot) {
            rm.rematch.status = 'declined';
          } else if (action === 'accept' && slot !== rm.rematch.requesterSlot) {
            rm.rematch.acceptedSlots.add(slot);
            if (rm.rematch.acceptedSlots.size === rm.players.length) startRoomMatch(rm);
          } else {
            return sendJson(409, { error: 'INVALID_REMATCH_ACTION' });
          }
        }
        return sendJson(200, { status: rm.status, matchNumber: rm.matchNumber,
          rematch: rematchView(rm), snapshot: rm.sim?.snapshot() || null });
      }

      // Explicit leave is a forfeit in an active match and releases a waiting slot.
      const leaveMatch = pathname.match(/^\/api\/battle\/rooms\/([A-Za-z0-9_-]+)\/leave$/);
      if (leaveMatch) {
        const rm = rooms.get(leaveMatch[1]);
        if (!rm) return sendJson(404, { error: 'ROOM_NOT_FOUND' });
        const token = resolveBearer(req);
        const slot = rm.tokens.get(token);
        if (slot === undefined) return sendJson(401, { error: 'UNAUTHORIZED' });
        rm.tokens.delete(token); rm.sequences.delete(token); rm.lastSeen.delete(token);
        if (rm.status === 'ACTIVE') {
          rm.sim.forfeitSlots([slot]);
          finishRoomIfEnded(rm);
        } else if (!rm.sim && slot === 0) {
          rooms.delete(rm.id);
        } else if (!rm.sim) {
          rm.players.splice(slot, 1);
          for (const [other, index] of rm.tokens) if (index > slot) rm.tokens.set(other, index - 1);
          rm.inviteConsumed = false;
        }
        return sendJson(200, { left: true });
      }

      // 8) 대결 요청 보내기 POST /api/battle/challenges
      if (pathname === '/api/battle/challenges') {
        const account = store.authenticateAccount(resolveBearer(req));
        const targetUserId = String(body.targetUserId || '').trim().toLowerCase();
        const inviteCode = String(body.inviteCode || '').trim().toUpperCase();
        if (!targetUserId || !inviteCode) return sendJson(400, { error: 'MISSING_CHALLENGE_FIELDS' });
        const rm = rooms.get(String(body.roomId || ''));
        if (!rm || rm.status !== 'WAITING_GUEST' || rm.inviteCode !== inviteCode ||
            rm.players[0]?.accountId !== account.accountId) return sendJson(403, { error: 'FORBIDDEN_ROOM' });
        if (targetUserId === String(account.userId).toLowerCase()) return sendJson(400, { error: 'SELF_CHALLENGE' });
        if (challenges.size >= 500) return sendJson(429, { error: 'CHALLENGE_LIMIT' });
        if ([...challenges.values()].some((ch) => ch.roomId === rm.id && ch.status === 'PENDING')) {
          return sendJson(429, { error: 'CHALLENGE_ALREADY_PENDING' });
        }
        const cid = `chg_${randomCode(6)}`;
        const ch = {
          id: cid,
          targetUserId,
          inviteCode,
          roomId: rm.id,
          from: {
            userId: account.userId,
            nickname: account.nickname,
            schoolName: account.schoolName || '',
            className: account.className || '',
          },
          status: 'PENDING',
          createdAt: now(),
        };
        challenges.set(cid, ch);
        return sendJson(201, { challenge: ch });
      }

      // 9) 대결 요청 응답 POST /api/battle/challenges/:id/respond
      const chgRespMatch = pathname.match(/^\/api\/battle\/challenges\/([A-Za-z0-9_-]+)\/respond$/);
      if (chgRespMatch) {
        const account = store.authenticateAccount(resolveBearer(req));
        const ch = challenges.get(chgRespMatch[1]);
        if (!ch) return sendJson(404, { error: 'CHALLENGE_NOT_FOUND' });
        if (ch.targetUserId !== String(account.userId).toLowerCase()) return sendJson(403, { error: 'FORBIDDEN_ACCOUNT' });
        if (ch.status !== 'PENDING') return sendJson(409, { error: 'CHALLENGE_ALREADY_RESPONDED' });
        ch.status = body.accept ? 'ACCEPTED' : 'DECLINED';
        return sendJson(200, { challenge: ch });
      }

      return sendJson(404, { error: 'NOT_FOUND' });
    } catch (err) {
      if (err instanceof StoreError || err instanceof VoiceRoomError) {
        return sendJson(err.status, { error: err.code, message: err.message });
      }
      return sendJson(err instanceof SyntaxError ? 400 : 409, { error: err.message || 'BAD_REQUEST' });
    }
  });

  server.on('close', () => {
    clearInterval(maintenanceTimer);
    for (const rm of rooms.values()) {
      if (rm.tickTimer) clearInterval(rm.tickTimer);
    }
    rooms.clear();
  });

  return new Promise((resolve) => {
    server.listen(port, host, () => resolve(server));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bindPort = Number(process.env.PORT || process.env.BATTLE_PORT || 8791);
  const bindHost = process.env.BATTLE_HOST || process.env.HOST || '0.0.0.0';
  const srv = await startBattleServer(bindPort, bindHost);
  console.log(`Boltaengi Battle Server listening at http://${bindHost}:${srv.address().port}/battle/`);
}
