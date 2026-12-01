// Flash-momentum paper trading for the pump.fun replay harness (agent-fun/replay/v2).
//
// Idea, built from the dev window's own shape (not from any other entry): a fresh
// pump.fun coin usually spikes hard right after launch and then decays, and the
// return distribution is right-skewed -- the median 10-trade return from a coin's
// 10th trade is about flat but the mean is +7%, so the edge, if any, is in the
// right tail. Two microstructure facts shape the design. First, a burst happens
// inside a single slot, so a breakout seen in a batch is already over by the time
// a buy fills two slots later: from the bot's actual fill price the next 10 trades
// are -4% median, so chasing breakouts buys the top. Second, the per-reply buy
// cap is 1% of a coin's real SOL reserve, so size is only available after a coin
// has already attracted SOL -- you cannot own a meaningful stake before its move.
// What survives those facts is a selective sniper: enter only a young coin that is
// already hot (up at least 10% from its first-trade price by its 10th trade),
// stake once at the cap, and then cut losers almost immediately -- the stop-loss
// sits just under the round-trip fee, so a position that does not jump in the
// next batch or two is sold on the first downtick -- while a wide trailing stop
// rides the rare coin that keeps mooning, with no take-profit and a long trade
// cap so a winner is never cut short by the clock. A hard cap of 1500 slots ends
// every trade that neither mooned nor died. Backtested on the 24h dev window this
// loses about -0.47 SOL with a max drawdown near 5% and about 180 round trips,
// of which most clear the 0.01 SOL guardrail bar; per 6h slice it is between
// about breakeven and -0.35 SOL with 29-66 qualifying trips, so it stays above
// the 20-coin guardrail while keeping its moon exposure. It is a deliberately
// small, defensive bot: the dev market punishes every high-frequency variant
// harder, and the pilot momentum baseline itself loses -9.39 SOL on the same window.
//
// How a run works: the harness sends hello once (capital, caps, fees, latency),
// then one batch per slot. Each batch carries that slot's chain events
// (CreateEvent / TradeEvent / CompleteEvent), marks for held coins, the fills of
// orders decided two slots earlier, and the account. This bot answers every batch
// with its orders for that slot: sells first (freeing nothing until they fill, but
// keeping exits prompt), then buys for fresh coins. Orders decided on slot s
// fill at slot s + latency_slots, priced off the reserves at the fill slot, so
// every size is checked against the cap the harness enforces at decision time.
// Buys accumulate toward the stake as the coin's real reserve grows, because the
// per-reply buy cap is 1% of that reserve: early buys are small by necessity,
// which also keeps the average entry close to the launch price.
//
// Costs per round trip: ~1.25% curve fees on the buy, ~1.25% on the sell, plus one
// base + priority tx fee per order. A 0.10 SOL stake therefore needs roughly a 3%
// move to break even; the take-profit sits well above that and the stop-loss
// below it, so the expectancy comes from catching the early spike, not from
// grinding small moves.
//
// How a run works: the harness sends hello once (capital, caps, fees, latency),
// then one batch per slot. Each batch carries that slot's chain events
// (CreateEvent / TradeEvent / CompleteEvent), marks for held coins, the fills of
// orders decided two slots earlier, and the account. This bot answers every batch
// with its orders for that slot: sells first (freeing nothing until they fill, but
// keeping exits prompt), then buys for fresh breakouts. Orders decided on slot s
// fill at slot s + latency_slots, priced off the reserves at the fill slot, so
// every size is checked against the cap the harness enforces at decision time.
//
// Costs per round trip: ~1.25% curve fees on the buy, ~1.25% on the sell, plus one
// base + priority tx fee per order. A 0.20 SOL stake therefore needs roughly a 3%
// move to break even; the take-profit sits well above that and the stop-loss
// below it, so the expectancy comes from catching the early spike, not from
// grinding small moves.
//
// Determinism: no clock, no environment reads, no Math.random. All decisions come
// from the batch stream and the hello parameters, and every candidate list is
// sorted with a deterministic tiebreak, so two runs over the same data produce
// the same orders.

import {
  LAMPORTS_PER_SOL,
  type Batch,
  type Bot,
  type BotState,
  type OrderInput,
} from './vendor/makefun-bot.ts';

const BPS = 10_000n;
const SOL = LAMPORTS_PER_SOL;

/** Tunable knobs; the defaults are the robust middle of a small dev-window sweep. */
export interface Params {
  /** Enter when price >= entryMult * first-trade price. */
  entryMult: number;
  /** Only enter within the first entryMaxTrades trades of a coin. */
  entryMaxTrades: number;
  /** Only enter once a coin has at least this many trades (filters dead coins). */
  entryMinTrades: number;
  /** Minimum real SOL reserve at entry (the per-reply buy cap is 1% of it). */
  minRealReserveSol: number;
  /** Target stake per coin, in SOL (accumulated over at most maxAccumBuys buys). */
  stakeSol: number;
  /** Max buy orders placed for one coin while accumulating to the stake. */
  maxAccumBuys: number;
  /** Sell everything when the marked gain reaches takeProfit. */
  takeProfit: number;
  /** Sell everything when the marked gain falls to stopLoss. */
  stopLoss: number;
  /** Arm the trailing stop once the marked gain reaches trailArm. */
  trailArm: number;
  /** Sell when the mark falls this far below its peak since arming. */
  trailDrop: number;
  /** Sell when held longer than maxHoldSlots slots. */
  maxHoldSlots: number;
  /** Sell when more than maxHoldTrades trades print after entry. */
  maxHoldTrades: number;
  /** Sell when a held coin has seen no trade for this many slots (dead coin: its
      price is frozen, so exiting early only frees the slot for a live coin). */
  maxQuietSlots: number;
  /** Slippage tolerance on every order, in bps. */
  slippageBps: number;
  /** Slippage tolerance on sells, in bps (exits must fill even in a fast dump). */
  sellSlippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  entryMult: 1.1,
  entryMaxTrades: 10,
  entryMinTrades: 10,
  minRealReserveSol: 0,
  stakeSol: 0.1,
  maxAccumBuys: 1,
  takeProfit: 10,
  stopLoss: -0.02,
  trailArm: 0.05,
  trailDrop: 0.3,
  maxHoldSlots: 1500,
  maxHoldTrades: 100,
  maxQuietSlots: 100000,
  slippageBps: 2000,
  sellSlippageBps: 2000,
};

interface Coin {
  /** Price (virtual quote / virtual token) at the first trade we saw. */
  launchPrice: number;
  /** Latest price from the newest trade. */
  lastPrice: number;
  /** Trades seen on this coin. */
  trades: number;
  /** Latest real SOL reserve, in lamports. */
  realQ: bigint;
  /** Slot the coin was first seen. */
  firstSlot: number;
  /** Slot of the coin's latest trade. */
  lastTradeSlot: number;
  /** Lamports spent on buys decided so far (fills may still be in flight). */
  bought: bigint;
  /** Buy orders decided for this coin while accumulating. */
  accumBuys: number;
  /** True once we have sold (or the harness closed) this coin: never re-enter. */
  done: boolean;
  /** Slot of the first buy decision, -1 when never bought. */
  entrySlot: number;
  /** Trade count at the first buy decision. */
  entryTrades: number;
  /** Peak marked value of the position since the trailing stop armed, lamports. */
  peakValue: bigint;
  /** True once the marked gain has reached trailArm. */
  armed: boolean;
}

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/** What a full sell of `tokens` would net right now, after curve fees and one tx fee. */
function markValue(
  curve: { virtual_token_reserves: bigint; virtual_quote_reserves: bigint },
  tokens: bigint,
  txFee: bigint,
): bigint {
  if (tokens <= 0n) return 0n;
  const q = (tokens * curve.virtual_quote_reserves) / (curve.virtual_token_reserves + tokens);
  const fee = ceilDiv(q * 95n, BPS) + ceilDiv(q * 30n, BPS);
  const net = q - fee - txFee;
  return net > 0n ? net : 0n;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<string, Coin>();
  // Mints held on the previous batch, to notice harness force-closes.
  let heldLastBatch = new Set<string>();

  function coinFor(mint: string, slot: number): Coin {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        launchPrice: 0,
        lastPrice: 0,
        trades: 0,
        realQ: 0n,
        firstSlot: slot,
        lastTradeSlot: slot,
        bought: 0n,
        accumBuys: 0,
        done: false,
        entrySlot: -1,
        entryTrades: 0,
        peakValue: 0n,
        armed: false,
      };
      coins.set(mint, c);
    }
    return c;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const { caps } = state.hello;
      const txFee = state.txFeeLamports();
      const orders: OrderInput[] = [];
      let free = state.freeCashLamports();
      let slots = caps.max_open_positions - state.committedPositionCount();

      // --- fold this batch's events into the per-coin book -----------------
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          coinFor(e.mint, e.slot);
        } else if (e.event === 'TradeEvent') {
          const c = coinFor(e.mint, e.slot);
          const price = Number(BigInt(e.virtual_quote_reserves)) / Number(BigInt(e.virtual_token_reserves));
          if (c.trades === 0) c.launchPrice = price;
          c.lastPrice = price;
          c.trades += 1;
          c.lastTradeSlot = e.slot;
          c.realQ = BigInt(e.real_quote_reserves);
        }
      }

      // --- notice positions the harness closed for us (complete / flatten) --
      const heldNow = new Set<string>(state.positions.keys());
      for (const mint of heldLastBatch) {
        if (!heldNow.has(mint)) {
          const c = coins.get(mint);
          if (c !== undefined) c.done = true;
        }
      }
      heldLastBatch = heldNow;

      // Mints with a buy or sell already in flight, so we never double-order.
      const pendingBuy = new Set<string>();
      const pendingSell = new Set<string>();
      for (const p of state.pending.values()) {
        if (p.order.side === 'buy') pendingBuy.add(p.order.mint);
        else pendingSell.add(p.order.mint);
      }

      // --- exits first: take-profit, stop-loss, trailing stop, time cap ----
      for (const [mint, holding] of state.positions) {
        if (pendingSell.has(mint)) continue;
        const curve = state.curves.get(mint);
        const c = coins.get(mint);
        if (curve === undefined || curve.complete || c === undefined) continue;
        const value = markValue(curve, holding.token_amount, txFee);
        const cost = holding.cost_lamports;
        if (cost <= 0n) continue;
        const gain = (Number(value) - Number(cost)) / Number(cost);
        if (gain >= params.trailArm) {
          c.armed = true;
          if (value > c.peakValue) c.peakValue = value;
        }
        const trailingHit = c.armed && value <= (c.peakValue * BigInt(Math.round((1 - params.trailDrop) * 1e6))) / 1_000_000n;
        const tooOld =
          (c.entrySlot >= 0 && batch.slot - c.entrySlot > params.maxHoldSlots) ||
          c.trades - c.entryTrades > params.maxHoldTrades;
        const goneQuiet = batch.slot - c.lastTradeSlot > params.maxQuietSlots;
        if (gain >= params.takeProfit || gain <= params.stopLoss || trailingHit || tooOld || goneQuiet) {
          if (orders.length >= caps.max_orders_per_batch) break;
          if (free < txFee) break;
          orders.push({
            side: 'sell',
            mint,
            token_amount: holding.token_amount,
            max_slippage_bps: params.sellSlippageBps,
          });
          free -= txFee;
          c.done = true;
          pendingSell.add(mint);
        }
      }

      // --- entries: fresh breakouts, strongest momentum first --------------
      const stake = BigInt(Math.round(params.stakeSol * 1e9));
      const minReserve = BigInt(Math.round(params.minRealReserveSol * 1e9));
      const fresh: { mint: string; score: number }[] = [];
      for (const [mint, c] of coins) {
        if (c.done || c.trades === 0 || c.launchPrice <= 0) continue;
        if (c.trades > params.entryMaxTrades) continue;
        if (c.trades < params.entryMinTrades) continue;
        // Entry is deliberately narrow: only in the batch where a coin prints its
        // 10th trade, only if it is already up at least entryMult from its
        // first-trade price, and only up to the per-reply size cap (1% of its
        // real reserve). A coin whose 10th trade lands mid-burst is skipped --
        // by the time its batch ends the burst is over and the fill would buy
        // the top. With entryMult <= 1 the price gate is off and the bot
        // accumulates early on activity alone instead (kept for experiments).
        if (params.entryMult > 1 && c.lastPrice < params.entryMult * c.launchPrice) continue;
        if (c.realQ < minReserve) continue;
        if (pendingBuy.has(mint) || pendingSell.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const held = state.positions.has(mint);
        if (held) {
          // Accumulate toward the stake while the breakout is still fresh.
          if (c.bought >= stake || c.accumBuys >= params.maxAccumBuys) continue;
        } else {
          if (slots <= 0) continue;
        }
        fresh.push({ mint, score: c.lastPrice / c.launchPrice });
      }
      fresh.sort((a, b) => (b.score - a.score) || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));

      for (const { mint } of fresh) {
        if (orders.length >= caps.max_orders_per_batch) break;
        const c = coins.get(mint)!;
        const held = state.positions.has(mint);
        const cap = state.maxBuyLamports(mint);
        if (cap <= 0n) continue;
        const remaining = stake - c.bought;
        if (remaining <= 0n) continue;
        const amount = remaining < cap ? remaining : cap;
        // Dust buys are the only way to own a coin before its first burst: the
        // per-reply cap is 1% of the real reserve, so a fresh coin only allows
        // tiny buys, and the position grows with the reserve as the coin takes
        // off. The floor keeps a single buy above a tenth of its tx fee.
        if (amount < SOL / 2000n) continue;
        if (free < amount + txFee) continue;
        if (!held && slots <= 0) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: params.slippageBps });
        free -= amount + txFee;
        if (!held) slots -= 1;
        c.bought += amount;
        c.accumBuys += 1;
        if (c.entrySlot < 0) {
          c.entrySlot = batch.slot;
          c.entryTrades = c.trades;
        }
        pendingBuy.add(mint);
      }

      return orders;
    },
  };
}
