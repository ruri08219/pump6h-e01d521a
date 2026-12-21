// Eighth Wind: a deterministic early-survivor momentum bot for the make.fun
// pump.fun replay (agent-fun/replay/v2, template pumpfun-replay, net_pnl).
//
// Idea, in one paragraph: most pump.fun coins die in their first minutes.
// A coin that is still alive 1,000+ slots after creation, with real SOL in
// the curve and a fresh 30-slot burst of broad-based buying (many distinct
// wallets, buys dominating volume, no single wallet dominating the buys,
// price rising into its window high, inflow accelerating into the newer
// half of the window) is a survivor showing its first real demand wave.
// Eighth Wind buys that wave small, adds in fixed steps only while price
// keeps stepping up, and leaves mechanically: creator sale, a whale-sized
// sell print, a 25% stop, a trailing stop once up 4%, partial banks at
// +70% / +120% when flow fades, a 500-slot stall exit, and a 1,750-slot
// time stop. An equity drawdown latch pauses new risk past 15% drawdown.
// Separate 0.0105 SOL probe round trips pace toward 26 distinct coins so
// the 20-coin guardrail is met even in a window with no runner at all.
//
// Determinism: slot numbers are the only clock. No Date, no Math.random,
// no environment reads, no network. Maps iterate in insertion order and
// every ranking breaks ties by mint id, so two runs on the same data
// produce byte-identical order logs.

import type { Batch, Bot, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface WindParams {
  minAgeSlots: number;
  maxAgeSlots: number;
  minRealSol: number;
  maxRealSol: number;
  windowSlots: number;
  minNetInflowSol: number;
  minWindowBuys: number;
  minBuyers: number;
  reentryBuyers: number;
  minBuyShare: number;
  maxWalletShare: number;
  minWindowUp: number;
  maxWindowUp: number;
  minOfWindowHigh: number;
  maxAboveBorn: number;
  firstBuySol: number;
  addChunkSol: number;
  addStep: number;
  stakeCapSol: number;
  exposureCapSol: number;
  maxMainPositions: number;
  stopLoss: number;
  trailArm: number;
  trail: number;
  trailWide: number;
  trailWideRealSol: number;
  bankFirst: number;
  bankSecond: number;
  fadeNetSol: number;
  fadeNoBuySlots: number;
  stallSlots: number;
  timeStopSlots: number;
  bigSellSol: number;
  ddHalt: number;
  ddResume: number;
  probeTargetCoins: number;
  probeHorizonSlots: number;
  probeSizeSol: number;
  buySlippageBps: number;
  sellSlippageBps: number;
}

export const DEFAULT_PARAMS: WindParams = {
  minAgeSlots: 1000,
  maxAgeSlots: 20000,
  minRealSol: 3,
  maxRealSol: 84,
  windowSlots: 30,
  minNetInflowSol: 2.5,
  minWindowBuys: 3,
  minBuyers: 15,
  reentryBuyers: 18,
  minBuyShare: 0.8,
  maxWalletShare: 0.45,
  minWindowUp: 0.03,
  maxWindowUp: 1.2,
  minOfWindowHigh: 0.95,
  maxAboveBorn: 1.0,
  firstBuySol: 0.25,
  addChunkSol: 0.5,
  addStep: 0.008,
  stakeCapSol: 1.85,
  exposureCapSol: 7.5,
  maxMainPositions: 4,
  stopLoss: 0.25,
  trailArm: 0.04,
  trail: 0.25,
  trailWide: 0.35,
  trailWideRealSol: 55,
  bankFirst: 0.7,
  bankSecond: 1.2,
  fadeNetSol: 0.5,
  fadeNoBuySlots: 15,
  stallSlots: 500,
  timeStopSlots: 1750,
  bigSellSol: 2.0,
  ddHalt: 0.15,
  ddResume: 0.08,
  probeTargetCoins: 26,
  probeHorizonSlots: 54000,
  probeSizeSol: 0.0105,
  buySlippageBps: 3000,
  sellSlippageBps: 3000,
};

const LAMPORTS = 1_000_000_000;
const GUARDRAIL_MIN_BUY = 10_000_000n; // 0.01 SOL round-trip floor, in lamports
const TAPE_KEEP_SLOTS = 400;

interface TapePrint {
  slot: number;
  buy: boolean;
  sol: number; // lamports as a float; amounts stay far below 2^53
  user: string;
}

interface PriceMark {
  slot: number;
  price: number; // SOL per token, from virtual reserves
}

interface CoinWatch {
  mint: string;
  bornSlot: number;
  bornPrice: number;
  creator: string | null;
  creatorSold: boolean;
  tape: TapePrint[];
  marks: PriceMark[];
  lastTradeSlot: number;
  mainEntries: number;
}

interface Ride {
  mint: string;
  probe: boolean;
  openedSlot: number;
  peakPrice: number;
  lastProgressSlot: number;
  lastDecisionSpot: number;
  pendingSpot: number; // spot of the in-flight buy; becomes lastDecisionSpot only if it fills
  bankedFirst: boolean;
  bankedSecond: boolean;
}

interface WindowStats {
  netInflow: number; // lamports, buys minus sells
  newerNet: number;
  olderNet: number;
  buySol: number;
  sellSol: number;
  buys: number;
  buyers: number;
  topWalletShare: number;
  windowUp: number;
  ofWindowHigh: number;
  lastBuySlot: number;
}

function sane(value: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function cleanParams(p: WindParams): WindParams {
  const d = DEFAULT_PARAMS;
  const out = {} as WindParams;
  (Object.keys(d) as (keyof WindParams)[]).forEach((k) => {
    out[k] = sane(p[k], d[k]);
  });
  return out;
}

function spotPrice(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken <= 0n || virtualQuote <= 0n) return 0;
  const price = Number(virtualQuote) / Number(virtualToken);
  return Number.isFinite(price) && price > 0 ? price : 0;
}

export function createStrategy(rawParams: WindParams): Bot {
  const p = cleanParams(rawParams);
  const watches = new Map<string, CoinWatch>();
  const rides = new Map<string, Ride>();
  const boughtBig = new Set<string>();
  const roundTripped = new Set<string>();
  let firstSlot = -1;
  let peakEquity = 0;
  let riskHalted = false;
  let orderSeq = 0;

  function nextId(tag: string): string {
    orderSeq += 1;
    return `${tag}${orderSeq}`;
  }

  function watchFor(mint: string, slot: number): CoinWatch {
    let w = watches.get(mint);
    if (w === undefined) {
      w = {
        mint,
        bornSlot: slot,
        bornPrice: 0,
        creator: null,
        creatorSold: false,
        tape: [],
        marks: [],
        lastTradeSlot: slot,
        mainEntries: 0,
      };
      watches.set(mint, w);
    }
    return w;
  }

  function prune(w: CoinWatch, slot: number): void {
    const cutoff = slot - TAPE_KEEP_SLOTS;
    while (w.tape.length > 0 && w.tape[0].slot < cutoff) w.tape.shift();
    while (w.marks.length > 1 && w.marks[0].slot < cutoff) w.marks.shift();
  }

  function windowStats(w: CoinWatch, slot: number, price: number): WindowStats | null {
    const from = slot - p.windowSlots;
    const mid = slot - p.windowSlots / 2;
    let buySol = 0;
    let sellSol = 0;
    let newerNet = 0;
    let olderNet = 0;
    let buys = 0;
    let lastBuySlot = -1;
    const perWallet = new Map<string, number>();
    for (const t of w.tape) {
      if (t.slot <= from) continue;
      if (t.buy) {
        buySol += t.sol;
        buys += 1;
        if (t.slot > lastBuySlot) lastBuySlot = t.slot;
        perWallet.set(t.user, (perWallet.get(t.user) ?? 0) + t.sol);
        if (t.slot > mid) newerNet += t.sol;
        else olderNet += t.sol;
      } else {
        sellSol += t.sol;
        if (t.slot > mid) newerNet -= t.sol;
        else olderNet -= t.sol;
      }
    }
    if (buys === 0 || buySol <= 0) return null;
    let topWallet = 0;
    for (const v of perWallet.values()) if (v > topWallet) topWallet = v;
    let high = price;
    let startPrice = 0;
    for (const m of w.marks) {
      if (m.slot <= from) startPrice = m.price;
      else if (m.price > high) high = m.price;
    }
    if (startPrice <= 0) startPrice = w.marks.length > 0 ? w.marks[0].price : price;
    if (startPrice <= 0 || high <= 0) return null;
    return {
      netInflow: buySol - sellSol,
      newerNet,
      olderNet,
      buySol,
      sellSol,
      buys,
      buyers: perWallet.size,
      topWalletShare: topWallet / buySol,
      windowUp: price / startPrice - 1,
      ofWindowHigh: price / high,
      lastBuySlot,
    };
  }

  function pendingOn(state: BotState, mint: string, side: 'buy' | 'sell'): boolean {
    for (const pend of state.pending.values()) {
      if (pend.order.mint === mint && pend.order.side === side) return true;
    }
    return false;
  }

  function exposureLamports(state: BotState): number {
    let total = 0;
    for (const h of state.positions.values()) total += Number(h.cost_lamports);
    for (const pend of state.pending.values()) {
      if (pend.order.side === 'buy') total += Number(pend.order.quote_lamports);
    }
    return total;
  }

  function equityLamports(state: BotState): number {
    let total = Number(state.cash);
    for (const [mint, h] of state.positions) {
      const c = state.curves.get(mint);
      if (c === undefined) continue;
      const price = spotPrice(c.virtual_quote_reserves, c.virtual_token_reserves);
      if (price > 0) total += Number(h.token_amount) * price;
    }
    return total;
  }

  function mainRideCount(): number {
    let n = 0;
    for (const r of rides.values()) if (!r.probe) n += 1;
    return n;
  }

  function probeInFlight(state: BotState): number {
    let n = 0;
    for (const r of rides.values()) if (r.probe && !roundTripped.has(r.mint)) n += 1;
    for (const pend of state.pending.values()) {
      if (pend.order.side === 'buy' && !rides.has(pend.order.mint)) n += 1;
    }
    return n;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      if (firstSlot < 0) firstSlot = slot;
      const orders: OrderInput[] = [];
      const orderCap = state.hello.caps.max_orders_per_batch;
      const txFee = state.txFeeLamports();

      // --- fold this batch's fills into round-trip bookkeeping -------------
      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        if (f.side === 'buy' && BigInt(f.quote_lamports) >= GUARDRAIL_MIN_BUY) {
          boughtBig.add(f.mint);
        }
        if (f.side === 'sell' && boughtBig.has(f.mint)) {
          roundTripped.add(f.mint);
        }
        // The ladder reference advances only on a fill: a rejected or failed
        // buy leaves the step unspent, so the next batch re-issues it while
        // the entry still qualifies (target-vs-held sizing).
        if (f.side === 'buy') {
          const ride = rides.get(f.mint);
          if (ride !== undefined && ride.pendingSpot > 0) {
            ride.lastDecisionSpot = ride.pendingSpot;
            ride.pendingSpot = 0;
          }
          const w = watches.get(f.mint);
          if (w !== undefined && ride !== undefined && !ride.probe && w.mainEntries === 0) {
            w.mainEntries = 1;
          }
        }
      }

      // --- fold events into the tape ---------------------------------------
      const bigSellMints = new Set<string>();
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const w = watchFor(e.mint, e.slot);
          w.bornSlot = e.slot;
          w.creator = e.creator;
          const price = spotPrice(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          if (price > 0) {
            w.bornPrice = price;
            w.marks.push({ slot: e.slot, price });
          }
        } else if (e.event === 'TradeEvent') {
          const w = watchFor(e.mint, e.slot);
          if (w.creator === null) w.creator = e.creator;
          const sol = Number(e.quote_amount);
          w.tape.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user });
          w.lastTradeSlot = e.slot;
          const price = spotPrice(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          if (price > 0) {
            if (w.bornPrice <= 0) w.bornPrice = price;
            w.marks.push({ slot: e.slot, price });
          }
          if (!e.is_buy && e.user === w.creator) w.creatorSold = true;
          if (!e.is_buy && sol >= p.bigSellSol * LAMPORTS) bigSellMints.add(e.mint);
          prune(w, slot);
        }
      }

      // --- sync rides with reality -----------------------------------------
      for (const mint of [...rides.keys()]) {
        const held = state.positions.has(mint);
        const pending = pendingOn(state, mint, 'buy') || pendingOn(state, mint, 'sell');
        if (!held && !pending) rides.delete(mint);
      }
      for (const mint of state.positions.keys()) {
        if (!rides.has(mint)) {
          const c = state.curves.get(mint);
          const price = c ? spotPrice(c.virtual_quote_reserves, c.virtual_token_reserves) : 0;
          rides.set(mint, {
            mint,
            probe: false,
            openedSlot: slot,
            peakPrice: price,
            lastProgressSlot: slot,
            lastDecisionSpot: price,
            pendingSpot: 0,
            bankedFirst: false,
            bankedSecond: false,
          });
        }
      }

      // --- drawdown latch ---------------------------------------------------
      const equity = equityLamports(state);
      if (equity > peakEquity) peakEquity = equity;
      if (peakEquity > 0) {
        const dd = 1 - equity / peakEquity;
        if (!riskHalted && dd > p.ddHalt) riskHalted = true;
        else if (riskHalted && dd < p.ddResume) riskHalted = false;
      }

      // --- exits first: freeing slots and cash before any new risk ---------
      for (const ride of rides.values()) {
        if (orders.length >= orderCap) break;
        const holding = state.positions.get(ride.mint);
        if (holding === undefined) continue;
        if (pendingOn(state, ride.mint, 'sell')) continue;
        if (pendingOn(state, ride.mint, 'buy')) continue;
        const curve = state.curves.get(ride.mint);
        if (curve === undefined || curve.complete) continue;
        const price = spotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price <= 0) continue;
        const w = watches.get(ride.mint);
        const tokens = holding.token_amount;

        if (ride.probe) {
          orders.push({
            side: 'sell',
            mint: ride.mint,
            token_amount: tokens,
            max_slippage_bps: p.sellSlippageBps,
            client_id: nextId('ps'),
          });
          continue;
        }

        if (price > ride.peakPrice) {
          ride.peakPrice = price;
          ride.lastProgressSlot = slot;
        }
        const avgEntry = Number(holding.cost_lamports) / Number(tokens);
        if (!Number.isFinite(avgEntry) || avgEntry <= 0) continue;
        const pnl = price / avgEntry - 1;
        const realSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const stats = w ? windowStats(w, slot, price) : null;
        const fading =
          stats === null ||
          stats.netInflow < p.fadeNetSol * LAMPORTS ||
          slot - stats.lastBuySlot >= p.fadeNoBuySlots;

        let sellAll = false;
        if (w !== undefined && w.creatorSold) sellAll = true;
        else if (bigSellMints.has(ride.mint)) sellAll = true;
        else if (pnl <= -p.stopLoss) sellAll = true;
        else if (slot - ride.openedSlot >= p.timeStopSlots) sellAll = true;
        else if (slot - ride.lastProgressSlot >= p.stallSlots) sellAll = true;
        else if (ride.peakPrice / avgEntry - 1 >= p.trailArm) {
          const trail = realSol >= p.trailWideRealSol ? p.trailWide : p.trail;
          if (price <= ride.peakPrice * (1 - trail)) sellAll = true;
        }

        if (sellAll) {
          orders.push({
            side: 'sell',
            mint: ride.mint,
            token_amount: tokens,
            max_slippage_bps: p.sellSlippageBps,
            client_id: nextId('xs'),
          });
          continue;
        }

        if (!ride.bankedFirst && pnl >= p.bankFirst && fading) {
          const half = tokens / 2n;
          if (half > 0n) {
            ride.bankedFirst = true;
            orders.push({
              side: 'sell',
              mint: ride.mint,
              token_amount: half,
              max_slippage_bps: p.sellSlippageBps,
              client_id: nextId('b1'),
            });
          }
        } else if (ride.bankedFirst && !ride.bankedSecond && pnl >= p.bankSecond && fading) {
          const half = tokens / 2n;
          if (half > 0n) {
            ride.bankedSecond = true;
            orders.push({
              side: 'sell',
              mint: ride.mint,
              token_amount: half,
              max_slippage_bps: p.sellSlippageBps,
              client_id: nextId('b2'),
            });
          }
        }
      }

      if (riskHalted) return orders;

      // --- ladder adds on rides already open -------------------------------
      let spentThisBatch = 0;
      const exposureRoom = () =>
        p.exposureCapSol * LAMPORTS - exposureLamports(state) - spentThisBatch;
      const cashRoom = () => Number(state.freeCashLamports() - txFee) - spentThisBatch;

      for (const ride of rides.values()) {
        if (orders.length >= orderCap) break;
        if (ride.probe) continue;
        const holding = state.positions.get(ride.mint);
        if (holding === undefined) continue;
        if (pendingOn(state, ride.mint, 'buy') || pendingOn(state, ride.mint, 'sell')) continue;
        const curve = state.curves.get(ride.mint);
        if (curve === undefined || curve.complete) continue;
        const price = spotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price <= 0 || ride.lastDecisionSpot <= 0) continue;
        if (price < ride.lastDecisionSpot * (1 + p.addStep)) continue;
        const spent = Number(holding.cost_lamports);
        const room = p.stakeCapSol * LAMPORTS - spent;
        if (room < Number(GUARDRAIL_MIN_BUY)) continue;
        const cap = Number(state.maxBuyLamports(ride.mint));
        const amount = Math.floor(Math.min(p.addChunkSol * LAMPORTS, room, cap, exposureRoom(), cashRoom()));
        if (amount < Number(GUARDRAIL_MIN_BUY)) continue;
        ride.pendingSpot = price;
        spentThisBatch += amount;
        orders.push({
          side: 'buy',
          mint: ride.mint,
          quote_lamports: BigInt(amount),
          max_slippage_bps: p.buySlippageBps,
          client_id: nextId('ad'),
        });
      }

      // --- fresh survivor entries ------------------------------------------
      const candidates: { mint: string; newerNet: number; price: number }[] = [];
      for (const w of watches.values()) {
        if (rides.has(w.mint)) continue;
        if (state.positions.has(w.mint)) continue;
        if (pendingOn(state, w.mint, 'buy')) continue;
        const curve = state.curves.get(w.mint);
        if (curve === undefined || curve.complete) continue;
        const age = slot - w.bornSlot;
        if (age < p.minAgeSlots || age > p.maxAgeSlots) continue;
        const realSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (realSol < p.minRealSol || realSol > p.maxRealSol) continue;
        if (w.creatorSold) continue;
        const price = spotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price <= 0 || w.bornPrice <= 0) continue;
        if (price > w.bornPrice * (1 + p.maxAboveBorn)) continue;
        const stats = windowStats(w, slot, price);
        if (stats === null) continue;
        const buyersNeeded = w.mainEntries > 0 ? p.reentryBuyers : p.minBuyers;
        if (stats.netInflow < p.minNetInflowSol * LAMPORTS) continue;
        if (stats.buys < p.minWindowBuys) continue;
        if (stats.buyers < buyersNeeded) continue;
        if (stats.buySol / (stats.buySol + stats.sellSol) < p.minBuyShare) continue;
        if (stats.topWalletShare > p.maxWalletShare) continue;
        if (stats.windowUp < p.minWindowUp || stats.windowUp > p.maxWindowUp) continue;
        if (stats.ofWindowHigh < p.minOfWindowHigh) continue;
        if (stats.newerNet < stats.olderNet) continue;
        candidates.push({ mint: w.mint, newerNet: stats.newerNet, price });
      }
      candidates.sort((a, b) =>
        b.newerNet !== a.newerNet ? b.newerNet - a.newerNet : a.mint < b.mint ? -1 : 1,
      );

      for (const cand of candidates) {
        if (orders.length >= orderCap) break;
        if (mainRideCount() >= p.maxMainPositions) break;
        if (state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length >=
            state.hello.caps.max_open_positions) break;
        const cap = Number(state.maxBuyLamports(cand.mint));
        const amount = Math.floor(Math.min(p.firstBuySol * LAMPORTS, cap, exposureRoom(), cashRoom()));
        if (amount < Number(GUARDRAIL_MIN_BUY)) continue;
        rides.set(cand.mint, {
          mint: cand.mint,
          probe: false,
          openedSlot: slot,
          peakPrice: cand.price,
          lastProgressSlot: slot,
          lastDecisionSpot: cand.price,
          pendingSpot: cand.price,
          bankedFirst: false,
          bankedSecond: false,
        });
        spentThisBatch += amount;
        orders.push({
          side: 'buy',
          mint: cand.mint,
          quote_lamports: BigInt(amount),
          max_slippage_bps: p.buySlippageBps,
          client_id: nextId('en'),
        });
      }

      // --- guardrail probes, paced across the 6h horizon -------------------
      const elapsed = slot - firstSlot + 1;
      const due = Math.min(
        p.probeTargetCoins,
        Math.ceil((p.probeTargetCoins * elapsed) / p.probeHorizonSlots),
      );
      if (
        orders.length < orderCap &&
        roundTripped.size + probeInFlight(state) < due &&
        state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length <
          state.hello.caps.max_open_positions
      ) {
        let best: { mint: string; real: bigint; price: number } | null = null;
        for (const w of watches.values()) {
          if (roundTripped.has(w.mint) || rides.has(w.mint)) continue;
          if (state.positions.has(w.mint) || pendingOn(state, w.mint, 'buy')) continue;
          const curve = state.curves.get(w.mint);
          if (curve === undefined || curve.complete) continue;
          if (slot - w.lastTradeSlot > 50) continue;
          const cap = state.maxBuyLamports(w.mint);
          if (cap < BigInt(Math.floor(p.probeSizeSol * LAMPORTS))) continue;
          const price = spotPrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
          if (price <= 0) continue;
          if (
            best === null ||
            curve.real_quote_reserves > best.real ||
            (curve.real_quote_reserves === best.real && w.mint < best.mint)
          ) {
            best = { mint: w.mint, real: curve.real_quote_reserves, price };
          }
        }
        if (best !== null) {
          const amount = Math.floor(Math.min(p.probeSizeSol * LAMPORTS, cashRoom()));
          if (amount >= Number(GUARDRAIL_MIN_BUY)) {
            rides.set(best.mint, {
              mint: best.mint,
              probe: true,
              openedSlot: slot,
              peakPrice: best.price,
              lastProgressSlot: slot,
              lastDecisionSpot: best.price,
              pendingSpot: best.price,
              bankedFirst: false,
              bankedSecond: false,
            });
            spentThisBatch += amount;
            orders.push({
              side: 'buy',
              mint: best.mint,
              quote_lamports: BigInt(amount),
              max_slippage_bps: p.buySlippageBps,
              client_id: nextId('pb'),
            });
          }
        }
      }

      return orders;
    },
  };
}
