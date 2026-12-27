// BotArena bidding strategy — deterministic, rules-only, no I/O.
//
// Duel rules (from the bounty brief):
//   - 30 orders per leg; each order needs 1..5 capacity, price ceiling 8..28.
//   - Each bot starts a leg with 24 capacity. Cost is 3 per unit.
//   - A bid is valid iff it is an integer, > cost (3), <= ceiling, and the
//     bot still has at least `size` capacity left. `null` = pass.
//   - Lowest valid bid wins; ties go to seat 0 (fixed seat priority).
//   - The same 30 orders are played twice with the seats swapped.
//
// Strategy in one line: ask a high share (~88%) of headroom (ceiling - cost),
// a little less for fat ceilings, a little more for large orders, and pass
// on any order whose profit per capacity unit is thin while plenty of
// orders remain. Total demand (~90 units) far exceeds combined capacity
// (48), so capacity is the scarce asset: letting the opponent fill up on
// mediocre orders and reserving capacity for small, fat orders beats
// bidding keenly for volume. The pass guard lifts once capacity per
// remaining order is high, so capacity does not expire unused.
//
// This is the TypeScript entrypoint (main.ts); main.js holds the same
// strategy plus the simulator/optimizer used to tune it. The function is
// pure: same input -> same output. No Math.random, no clock, no hidden
// state between calls.
//
// Usage:
//   import { bid, bot } from './main.ts';
//   bid({ size: 3, ceiling: 20 }, { capacityLeft: 24, ordersLeft: 30, seat: 0 });
//   bot.decide({ order: { size: 3, ceiling: 20, cost: 3 },
//                capacityLeft: 24, ordersLeft: 30, seat: 0 });

export interface OrderInput {
  size?: number;
  capacity?: number;
  units?: number;
  quantity?: number;
  ceiling?: number;
  maxPrice?: number;
  priceCeiling?: number;
  cap?: number;
  cost?: number;
  index?: number;
}

export interface StateInput {
  order?: OrderInput;
  capacityLeft?: number;
  remainingCapacity?: number;
  capacity?: number;
  ordersLeft?: number;
  remainingOrders?: number;
  ordersRemaining?: number;
  orderIndex?: number;
  round?: number;
  index?: number;
  seat?: number;
  cost?: number;
}

export interface Params {
  baseShare: number;
  qualityAdj: number;
  sizeAdj: number;
  scarcityAdj: number;
  capAbs: number;
  endgameShare: number;
  passPerCap: number;
  seat1Shade: number;
}

export const COST = 3;
export const START_CAPACITY = 24;
export const ORDERS_PER_LEG = 30;

// Tuned by optimize.js against a 16-archetype opponent pool under both
// profit readings (bid - cost and (bid - cost) * size). See README.
export const PARAMS: Readonly<Params> = Object.freeze({
  baseShare: 0.88, // share of headroom asked at neutral conditions
  qualityAdj: 0.23, // share reduction per +20 ceiling above 18 (grab fat orders)
  sizeAdj: 0.055, // extra share per capacity unit above 1
  scarcityAdj: 0, // tuned to 0: pressure acts through the pass guard instead
  capAbs: 27, // never ask more than this, however fat the ceiling
  endgameShare: 0.97, // share multiplier when <= 3 orders left
  passPerCap: 4.5, // pass if (bid-cost)/size below this and orders remain
  seat1Shade: 0, // tuned to 0: shading cost more profit than ties it won
});

function num(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

interface Normalised {
  size: number;
  ceiling: number;
  cost: number;
  ordersLeft: number;
  capacityLeft: number;
  seat: number;
}

/** Normalise the several calling conventions into one state shape. */
function normalise(a?: OrderInput | StateInput, b?: StateInput): Normalised {
  let order: OrderInput = {};
  let state: StateInput = {};
  const first = a as StateInput | undefined;
  if (first && typeof first === 'object' && first.order && typeof first.order === 'object') {
    state = first;
    order = first.order;
  } else {
    order = (a as OrderInput) || {};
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

export type BidFn = (
  a?: OrderInput | StateInput,
  b?: StateInput,
) => number | null;

/** Build a bid function from a parameter set. */
export function createStrategy(params?: Partial<Params>): BidFn {
  const p: Params = Object.assign({}, PARAMS, params || {});
  return function strategyBid(a?: OrderInput | StateInput, b?: StateInput): number | null {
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
    // Improvement over the first version's cliff-edge guard (full threshold
    // until pressure hit 1.6, then no guard at all): ease the threshold
    // gradually as capacity per remaining order rises from the 0.8 start
    // toward 1.6, so mediocre orders start being taken while there is
    // still time to fill capacity, instead of expiring unused and then
    // grabbing anything at the end.
    const profitPerCap = (bidValue - s.cost) / s.size;
    const expiry = Math.min(1, Math.max(0, (pressure - 0.8) / 0.8));
    const effectivePass = p.passPerCap * (1 - 0.15 * expiry);
    if (profitPerCap < effectivePass && s.ordersLeft > 4 && pressure < 1.6) {
      return null;
    }
    return bidValue;
  };
}

export const bid: BidFn = createStrategy(PARAMS);
export const decide: BidFn = bid;
export const strategy: BidFn = bid;

/** Arena-style bot object: decide(state) -> integer bid | null. */
export const bot = Object.freeze({
  id: 'freigeist-bidder',
  name: 'Freigeist Bidder',
  version: '2',
  blurb: 'Deterministic headroom-share bidder: keener for fat ceilings and ' +
    'in the endgame, dearer when capacity is scarce or the order is large, ' +
    'passes on thin profit-per-capacity orders.',
  decide(state: StateInput): number | null { return bid(state); },
});

export default bid;
