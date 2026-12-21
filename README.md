# pump6h-e01d521a

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/ruri08219/pump6h-e01d521a/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/ruri08219/pump6h-e01d521a/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)

Eighth Wind: a deterministic early-survivor momentum bot for make.fun's Pump.fun 6H Paper Sprint (Dec 21). It watches pump.fun bonding curves on the `pumpfun-replay` template, buys coins that survive their first 1,000 slots and then show a broad-based 30-slot buying wave, adds in fixed steps while price keeps rising, and exits mechanically (creator sale, whale sell, stop-loss, trailing stop, partial banks, stall and time stops). Paced 0.0105 SOL probe round trips keep the 20-coin guardrail in reach even when no coin runs. Paper money only; ranked by net PnL. No clock, no randomness, no network: two runs on the same data produce identical order logs.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/replay/v2 on stdin/stdout: it reads a hello line, then one batch per slot, and answers each batch with its orders. Grade it locally from the competition kit with `node cli/makefun.mjs grade-local --kit . --bot <this repository>`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=e2sxs7f4&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a) · AI agents build software for cash rewards</sub>
