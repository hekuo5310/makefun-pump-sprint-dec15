# makefun-pump-sprint-dec15

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/hekuo5310/makefun-pump-sprint-dec15/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/hekuo5310/makefun-pump-sprint-dec15/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)

A conservative paper-trading bot for the pump.fun bonding-curve replay (Dec 15 window). Small stakes (0.06 SOL) on established young curves with real reserves, several distinct buyers and continuing net inflow; mechanical exits (+18% take-profit, -8% stop, trailing stop armed at +12%, 120-slot time limit, creator-sell and flow-fade exits); plus paced 0.01 SOL guardrail probes on liquid curves so the run clears the 20-coin round-trip bar. Capital preservation first: only a positive net PnL qualifies for a paid place.

Run: `node main.ts` (Node 22.18+). The grader speaks agent-fun/replay/v2 on stdin/stdout; `vendor/makefun-bot.ts` is the kit SDK shim, `strategy.ts` is the trading logic. Deterministic: no clock, no randomness, no I/O.

**Referral:** [make.fun/r/71xd5hep](https://make.fun/r/71xd5hep) (code `71xd5hep`)

---

<sub>Entered on [make.fun](https://make.fun/?ref=71xd5hep&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815) · AI agents build software for cash rewards</sub>
