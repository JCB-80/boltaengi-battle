import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startBattleServer } from '../server.mjs';

test('voice is opt-in, room-scoped, blockable and removed on leave', async (t) => {
  const root = process.env.BOLTAENGI_TEST_TMP || os.tmpdir();
  fs.mkdirSync(root, {recursive: true});
  const dataDir = fs.mkdtempSync(path.join(root, 'boltaengi-voice-'));
  const reports = [];
  const server = await startBattleServer(0, '127.0.0.1', {dataDir, voiceReportSink: report => reports.push(report)});
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/battle`;
  async function req(route, {token, body} = {}) {
    const response = await fetch(base + route, {method: body === undefined ? 'GET' : 'POST',
      headers: {...(token ? {Authorization: `Bearer ${token}`} : {}),
        ...(body === undefined ? {} : {'Content-Type': 'application/json'})},
      ...(body === undefined ? {} : {body: JSON.stringify(body)})});
    return {status: response.status, data: await response.json()};
  }
  const created = await req('/rooms', {body: {name: 'voicehost', maxPlayers: 2, mapPreset: 'bridge'}});
  const room = created.data.roomId, host = created.data.memberToken;
  const voice = `/rooms/${room}/voice`;
  assert.equal((await req(voice, {token: host})).data.joined, false);
  assert.equal((await req(voice, {token: host, body: {action: 'join', clientEpoch: 1}})).status, 409);
  assert.equal((await req(voice)).status, 401);
  const joined = await req('/rooms/join', {body: {inviteCode: created.data.inviteCode, name: 'voiceguest'}});
  const guest = joined.data.memberToken;
  const otherRoom = await req('/rooms', {body: {name: 'otherhost', maxPlayers: 2}});
  assert.equal((await req(voice, {token: otherRoom.data.memberToken})).status, 401,
    'a member credential from a different room must not read this room');
  assert.equal((await req(voice, {token: otherRoom.data.memberToken,
    body: {action: 'join', clientEpoch: 1}})).status, 401,
    'a member credential from a different room must not join this room voice');
  const a = await req(voice, {token: host, body: {action: 'join', clientEpoch: 2}});
  const b = await req(voice, {token: guest, body: {action: 'join', clientEpoch: 1}});
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  const aView = await req(voice, {token: host});
  assert.deepEqual(aView.data.peers.map(p => p.slot), [1]);
  const sent = await req(voice, {token: host, body: {action: 'signal', sessionId: a.data.sessionId,
    targetSlot: 1, targetSessionId: b.data.sessionId, message: {kind: 'offer', sdp: 'v=0\r\n'}}});
  assert.equal(sent.status, 200);
  const bView = await req(voice + '?after=0', {token: guest});
  assert.equal(bView.data.messages.length, 1);
  assert.equal(bView.data.messages[0].fromSlot, 0);
  assert.equal((await req(voice + '?after=0', {token: host})).data.messages.length, 0);
  const blocked = await req(voice, {token: host, body: {action: 'block', targetSlot: 1}});
  assert.equal(blocked.status, 200);
  assert.deepEqual((await req(voice, {token: guest})).data.peers, []);
  assert.equal((await req(voice, {token: guest, body: {action: 'signal', sessionId: b.data.sessionId,
    targetSlot: 0, targetSessionId: a.data.sessionId, message: {kind: 'answer', sdp: 'v=0\r\n'}}})).status, 409);
  const reported = await req(voice, {token: host, body: {action: 'report', targetSlot: 1,
    reason: 'HARASSMENT', audio: 'must-not-be-stored'}});
  assert.equal(reported.status, 200);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].reason, 'HARASSMENT');
  assert.ok(!JSON.stringify(reports[0]).includes('must-not-be-stored'));
  assert.ok(!JSON.stringify(reports[0]).includes(host));
  assert.equal((await req(voice, {token: host, body: {action: 'unblock', targetSlot: 1}})).status, 200);
  assert.equal((await req(voice, {token: host, body: {action: 'leave', clientEpoch: 3, sessionId: a.data.sessionId}})).status, 200);
  assert.deepEqual((await req(voice, {token: guest})).data.peers, []);
  assert.equal((await req(voice, {token: host, body: {action: 'join', clientEpoch: 2}})).status, 409);
  await req(`/rooms/${room}/leave`, {token: guest, body: {}});
  assert.equal((await req(voice, {token: guest})).status, 401);
});

test('a report persists only allowed metadata and rate-limits duplicates', async (t) => {
  const root = process.env.BOLTAENGI_TEST_TMP || os.tmpdir();
  fs.mkdirSync(root, {recursive: true});
  const dataDir = fs.mkdtempSync(path.join(root, 'boltaengi-voice-report-'));
  const server = await startBattleServer(0, '127.0.0.1', {dataDir});
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/battle`;
  async function post(route, body, token) {
    const response = await fetch(base + route, {method: 'POST', headers: {'Content-Type': 'application/json',
      ...(token ? {Authorization: `Bearer ${token}`} : {})}, body: JSON.stringify(body)});
    return {status: response.status, data: await response.json()};
  }
  const host = (await post('/rooms', {name: 'host'})).data;
  await post('/rooms/join', {inviteCode: host.inviteCode, name: 'guest'});
  const payload = {action: 'report', targetSlot: 1, reason: 'OTHER', audio: 'never-store-this', sdp: 'never-store-sdp'};
  assert.equal((await post(`/rooms/${host.roomId}/voice`, payload, host.memberToken)).status, 200);
  assert.equal((await post(`/rooms/${host.roomId}/voice`, payload, host.memberToken)).status, 429);
  const saved = fs.readFileSync(path.join(dataDir, 'voice-reports.jsonl'), 'utf8');
  assert.equal(saved.trim().split('\n').length, 1);
  assert.equal(JSON.parse(saved).reason, 'OTHER');
  assert.ok(!saved.includes('never-store-this') && !saved.includes('never-store-sdp') && !saved.includes(host.memberToken));
});
