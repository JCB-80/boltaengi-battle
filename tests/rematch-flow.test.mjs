import test from 'node:test';
import assert from 'node:assert/strict';
import { startBattleServer } from '../server.mjs';

async function openRoom(t, options = {}) {
  const rewards = [];
  const store = {
    getStats: () => ({ accountCount: 2 }),
    authenticateAccount: (token) => ({ accountId: `account_${token}`, nickname: token }),
    applyReward: (reward) => rewards.push(reward),
  };
  const server = await startBattleServer(0, '127.0.0.1', { store, ...options });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/battle`;
  async function request(path, { token, body } = {}) {
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  }
  const created = await request('/rooms', { body: { name: 'host', accountToken: 'host_test', mapPreset: 'bridge', maxPlayers: 2 } });
  assert.equal(created.status, 201);
  const guest = await request('/rooms/join', { body: { inviteCode: created.data.inviteCode, name: 'guest', accountToken: 'guest_test' } });
  assert.equal(guest.status, 200);
  return { request, rewards, roomId: created.data.roomId, host: created.data.memberToken, guest: guest.data.memberToken };
}

test('a player who left the finished match is reported as unavailable for rematch', async (t) => {
  const { request, roomId, host, guest } = await openRoom(t);
  assert.equal((await request(`/rooms/${roomId}/leave`, { token: guest, body: {} })).status, 200);
  const state = await request(`/rooms/${roomId}/state`, { token: host });
  assert.equal(state.data.status, 'FINISHED');
  assert.equal(state.data.rematch?.status, 'opponent_left');
});

async function finishByPlaying({ request, roomId, host, guest }, matchNumber = 1) {
  const tokens = [host, guest];
  const sequences = [1000 * (matchNumber - 1), 1000 * (matchNumber - 1)];
  let lastShotTurn = 0;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const response = await request(`/rooms/${roomId}/state`, { token: host });
    assert.equal(response.status, 200);
    if (response.data.status === 'FINISHED') return response.data;
    const snapshot = response.data.snapshot;
    if (snapshot?.phase === 'AIM' && snapshot.turnNumber > lastShotTurn) {
      const slot = snapshot.activeSlot;
      const actor = snapshot.carts[slot];
      const shot = await request(`/rooms/${roomId}/action`, {
        token: tokens[slot],
        body: { seq: ++sequences[slot], matchNumber, type: 'FIRE', elevation: 85, power: 15,
          facing: actor.facing, shellKey: 'MEGA_MOCHI_NUKE' },
      });
      assert.equal(shot.status, 200);
      lastShotTurn = snapshot.turnNumber;
    }
    await new Promise((resolve) => setTimeout(resolve, 75));
  }
  throw new Error('The isolated match did not finish through normal shots within 60 seconds');
}

test('both players must agree before the same room starts a new match', { timeout: 130_000 }, async (t) => {
  let currentTime = 1_000_000;
  const room = await openRoom(t, { now: () => currentTime, rematchTimeoutMs: 1_000 });
  const { request, roomId, host, guest } = room;
  const ended = await finishByPlaying(room);
  assert.equal(ended.status, 'FINISHED');
  assert.equal(room.rewards.length, 2);
  const offer = await request(`/rooms/${roomId}/rematch`, { token: host, body: { action: 'request' } });
  assert.equal(offer.status, 200);
  assert.equal(offer.data.rematch.status, 'pending');
  const guestView = await request(`/rooms/${roomId}/state`, { token: guest });
  assert.equal(guestView.data.status, 'FINISHED');
  assert.equal(guestView.data.rematch.status, 'pending');
  const declined = await request(`/rooms/${roomId}/rematch`, {
    token: guest, body: { action: 'decline', offerId: offer.data.rematch.id },
  });
  assert.equal(declined.data.rematch.status, 'declined');
  const cancelledOffer = await request(`/rooms/${roomId}/rematch`, { token: host, body: { action: 'request' } });
  const cancelled = await request(`/rooms/${roomId}/rematch`, {
    token: host, body: { action: 'cancel', offerId: cancelledOffer.data.rematch.id },
  });
  assert.equal(cancelled.data.rematch.status, 'cancelled');
  const acceptCancelled = await request(`/rooms/${roomId}/rematch`, {
    token: guest, body: { action: 'accept', offerId: cancelledOffer.data.rematch.id },
  });
  assert.equal(acceptCancelled.status, 409);
  const timeoutOffer = await request(`/rooms/${roomId}/rematch`, { token: host, body: { action: 'request' } });
  currentTime += 1_001;
  const timedOut = await request(`/rooms/${roomId}/state`, { token: host });
  assert.equal(timedOut.data.status, 'FINISHED');
  assert.equal(timedOut.data.rematch.status, 'expired');
  const late = await request(`/rooms/${roomId}/rematch`, {
    token: guest, body: { action: 'accept', offerId: timeoutOffer.data.rematch.id },
  });
  assert.equal(late.status, 409);
  const nextOffer = await request(`/rooms/${roomId}/rematch`, { token: host, body: { action: 'request' } });
  const stale = await request(`/rooms/${roomId}/rematch`, {
    token: guest, body: { action: 'accept', offerId: timeoutOffer.data.rematch.id },
  });
  assert.equal(stale.status, 409);
  const accepted = await request(`/rooms/${roomId}/rematch`, {
    token: guest, body: { action: 'accept', offerId: nextOffer.data.rematch.id },
  });
  assert.equal(accepted.status, 200);
  const duplicateAccept = await request(`/rooms/${roomId}/rematch`, {
    token: guest, body: { action: 'accept', offerId: nextOffer.data.rematch.id },
  });
  assert.equal(duplicateAccept.status, 409);
  const next = await request(`/rooms/${roomId}/state`, { token: host });
  assert.equal(next.data.status, 'ACTIVE');
  assert.equal(next.data.matchNumber, 2);
  assert.equal(next.data.snapshot.turnNumber, 1);
  assert.equal(next.data.snapshot.carts.length, 2);
  assert.ok(next.data.snapshot.carts.every((cart) => cart.hp === cart.maxHp));
  const oldAction = await request(`/rooms/${roomId}/action`, {
    token: host, body: { seq: 9999, type: 'FIRE', matchNumber: 1 },
  });
  assert.equal(oldAction.status, 409);
  assert.equal(oldAction.data.error, 'STALE_MATCH');
  await finishByPlaying(room, 2);
  await request(`/rooms/${roomId}/state`, { token: host });
  // Rematches must not introduce additional rewards while the existing
  // leaderboard/reward policy is unresolved.
  assert.equal(room.rewards.length, 2);
});

test('leaving while a rematch is pending is visible to the remaining player', { timeout: 70_000 }, async (t) => {
  const room = await openRoom(t);
  const { request, roomId, host, guest } = room;
  await finishByPlaying(room);
  const offer = await request(`/rooms/${roomId}/rematch`, { token: host, body: { action: 'request' } });
  assert.equal(offer.data.rematch.status, 'pending');
  await request(`/rooms/${roomId}/leave`, { token: guest, body: {} });
  const remaining = await request(`/rooms/${roomId}/state`, { token: host });
  assert.equal(remaining.data.rematch.status, 'opponent_left');
  const retry = await request(`/rooms/${roomId}/rematch`, { token: host, body: { action: 'request' } });
  assert.equal(retry.status, 409);
  assert.equal(retry.data.error, 'OPPONENT_LEFT');
});
