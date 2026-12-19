import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function imageSize(buf, file) {
  if (file.toLowerCase().endsWith('.png')) {
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if ([0xc0, 0xc1, 0xc2, 0xc3].includes(marker)) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) break;
    i += 2 + len;
  }
  throw new Error(`no size for ${file}`);
}

test('v3: story pack is generated, linked and all dialogue lines are within 28 chars', async () => {
  const doc = JSON.parse(read('docs/story/boltaengi-battle.story.json'));
  assert.equal(doc.generator.mode, 'llm');
  assert.equal(doc.anti_pattern_check.passed, true);
  assert.equal(doc.opening_hook.cut_count, 3);
  assert.ok(doc.opening_hook.duration_sec <= 15);
  assert.ok(doc.opening_hook.cuts.every((c) => c.skippable && c.line.length <= 28));
  for (const ch of doc.character_barks) {
    for (const cat of Object.values(ch.barks)) {
      for (const ln of cat.lines) assert.ok(ln.length <= 28, `${ch.name}: ${ln}`);
    }
  }
  assert.match(read('src/storyHooks.js'), /docs\/story\/boltaengi-battle\.story\.json/);
  assert.match(read('src/main.js'), /showOpeningHook/);
});

test('v3: delta clamp and input buffer constants are within the tuned ranges', () => {
  const main = read('src/main.js');
  const m = main.match(/Math\.min\(\s*(\d*\.\d+)\s*,\s*rawDtSec\s*\)/);
  assert.ok(m, 'dt clamp Math.min(0.05, rawDtSec) not found');
  const dtSec = Number(m[1]);
  assert.ok(dtSec >= 0.05 && dtSec <= 0.1, `dt clamp ${dtSec}`);
  const engine = read('src/gameEngine.js');
  const b = engine.match(/INPUT_BUFFER_MS\s*=\s*(\d+)/);
  assert.ok(b, 'INPUT_BUFFER_MS not found');
  const bufferMs = Number(b[1]);
  assert.ok(bufferMs >= 100 && bufferMs <= 150, `buffer ${bufferMs}`);
  assert.match(engine, /updateInputBuffer\(\)/);
  assert.match(engine, /requestPrimaryAction\(\)/);
});

test('v3: sawtooth difficulty and kishotenketsu stage flow behave as configured', async () => {
  const { getSawtoothTurnConfig, getKishotenketsuStage, SAWTOOTH_DIFFICULTY_CURVE, KISHOTENKETSU_STAGES } = await import('../src/stageFlow.js');
  assert.ok(SAWTOOTH_DIFFICULTY_CURVE.some((w) => w.breather));
  const t4 = getSawtoothTurnConfig(4);
  const t5 = getSawtoothTurnConfig(5);
  assert.equal(t5.breather, true, '5th wave should be a relief wave');
  assert.ok(t5.tension < t4.tension, 'sawtooth should drop after tension peak');
  assert.ok(getSawtoothTurnConfig(1).tension < getSawtoothTurnConfig(4).tension, 'early turns are gentler');
  assert.equal(KISHOTENKETSU_STAGES.length, 4);
  assert.equal(getKishotenketsuStage(1).key, 'ki');
  assert.equal(getKishotenketsuStage(3).key, 'sho');
  assert.equal(getKishotenketsuStage(5).key, 'ten');
  assert.equal(getKishotenketsuStage(9).key, 'ketsu');
});

test('v3: mobile CSS exposes touch-action, 48px targets, spacing and bottom reach', () => {
  const html = read('index.html');
  assert.match(html, /touch-action:\s*(manipulation|none)/);
  assert.match(html, /min-width:\s*48px/);
  assert.match(html, /min-height:\s*48px/);
  assert.match(html, /gap:\s*10px/);
  assert.match(html, /bottom:\s*0/);
  assert.match(html, /\.control-dock/);
});

test('v3: golden oven probability disclosure sums to 100.00% with pity and audit log', () => {
  const src = read('src/bakeryUi.js');
  assert.match(src, /100\.00%/);
  assert.match(src, /toFixed\(2\)/);
  assert.match(src, /GOLDEN_OVEN_HARD_PITY\s*=\s*10/);
  assert.match(src, /probabilitySnapshotHash/);
  assert.match(src, /appendOddsAuditLog/);
  assert.match(src, /verifyDrawAgainstProbabilitySnapshot/);
  const pct = [...src.matchAll(/\{\s*rarity:\s*'(\w+)',\s*label:[^}]*pct:\s*([\d.]+)\s*\}/g)]
    .map((m) => Number(m[2]));
  assert.equal(pct.length, 4);
  const total = Math.round(pct.reduce((a, b) => a + b, 0) * 100) / 100;
  assert.equal(total, 100);
  assert.ok(pct.every((p) => p < 100 && Number.isInteger(Math.round(p * 100))));
});

test('v3: haptics stay transient (<=20ms) and avoid createOneShot in web sources', () => {
  const files = fs.readdirSync(path.join(root, 'src')).filter((f) => f.endsWith('.js'));
  for (const f of files) {
    const src = read(`src/${f}`);
    assert.doesNotMatch(src, /vibrate\(\s*(?:[2-9]\d|\d{3,})\s*\)/, `${f} has long vibrate`);
    assert.doesNotMatch(src, /createOneShot|createWaveform/, `${f} uses one-shot/waveform`);
  }
  const haptics = read('src/haptics.js');
  assert.match(haptics, /HapticFeedbackConstants/);
  assert.match(haptics, /navigator\.vibrate\((10|15|18)\)/);
  for (const m of haptics.matchAll(/(?:tick|hit|crit):\s*(\d+)/g)) {
    assert.ok(Number(m[1]) <= 20, `haptic duration ${m[1]}ms`);
  }
});

test('v3: all 7 low-res assets are upscaled to >=512px short side with backups', () => {
  const targets = [
    'assets/characters_all.jpg',
    'assets/chars/F11_BERRY.png',
    'assets/chars/M03_CLOUD.png',
    'assets/chars/M04_BAMTOL.png',
    'assets/chars/M06_COCONYANG.png',
    'assets/chars/M07_BYEOLJJI.png',
    'assets/chars/M08_MELON.png',
  ];
  for (const rel of targets) {
    const size = imageSize(fs.readFileSync(path.join(root, rel)), rel);
    assert.ok(Math.min(size.w, size.h) >= 512, `${rel} ${size.w}x${size.h}`);
    assert.ok(fs.existsSync(path.join(root, 'docs/asset-backups/v2-original', rel)), `backup missing ${rel}`);
  }
});
