/**
 * feed.js: keeps one chart supplied with candles.
 *
 * Hyperliquid is read straight from its WebSocket. Every other source goes
 * through the local bridge (Flask or Next.js), which is asked again every few
 * seconds.
 */
import { followLonger, toLonger } from "./candles.js";
import { hyperliquidHistory, subscribeCandles } from "./hyperliquid.js";

const DAY = 86400;
export const TIMEFRAME_SECONDS = {
  "1m": 60, "2m": 120, "3m": 180, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, "1d": DAY, "1w": 7 * DAY,
};

const POLL_OPEN = 6_000;
const POLL_CLOSED = 60_000;
const TAIL = 30;
/** The longest history to ask for, which is all Hyperliquid keeps. */
const MOST_BARS = 5000;
/** Daily candles to fetch for indicators that look further back than the chart. */
const DAILY_BARS = 1000;

/** Enough bars for a 200-period average to settle, and two full days for daily levels. */
const barsFor = (seconds) => Math.max(1000, Math.min(2900, Math.ceil((2 * DAY) / seconds) + 20));

/**
 * `coin` is Hyperliquid's own code for the symbol, when it can be followed there.
 * `onHistory` also gets two functions for the chart: `loadDaily` for the symbol's
 * daily candles, and `needBars` to ask for a longer history. `onState` hears when
 * trading ends today, in markets that close.
 *
 * @param {object} options
 * @param {string} options.bridge  URL of the bridge's candle endpoint
 * @param {string | null} [options.coin]
 * @param {(data: { candles: object[], prevClose: number | null, isReload: boolean, loadDaily: () => Promise<object[]>, needBars: (count: number) => void }) => void} options.onHistory
 * @param {(candle: object) => void} options.onCandle
 * @param {(state: "loading" | "live" | "closed" | "offline", detail?: string, sessionEnd?: number | null) => void} options.onState
 * @returns {() => void} stops the feed
 */
export function startFeed({ source, symbol, timeframe, bridge, coin = null, onHistory, onCandle, onState }) {
  const seconds = TIMEFRAME_SECONDS[timeframe];
  const streamed = coin ?? (source === "hyperliquid" ? symbol : null);
  // Hyperliquid has no 2m candles, so those are joined from 1m ones. Its weeks start on
  // Thursdays, so a page that names the coin itself gets weeks joined from days instead.
  const shorter = { "2m": "1m", ...(coin && { "1w": "1d" }) };
  let wanted = barsFor(seconds);
  let isLoading = false;
  let stopped = false;
  let loaded = false;
  let lastTime = 0;
  let failures = 0;
  let timer = 0;
  let unsubscribe = null;

  const later = (run, delay) => {
    clearTimeout(timer);
    timer = setTimeout(run, delay);
  };

  const askBridge = async (size, limit) => {
    const response = await fetch(`${bridge}?${new URLSearchParams({ source, symbol, timeframe: size, limit: String(limit) })}`, {
      cache: "no-store",
    }).catch(() => {
      throw new Error("The local server isn't answering. Is it still running?");
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error ?? `The bridge answered with error ${response.status}`);
    if (!data.candles?.length) throw new Error(`No candles for ${symbol}`);
    return data;
  };

  const ask = async (size, count) => {
    if (!streamed) return askBridge(size, count);
    const part = shorter[size] ?? size;
    const share = TIMEFRAME_SECONDS[size] / TIMEFRAME_SECONDS[part];
    const parts = await hyperliquidHistory(streamed, part, TIMEFRAME_SECONDS[part], Math.min(MOST_BARS, count * share));
    return { candles: share === 1 ? parts : toLonger(parts, TIMEFRAME_SECONDS[size]), parts };
  };
  const follow = ({ parts }) => {
    const part = shorter[timeframe];
    if (!part) return subscribeCandles(streamed, timeframe, onLiveCandle);
    const latest = followLonger(parts, seconds);
    return subscribeCandles(streamed, part, (candle) => onLiveCandle(latest(candle)));
  };
  const needBars = (count) => {
    const next = Math.min(MOST_BARS, count);
    if (stopped || next <= wanted) return;
    wanted = next;
    if (!isLoading) load();
  };
  const loadDaily = async () => (await ask("1d", DAILY_BARS)).candles;

  const load = async () => {
    unsubscribe?.();
    unsubscribe = null;
    isLoading = true;
    const count = wanted;
    try {
      const data = await ask(timeframe, count);
      if (stopped) return;
      failures = 0;
      lastTime = data.candles[data.candles.length - 1].time;
      onHistory({ candles: data.candles, prevClose: data.prevClose ?? null, isReload: loaded, loadDaily, needBars });
      loaded = true;
      if (wanted > count) {
        load(); // an indicator asked for more while it was being drawn
        return;
      }
      isLoading = false;
      if (streamed) {
        onState("live");
        unsubscribe = follow(data);
      } else {
        afterBridge(data);
      }
    } catch (error) {
      isLoading = false;
      if (stopped) return;
      failures += 1;
      onState("offline", error.message);
      later(load, Math.min(POLL_CLOSED, 5000 * failures));
    }
  };

  const onLiveCandle = (candle) => {
    if (stopped || candle.time < lastTime) return;
    // Bars were missed, for example while the laptop slept: fetch them all again.
    if (candle.time > lastTime + seconds * 1.5) {
      load();
      return;
    }
    lastTime = candle.time;
    onCandle(candle);
  };

  const afterBridge = (data) => {
    const isClosed = data.marketOpen === false;
    onState(isClosed ? "closed" : "live", "", data.sessionEnd ?? null);
    later(poll, isClosed ? POLL_CLOSED : data.refresh ? data.refresh * 1000 : POLL_OPEN);
  };

  const poll = async () => {
    try {
      const data = await askBridge(timeframe, TAIL);
      if (stopped) return;
      failures = 0;
      if (data.candles[0].time > lastTime) {
        load();
        return;
      }
      for (const candle of data.candles) {
        if (candle.time < lastTime) continue;
        lastTime = candle.time;
        onCandle(candle);
      }
      afterBridge(data);
    } catch (error) {
      if (stopped) return;
      failures += 1;
      if (failures >= 3) onState("offline", error.message);
      later(poll, Math.min(POLL_CLOSED, POLL_OPEN * (failures + 1)));
    }
  };

  onState("loading");
  load();

  return () => {
    stopped = true;
    clearTimeout(timer);
    unsubscribe?.();
  };
}

/**
 * How far price has moved: since yesterday's close for markets that close, over
 * 24 hours for those that don't, and since last week's close on weekly bars.
 */
export function priceChange(candles, timeframe, prevClose) {
  const last = candles[candles.length - 1];
  const before = candles[candles.length - 2];
  if (!last || !before) return null;
  const seconds = TIMEFRAME_SECONDS[timeframe];

  let base = before.close;
  let label = seconds > DAY ? "this week" : "today";
  if (seconds <= DAY && prevClose) {
    base = prevClose;
  } else if (seconds < DAY) {
    let k = candles.length - 1;
    while (k > 0 && candles[k].time > last.time - DAY) k -= 1;
    base = candles[k].open;
    label = "24h";
  }
  return base > 0 ? { percent: ((last.close - base) / base) * 100, label } : null;
}
