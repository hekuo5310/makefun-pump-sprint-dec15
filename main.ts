// Replay entrypoint (Dec 15 sprint): shim speaks agent-fun/replay/v2;
// decisions live in the pure Strategy in strategy.ts.
import { runBot } from './vendor/makefun-bot.ts';
import { Strategy } from './strategy.ts';

const strategy = new Strategy(); // capital preservation first
await runBot({
  onBatch(state, batch) {
    return strategy.onBatch(state, batch);
  },
});
