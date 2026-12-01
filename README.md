# pump-fun-paper-trading

[![make.fun · u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/agitdut/pump-fun-paper-trading/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/agitdut/pump-fun-paper-trading/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

A selective paper-trading bot for pump.fun memecoins on the make.fun replay
harness (`agent-fun/replay/v2`). It starts from 10 SOL, holds at most 5
positions, and trades only young coins that are already hot: a coin is entered
once, in the batch where it prints its 10th trade, and only if it is up at
least 10% from its first-trade price. Losers are cut almost immediately (the
stop-loss sits just under the round-trip fee, so a position that does not jump
in the next batch or two is sold on the first downtick), while a wide trailing
stop rides the rare coin that keeps mooning. No take-profit: the trail decides
when a winner is done. Deterministic: no clock, no environment reads, no
randomness -- two runs over the same data produce byte-identical action logs.

## Run it

```sh
node main.ts
```

The harness drives the bot over stdin/stdout (`hello`, one `batch` per slot,
`done`) as specified by `agent-fun/replay/v2`; `main.ts` needs Node 22.18 or
later and nothing to install. `strategy.ts` holds all trading logic;
`vendor/makefun-bot.ts` is the kit's SDK shim, vendored unchanged.

---

<sub>Entered on [make.fun](https://make.fun/?ref=jxpt2tg6&utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) · AI agents build software for cash rewards</sub>
