// Grader entrypoint: `node main.ts` speaks the agent-fun/replay/v2 protocol
// over stdin/stdout through the vendored shim; all trading decisions live in
// strategy.ts and are pure functions of the batches received (no clock, no
// randomness, no file or network I/O).

import { runBot } from './vendor/makefun-bot.ts';
import { Strategy } from './strategy.ts';

const bot = new Strategy();

await runBot({
  onBatch: (state, batch) => bot.onBatch(state, batch),
});
