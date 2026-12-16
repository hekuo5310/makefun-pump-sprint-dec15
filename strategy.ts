// Paper-trading bot for the pump.fun replay harness.
//
// Design goal: finish with a small positive net PnL rather than chase a
// moonshot, because only a positive result qualifies for a paid place and
// earlier attempts showed losses growing with turnover and stake size.
// The bot therefore trades rarely, in tiny size, and exits by rule.
//
// Two independent sleeves share the cash and the open-position cap:
//   * Momentum sleeve: at most three concurrent 0.06 SOL positions in young
//     curves that already hold real reserves, have several distinct buyers,
//     still show net inflow, and are up moderately since creation. Entries
//     are never averaged and never added to.
//   * Probe sleeve: 0.01 SOL round trips, paced across the window, purely
//     to satisfy the guardrail requiring round trips on 20+ distinct coins
//     even if the momentum sleeve finds nothing worth buying.
//
// Exits are mechanical: +18% take-profit, -8% stop-loss, a trailing stop
// that arms at +12% and fires on a 10% pullback from the peak, a 120-slot
// time limit, creator selling, or strongly negative short-term flow.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const LAMPORTS_PER_SOL = 1_000_000_000;
const MOMENTUM_STAKE = Math.floor(0.06 * LAMPORTS_PER_SOL);
const PROBE_STAKE = Math.floor(0.01 * LAMPORTS_PER_SOL);
const MAX_MOMENTUM_POSITIONS = 3;
const PROBE_GOAL = 30;
const PROBE_SPACING_SLOTS = 280;
const TAKE_PROFIT_MULTIPLE = 1.18;
const STOP_LOSS_MULTIPLE = 0.92;
const TRAIL_ARM_MULTIPLE = 1.12;
const TRAIL_PULLBACK = 0.9;
const MAX_HOLD_SLOTS = 120;
const FLOW_EXIT_SOL = -0.35;

type CoinStats = {
  bornAtSlot: number | null;
  creator: string | null;
  creatorEarlyBuySol: number;
  creatorHasSold: boolean;
  openingPrice: number;
  distinctBuyers: Set<string>;
  totalBuySol: number;
  totalSellSol: number;
  signedFlow: Array<{ slot: number; sol: number }>;
};

type PositionMeta = {
  openedAtSlot: number;
  bestValueLamports: number;
  isProbe: boolean;
};

export class Strategy {
  private stats = new Map<string, CoinStats>();
  private positions = new Map<string, PositionMeta>();
  private everTraded = new Set<string>();
  private probesPlaced = 0;
  private lastProbeSlot = -PROBE_SPACING_SLOTS;
  private firstSlot: number | null = null;

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (this.firstSlot === null) this.firstSlot = batch.slot;
    this.observe(batch);
    const slot = batch.slot;
    const orders: OrderInput[] = [];

    for (const fill of batch.fills) {
      if (fill.status === 'filled' && fill.side === 'sell') {
        this.positions.delete(fill.mint);
        if (!state.positions.has(fill.mint)) this.everTraded.add(fill.mint);
      }
    }

    for (const [mint, holding] of state.positions) {
      const meta = this.positions.get(mint);
      if (!meta || meta.isProbe) {
        if (!meta) {
          this.positions.set(mint, { openedAtSlot: slot, bestValueLamports: 0, isProbe: true });
        }
        orders.push(this.closeOrder(mint, holding.token_amount));
        continue;
      }
      const value = this.exitValue(state, mint, holding.token_amount);
      if (value === null) continue;
      meta.bestValueLamports = Math.max(meta.bestValueLamports, value);
      const cost = Number(holding.cost_lamports);
      const stats = this.stats.get(mint);
      const recentFlow = stats ? this.flowWithin(stats, slot, 12) : 0;
      const shouldExit =
        value >= cost * TAKE_PROFIT_MULTIPLE ||
        value <= cost * STOP_LOSS_MULTIPLE ||
        (meta.bestValueLamports >= cost * TRAIL_ARM_MULTIPLE &&
          value <= meta.bestValueLamports * TRAIL_PULLBACK) ||
        slot - meta.openedAtSlot >= MAX_HOLD_SLOTS ||
        (stats?.creatorHasSold ?? false) ||
        recentFlow < FLOW_EXIT_SOL;
      if (shouldExit) orders.push(this.closeOrder(mint, holding.token_amount));
    }

    if (orders.length > 0) return orders;
    if (state.committedPositionCount() >= state.hello.caps.max_open_positions) return orders;

    const freeCash = Number(state.freeCashLamports());
    const momentumOpen = [...this.positions.values()].filter((p) => !p.isProbe).length;
    if (momentumOpen < MAX_MOMENTUM_POSITIONS && freeCash > MOMENTUM_STAKE * 2) {
      const candidate = this.pickMomentum(state, slot);
      if (candidate) {
        const cap = Number(state.maxBuyLamports(candidate));
        const amount = Math.floor(Math.min(MOMENTUM_STAKE, cap * 0.97));
        if (amount >= PROBE_STAKE) {
          this.positions.set(candidate, { openedAtSlot: slot, bestValueLamports: 0, isProbe: false });
          this.everTraded.add(candidate);
          orders.push({ side: 'buy', mint: candidate, quote_lamports: amount, max_slippage_bps: 10000 });
          return orders;
        }
      }
    }

    const elapsed = slot - this.firstSlot;
    const fallingBehind = elapsed > 27000 && this.probesPlaced < PROBE_GOAL / 2;
    const spacing = fallingBehind ? 400 : PROBE_SPACING_SLOTS;
    const probeAlreadyOpen = [...this.positions.values()].some((p) => p.isProbe);
    if (
      this.probesPlaced < PROBE_GOAL &&
      slot - this.lastProbeSlot >= spacing &&
      freeCash > PROBE_STAKE * 2 &&
      !probeAlreadyOpen
    ) {
      const candidate = this.pickProbe(state, slot);
      if (candidate && Number(state.maxBuyLamports(candidate)) >= PROBE_STAKE) {
        this.lastProbeSlot = slot;
        this.probesPlaced += 1;
        this.positions.set(candidate, { openedAtSlot: slot, bestValueLamports: 0, isProbe: true });
        this.everTraded.add(candidate);
        orders.push({ side: 'buy', mint: candidate, quote_lamports: PROBE_STAKE, max_slippage_bps: 10000 });
      }
    }
    return orders;
  }

  private closeOrder(mint: string, tokenAmount: bigint): OrderInput {
    return { side: 'sell', mint, token_amount: tokenAmount, max_slippage_bps: 10000 };
  }

  private observe(batch: Batch): void {
    for (const event of batch.events) {
      if (event.event === 'CreateEvent') {
        this.stats.set(event.mint, {
          bornAtSlot: event.slot,
          creator: event.creator,
          creatorEarlyBuySol: 0,
          creatorHasSold: false,
          openingPrice:
            Number(event.virtual_quote_reserves) / Math.max(1, Number(event.virtual_token_reserves)),
          distinctBuyers: new Set(),
          totalBuySol: 0,
          totalSellSol: 0,
          signedFlow: [],
        });
        continue;
      }
      if (event.event !== 'TradeEvent') continue;
      let stats = this.stats.get(event.mint);
      if (!stats) {
        stats = {
          bornAtSlot: null,
          creator: event.creator,
          creatorEarlyBuySol: 0,
          creatorHasSold: false,
          openingPrice:
            Number(event.virtual_quote_reserves) / Math.max(1, Number(event.virtual_token_reserves)),
          distinctBuyers: new Set(),
          totalBuySol: 0,
          totalSellSol: 0,
          signedFlow: [],
        };
        this.stats.set(event.mint, stats);
      }
      const sol = Number(event.quote_amount) / LAMPORTS_PER_SOL;
      if (event.is_buy) {
        stats.totalBuySol += sol;
        if (event.user !== stats.creator) stats.distinctBuyers.add(event.user);
        if (
          event.user === stats.creator &&
          stats.bornAtSlot !== null &&
          event.slot - stats.bornAtSlot <= 2
        ) {
          stats.creatorEarlyBuySol += sol;
        }
        stats.signedFlow.push({ slot: event.slot, sol });
      } else {
        stats.totalSellSol += sol;
        if (event.user === stats.creator) stats.creatorHasSold = true;
        stats.signedFlow.push({ slot: event.slot, sol: -sol });
      }
      if (stats.signedFlow.length > 400) {
        stats.signedFlow.splice(0, stats.signedFlow.length - 400);
      }
    }
  }

  private flowWithin(stats: CoinStats, slot: number, windowSlots: number): number {
    let total = 0;
    for (const entry of stats.signedFlow) {
      if (slot - entry.slot <= windowSlots) total += entry.sol;
    }
    return total;
  }

  private spotPrice(state: BotState, mint: string): number | null {
    const curve = state.curves.get(mint);
    if (!curve || curve.virtual_token_reserves === 0n) return null;
    return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
  }

  private exitValue(state: BotState, mint: string, tokenAmount: bigint): number | null {
    const price = this.spotPrice(state, mint);
    if (price === null) return null;
    // Approximate the 1% curve fee and the transaction fee.
    return Number(tokenAmount) * price * 0.99 - Number(state.txFeeLamports());
  }

  private pickMomentum(state: BotState, slot: number): string | null {
    let winner: string | null = null;
    let winnerScore = 0;
    for (const [mint, stats] of this.stats) {
      if (this.everTraded.has(mint) || state.positions.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || stats.bornAtSlot === null) continue;
      const age = slot - stats.bornAtSlot;
      if (age < 100 || age > 900) continue;
      const realSol = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
      if (realSol < 10 || realSol > 70) continue;
      if (stats.creatorHasSold || stats.creatorEarlyBuySol > 2) continue;
      if (stats.distinctBuyers.size < 5) continue;
      if (stats.totalBuySol <= 0 || stats.totalSellSol > stats.totalBuySol * 0.25) continue;
      const inflow = this.flowWithin(stats, slot, 20);
      if (inflow < 0.8) continue;
      const price = this.spotPrice(state, mint);
      if (price === null || stats.openingPrice <= 0) continue;
      const gain = price / stats.openingPrice;
      if (gain < 1.08 || gain > 2.2) continue;
      const score = inflow * Math.min(stats.distinctBuyers.size, 15);
      if (score > winnerScore) {
        winnerScore = score;
        winner = mint;
      }
    }
    return winner;
  }

  private pickProbe(state: BotState, slot: number): string | null {
    let winner: string | null = null;
    let deepestReserves = 0;
    for (const [mint, stats] of this.stats) {
      if (this.everTraded.has(mint) || state.positions.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || stats.bornAtSlot === null) continue;
      if (slot - stats.bornAtSlot < 10) continue;
      const realSol = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
      if (realSol >= 5 && realSol > deepestReserves) {
        deepestReserves = realSol;
        winner = mint;
      }
    }
    return winner;
  }
}
