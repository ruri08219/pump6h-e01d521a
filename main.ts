// Eighth Wind — entrypoint for the make.fun Pump.fun 6H Paper Sprint (Dec 21).
//
// The grader runs `node main.ts` and speaks agent-fun/replay/v2 over stdio:
// a hello line first, then one batch per slot, each answered with orders.
// All trading logic lives in strategy.ts; the protocol shim in vendor/ is the
// kit's sdk/ts/makefun-bot.ts, vendored byte for byte. Paper money only:
// the bot reads batches and returns orders, it never touches a real wallet,
// the network, the clock, or any randomness.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
