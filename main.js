#!/usr/bin/env node
'use strict';
/**
 * BotArena bidding strategy — deterministic, rules-only, no I/O.
 *
 * Duel rules assumed (from the bounty brief):
 *   - 30 orders per leg; each order needs 1..5 capacity, price ceiling 8..28.
 *   - Each bot starts a leg with 24 capacity. Cost is 3 per unit.
 *   - A bid is valid iff it is an integer, > cost (3), <= ceiling, and the
 *     bot still has at least `size` capacity left. `null` = pass.
 *   - Lowest valid bid wins; ties go to seat 0 (fixed seat priority).
 *   - The same 30 orders are played twice with the seats swapped.
 *
 * Strategy in one line: ask a high share (~88%) of headroom (ceiling - cost),
 * a little less for fat ceilings, a little more for large orders, and pass
 * on any order whose profit per capacity unit is thin while plenty of
 * orders remain. Total demand (~90 units) far exceeds combined capacity
 * (48), so capacity is the scarce asset: letting the opponent fill up on
 * mediocre orders and reserving capacity for small, fat orders beats
 * bidding keenly for volume. The pass guard lifts once capacity per
 * remaining order is high, so capacity does not expire unused.
 *
 * The function is pure: same input -> same output. No Math.random, no clock,
 * no hidden state between calls. Parameters below were tuned with the
 * built-in simulator (`node main.js`) and `optimize.js` against a pool of
 * opponent archetypes under two profit readings (profit = bid - cost, and
 * profit = (bid - cost) * size); the size term keeps it sound under both.
 *
 * Usage:
 *   const { bid } = require('./main.js');
 *   bid({ size: 3, ceiling: 20 }, { capacityLeft: 24, ordersLeft: 30, seat: 0 });
 *   // or arena style:
 *   bid({ order: { size: 3, ceiling: 20, cost: 3 }, capacityLeft: 24,
 *         ordersLeft: 30, seat: 0 });
 *   node main.js          # self-test + simulation summary
 */

const COST = 3;
const START_CAPACITY = 24;
const ORDERS_PER_LEG = 30;

// Tuned by optimize.js (see README "Simulation"). Do not hand-edit lightly.
const PARAMS = Object.freeze({
  baseShare: 0.88, // share of headroom asked at neutral conditions
  qualityAdj: 0.23, // share reduction per +20 ceiling above 18 (grab fat orders)
  sizeAdj: 0.055, // extra share per capacity unit above 1
  scarcityAdj: 0, // tuned to 0: pressure acts through the pass guard instead
  capAbs: 27, // never ask more than this, however fat the ceiling
  endgameShare: 0.97, // share multiplier when <= 3 orders left
  passPerCap: 4.5, // pass if (bid-cost)/size below this and orders remain
  seat1Shade: 0, // tuned to 0: shading cost more profit than ties it won
});

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Normalise the several calling conventions into one state shape. */
function normalise(a, b) {
  let order = {};
  let state = {};
  if (a && typeof a === 'object' && a.order && typeof a.order === 'object') {
    state = a;
    order = a.order;
  } else {
    order = a || {};
    state = b || {};
    if (state.order && typeof state.order === 'object') order = state.order;
  }
  const size = Math.max(1, Math.round(num(
    order.size ?? order.capacity ?? order.units ?? order.quantity, 1)));
  const ceiling = Math.floor(num(
    order.ceiling ?? order.maxPrice ?? order.priceCeiling ?? order.cap, 0));
  const cost = num(order.cost ?? state.cost, COST);
  const orderIndex = Math.round(num(
    state.orderIndex ?? state.round ?? state.index ?? order.index, 0));
  const ordersLeft = Math.max(1, Math.round(num(
    state.ordersLeft ?? state.remainingOrders ?? state.ordersRemaining,
    ORDERS_PER_LEG - orderIndex)));
  const capacityLeft = num(
    state.capacityLeft ?? state.remainingCapacity ?? state.capacity,
    START_CAPACITY);
  const seat = Math.round(num(state.seat, 0)) === 1 ? 1 : 0;
  return { size, ceiling, cost, ordersLeft, capacityLeft, seat };
}

/** Build a bid function from a parameter set (used by optimize.js). */
function createStrategy(params) {
  const p = Object.assign({}, PARAMS, params || {});
  return function strategyBid(a, b) {
    const s = normalise(a, b);
    // Hard rules first: never emit an invalid bid.
    if (s.ceiling <= s.cost) return null; // no integer bid can beat cost
    if (s.capacityLeft < s.size) return null; // not enough capacity

    const headroom = s.ceiling - s.cost;
    // Capacity per remaining order: 24/30 = 0.8 at the start. Below that,
    // capacity is the binding constraint and each unit must earn more;
    // above it, capacity risks expiring unused, so bid keener.
    const pressure = s.capacityLeft / s.ordersLeft;

    let share = p.baseShare
      - p.qualityAdj * (s.ceiling - 18) / 20
      + p.sizeAdj * (s.size - 1)
      + p.scarcityAdj * (0.8 - pressure);

    // Endgame: leftover capacity is worthless after the last order.
    if (s.ordersLeft <= 3) share *= p.endgameShare;
    else if (s.capacityLeft >= s.ordersLeft * 3) share *= 0.75;

    share = Math.min(0.97, Math.max(0.04, share));
    let target = s.cost + share * headroom;
    target = Math.min(target, p.capAbs, s.ceiling);
    let bidValue = Math.max(s.cost + 1, Math.round(target));

    // Seat 1 loses ties, so shade one point when there is room to do so
    // without dropping to the bare floor on a fat order.
    if (s.seat === 1 && p.seat1Shade > 0 && bidValue > s.cost + 2) {
      bidValue -= p.seat1Shade;
    }
    bidValue = Math.min(s.ceiling, Math.max(s.cost + 1, bidValue));

    // Pass on thin orders while better ones may still come. Profit per
    // capacity unit is the right yardstick if profit is bid-cost in total,
    // and a mild selectivity filter if profit is per unit.
    // The threshold eases gradually as capacity per remaining order rises
    // from the 0.8 start toward 1.6 (instead of a cliff at 1.6), so
    // mediocre orders start being taken while there is still time to fill
    // capacity. At 2000 duels/opponent this beats the cliff guard under
    // both profit readings: total 182.2 vs 182.0, per-unit 378.0 vs 366.6.
    const profitPerCap = (bidValue - s.cost) / s.size;
    const expiry = Math.min(1, Math.max(0, (pressure - 0.8) / 0.8));
    const effectivePass = p.passPerCap * (1 - 0.15 * expiry);
    if (profitPerCap < effectivePass && s.ordersLeft > 4 && pressure < 1.6) {
      return null;
    }
    return bidValue;
  };
}

const bid = createStrategy(PARAMS);

/** Arena-style bot object: decide(state) -> integer bid | null. */
const bot = Object.freeze({
  id: 'freigeist-bidder',
  name: 'Freigeist Bidder',
  version: '1',
  blurb: 'Deterministic headroom-share bidder: keener for fat ceilings and ' +
    'in the endgame, dearer when capacity is scarce or the order is large, ' +
    'passes on thin profit-per-capacity orders.',
  decide(state) { return bid(state); },
});

/* ------------------------------------------------------------------ */
/* Simulator (self-test only; the strategy itself uses none of this)   */
/* ------------------------------------------------------------------ */

/** Deterministic PRNG so simulations replay exactly. */
function mulberry32(seed) {
  let t = seed >>> 0;
  return function next() {
    t += 0x6D2B79F5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function makeOrders(seed) {
  const rng = mulberry32(seed);
  const orders = [];
  for (let i = 0; i < ORDERS_PER_LEG; i++) {
    orders.push({
      size: 1 + Math.floor(rng() * 5), // 1..5
      ceiling: 8 + Math.floor(rng() * 21), // 8..28
      cost: COST,
    });
  }
  return orders;
}

function validBid(v, order, capacityLeft) {
  return Number.isInteger(v) && v > order.cost && v <= order.ceiling &&
    capacityLeft >= order.size;
}

/**
 * Play one leg. bots[seat] is a function(state) -> bid|null.
 * profitModel: 'total' -> bid-cost; 'perUnit' -> (bid-cost)*size.
 */
function playLeg(bots, orders, seed, profitModel) {
  const capacity = [START_CAPACITY, START_CAPACITY];
  const score = [0, 0];
  for (let i = 0; i < orders.length; i++) {
    const order = orders[i];
    const bids = [null, null];
    for (let seat = 0; seat < 2; seat++) {
      const rng = mulberry32((seed * 1000003) ^ (i * 131) ^ (seat * 17))();
      const state = {
        order, seat, orderIndex: i, ordersLeft: orders.length - i,
        capacityLeft: capacity[seat], score: score[seat], rng,
      };
      const v = bots[seat](state);
      bids[seat] = validBid(v, order, capacity[seat]) ? v : null;
    }
    let winner = -1;
    if (bids[0] !== null && bids[1] !== null) winner = bids[0] <= bids[1] ? 0 : 1;
    else if (bids[0] !== null) winner = 0;
    else if (bids[1] !== null) winner = 1;
    if (winner >= 0) {
      capacity[winner] -= order.size;
      score[winner] += (bids[winner] - order.cost) *
        (profitModel === 'perUnit' ? order.size : 1);
    }
  }
  return { score, capacity };
}

/** Full duel: same orders twice, seats swapped. Returns [scoreA, scoreB]. */
function playDuel(botA, botB, seed, profitModel) {
  const orders = makeOrders(seed);
  const leg1 = playLeg([botA, botB], orders, seed, profitModel);
  const leg2 = playLeg([botB, botA], orders, seed ^ 0x9e3779b9, profitModel);
  return [leg1.score[0] + leg2.score[1], leg1.score[1] + leg2.score[0]];
}

/** Opponent archetypes for simulation / optimisation. */
function clampTo(state, v) {
  if (state.capacityLeft < state.order.size) return null;
  return Math.max(state.order.cost + 1,
    Math.min(state.order.ceiling, Math.round(v)));
}
const OPPONENTS = {
  sprint4: (s) => clampTo(s, 4),
  fixed8: (s) => clampTo(s, 8),
  fixed12: (s) => clampTo(s, 12),
  ceil45: (s) => clampTo(s, s.order.ceiling * 0.45),
  ceil60: (s) => clampTo(s, s.order.ceiling * 0.60),
  ceil75: (s) => clampTo(s, s.order.ceiling * 0.75),
  ceil90: (s) => clampTo(s, s.order.ceiling * 0.90),
  marge: (s) => clampTo(s, s.order.ceiling - 2),
  wall: (s) => {
    if (s.order.ceiling - s.order.cost < 7 && s.ordersLeft > 4) return null;
    return clampTo(s, s.order.cost + (s.order.ceiling - s.order.cost) * 0.5);
  },
  selective: (s) => (s.order.ceiling >= 20
    ? clampTo(s, s.order.ceiling * 0.6) : null),
  lateFiller: (s) => clampTo(s, s.ordersLeft > 10
    ? s.order.ceiling - 1 : s.order.ceiling * 0.5),
  seededRandom: (s) => (s.rng < 0.1 ? null
    : clampTo(s, s.order.cost + 1 + s.rng * (s.order.ceiling - s.order.cost - 1))),
  patient85: (s) => clampTo(s, s.order.cost + (s.order.ceiling - s.order.cost) * 0.85),
  undercut3: (s) => clampTo(s, s.order.ceiling - 3),
  fatHunter: (s) => {
    if ((s.order.ceiling < 18 || s.order.size > 3) && s.ordersLeft > 5) return null;
    return clampTo(s, s.order.ceiling - 2);
  },
  taktikLike: (s) => {
    const scarcity = s.capacityLeft / Math.max(1, s.ordersLeft);
    const margin = scarcity > 1.2 ? 1 : scarcity > 0.7 ? 3 : 6;
    return clampTo(s, s.order.cost + margin);
  },
};

function simulate(strategy, seeds, profitModel) {
  const rows = [];
  let totDiff = 0;
  let totWins = 0;
  let totDuels = 0;
  for (const [name, opp] of Object.entries(OPPONENTS)) {
    let diff = 0;
    let mine = 0;
    let theirs = 0;
    let wins = 0;
    for (const seed of seeds) {
      const [a, b] = playDuel(strategy, opp, seed, profitModel);
      diff += a - b; mine += a; theirs += b;
      if (a > b) wins++;
    }
    rows.push({
      opponent: name,
      avgMine: mine / seeds.length,
      avgTheirs: theirs / seeds.length,
      avgDiff: diff / seeds.length,
      winRate: wins / seeds.length,
    });
    totDiff += diff; totWins += wins; totDuels += seeds.length;
  }
  return { rows, avgDiff: totDiff / totDuels, winRate: totWins / totDuels };
}

function selfTest() {
  const assert = require('node:assert');
  // Determinism + validity over the whole input grid.
  for (let size = 1; size <= 5; size++) {
    for (let ceiling = 8; ceiling <= 28; ceiling++) {
      for (const capacityLeft of [0, 1, 3, 5, 12, 24]) {
        for (const ordersLeft of [1, 2, 5, 15, 30]) {
          for (const seat of [0, 1]) {
            const input = [{ size, ceiling, cost: COST },
              { capacityLeft, ordersLeft, seat }];
            const v1 = bid(input[0], input[1]);
            const v2 = bid(input[0], input[1]);
            assert.strictEqual(v1, v2, 'deterministic');
            if (v1 !== null) {
              assert.ok(Number.isInteger(v1), 'integer bid');
              assert.ok(v1 > COST && v1 <= ceiling, 'within (cost, ceiling]');
              assert.ok(capacityLeft >= size, 'enough capacity');
            }
            if (capacityLeft < size) assert.strictEqual(v1, null, 'must pass');
          }
        }
      }
    }
  }
  // Calling conventions agree.
  const x = bid({ size: 3, ceiling: 20 }, { capacityLeft: 24, ordersLeft: 30, seat: 0 });
  const y = bid({ order: { size: 3, ceiling: 20, cost: 3 }, capacityLeft: 24, ordersLeft: 30, seat: 0 });
  assert.strictEqual(x, y);
  console.log('self-test: determinism + validity grid OK; sample bid =', x);

  const seeds = Array.from({ length: 400 }, (_, i) => i + 1);
  for (const model of ['total', 'perUnit']) {
    const r = simulate(bid, seeds, model);
    console.log(`\nprofit model: ${model}  (400 duels/opponent, seats swapped)`);
    console.log('opponent       mine   theirs    diff   win%');
    for (const row of r.rows) {
      console.log(
        row.opponent.padEnd(14),
        row.avgMine.toFixed(1).padStart(6),
        row.avgTheirs.toFixed(1).padStart(7),
        row.avgDiff.toFixed(1).padStart(7),
        (row.winRate * 100).toFixed(0).padStart(5));
    }
    console.log(`POOL AVERAGE diff ${r.avgDiff.toFixed(2)}  win rate ${(r.winRate * 100).toFixed(1)}%`);
  }
}

if (require.main === module) selfTest();

module.exports = {
  bid, decide: bid, strategy: bid, bot, createStrategy,
  PARAMS, COST, START_CAPACITY, ORDERS_PER_LEG,
  makeOrders, playLeg, playDuel, simulate, OPPONENTS, mulberry32,
};
