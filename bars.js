/**
 * bars.js: a chart's candles as scripts see them, and the same candles joined
 * into larger timeframes.
 */
import { joinCandles as join } from "./candles.js";
import { ScriptError } from "./parser.js";

export const DAY = 86400;
const dayOf = (time) => Math.floor(time / DAY);

/**
 * Seconds in one of Pine's timeframes, or null when the text isn't one. A plain
 * number means minutes; "D", "W" and "M" are a day, a week and a month.
 */
export function timeframeSeconds(text) {
  const found = /^(\d*)([SDWM]?)$/i.exec(text);
  if (!found?.[0]) return null;
  const [, count, unit] = found;
  return Number(count || 1) * { "": 60, S: 1, D: DAY, W: 7 * DAY, M: 2628003 }[unit.toUpperCase()];
}

export class Bars {
  /**
   * @param {object[]} candles
   * @param {number} seconds  how long one candle is
   * @param {object[] | null} [daily]  the symbol's daily candles, which reach further back
   */
  constructor(candles, seconds, daily = null) {
    this.candles = candles;
    this.seconds = seconds;
    this.daily = daily;
    this.n = candles.length;
    this.cache = new Map();
    for (const key of ["time", "open", "high", "low", "close", "volume"]) {
      this[key] = Float64Array.from(candles, (c) => c[key] ?? 0);
    }
  }

  /** A built-in value on every bar, worked out once and then shared. */
  series(name, make) {
    if (!this.cache.has(name)) {
      const read = make(this);
      this.cache.set(name, Array.from({ length: this.n }, (_, i) => read(i)));
    }
    return this.cache.get(name);
  }

  /**
   * Per-day values. Days change at midnight UTC, which is Hyperliquid's daily
   * close and falls outside NSE hours, so one rule suits both markets.
   */
  days() {
    if (this.dayValues) return this.dayValues;
    const { n, time, open, high, low, close } = this;
    const blank = () => new Float64Array(n).fill(NaN);
    const d = { first: new Array(n).fill(false) };
    for (const key of ["open", "high", "low", "prevOpen", "prevHigh", "prevLow", "prevClose"]) d[key] = blank();
    let start = 0;
    let yesterday = null;
    for (let i = 0; i < n; i++) {
      const isNew = i === 0 || dayOf(time[i]) !== dayOf(time[i - 1]);
      if (isNew) {
        if (i > 0) {
          // History usually starts mid-day; a partial first day would give wrong levels.
          const complete = start > 0 || time[0] % DAY <= time[i] % DAY;
          yesterday = complete ? [d.open[i - 1], d.high[i - 1], d.low[i - 1], close[i - 1]] : null;
        }
        start = i;
      }
      d.first[i] = isNew;
      d.open[i] = open[start];
      d.high[i] = isNew ? high[i] : Math.max(d.high[i - 1], high[i]);
      d.low[i] = isNew ? low[i] : Math.min(d.low[i - 1], low[i]);
      if (yesterday) [d.prevOpen[i], d.prevHigh[i], d.prevLow[i], d.prevClose[i]] = yesterday;
    }
    this.dayValues = d;
    return d;
  }

  /* ---------------- larger timeframes ---------------- */

  /** How long a timeframe is, refusing any that can't be built here. "" is the chart's own. */
  secondsOf(text, line) {
    if (text === "") return this.seconds;
    const seconds = timeframeSeconds(text);
    if (!seconds || /^0*([2-9]|\d{2,})[DW]$/i.test(text)) {
      throw new ScriptError(`Timeframe "${text}" doesn't work here. Use minutes like "60", or "D", "W" or "M"`, line);
    }
    return seconds;
  }

  /** Seconds from midnight UTC to a normal day's first bar: 0 for crypto, 09:15 in India for NSE. */
  sessionStart() {
    const secondDay = Math.max(0, this.days().first.indexOf(true, 1));
    return this.time.subarray(secondDay).reduce((least, time) => Math.min(least, time % DAY), DAY);
  }

  /** A function that gives bars of the same larger candle the same number. */
  grouping(text) {
    const [, count, unit] = /^(\d*)(\D?)$/.exec(text.toUpperCase());
    if (unit === "D") return dayOf;
    if (unit === "W") return (time) => Math.floor((dayOf(time) + 3) / 7); // Monday starts a week
    if (unit === "M") {
      return (time) => {
        const date = new Date(time * 1000);
        return Math.floor((date.getUTCFullYear() * 12 + date.getUTCMonth()) / Number(count || 1));
      };
    }
    const start = this.sessionStart();
    const size = Number(count) * 60;
    return (time) => dayOf(time) * 1440 + Math.floor(((time % DAY) - start) / size);
  }

  /** For every bar, when the larger candle it belongs to started. */
  opens(text, line) {
    if (this.secondsOf(text, line) <= this.seconds) return this.time;
    const groupOf = this.grouping(text);
    let last = null;
    let start = 0;
    return this.time.map((time) => {
      const group = groupOf(time);
      if (group !== last) [last, start] = [group, time];
      return start;
    });
  }

  /**
   * These candles joined into a larger timeframe: `bars`, and `at` with the place
   * among them of every bar here, or -1 before they start. Null when `text` is
   * this chart's own timeframe.
   */
  higher(text, line) {
    const seconds = this.secondsOf(text, line);
    if (seconds === this.seconds) return null;
    if (seconds < this.seconds) throw new ScriptError(`Timeframe "${text}" is smaller than this chart's. Pick a larger one`, line);
    const key = `higher ${text}`;
    if (!this.cache.has(key)) {
      const bars = new Bars(this.joined(text, seconds), seconds);
      let k = -1;
      const at = Array.from(this.time, (time) => {
        while (k + 1 < bars.n && bars.time[k + 1] <= time) k += 1;
        return k;
      });
      this.cache.set(key, { bars, at });
    }
    return this.cache.get(key);
  }

  /* The first joined candle is left out, because the history usually starts partway through it. */
  joined(text, seconds) {
    if (seconds < DAY) return join(this.candles, this.grouping(text)).slice(1);
    const days = this.dailyCandles();
    return seconds === DAY ? days : join(days, this.grouping(text)).slice(1);
  }

  /**
   * One candle per day. Finished days come from the symbol's daily candles, which
   * are the official ones. The newest of those may have been fetched before its
   * day was over, so that day and later ones are joined from this chart.
   */
  dailyCandles() {
    if (this.seconds === DAY) return this.candles;
    const daily = this.daily ?? [];
    if (this.seconds > DAY || !this.n) return daily;
    const newest = daily.length ? dayOf(daily[daily.length - 1].time) : 0;
    const from = Math.max(newest, dayOf(this.time[0]) + 1); // this chart's first day is usually incomplete
    return [
      ...daily.filter((c) => dayOf(c.time) < from),
      ...join(this.candles.filter((c) => dayOf(c.time) >= from), dayOf),
    ];
  }
}
