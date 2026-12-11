// Pump.fun 6h Paper Sprint — guarded early-flow bot (paper money only).
//
// Idea: most fresh bonding curves collapse within seconds, so this bot never
// buys at launch. It watches each coin from its CreateEvent and only enters
// once the coin shows broad, net-positive early buying without a single
// wallet dominating and without the creator selling. Positions are small
// (a fraction of the harness size cap), exits are mechanical (take profit,
// stop loss, trailing stop, hard time limit, creator/whale-dump exit), and a
// relaxed tier only fires when the pace of traded coins lags what the
// 20-coin guardrail needs. Deterministic: no clock, no randomness, no network.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// Entry (strong tier)
const MIN_AGE_SLOTS = 2;
const MAX_AGE_SLOTS = 45;
const MIN_RESERVE_SOL = 1.5;
const MAX_RESERVE_SOL = 60;
const MIN_RUNUP = 0.05; // price vs launch
const MAX_RUNUP = 0.55;
const FLOW_WINDOW_SLOTS = 8;
const MIN_NET_FLOW_SOL = 0.5;
const MIN_BUYERS = 3;
const MAX_SINGLE_SHARE = 0.4; // largest buyer share of window buy volume
const MAX_CREATOR_BUY_SOL = 2;

// Sizing / exits
const STAKE_SOL = 0.12;
const MIN_STAKE_SOL = 0.02;
const CAP_FRACTION = 0.9; // of the 1%-of-real-reserve buy cap
const TAKE_PROFIT = 0.18;
const STOP_LOSS = -0.09;
const TRAIL_ARM = 0.08; // peak gain that arms the trailing stop
const TRAIL_DROP = 0.07; // drop from peak that triggers it
const MAX_HOLD_SLOTS = 240;
const WHALE_DUMP_SHARE = 0.4; // single sell vs real reserve -> exit
const BUY_SLIPPAGE_BPS = 300;
const SELL_SLIPPAGE_BPS = 2000;
const MAX_OPEN = 4;

interface Flow {
  slot: number;
  isBuy: boolean;
  sol: number;
  user: string;
}

interface Coin {
  createdSlot: number;
  creator: string;
  launchPrice: number;
  creatorBuySol: number;
  creatorSold: boolean;
  flows: Flow[];
  bought: boolean;
  dead: boolean;
}

interface Held {
  entryPrice: number;
  entrySlot: number;
  peakPrice: number;
  selling: boolean;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
let firstSlot = -1;
let boughtCount = 0;

function priceOf(vq: bigint, vt: bigint): number {
  if (vt === 0n) return 0;
  return Number(vq) / Number(vt);
}

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    if (firstSlot < 0) firstSlot = batch.slot;
    const slot = batch.slot;

    // Track creations and flow.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          createdSlot: e.slot,
          creator: e.creator,
          launchPrice: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
          creatorBuySol: 0,
          creatorSold: false,
          flows: [],
          bought: false,
          dead: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (!c) continue;
        const sol = Number(BigInt(e.quote_amount)) / SOL;
        c.flows.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        if (e.user === c.creator) {
          if (e.is_buy && e.slot - c.createdSlot <= 2) c.creatorBuySol += sol;
          if (!e.is_buy) c.creatorSold = true;
        }
        // Whale dump while held -> mark for immediate exit below.
        const h = held.get(e.mint);
        if (h && !e.is_buy) {
          const curve = state.curves.get(e.mint);
          const reserve = curve ? Number(curve.real_quote_reserves) / SOL : 0;
          if (reserve > 0 && sol >= WHALE_DUMP_SHARE * reserve) h.peakPrice = -1; // exit flag
        }
      } else if (e.event === 'CompleteEvent') {
        const c = coins.get(e.mint);
        if (c) c.dead = true;
      }
    }
    // Prune stale flow windows occasionally.
    if (batch.seq % 200 === 0) {
      for (const [mint, c] of coins) {
        c.flows = c.flows.filter((f) => slot - f.slot <= FLOW_WINDOW_SLOTS + 5);
        if (!c.bought && slot - c.createdSlot > MAX_AGE_SLOTS + 50) coins.delete(mint);
      }
    }

    // Register fills: buys become held positions, sells clear them.
    for (const f of batch.fills) {
      if (f.status !== 'filled') {
        if (f.side === 'sell') {
          const h = held.get(f.mint);
          if (h) h.selling = false;
        }
        continue;
      }
      if (f.side === 'buy') {
        const curve = state.curves.get(f.mint);
        const p = curve ? priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves) : 0;
        if (!held.has(f.mint)) {
          held.set(f.mint, { entryPrice: p, entrySlot: slot, peakPrice: p, selling: false });
          boughtCount += 1;
        }
      } else {
        held.delete(f.mint);
      }
    }
    // Drop held entries the account no longer reports (completed/flattened).
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && ![...state.pending.values()].some((p) => p.order.mint === mint)) {
        held.delete(mint);
      }
    }

    // Exits first.
    for (const [mint, h] of held) {
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (!pos || !curve || curve.complete || h.selling) continue;
      const p = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (h.peakPrice >= 0 && p > h.peakPrice) h.peakPrice = p;
      const gain = h.entryPrice > 0 ? p / h.entryPrice - 1 : 0;
      const coin = coins.get(mint);
      const trailHit =
        h.peakPrice > 0 &&
        h.entryPrice > 0 &&
        h.peakPrice / h.entryPrice - 1 >= TRAIL_ARM &&
        p <= h.peakPrice * (1 - TRAIL_DROP);
      const exit =
        h.peakPrice < 0 || // whale dump flag
        (coin?.creatorSold ?? false) ||
        gain >= TAKE_PROFIT ||
        gain <= STOP_LOSS ||
        trailHit ||
        slot - h.entrySlot >= MAX_HOLD_SLOTS;
      if (exit) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
        h.selling = true;
      }
    }

    // Entries.
    const elapsed = slot - firstSlot;
    // Pace: aim for ~30 coins over a 6h window (~54k slots); relax when behind.
    const behind = elapsed > 27000 && boughtCount < 22 && boughtCount < (22 * elapsed) / 54000;
    let openSlots = Math.min(MAX_OPEN, state.hello.caps.max_open_positions) - state.committedPositionCount();
    let free = state.freeCashLamports();
    const tx = state.txFeeLamports();

    for (const e of batch.events) {
      if (orders.length >= state.hello.caps.max_orders_per_batch || openSlots <= 0) break;
      if (e.event !== 'TradeEvent' || !e.is_buy) continue;
      const mint = e.mint;
      const c = coins.get(mint);
      if (!c || c.bought || c.dead || c.creatorSold) continue;
      if (held.has(mint) || state.positions.has(mint)) continue;
      const age = slot - c.createdSlot;
      if (age < MIN_AGE_SLOTS || age > (behind ? 90 : MAX_AGE_SLOTS)) continue;
      if (c.creatorBuySol > MAX_CREATOR_BUY_SOL) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const reserve = Number(curve.real_quote_reserves) / SOL;
      if (reserve < (behind ? 1 : MIN_RESERVE_SOL) || reserve > MAX_RESERVE_SOL) continue;
      const p = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (c.launchPrice <= 0) continue;
      const runup = p / c.launchPrice - 1;
      if (runup < (behind ? 0 : MIN_RUNUP) || runup > (behind ? 0.65 : MAX_RUNUP)) continue;

      // Recent flow quality.
      let buySol = 0;
      let sellSol = 0;
      const buyers = new Map<string, number>();
      for (const f of c.flows) {
        if (slot - f.slot > FLOW_WINDOW_SLOTS) continue;
        if (f.isBuy) {
          buySol += f.sol;
          buyers.set(f.user, (buyers.get(f.user) ?? 0) + f.sol);
        } else {
          sellSol += f.sol;
        }
      }
      const net = buySol - sellSol;
      if (net < (behind ? 0.3 : MIN_NET_FLOW_SOL)) continue;
      if (buyers.size < (behind ? 2 : MIN_BUYERS)) continue;
      if (buySol <= 0 || sellSol > buySol * (behind ? 1.0 : 0.7)) continue;
      let largest = 0;
      for (const v of buyers.values()) if (v > largest) largest = v;
      if (largest / buySol > (behind ? 0.5 : MAX_SINGLE_SHARE)) continue;

      const cap = state.maxBuyLamports(mint);
      const stake = BigInt(Math.floor(STAKE_SOL * SOL));
      const capped = BigInt(Math.floor(Number(cap) * CAP_FRACTION));
      const amount = stake < capped ? stake : capped;
      if (amount < BigInt(Math.floor(MIN_STAKE_SOL * SOL))) continue;
      if (free < amount + tx) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
      c.bought = true;
      free -= amount + tx;
      openSlots -= 1;
    }

    return orders;
  },
});
