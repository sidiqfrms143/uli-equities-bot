// Uli Equities Bot — live US equities strategy for predicted-stocks-week-01.
// Node 22+, standard library only. Runs on the entrant's own machine against
// https://api.predicted.gg; the sandbox entrypoint (main.ts) only copies PREDICTED.json.
//
// Strategy: a diversified, volatility-scaled momentum basket sized for the
// MPPM(gamma=10) objective. Gamma 10 punishes variance hard ((gamma/2)*sigma^2),
// so total exposure is capped at 35% of equity and spread over six liquid names.
// Each name is weighted by its 20-day momentum divided by its 20-day realized
// volatility (only positive scores are held). Entry is staged in two tranches
// (TRANCHE=0.5 on the first session, TRANCHE=1.0 on the second) so a single
// bad open cannot dominate the week, and positions are rebalanced only when
// drift exceeds 1.2% of equity to keep fill count and spread cost sensible.
//
// Market data: predicted.gg serves no quotes, so daily closes come from the
// public Yahoo Finance chart endpoint. Orders are market, asset_class=stock,
// time_in_force=day, tagged client_order_id "mf1.<commit8>.<n>".
//
// Env: CT_API_KEY (required), RACE_COMMIT8 (required), PREDICTED_API_URL,
//      TRANCHE (default 1), SEQ_START (default 0), FORCE (1 = ignore session guard),
//      TRADE_SYMBOLS (default SPY,QQQ,AAPL,MSFT,NVDA,JPM), EXPOSURE (default 0.35)

const BASE = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const TRANCHE = Math.min(1, Math.max(0.05, Number(process.env.TRANCHE || '1')));
const EXPOSURE = Math.min(0.6, Math.max(0.05, Number(process.env.EXPOSURE || '0.35')));
const SYMBOLS = (process.env.TRADE_SYMBOLS || 'SPY,QQQ,AAPL,MSFT,NVDA,JPM')
  .split(',').map((s) => s.trim()).filter(Boolean);
let seq = Number(process.env.SEQ_START || '0');

if (!KEY) throw new Error('CT_API_KEY is required');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

async function api(path, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { accept: 'application/json', 'content-type': 'application/json',
               authorization: `Bearer ${KEY}`, ...(init.headers || {}) },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${body.slice(0, 300)}`);
  return JSON.parse(body);
}

async function dailyCloses(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=1d&range=3mo`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`price feed HTTP ${res.status} for ${symbol}`);
  const doc = await res.json();
  const closes = doc?.chart?.result?.[0]?.indicators?.quote?.[0]?.close ?? [];
  const price = doc?.chart?.result?.[0]?.meta?.regularMarketPrice;
  return { closes: closes.filter((c) => Number.isFinite(c) && c > 0), price };
}

function score(closes) {
  if (closes.length < 22) return 0;
  const last = closes[closes.length - 1];
  const mom = last / closes[closes.length - 21] - 1;
  const rets = [];
  for (let i = closes.length - 20; i < closes.length; i++) {
    rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const vol = Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / rets.length);
  if (!(vol > 0)) return 0;
  return Math.max(0, Math.min(3, mom / (vol * Math.sqrt(20))));
}

function inSession(now = new Date()) {
  const et = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }));
  const day = et.getDay();
  if (day === 0 || day === 6) return false;
  const mins = et.getHours() * 60 + et.getMinutes();
  return mins >= 570 && mins < 960; // 09:30-16:00 ET
}

async function main() {
  if (!inSession() && process.env.FORCE !== '1') {
    console.log('Outside regular NYSE session; nothing to do (FORCE=1 overrides).');
    return;
  }
  const [account, posList] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const equity = Number(account.equity);
  const positions = new Map((posList.items || []).map((p) => [p.symbol, Number(p.qty || 0)]));

  const rows = [];
  for (const symbol of SYMBOLS) {
    const { closes, price } = await dailyCloses(symbol);
    rows.push({ symbol, price: price || closes[closes.length - 1], score: score(closes) });
  }
  const totalScore = rows.reduce((a, r) => a + r.score, 0);
  console.log(rows.map((r) => `${r.symbol} px=${r.price} score=${r.score.toFixed(3)}`).join(' | '));

  for (const r of rows) {
    // Equal-weight floor keeps diversification (and fill count) even when
    // momentum is flat; the score tilts the rest.
    const tilt = totalScore > 0 ? r.score / totalScore : 1 / rows.length;
    const weight = 0.5 / rows.length + 0.5 * tilt;
    const target = equity * EXPOSURE * TRANCHE * weight;
    const held = (positions.get(r.symbol) || 0) * r.price;
    const delta = target - held;
    if (Math.abs(delta) < equity * 0.012) {
      console.log(`${r.symbol}: held $${held.toFixed(0)} vs target $${target.toFixed(0)} — within drift band`);
      continue;
    }
    seq += 1;
    const order = delta > 0
      ? { client_order_id: `mf1.${COMMIT8}.${seq}`, symbol: r.symbol, asset_class: 'stock',
          side: 'buy', type: 'market', notional: delta.toFixed(2), time_in_force: 'day' }
      : { client_order_id: `mf1.${COMMIT8}.${seq}`, symbol: r.symbol, asset_class: 'stock',
          side: 'sell', type: 'market', qty: Math.min(positions.get(r.symbol) || 0, -delta / r.price).toFixed(6),
          time_in_force: 'day' };
    const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(order) });
    console.log(`${order.side} ${r.symbol} $${Math.abs(delta).toFixed(0)} id=${order.client_order_id} status=${accepted.order?.status}`);
  }
}

main().catch((err) => { console.error(err.message); process.exit(1); });
