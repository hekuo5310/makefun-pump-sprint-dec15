// Capital-preservation pump.fun replay bot.
// Only a positive net PnL qualifies, and earlier rounds showed losses
// growing with turnover and stake, so: trade rarely, tiny, exit by rule.
// Momentum sleeve: up to 3 x 0.06 SOL in young curves with real reserves,
// several buyers, net inflow, moderate gain; never add to a position.
// Probe sleeve: 0.01 SOL round trips paced across the window to satisfy
// the 20+ distinct-coin guardrail even if momentum finds nothing.
// Exits: +18% take-profit, -8% stop, trailing stop armed +12% firing on
// 10% pullback, 120-slot limit, creator sell, or strongly negative flow.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;
const STAKE = 60_000_000; // 0.06 SOL
const PROBE = 10_000_000; // 0.01 SOL
const MAX_OPEN = 3;
const PROBE_TARGET = 30;
const PROBE_GAP = 280;
const TP = 1.18;
const SL = 0.92;
const TRAIL_ARM = 1.12;
const TRAIL_DROP = 0.9;
const HOLD_LIMIT = 120;
const FLOW_FLOOR = -0.4; // SOL of net flow over 12 slots, slightly more patient

interface Coin {
  born: number | null;
  creator: string | null;
  creatorEarly: number;
  creatorSold: boolean;
  openPrice: number;
  buyers: Set<string>;
  bought: number;
  sold: number;
  flow: Array<{ slot: number; sol: number }>;
}

interface Held {
  since: number;
  peak: number;
  probe: boolean;
}

export class Strategy {
  private coins = new Map<string, Coin>();
  private held = new Map<string, Held>();
  private traded = new Set<string>();
  private probes = 0;
  private lastProbe = -PROBE_GAP;
  private start: number | null = null;

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (this.start === null) this.start = batch.slot;
    this.observe(batch);
    const slot = batch.slot;
    const orders: OrderInput[] = [];

    for (const fill of batch.fills) {
      if (fill.status === 'filled' && fill.side === 'sell') {
        this.held.delete(fill.mint);
        if (!state.positions.has(fill.mint)) this.traded.add(fill.mint);
      }
    }

    for (const [mint, pos] of state.positions) {
      const meta = this.held.get(mint);
      if (!meta || meta.probe) {
        if (!meta) this.held.set(mint, { since: slot, peak: 0, probe: true });
        orders.push(this.sellAll(mint, pos.token_amount));
        continue;
      }
      const value = this.value(state, mint, pos.token_amount);
      if (value === null) continue;
      meta.peak = Math.max(meta.peak, value);
      const cost = Number(pos.cost_lamports);
      const coin = this.coins.get(mint);
      const flow = coin ? this.recentFlow(coin, slot, 12) : 0;
      const exit =
        value >= cost * TP ||
        value <= cost * SL ||
        (meta.peak >= cost * TRAIL_ARM && value <= meta.peak * TRAIL_DROP) ||
        slot - meta.since >= HOLD_LIMIT ||
        (coin?.creatorSold ?? false) ||
        flow < FLOW_FLOOR;
      if (exit) orders.push(this.sellAll(mint, pos.token_amount));
    }
    if (orders.length > 0) return orders;
    if (state.committedPositionCount() >= state.hello.caps.max_open_positions) return orders;

    const cash = Number(state.freeCashLamports());
    const openCount = [...this.held.values()].filter((p) => !p.probe).length;
    if (openCount < MAX_OPEN && cash > STAKE * 2) {
      const mint = this.pickMomentum(state, slot);
      if (mint) {
        const amount = Math.floor(Math.min(STAKE, Number(state.maxBuyLamports(mint)) * 0.97));
        if (amount >= PROBE) {
          this.held.set(mint, { since: slot, peak: 0, probe: false });
          this.traded.add(mint);
          return [{ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 10000 }];
        }
      }
    }

    const behind = slot - this.start > 27000 && this.probes < PROBE_TARGET / 2;
    const gap = behind ? 400 : PROBE_GAP;
    const probeOpen = [...this.held.values()].some((p) => p.probe);
    if (this.probes < PROBE_TARGET && slot - this.lastProbe >= gap && cash > PROBE * 2 && !probeOpen) {
      const mint = this.pickProbe(state, slot);
      if (mint && Number(state.maxBuyLamports(mint)) >= PROBE) {
        this.lastProbe = slot;
        this.probes += 1;
        this.held.set(mint, { since: slot, peak: 0, probe: true });
        this.traded.add(mint);
        orders.push({ side: 'buy', mint, quote_lamports: PROBE, max_slippage_bps: 10000 });
      }
    }
    return orders;
  }

  private sellAll(mint: string, tokenAmount: bigint): OrderInput {
    return { side: 'sell', mint, token_amount: tokenAmount, max_slippage_bps: 10000 };
  }

  private observe(batch: Batch): void {
    for (const ev of batch.events) {
      if (ev.event === 'CreateEvent') {
        this.coins.set(ev.mint, {
          born: ev.slot,
          creator: ev.creator,
          creatorEarly: 0,
          creatorSold: false,
          openPrice: Number(ev.virtual_quote_reserves) / Math.max(1, Number(ev.virtual_token_reserves)),
          buyers: new Set(),
          bought: 0,
          sold: 0,
          flow: [],
        });
        continue;
      }
      if (ev.event !== 'TradeEvent') continue;
      let coin = this.coins.get(ev.mint);
      if (!coin) {
        coin = {
          born: null,
          creator: ev.creator,
          creatorEarly: 0,
          creatorSold: false,
          openPrice: Number(ev.virtual_quote_reserves) / Math.max(1, Number(ev.virtual_token_reserves)),
          buyers: new Set(),
          bought: 0,
          sold: 0,
          flow: [],
        };
        this.coins.set(ev.mint, coin);
      }
      const sol = Number(ev.quote_amount) / SOL;
      if (ev.is_buy) {
        coin.bought += sol;
        if (ev.user !== coin.creator) coin.buyers.add(ev.user);
        if (ev.user === coin.creator && coin.born !== null && ev.slot - coin.born <= 2) {
          coin.creatorEarly += sol;
        }
        coin.flow.push({ slot: ev.slot, sol });
      } else {
        coin.sold += sol;
        if (ev.user === coin.creator) coin.creatorSold = true;
        coin.flow.push({ slot: ev.slot, sol: -sol });
      }
      if (coin.flow.length > 400) coin.flow.splice(0, coin.flow.length - 400);
    }
  }

  private recentFlow(coin: Coin, slot: number, window: number): number {
    let total = 0;
    for (const f of coin.flow) if (slot - f.slot <= window) total += f.sol;
    return total;
  }

  private price(state: BotState, mint: string): number | null {
    const curve = state.curves.get(mint);
    if (!curve || curve.virtual_token_reserves === 0n) return null;
    return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
  }

  private value(state: BotState, mint: string, tokenAmount: bigint): number | null {
    const p = this.price(state, mint);
    if (p === null) return null;
    return Number(tokenAmount) * p * 0.99 - Number(state.txFeeLamports()); // ~1% curve fee + tx fee
  }

  private pickMomentum(state: BotState, slot: number): string | null {
    let best: string | null = null;
    let bestScore = 0;
    for (const [mint, coin] of this.coins) {
      if (this.traded.has(mint) || state.positions.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || coin.born === null) continue;
      const age = slot - coin.born;
      if (age < 100 || age > 900) continue;
      const reserves = Number(curve.real_quote_reserves) / SOL;
      if (reserves < 10 || reserves > 70) continue;
      if (coin.creatorSold || coin.creatorEarly > 2) continue;
      if (coin.buyers.size < 5) continue;
      if (coin.bought <= 0 || coin.sold > coin.bought * 0.25) continue;
      const inflow = this.recentFlow(coin, slot, 20);
      if (inflow < 0.8) continue;
      const p = this.price(state, mint);
      if (p === null || coin.openPrice <= 0) continue;
      const gain = p / coin.openPrice;
      if (gain < 1.08 || gain > 2.2) continue;
      const score = inflow * Math.min(coin.buyers.size, 15);
      if (score > bestScore) {
        bestScore = score;
        best = mint;
      }
    }
    return best;
  }

  private pickProbe(state: BotState, slot: number): string | null {
    let best: string | null = null;
    let deepest = 0;
    for (const [mint, coin] of this.coins) {
      if (this.traded.has(mint) || state.positions.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || coin.born === null) continue;
      if (slot - coin.born < 10) continue;
      const reserves = Number(curve.real_quote_reserves) / SOL;
      if (reserves >= 5 && reserves > deepest) {
        deepest = reserves;
        best = mint;
      }
    }
    return best;
  }
}
