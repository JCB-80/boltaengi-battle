import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startBattleServer } from '../server.mjs';
import { BattlePersistentStore } from '../battle-store.mjs';

test('only server-ended matches between distinct accounts enter the ranking, including my rank', async (t) => {
  const root = process.env.BOLTAENGI_TEST_TMP || os.tmpdir();
  fs.mkdirSync(root, {recursive: true});
  const dataDir = fs.mkdtempSync(path.join(root, 'boltaengi-ranking-'));
  let server = await startBattleServer(0, '127.0.0.1', {dataDir});
  t.after(async () => { if (server?.listening) await new Promise(resolve => server.close(resolve)); });
  let base = `http://127.0.0.1:${server.address().port}/api/battle`;
  async function req(route, {token, body} = {}) {
    const response = await fetch(base + route, {method: body === undefined ? 'GET' : 'POST',
      headers: {...(token ? {Authorization: `Bearer ${token}`} : {}),
        ...(body === undefined ? {} : {'Content-Type': 'application/json'})},
      ...(body === undefined ? {} : {body: JSON.stringify(body)})});
    return {status: response.status, data: await response.json()};
  }
  async function account(name) {
    const res = await req('/accounts', {body: {userId: name, nickname: name}});
    assert.equal(res.status, 201);
    return res.data;
  }
  const alice = await account('ranking_alice');
  const bob = await account('ranking_bob');
  const unseen = await account('ranking_unplayed');
  const empty = await req('/leaderboard', {token: unseen.accountToken});
  assert.deepEqual(empty.data.leaderboard, []);
  assert.equal(empty.data.myRank, null);
  const forged = await req('/accounts/reward', {token: alice.accountToken,
    body: {deltaXp: 999, win: true, matchCompleted: true}});
  assert.equal(forged.status, 403);
  const created = await req('/rooms', {body: {accountToken: alice.accountToken, maxPlayers: 2, mapPreset: 'bridge'}});
  const joined = await req('/rooms/join', {body: {accountToken: bob.accountToken, inviteCode: created.data.inviteCode}});
  assert.equal(joined.status, 200);
  await req(`/rooms/${created.data.roomId}/leave`, {token: joined.data.memberToken, body: {}});
  const result = await req('/leaderboard', {token: alice.accountToken});
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.leaderboard.map(row => [row.userId, row.matches, row.wins, row.score]),
    [['ranking_alice', 1, 1, 100], ['ranking_bob', 1, 0, 10]]);
  assert.equal(result.data.myRank.rank, 1);
  assert.equal((await req('/leaderboard', {token: unseen.accountToken})).data.myRank, null);
  await new Promise(resolve => server.close(resolve));
  server = await startBattleServer(0, '127.0.0.1', {dataDir});
  base = `http://127.0.0.1:${server.address().port}/api/battle`;
  const reopened = await req('/leaderboard', {token: alice.accountToken});
  assert.equal(reopened.data.myRank.rank, 1);
  assert.equal(reopened.data.myRank.matches, 1);
});

test('legacy progress is preserved but cannot become verified rank; a failed save can be retried once', (t) => {
  const root = process.env.BOLTAENGI_TEST_TMP || os.tmpdir();
  fs.mkdirSync(root, {recursive: true});
  const dataDir = fs.mkdtempSync(path.join(root, 'boltaengi-ranking-retry-'));
  const store = new BattlePersistentStore({dataDir});
  const alice = store.registerOrLoginAccount({userId: 'legacy_alice', nickname: 'Alice'});
  const bob = store.registerOrLoginAccount({userId: 'legacy_bob', nickname: 'Bob'});
  store.applyReward({accountToken: alice.accountToken, idempotencyKey: 'old_unverified', deltaXp: 900, win: true});
  assert.equal(store.getLeaderboard({}).leaderboard.length, 0);
  const match = {matchKey: 'verified_test_match', participants: [
    {accountId: alice.account.accountId, slot: 0}, {accountId: bob.account.accountId, slot: 1}], winnerSlot: 0};
  const rename = fs.renameSync;
  let failBackupOnce = true;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (failBackupOnce && to === store.bakPath) { failBackupOnce = false; throw new Error('test backup write failure'); }
    return rename(from, to);
  });
  assert.throws(() => store.recordVerifiedMatch(match), /test backup write failure/);
  assert.equal(store.getLeaderboard({}).leaderboard.length, 0, 'failed save must not appear as a saved rank');
  store.recordVerifiedMatch(match);
  assert.equal(store.recordVerifiedMatch(match).deduplicated, true);
  const reopened = new BattlePersistentStore({dataDir});
  const leaderboard = reopened.getLeaderboard({}).leaderboard;
  assert.deepEqual(leaderboard.map(row => [row.userId, row.matches, row.score]),
    [['legacy_alice', 1, 100], ['legacy_bob', 1, 10]]);
  assert.equal(reopened.authenticateAccount(alice.accountToken).xp, 900, 'legacy profile progress remains intact');
});

test('an online match with an unregistered guest never enters the verified ranking', async (t) => {
  const root = process.env.BOLTAENGI_TEST_TMP || os.tmpdir();
  fs.mkdirSync(root, {recursive: true});
  const dataDir = fs.mkdtempSync(path.join(root, 'boltaengi-ranking-guest-'));
  const server = await startBattleServer(0, '127.0.0.1', {dataDir});
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/battle`;
  async function post(route, body, token) {
    const r = await fetch(base + route, {method: 'POST', headers: {'Content-Type': 'application/json',
      ...(token ? {Authorization: `Bearer ${token}`} : {})}, body: JSON.stringify(body)});
    return r.json();
  }
  const account = await post('/accounts', {userId: 'guest_rank_test', nickname: 'Tester'});
  const room = await post('/rooms', {accountToken: account.accountToken, maxPlayers: 2});
  const guest = await post('/rooms/join', {inviteCode: room.inviteCode, name: 'Guest'});
  await post(`/rooms/${room.roomId}/leave`, {}, guest.memberToken);
  const board = await (await fetch(base + '/leaderboard', {headers: {Authorization: `Bearer ${account.accountToken}`}})).json();
  assert.deepEqual(board.leaderboard, []);
  assert.equal(board.myRank, null);
});

test('my rank remains available below the displayed top twenty', () => {
  const root = process.env.BOLTAENGI_TEST_TMP || os.tmpdir();
  fs.mkdirSync(root, {recursive: true});
  const dataDir = fs.mkdtempSync(path.join(root, 'boltaengi-ranking-beyond-top-'));
  const store = new BattlePersistentStore({dataDir});
  const accounts = Array.from({length: 42}, (_, n) => store.registerOrLoginAccount({
    userId: `rank_extra_${n}`, nickname: `Player${n}`}));
  for (let i = 0; i < 21; i++) {
    store.recordVerifiedMatch({matchKey: `rank_extra_match_${i}`, participants: [
      {accountId: accounts[i].account.accountId, slot: 0},
      {accountId: accounts[i + 21].account.accountId, slot: 1}], winnerSlot: 0});
  }
  const board = store.getLeaderboard({limit: 20, viewerAccountId: accounts[41].account.accountId});
  assert.equal(board.leaderboard.length, 20);
  assert.equal(board.myRank.userId, 'rank_extra_41');
  assert.equal(board.myRank.rank, 42);
  assert.ok(!board.leaderboard.some(row => row.userId === board.myRank.userId));
});
