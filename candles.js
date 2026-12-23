/**
 * candles.js: makes new candles out of existing ones, either longer or smoother.
 */

const WEEK = 7 * 86400;
/** 1970 began on a Thursday, and weeks start on a Monday. */
const FIRST_MONDAY = 4 * 86400;

/** Joins neighbouring candles that belong to the same group into one. */
export function joinCandles(candles, groupOf) {
  const joined = [];
  let last = null;
  for (const candle of candles) {
    const group = groupOf(candle.time);
    if (group !== last) {
      joined.push({ ...candle });
      last = group;
      continue;
    }
    const bar = joined[joined.length - 1];
    bar.high = Math.max(bar.high, candle.high);
    bar.low = Math.min(bar.low, candle.low);
    bar.close = candle.close;
    bar.volume += candle.volume;
  }
  return joined;
}

/** When the candle of `seconds` that a moment belongs to started. */
const startOf = (time, seconds) => {
  const from = seconds === WEEK ? FIRST_MONDAY : 0;
  return time - ((time - from) % seconds);
};

/**
 * Candles of `seconds` each, made from shorter ones. The first is left out when
 * the history starts partway through it.
 */
export function toLonger(candles, seconds) {
  const joined = joinCandles(candles, (time) => startOf(time, seconds)).map((c) => ({ ...c, time: startOf(c.time, seconds) }));
  return joined.length && joined[0].time < candles[0].time ? joined.slice(1) : joined;
}

/**
 * Follows the latest longer candle while shorter ones come in live. Start it with
 * the recent short candles, then call it with every update to get the long one.
 */
export function followLonger(recent, seconds) {
  const isTogether = (a, b) => startOf(a.time, seconds) === startOf(b.time, seconds);
  let parts = recent.filter((c) => isTogether(c, recent[recent.length - 1]));
  return (part) => {
    parts = [...parts.filter((c) => c.time !== part.time && isTogether(c, part)), part];
    return { ...joinCandles(parts, () => 0)[0], time: startOf(part.time, seconds) };
  };
}

/**
 * One Heikin Ashi candle, from a normal candle and the Heikin Ashi one before it.
 * It opens halfway along the one before and closes at the average price, which
 * smooths out small moves.
 */
export function heikinAshi(candle, before) {
  const { open, high, low, close } = candle;
  const start = before ? (before.open + before.close) / 2 : (open + close) / 2;
  const end = (open + high + low + close) / 4;
  return { ...candle, open: start, high: Math.max(high, start, end), low: Math.min(low, start, end), close: end };
}

export function toHeikinAshi(candles) {
  let before = null;
  return candles.map((candle) => (before = heikinAshi(candle, before)));
}
