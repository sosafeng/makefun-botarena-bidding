'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { bid, bot, playDuel, simulate, COST } = require('./main.js');

test('deterministic and valid over the whole input grid', () => {
  for (let size = 1; size <= 5; size++) {
    for (let ceiling = 8; ceiling <= 28; ceiling++) {
      for (const capacityLeft of [0, 1, 3, 5, 12, 24]) {
        for (const ordersLeft of [1, 2, 5, 15, 30]) {
          for (const seat of [0, 1]) {
            const v1 = bid({ size, ceiling, cost: COST }, { capacityLeft, ordersLeft, seat });
            const v2 = bid({ size, ceiling, cost: COST }, { capacityLeft, ordersLeft, seat });
            assert.strictEqual(v1, v2);
            if (capacityLeft < size) assert.strictEqual(v1, null);
            if (v1 !== null) {
              assert.ok(Number.isInteger(v1));
              assert.ok(v1 > COST && v1 <= ceiling);
              assert.ok(capacityLeft >= size);
            }
          }
        }
      }
    }
  }
});

test('calling conventions agree', () => {
  const a = bid({ size: 3, ceiling: 20 }, { capacityLeft: 24, ordersLeft: 30, seat: 0 });
  const b = bid({ order: { size: 3, ceiling: 20, cost: 3 }, capacityLeft: 24, ordersLeft: 30, seat: 0 });
  const c = bot.decide({ order: { size: 3, ceiling: 20, cost: 3 }, capacityLeft: 24, ordersLeft: 30, seat: 0 });
  assert.strictEqual(a, b);
  assert.strictEqual(a, c);
});

test('passes thin large orders early, takes fat small ones', () => {
  assert.strictEqual(
    bid({ size: 5, ceiling: 10 }, { capacityLeft: 24, ordersLeft: 30, seat: 0 }), null);
  const fat = bid({ size: 1, ceiling: 28 }, { capacityLeft: 24, ordersLeft: 30, seat: 0 });
  assert.ok(fat > COST && fat <= 28);
});

test('mirror duel is an exact draw (seat swap cancels tie priority)', () => {
  for (const seed of [1, 7, 42, 99]) {
    const [a, b] = playDuel(bid, bid, seed, 'total');
    assert.strictEqual(a, b);
  }
});

test('beats the opponent pool on average in simulation', () => {
  const seeds = Array.from({ length: 120 }, (_, i) => i + 1);
  for (const model of ['total', 'perUnit']) {
    const r = simulate(bid, seeds, model);
    assert.ok(r.avgDiff > 0, `${model} avgDiff ${r.avgDiff}`);
    assert.ok(r.winRate > 0.8, `${model} winRate ${r.winRate}`);
  }
});
