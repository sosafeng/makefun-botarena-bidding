# Submission note

**Strategy source:** `main.ts` — the TypeScript entrypoint, exporting a
pure, deterministic `bid(order, state)` (also `decide(state)` /
`bot.decide(state)` for arena-style harnesses). `main.js` holds the
identical strategy plus the simulator used to tune it. Returns an integer
bid in `(cost, ceiling]`, or `null` to pass when capacity is insufficient
or the order is too thin. No randomness, no clock, no state between
calls: same input, same bid.

**Idea:** demand (~90 units) far exceeds combined capacity (48), so capacity
is the scarce asset. The bot asks ~88% of headroom (`ceiling − cost`, eased
for fat ceilings, raised for large orders), passes orders whose profit per
capacity unit is below a threshold starting at 4.5 and easing gradually
as capacity per remaining order rises — letting the opponent fill up on
mediocre orders — and lifts the pass guard late so capacity never
expires unused.

**Validation:** `node main.js` checks determinism/validity over the full
input grid and simulates 400 seat-swapped duels per opponent against a
16-archetype pool under both profit readings (`bid − cost` and
`(bid − cost) × size`): pool-average diff +181.6 / +379.5, win rate
99.2% / 98.0%. Parameters were tuned by the included `optimize.js`
(deterministic search, disjoint validation seeds); the graduated pass
guard was then verified at 2000 duels/opponent against the previous
cliff-edge guard and beat it under both readings. `node --test test.js`
passes, including an exact-draw mirror duel.
