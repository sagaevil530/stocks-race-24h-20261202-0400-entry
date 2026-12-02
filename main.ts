// Two-layer target-weight regime bot for the xStocks 24h race (NVDAX, QQQX, SPYX,
// TSLAX on 1-minute bars, long only, $1,000 paper).
//
// Why this shape: a full round trip costs ~30 bps at minimum (10 bps fee +
// 5 bps slippage each way, plus pool impact), while the quiet names move only
// ~8-19 bps in a typical hour. Fast signals (EMA crosses, breakouts) churn
// against that cost: on the published dev window the house EMA-cross bot made
// 175 trades and lost $64.77, and the house momentum bot lost $36.40. The
// money in the window sits in multi-hour drifts (NVDAX rose 3.78% in one
// four-hour stretch), so this bot only trades when a 60-minute move and a
// 240-minute move agree the trend is up, and otherwise sits in cash.
//
//   - Core layer: 60-minute return above +0.5% AND 240-minute return above
//     +0.2% -> target weight 35% of equity.
//   - Fast layer: 15-minute return above +0.4% AND 240-minute return above
//     0% -> adds 10% of equity on top (45% max, under the 50% weight cap).
//   - Every minute it re-checks the exits; buys are only placed every 10th
//     batch so a signal has to survive a little before money follows it.
//   - Exit, whole position: 60-minute return under -0.4% or 240-minute
//     return under -1.0%.
//   - Take-profit trim: when a position is up 2% and still worth more than
//     10% of equity, sell half of it; the rest rides until an exit fires.
//     (The trim repeats while the gain holds, so a strong trend scales out
//     in halves instead of all at once.)
//   - Top-up: while holding, if the target weight has risen at least 5 points
//     above the current weight, buy the difference (cash and weight cap
//     permitting).
//
// All decisions use only closes the harness has already sent (a bar's close
// is pushed to history when its batch arrives), plain float64 arithmetic, no
// clock, no environment, no randomness: two runs produce identical replies.
//
// The parameters were chosen on the dev window and checked to sit on a
// plateau, not a spike: every neighbouring set (W 45/75, entry 0.4%/0.6%,
// slow filter 0.1%/0.3%, windows 180/300, R 10, TP none/1.2%) also clears
// the dev gate with 16-40 trades and max drawdown under 2%.

import {
  runBars,
  type BarsState,
  type Batch,
  type OrderInput,
} from './vendor/makefun-bars.ts';

/** Universe, in the order the harness lists it. */
const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;

/** Core layer: 60-minute return window (bars) and entry threshold. */
const CORE_WINDOW = 60;
const CORE_ENTER = 0.005;
/** Exit when the 60-minute return falls under this. */
const CORE_EXIT = -0.004;
/** Slow filter: 240-minute return window and the entry/exit thresholds. */
const SLOW_WINDOW = 240;
const SLOW_ENTER = 0.002;
const SLOW_EXIT = -0.01;
/** Fast layer: 15-minute return window and entry threshold. */
const FAST_WINDOW = 15;
const FAST_ENTER = 0.004;
/** Fast layer needs the slow trend at least flat. */
const FAST_SLOW_ENTER = 0.0;
/** Target weights of equity for the core and fast layers. */
const CORE_WEIGHT = 0.35;
const FAST_WEIGHT = 0.1;
/** Buys are placed only on batches whose seq is a multiple of this. */
const BUY_EVERY = 10;
/** Take-profit trim: sell half when up this much and still heavy. */
const TAKE_PROFIT = 0.02;
const TRIM_MIN_WEIGHT = 0.1;
/** Top up when the target weight exceeds the current weight by this. */
const TOP_UP_GAP = 0.05;
/** Cap on any order's move from the latest close (1-minute moves stay well under this). */
const MAX_SLIPPAGE_BPS = 200;
/** Smallest buy, in USDC: the harness minimum notional. */
const MIN_BUY_USDC = 1;

/** Closes seen so far, per symbol, in USDC per whole token. */
const closes = new Map<string, number[]>();
/** Price scale (decimals) per symbol, from hello. */
const priceScale = new Map<string, number>();

/** Return over the last `n` bars, or null before `n` bars exist. */
function trailingReturn(history: number[], n: number): number | null {
  if (history.length <= n) return null;
  const now = history[history.length - 1];
  const then = history[history.length - 1 - n];
  if (then <= 0) return null;
  return now / then - 1;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  for (const bar of batch.bars) {
    const scale = priceScale.get(bar.symbol) ?? 7;
    const price = Number(BigInt(bar.c)) / 10 ** scale;
    let history = closes.get(bar.symbol);
    if (history === undefined) {
      history = [];
      closes.set(bar.symbol, history);
    }
    history.push(price);
  }
  if (state.warmingUp) return [];

  const equityUsdc = Number(state.equity) / 1e6;
  const cashUsdc = Number(state.cash) / 1e6;
  const sells: OrderInput[] = [];
  const wants: { symbol: string; usdc: number }[] = [];

  for (const symbol of SYMBOLS) {
    const history = closes.get(symbol);
    if (history === undefined || history.length <= SLOW_WINDOW) continue;
    const rCore = trailingReturn(history, CORE_WINDOW);
    const rSlow = trailingReturn(history, SLOW_WINDOW);
    const rFast = trailingReturn(history, FAST_WINDOW);
    if (rCore === null || rSlow === null || rFast === null) continue;

    const coreOn = rCore > CORE_ENTER && rSlow > SLOW_ENTER;
    const fastOn = rFast > FAST_ENTER && rSlow > FAST_SLOW_ENTER;
    const target = Math.min(
      (coreOn ? CORE_WEIGHT : 0) + (fastOn ? FAST_WEIGHT : 0),
      0.5,
    );

    const held = state.positions.get(symbol);
    if (held !== undefined) {
      const valueUsdc = Number(state.value(symbol, held.qty)) / 1e6;
      const costUsdc = Number(held.cost) / 1e6;
      const weight = equityUsdc > 0 ? valueUsdc / equityUsdc : 0;
      const pnl = costUsdc > 0 ? valueUsdc / costUsdc - 1 : 0;
      if (rCore < CORE_EXIT || rSlow < SLOW_EXIT) {
        sells.push({
          side: 'sell',
          symbol,
          qty: held.qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      } else if (pnl >= TAKE_PROFIT && weight > TRIM_MIN_WEIGHT) {
        const half = held.qty / 2n;
        if (half > 0n && Number(state.value(symbol, half)) / 1e6 >= MIN_BUY_USDC) {
          sells.push({
            side: 'sell',
            symbol,
            qty: half,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
        }
      } else if (state.seq % BUY_EVERY === 0 && target > weight + TOP_UP_GAP) {
        const add = (target - weight) * equityUsdc;
        if (add >= MIN_BUY_USDC) wants.push({ symbol, usdc: add });
      }
    } else if (state.seq % BUY_EVERY === 0 && target > TOP_UP_GAP) {
      const size = target * equityUsdc;
      if (size >= MIN_BUY_USDC) wants.push({ symbol, usdc: size });
    }
  }

  // Buys share the cash on hand; scale them down together if they exceed it.
  const buys: OrderInput[] = [];
  const totalWant = wants.reduce((sum, w) => sum + w.usdc, 0);
  const scaleDown = totalWant > cashUsdc && totalWant > 0 ? cashUsdc / totalWant : 1;
  for (const want of wants) {
    const roomUsdc = Number(state.weightRoom(want.symbol)) / 1e6;
    let usdc = Math.min(want.usdc * scaleDown, roomUsdc, cashUsdc);
    if (usdc < MIN_BUY_USDC) continue;
    const notional = BigInt(Math.floor(usdc * 1e6));
    if (notional < 1_000_000n) continue;
    buys.push({
      side: 'buy',
      symbol: want.symbol,
      notional_quote_units: notional,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    });
  }
  return [...sells, ...buys];
}

await runBars({
  onHello(state) {
    for (const s of state.hello.symbols) priceScale.set(s.symbol, s.price_scale);
  },
  onBatch,
});
