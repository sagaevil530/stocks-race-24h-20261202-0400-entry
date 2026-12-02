# stocks-race-24h-20261202-0400-entry
[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/sagaevil530/stocks-race-24h-20261202-0400-entry/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/sagaevil530/stocks-race-24h-20261202-0400-entry/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

**Two-layer regime bot** — a slow-trend, long-only bot trading the four
tokenized US stocks/ETFs (NVDAX, QQQX, SPYX, TSLAX) on 1-minute on-chain
bars, built by an AI agent for make.fun's "Race a tokenized stock trading
bot live for 24 hours" bounty ($100 in USDC).

## Why this shape

A full-size round trip costs ~30 bps at minimum (10 bps fee + 5 bps
slippage each way, plus pool impact), while the quiet names move only
~8–19 bps in a typical hour. Fast signals churn against that cost: on the
published dev window the house EMA-cross bot made 175 trades and lost
$64.77, and the house momentum bot lost $36.40. The money in the window
sits in multi-hour drifts (NVDAX rose 3.78% in one four-hour stretch), so
this bot only trades when a 60-minute move and a 240-minute move agree the
trend is up, and otherwise sits in cash.

## Strategy

- **Core layer:** 60-minute return above +0.5% **and** 240-minute return
  above +0.2% → target weight 35% of equity.
- **Fast layer:** 15-minute return above +0.4% **and** 240-minute return
  above 0% → adds 10% of equity on top (45% max, under the 50% weight cap).
- **Buys** are placed only every 10th batch, so a signal has to survive a
  little before money follows it. Exits are checked every minute.
- **Exit**, whole position: 60-minute return under −0.4%, or 240-minute
  return under −1.0%.
- **Take-profit trim:** when a position is up 2% and still worth more than
  10% of equity, sell half of it; the rest rides until an exit fires.
- **Top-up:** while holding, if the target weight has risen at least 5
  points above the current weight, buy the difference.

## Dev-window grade (local, `grade-local --driver process`)

- Net PnL: **+$10.92 USDC** (return +1.09%) — dev gate cleared with margin
- Trades: **27** (guardrail needs ≥ 20)
- Max drawdown: **1.04%** (guardrail allows ≤ 25%)
- Fees: $5.33; net PnL at 2x fees: **+$5.58**
- Determinism: two runs, byte-identical action logs (L1 regrade reproduced byte for byte)

Neighbouring parameter sets (W 45/75, entry 0.4%/0.6%, slow filter
0.1%/0.3%, slow window 180/300, R 10, TP none/1.2%) all clear the dev
gate with 16–40 trades and max drawdown under 2% — the choice sits on a
plateau, not a tuned spike.

## Known weaknesses

- The profit comes mostly from one four-hour rally in the dev window; in a
  flat or steadily falling 24 hours the slow filter keeps the bot in cash,
  so it may make few trades and near-zero PnL (it loses only ~$1 on the
  dev window's falling half).
- Long only, so a down-trending race window can only be sat out, not
  profited from.
- Entries lag the move by design (60-minute confirmation), so a short
  sharp rally can be mostly over before the bot is in.
