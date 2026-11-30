import { runBars } from './vendor/makefun-bars.ts';
/* Vol-Scaled True-Anchor Washout Sniper V205-24h: latch arming, trough + rebound trigger, staged entry 1 chunk/bar, client_id fill matching. */
const MIC = 1000000n;
const CHUNK = 152n * MIC;
const MICRO = 1500000n;
const TP = 248n;
const SL = 145n;
const TRAIL_ARM = 130n;
const TRAIL_GIVE = 80n;
const TROUGH_WAIT = 8;
const REBOUND = 20;
const COOL = 120;
const WIN_LO = 60;
const WIN_HI = 1350;
const STAGES = 3;
const ABANDON = 10;
const INS_BAR = 1436;
const SELL_SLIP = 100; /* sell slippage bps, buy slippage 30 bps di buyOrder */
let SYM = 'CBBTC';
const closes: number[] = [];
const opens: number[] = [];
let armed = false;
let trough = 0;
let troughBar = -1;
let trigBar = -1;
let sent = 0;
let filled = 0;
let stage1Bar = -1;
let lastSentBar = -1000000;
let shots = 0;
let lastShotBar = -1000000;
let peak = 0n;
let entered = false;
let insDone = false;
let filledTrades = 0;
const pend = new Map<string, number>();
function sma(n: number): number { const k = Math.min(n, closes.length); if (k <= 0) return 0; let s = 0; for (let j = closes.length - k; j < closes.length; j++) s += closes[j]; return s / k; }
function rAt(k: number): number { const n = closes.length; if (n < 2 || k <= 0 || k >= n) return 0; return (closes[n - 1] - closes[n - 1 - k]) / closes[n - 1 - k] * 10000; }
function vol60(): number { const n = closes.length; const m = Math.min(120, n - 1); if (m <= 0) return 0; let s = 0; for (let j = n - m; j < n; j++) { const r = (closes[j] - closes[j - 1]) / closes[j - 1] * 10000; s += r * r; } return Math.sqrt(s / m); }
function maxClose(k: number): number { const n = closes.length; const m = Math.min(k, n); let mx = 0; for (let j = n - m; j < n; j++) if (closes[j] > mx) mx = closes[j]; return mx; }
function hasPendBuy(): boolean { for (const v of pend.values()) if (v > 0) return true; return false; }
function buyOrder(id: string, amt: bigint): any { return { side: 'buy', symbol: SYM, notional_quote_units: amt, max_slippage_bps: 30, client_id: id }; }
await runBars({
  onHello(state) { const s0 = state.hello.symbols[0]; if (s0 !== undefined) SYM = s0.symbol; },
  onBatch(state, batch) {
    for (const f of batch.fills) {
      if (f.status === 'filled') {
        filledTrades++;
        if (pend.has(f.client_id)) {
          const st = pend.get(f.client_id) as number;
          pend.delete(f.client_id);
          if (f.side === 'sell') { entered = false; peak = 0n; armed = false; trigBar = -1; sent = 0; filled = 0; }
          else if (st > 0) filled++;
        }
      } else if (f.status === 'rejected') pend.delete(f.client_id);
    }
    if (state.warmingUp) return [];
    const i = state.seq - state.warmupBars;
    const bar = batch.bars.find((b) => b.symbol === SYM);
    if (bar === undefined) return [];
    const c = Number(BigInt(bar.c));
    closes.push(c);
    opens.push(Number(BigInt(bar.o)));
    if (closes.length < 50) return [];
    const held = state.positions.get(SYM);
    const holding = held != null && held.qty > 0n;
    if (holding && !entered) { entered = true; peak = 0n; }
    if (!holding && entered) { entered = false; peak = 0n; }
    if (holding && held != null) {
      const val = state.value(SYM, held.qty);
      if (val < MIC) { const id = 'dust' + i; pend.set(id, 0); return [{ side: 'sell', symbol: SYM, qty: held.qty, max_slippage_bps: 100, client_id: id }]; }
      const gain = (val - held.cost) * 10000n / held.cost;
      if (gain > peak) peak = gain;
      if (gain <= -SL || gain >= TP || (peak >= TRAIL_ARM && gain <= peak - TRAIL_GIVE)) {
        const id = 'x' + i;
        pend.set(id, 0);
        armed = false; trigBar = -1; sent = 0; filled = 0;
        return [{ side: 'sell', symbol: SYM, qty: held.qty, max_slippage_bps: 100, client_id: id }];
      }
    }
    const anchor = Math.min(opens[0], sma(360));
    const dropHi = (1 - c / maxClose(480)) * 10000;
    const dynDip = Math.max(130, 3.8 * vol60());
    if (!armed && i >= WIN_LO && i <= WIN_HI && shots < 2 && i - lastShotBar >= COOL && dropHi >= dynDip && c <= anchor * (1 - 79 / 10000)) {
      armed = true; trough = c; troughBar = i; trigBar = -1; sent = 0; filled = 0;
    }
    if (armed && trigBar < 0) {
      if (c < trough) { trough = c; troughBar = i; }
      const reb = (c - trough) / trough * 10000;
      if (i - troughBar >= TROUGH_WAIT && reb >= REBOUND && rAt(5) > 0 && rAt(30) >= -40) {
        trigBar = i; shots++; lastShotBar = i;
        if (state.cash >= CHUNK) {
          sent = 1; stage1Bar = i; lastSentBar = i;
          const id = 'c' + i + 's1a1';
          pend.set(id, 1);
          return [buyOrder(id, CHUNK)];
        }
        armed = false; trigBar = -1;
      }
    }
    if (armed && trigBar >= 0) {
      if (sent === 1 && filled === 0 && i - stage1Bar >= ABANDON) { armed = false; trigBar = -1; sent = 0; filled = 0; }
      else if (filled === sent && sent < STAGES && i > lastSentBar && state.cash >= CHUNK) {
        sent++; lastSentBar = i;
        const id = 'c' + trigBar + 's' + sent + 'a1';
        pend.set(id, sent);
        return [buyOrder(id, CHUNK)];
      } else if (sent === 1 && filled === 0 && i - stage1Bar < ABANDON && i > lastSentBar && !hasPendBuy() && state.cash >= CHUNK) {
        lastSentBar = i;
        const id = 'c' + trigBar + 's1a2';
        pend.set(id, 1);
        return [buyOrder(id, CHUNK)];
      }
    }
    if (i === INS_BAR && filledTrades === 0 && !insDone && state.cash >= 2000000n) {
      insDone = true;
      const id = 'ins1436';
      pend.set(id, 0);
      return [buyOrder(id, MICRO)];
    }
    return [];
  },
});
