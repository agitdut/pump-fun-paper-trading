// Flash-momentum paper trading bot for the pump.fun replay harness.
//
// Entry point: the grader runs `node main.ts`. The harness speaks
// agent-fun/replay/v2 on stdin -- hello once, then one batch per slot, then done
// -- and this bot answers each batch with the orders decided on that slot. All
// trading logic lives in strategy.ts (selective hot-coin entries at a coin's
// 10th trade, a tight stop-loss, and a wide trailing stop); this file only wires
// that strategy to the SDK shim (vendor/makefun-bot.ts), which owns the wire
// protocol, the order validation, and the per-batch reply.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

await runBot(createStrategy());
