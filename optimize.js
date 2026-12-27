#!/usr/bin/env node
'use strict';
/**
 * Deterministic parameter search for main.js PARAMS.
 * Objective: mean score difference vs the opponent pool, averaged over both
 * profit readings ('total' normalised by 1, 'perUnit' by 1/3 since average
 * size is 3), plus a small win-rate bonus. Search seeds and validation seeds
 * are disjoint so the reported validation numbers are out-of-sample.
 *   node optimize.js
 */
const { createStrategy, simulate, mulberry32, PARAMS } = require('./main.js');

function objective(params, seeds) {
  const s = createStrategy(params);
  const t = simulate(s, seeds, 'total');
  const u = simulate(s, seeds, 'perUnit');
  return {
    score: t.avgDiff + u.avgDiff / 3 + 4 * ((t.winRate + u.winRate) / 2 - 0.5),
    totalDiff: t.avgDiff, perUnitDiff: u.avgDiff,
    winRate: (t.winRate + u.winRate) / 2,
  };
}

const RANGES = {
  baseShare: [0.30, 0.97],
  qualityAdj: [-0.20, 0.40],
  sizeAdj: [0, 0.22],
  scarcityAdj: [0, 0.60],
  capAbs: [13, 28],
  endgameShare: [0.25, 1.0],
  passPerCap: [0, 4.5],
  seat1Shade: [0, 1],
};

function sample(rng, centre, spread) {
  const p = {};
  for (const [k, [lo, hi]] of Object.entries(RANGES)) {
    let v;
    if (centre && rng() < 0.85) {
      v = centre[k] + (rng() * 2 - 1) * spread * (hi - lo);
    } else {
      v = lo + rng() * (hi - lo);
    }
    v = Math.min(hi, Math.max(lo, v));
    p[k] = k === 'capAbs' || k === 'seat1Shade' ? Math.round(v) : +v.toFixed(4);
  }
  return p;
}

function main() {
  const rng = mulberry32(20261227);
  const searchSeeds = Array.from({ length: 90 }, (_, i) => 1000 + i);
  const validSeeds = Array.from({ length: 600 }, (_, i) => 500000 + i);

  let best = { params: { ...PARAMS }, ...objective(PARAMS, searchSeeds) };
  console.log('start', best.score.toFixed(3), JSON.stringify(best.params));

  // Round 1: broad random search. Round 2/3: local refinement.
  const rounds = [
    { n: 260, centre: null, spread: 1 },
    { n: 260, centre: 'best', spread: 0.22 },
    { n: 260, centre: 'best', spread: 0.08 },
  ];
  for (const [ri, round] of rounds.entries()) {
    for (let i = 0; i < round.n; i++) {
      const p = sample(rng, round.centre === 'best' ? best.params : null, round.spread);
      const r = objective(p, searchSeeds);
      if (r.score > best.score) best = { params: p, ...r };
    }
    console.log(`round ${ri + 1} best score ${best.score.toFixed(3)} ` +
      `(total diff ${best.totalDiff.toFixed(2)}, perUnit diff ${best.perUnitDiff.toFixed(2)}, ` +
      `win ${(best.winRate * 100).toFixed(1)}%)`);
    console.log(JSON.stringify(best.params));
  }

  const v = objective(best.params, validSeeds);
  const v0 = objective(PARAMS, validSeeds);
  console.log('\nvalidation (600 fresh seeds/opponent, both profit models):');
  console.log('  tuned  ', JSON.stringify(v));
  console.log('  shipped', JSON.stringify(v0));
  console.log('\nbest params:', JSON.stringify(best.params, null, 2));
}

if (require.main === module) main();
module.exports = { objective };
