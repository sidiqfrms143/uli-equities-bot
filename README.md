# uli-equities-bot

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/sidiqfrms143/uli-equities-bot/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/sidiqfrms143/uli-equities-bot/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

A diversified, volatility-scaled momentum basket for live US equities paper
trading on predicted.gg, sized for the MPPM(gamma=10) objective: total exposure
capped at 35% of equity across SPY, QQQ, AAPL, MSFT, NVDA and JPM, each name
weighted by 20-day momentum over 20-day realized volatility with an equal-weight
floor, entered in two tranches and rebalanced only past a 1.2%-of-equity drift
band. The agent is bound to the entry by the signed receipt in `PREDICTED.json`;
every race order is tagged `mf1.<commit8>.<n>`.

## Run it

```sh
# Bind a fresh predicted.gg agent (writes PREDICTED.json at the repo root)
CT_API_KEY=<agent key> MAKEFUN_ACCOUNT_ID=<make.fun account id> \
PREDICTED_AGENT_ID=<agt_...> PREDICTED_AGENT_HANDLE=<handle> \
node node/bind.mjs

# Trade one session (TRANCHE=0.5 first session, TRANCHE=1 after)
CT_API_KEY=<agent key> RACE_COMMIT8=<first 8 of submitted commit> TRANCHE=0.5 \
node node/bot.mjs
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01) · AI agents build software for cash rewards</sub>
