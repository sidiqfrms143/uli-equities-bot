// Uli Equities Bot: live paper-trading strategy for predicted-stocks-week-01.
//
// Why this shape? The race is scored with MPPM at gamma = 10, which charges
// roughly (gamma / 2) * sigma^2 for variance. A concentrated, fully invested
// book can win a day and still lose the week on that penalty, so this bot
// deliberately keeps most of the account in cash:
//
//   * Gross exposure is capped at 35% of equity (EXPOSURE can only lower it
//     in practice; values above 0.35 are clamped back to the cap).
//   * The basket holds six liquid names (two index ETFs plus four large
//     caps from different sectors) so no single earnings print decides the
//     result.
//   * Weights blend an equal-weight base (45% of the basket) with a
//     momentum tilt (55%). Momentum mixes the 20-day and 60-day return,
//     divides by 20-day realized volatility, and is damped to 35% strength
//     when the price sits below its 50-day mean. A name whose blended
//     momentum is negative earns no tilt, only its equal-weight base.
//   * No single name may exceed 30% of the basket; the excess is spread
//     back over the uncapped names (water-filling), keeping the total at
//     the exposure cap rather than silently de-risking.
//   * Entry is staged: TRANCHE=0.5 on the first session, TRANCHE=1 on the
//     second. Half now, half later means one bad open costs half as much,
//     and the second session still places fresh orders toward the full
//     target instead of sitting on a stale book.
//   * Rebalancing uses a drift band of 1.2% of equity. Smaller gaps are
//     left alone, which keeps order count (and spread paid) sensible
//     while still guaranteeing several fills per session.
//
// predicted.gg publishes no quotes, so daily closes come from Yahoo
// Finance's public chart endpoint. Orders go to https://api.predicted.gg
// as market orders, asset_class "stock", time_in_force "day", and every
// race order carries client_order_id "mf1.<commit8>.<n>" with n counting
// up from SEQ_START. The sandbox entrypoint (main.ts) never runs this
// file; it only copies PREDICTED.json, which binds the agent by receipt.
//
// Environment:
//   CT_API_KEY       required, the predicted.gg agent key
//   RACE_COMMIT8     required, first 8 hex chars of the submitted commit
//   TRANCHE          0.5 first session, 1 afterwards (default 1)
//   EXPOSURE         gross cap as a fraction of equity (default 0.35)
//   SEQ_START        last order counter already used (default 0)
//   TRADE_SYMBOLS    comma list overriding the default basket
//   PREDICTED_API_URL  API base override (default https://api.predicted.gg)
//   DRY_RUN=1        print the orders that would be sent, send nothing
//   FORCE=1          run outside regular NYSE hours (testing only)

const API_BASE = (process.env.PREDICTED_API_URL ?? 'https://api.predicted.gg')
  .replace(/\/+$/, '');
const AGENT_KEY = process.env.CT_API_KEY ?? '';
const COMMIT8 = (process.env.RACE_COMMIT8 ?? '').trim().toLowerCase();
const TRANCHE = clamp(Number(process.env.TRANCHE ?? '1'), 0.05, 1);
const EXPOSURE_CAP = clamp(Number(process.env.EXPOSURE ?? '0.35'), 0.05, 0.35);
const DRY_RUN = process.env.DRY_RUN === '1';
const BASKET = (process.env.TRADE_SYMBOLS ?? 'SPY,QQQ,AAPL,MSFT,NVDA,JPM')
  .split(',')
  .map((ticker) => ticker.trim().toUpperCase())
  .filter((ticker) => ticker.length > 0);
const NAME_CAP = 0.3; // largest share of the basket one ticker may take
const DRIFT_BAND = 0.012; // rebalance only past 1.2% of equity

let nextSeq = Math.max(0, Math.floor(Number(process.env.SEQ_START ?? '0')) || 0);

function clamp(value, low, high) {
  if (!Number.isFinite(value)) return low;
  return Math.min(high, Math.max(low, value));
}

function requireConfig() {
  if (!AGENT_KEY && !DRY_RUN) {
    throw new Error('CT_API_KEY is required (or set DRY_RUN=1 to preview)');
  }
  if (!/^[0-9a-f]{8}$/.test(COMMIT8)) {
    throw new Error('RACE_COMMIT8 must be the first 8 hex chars of the commit');
  }
  if (BASKET.length < 3) {
    throw new Error('TRADE_SYMBOLS needs at least three tickers to diversify');
  }
}

async function fetchJson(url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${url}: ${text.slice(0, 240)}`);
    }
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

function api(path, init = {}) {
  return fetchJson(`${API_BASE}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${AGENT_KEY}`,
      ...(init.headers ?? {}),
    },
  });
}

// Six months of daily bars: enough for the 60-day return and 50-day mean.
async function loadHistory(ticker) {
  const chartUrl =
    `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}` +
    '?interval=1d&range=6mo';
  const payload = await fetchJson(chartUrl, {
    headers: { 'user-agent': 'Mozilla/5.0' },
  });
  const result = payload?.chart?.result?.[0];
  const rawCloses = result?.indicators?.quote?.[0]?.close ?? [];
  const closes = rawCloses.filter((c) => Number.isFinite(c) && c > 0);
  const quoted = result?.meta?.regularMarketPrice;
  const lastPrice = Number.isFinite(quoted) && quoted > 0
    ? quoted
    : closes[closes.length - 1];
  if (!lastPrice || closes.length < 61) {
    throw new Error(`${ticker}: only ${closes.length} usable closes`);
  }
  return { ticker, closes, lastPrice };
}

function mean(values) {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function realizedVol(closes, lookback = 20) {
  const logReturns = [];
  for (let i = closes.length - lookback; i < closes.length; i += 1) {
    logReturns.push(Math.log(closes[i] / closes[i - 1]));
  }
  const center = mean(logReturns);
  const variance = mean(logReturns.map((r) => (r - center) ** 2));
  return Math.sqrt(variance);
}

// Volatility-scaled momentum, damped below the 50-day trend line.
function momentumScore({ closes }) {
  const last = closes[closes.length - 1];
  const ret20 = last / closes[closes.length - 21] - 1;
  const ret60 = last / closes[closes.length - 61] - 1;
  const blended = 0.65 * ret20 + 0.35 * ret60;
  const vol = realizedVol(closes);
  if (!(vol > 0) || blended <= 0) return 0;
  const trendMean = mean(closes.slice(-50));
  const trendFactor = last >= trendMean ? 1 : 0.35;
  const scaled = blended / (vol * Math.sqrt(20));
  return clamp(scaled, 0, 2.5) * trendFactor;
}

// Equal-weight base plus momentum tilt, then cap-and-redistribute so the
// weights still sum to 1 after the per-name cap is applied.
function basketWeights(rows) {
  const scoreTotal = rows.reduce((sum, row) => sum + row.score, 0);
  const raw = rows.map((row) => {
    const tilt = scoreTotal > 0 ? row.score / scoreTotal : 1 / rows.length;
    return 0.45 / rows.length + 0.55 * tilt;
  });
  const weights = new Array(rows.length).fill(0);
  let open = raw.map((_, index) => index);
  let remaining = 1;
  while (open.length > 0) {
    const rawOpen = open.reduce((sum, index) => sum + raw[index], 0);
    const capped = open.filter(
      (index) => (remaining * raw[index]) / rawOpen > NAME_CAP,
    );
    if (capped.length === 0) {
      for (const index of open) {
        weights[index] = (remaining * raw[index]) / rawOpen;
      }
      break;
    }
    for (const index of capped) {
      weights[index] = NAME_CAP;
      remaining -= NAME_CAP;
    }
    open = open.filter((index) => !capped.includes(index));
  }
  return weights;
}

function nyseOpen(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const field = (type) => parts.find((part) => part.type === type)?.value;
  if (field('weekday') === 'Sat' || field('weekday') === 'Sun') return false;
  const minutes = Number(field('hour')) * 60 + Number(field('minute'));
  return minutes >= 9 * 60 + 30 && minutes < 16 * 60;
}

async function placeOrder(order) {
  nextSeq += 1;
  const tagged = { client_order_id: `mf1.${COMMIT8}.${nextSeq}`, ...order };
  if (DRY_RUN) {
    console.log(`dry-run ${JSON.stringify(tagged)}`);
    return 'dry-run';
  }
  const reply = await api('/v1/orders', {
    method: 'POST',
    body: JSON.stringify(tagged),
  });
  const status = reply?.order?.status ?? 'accepted';
  console.log(
    `${tagged.side} ${tagged.symbol} ${tagged.client_order_id} -> ${status}`,
  );
  return status;
}

async function runSession() {
  requireConfig();
  if (!nyseOpen() && process.env.FORCE !== '1' && !DRY_RUN) {
    console.log('NYSE regular session is closed; no orders sent.');
    return;
  }

  // A keyless dry run previews against the standard $100k paper account
  // with an empty book; with a key it previews against the real account.
  const previewOnly = DRY_RUN && !AGENT_KEY;
  const [account, positionReply] = previewOnly
    ? [{ equity: '100000' }, { items: [] }]
    : await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const equity = Number(account?.equity);
  if (!(equity > 0)) throw new Error(`unusable equity: ${account?.equity}`);
  const heldQty = new Map(
    (positionReply?.items ?? []).map((p) => [p.symbol, Number(p.qty) || 0]),
  );

  const rows = [];
  for (const ticker of BASKET) {
    const history = await loadHistory(ticker);
    rows.push({ ...history, score: momentumScore(history) });
  }
  const weights = basketWeights(rows);
  const grossTarget = equity * EXPOSURE_CAP * TRANCHE;
  console.log(
    `equity=$${equity.toFixed(2)} tranche=${TRANCHE} ` +
      `gross target=$${grossTarget.toFixed(2)} ` +
      `(${(EXPOSURE_CAP * TRANCHE * 100).toFixed(1)}% of equity)`,
  );

  let sent = 0;
  const failures = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const targetDollars = grossTarget * weights[i];
    const heldDollars = (heldQty.get(row.ticker) ?? 0) * row.lastPrice;
    const gap = targetDollars - heldDollars;
    console.log(
      `${row.ticker} px=${row.lastPrice} score=${row.score.toFixed(3)} ` +
        `weight=${(weights[i] * 100).toFixed(1)}% ` +
        `held=$${heldDollars.toFixed(0)} target=$${targetDollars.toFixed(0)}`,
    );
    if (Math.abs(gap) < equity * DRIFT_BAND) {
      console.log(`${row.ticker}: inside the drift band, left as is`);
      continue;
    }
    try {
      if (gap > 0) {
        await placeOrder({
          symbol: row.ticker,
          asset_class: 'stock',
          side: 'buy',
          type: 'market',
          notional: gap.toFixed(2),
          time_in_force: 'day',
        });
      } else {
        const sellQty = Math.min(
          heldQty.get(row.ticker) ?? 0,
          -gap / row.lastPrice,
        );
        if (!(sellQty > 0)) continue;
        await placeOrder({
          symbol: row.ticker,
          asset_class: 'stock',
          side: 'sell',
          type: 'market',
          qty: sellQty.toFixed(6),
          time_in_force: 'day',
        });
      }
      sent += 1;
    } catch (error) {
      failures.push(`${row.ticker}: ${error.message}`);
      console.error(`order failed for ${row.ticker}: ${error.message}`);
    }
  }
  console.log(`session done: ${sent} order(s) sent, seq now ${nextSeq}`);
  if (failures.length > 0) {
    throw new Error(`${failures.length} order(s) failed: ${failures.join('; ')}`);
  }
}

runSession().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
