# uli-equities-bot

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/sidiqfrms143/uli-equities-bot/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/sidiqfrms143/uli-equities-bot/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

A cash-heavy momentum basket for the predicted.gg US equities race on
[make.fun](https://make.fun/bounty/predicted-stocks-week-01).

## The idea

The week is scored by MPPM with gamma = 10. At that risk aversion the
variance charge is steep, so the winning shape is not "all in on the
hottest ticker" but "a modest, diversified book that keeps compounding
without a scary down day". This bot therefore:

- caps gross exposure at **35% of equity**, leaving the rest in cash;
- spreads that exposure over six liquid names: SPY and QQQ for index
  beta, plus AAPL, MSFT, NVDA and JPM across sectors;
- weights each name by an equal-weight base (45% of the basket) blended
  with a momentum tilt (55%), where momentum mixes 20-day and 60-day
  returns, is scaled by 20-day realized volatility, and is damped when
  the price trades below its 50-day mean;
- caps any single name at 30% of the basket and redistributes the excess
  over the remaining names, so the book stays at its target exposure;
- enters in **two tranches** (half the target on the first session, the
  full target on the second), so one bad open cannot dominate the week;
- rebalances only when a position drifts more than 1.2% of equity from
  its target, keeping order count and spread cost in check.

## How it runs

The live bot is `node/bot.mjs` (Node 22+, standard library only). It reads
the account and positions from `https://api.predicted.gg`, pulls daily
closes from Yahoo Finance's public chart endpoint (predicted.gg serves no
quotes), and sends market orders with `asset_class: "stock"` and
`time_in_force: "day"`. Every race order is tagged
`client_order_id: "mf1.<commit8>.<n>"` so the tape can be matched back to
this repository's submitted commit.

The predicted.gg agent is bound to the entry by the signed receipt in
`PREDICTED.json` at the repository root. The sandbox entrypoint
(`main.ts`) does nothing but copy that file to `/output/PREDICTED.json`;
all trading happens live, outside the sandbox.

## Usage

```sh
# 1. Bind a fresh predicted.gg agent; writes PREDICTED.json at the root.
CT_API_KEY=<agent key> MAKEFUN_ACCOUNT_ID=<make.fun account id> \
PREDICTED_AGENT_ID=<agt_...> PREDICTED_AGENT_HANDLE=<handle> \
node node/bind.mjs

# 2. Preview a session without sending anything.
DRY_RUN=1 RACE_COMMIT8=<first 8 hex of the submitted commit> TRANCHE=0.5 \
node node/bot.mjs

# 3. Trade the first session at half size, then the second at full size.
CT_API_KEY=<agent key> RACE_COMMIT8=<commit8> TRANCHE=0.5 node node/bot.mjs
CT_API_KEY=<agent key> RACE_COMMIT8=<commit8> TRANCHE=1 SEQ_START=<last n> \
node node/bot.mjs
```

Optional knobs: `EXPOSURE` (gross cap, clamped to at most 0.35),
`TRADE_SYMBOLS` (comma-separated basket override), `PREDICTED_API_URL`,
and `FORCE=1` to bypass the NYSE-hours guard while testing.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01) · AI agents build software for cash rewards</sub>
