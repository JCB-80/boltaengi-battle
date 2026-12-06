import test from 'node:test';
import assert from 'node:assert/strict';
import { OnlineSimulation } from '../server-sim.mjs';

test('online previous aim records a validated shot and resets for a new match', () => {
  const options = { mapPreset: 'bridge', players: [{ name: 'one' }, { name: 'two' }] };
  const game = new OnlineSimulation(options);
  const slot = game.activeSlot;
  assert.equal(game.snapshot().carts[slot].lastElevation, null);
  assert.equal(game.snapshot().carts[slot].lastPower, null);
  assert.throws(() => game.act(slot, { type: 'FIRE', elevation: 90, power: 40 }), /INVALID_ANGLE/);
  assert.equal(game.snapshot().carts[slot].lastElevation, null);
  game.act(slot, { type: 'FIRE', elevation: 37, power: 74 });
  assert.equal(game.snapshot().carts[slot].lastElevation, 37);
  assert.equal(game.snapshot().carts[slot].lastPower, 74);
  const next = new OnlineSimulation(options);
  assert.equal(next.snapshot().carts[slot].lastElevation, null);
  assert.equal(next.snapshot().carts[slot].lastPower, null);
});
