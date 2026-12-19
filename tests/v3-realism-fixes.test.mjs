import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeAIShot } from '../src/ai.js';
import { SHELLS } from '../src/config.js';
import { VOICE_ICE_SERVERS } from '../src/roomVoice.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const flatTerrain = {
  isSolid: () => false,
  findSurfaceNear: () => ({ x: 0, y: 300 }),
};

function makeActor(overrides = {}) {
  return {
    teamId: 2,
    x: 1200,
    y: 300,
    hp: 100,
    alive: true,
    controller: 'ai',
    ultGauge: 0,
    nukeAmmo: 0,
    spec: { defaultShell: 'ACORN_SPLIT' },
    ...overrides,
  };
}

function makeCarts(actor) {
  return [
    { teamId: 1, x: 200, y: 300, hp: 100, alive: true },
    actor,
  ];
}

test('fix: AI never re-selects an exhausted limited-ammo shell (MEGA_MOCHI_NUKE hardlock)', () => {
  const nukeKey = Object.keys(SHELLS).find((k) => SHELLS[k].limitedAmmo);
  assert.ok(nukeKey, 'expected a limitedAmmo shell in config');
  const originalRandom = Math.random;
  try {
    const rng = mulberry32(20261219);
    Math.random = rng;
    for (let i = 0; i < 300; i += 1) {
      const actor = makeActor({ nukeAmmo: 0 });
      const plan = computeAIShot({
        actor,
        carts: makeCarts(actor),
        wind: 0.4,
        weather: 'CLEAR',
        terrain: flatTerrain,
        presetKey: 'lv3',
      });
      assert.ok(!plan.skipTurn);
      assert.notEqual(plan.shellKey, nukeKey, `AI re-selected exhausted nuke on sample ${i}`);
      assert.ok(SHELLS[plan.shellKey], `plan shellKey must exist: ${plan.shellKey}`);
    }
  } finally {
    Math.random = originalRandom;
  }
});

test('fix: AI may still choose the limited shell while ammo remains', () => {
  const nukeKey = Object.keys(SHELLS).find((k) => SHELLS[k].limitedAmmo);
  const originalRandom = Math.random;
  try {
    const rng = mulberry32(7);
    Math.random = rng;
    let usedNuke = false;
    for (let i = 0; i < 120 && !usedNuke; i += 1) {
      const actor = makeActor({ nukeAmmo: 1 });
      const plan = computeAIShot({
        actor,
        carts: makeCarts(actor),
        wind: 0.4,
        weather: 'CLEAR',
        terrain: flatTerrain,
        presetKey: 'lv3',
      });
      if (plan.shellKey === nukeKey) usedNuke = true;
    }
    assert.ok(usedNuke, 'AI should still be able to pick the nuke when it has ammo');
  } finally {
    Math.random = originalRandom;
  }
});

test('fix: stepAITurn falls back to the default shell instead of locking the turn', () => {
  const src = read('src/gameEngine.js');
  assert.match(src, /const fired = this\.fireActiveActor\(\);/);
  assert.match(src, /actor\.selectedShell = fallbackShell;[\s\S]{0,120}this\.fireActiveActor\(\)/);
  assert.match(src, /this\.beginNextTurn\(false\)/);
});

test('fix: team comparison uses teamId (cart.team typo regression)', () => {
  const src = read('src/gameEngine.js');
  assert.doesNotMatch(src, /\bcart\.team\b\s*!==\s*this\.activeActor\.team\b/);
  assert.match(src, /cart\.teamId !== this\.activeActor\.teamId/);
  assert.match(src, /turnTotalDamage = \(this\.turnTotalDamage \|\| 0\) \+ finalDmg/);
});

test('fix: peer voice connections use public STUN servers instead of an empty ICE list', () => {
  assert.ok(Array.isArray(VOICE_ICE_SERVERS) && VOICE_ICE_SERVERS.length >= 2);
  for (const s of VOICE_ICE_SERVERS) {
    assert.match(String(s.urls), /^stun:[a-z0-9.-]+(:\d+)?$/i);
  }
  const src = read('src/roomVoice.js');
  assert.doesNotMatch(src, /iceServers:\s*\[\s*\]/);
  assert.match(src, /new RTCPeerConnection\(\{iceServers:\s*VOICE_ICE_SERVERS\}\)/);
});
