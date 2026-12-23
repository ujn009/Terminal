/**
 * countdown.js: the time left until the candle closes, under the price on the
 * axis. It's a Lightweight Charts "primitive", so the chart keeps it in place.
 */

const DAY = 86400;
/** How long to stay at 00:00 when no new candle comes, before hiding. */
const PATIENCE = 60;
/** The height of a label on the price axis, which is how far under the price this one sits. */
const LABEL_HEIGHT = 17;

const twoDigits = (n) => String(n).padStart(2, "0");

/** 09:59, then 01:09:59 from an hour up, and 2d 14h from a day up. */
export function timeLeft(seconds) {
  const left = Math.max(0, Math.ceil(seconds));
  if (left >= DAY) return `${Math.floor(left / DAY)}d ${Math.floor((left % DAY) / 3600)}h`;
  const hours = Math.floor(left / 3600);
  const rest = `${twoDigits(Math.floor((left % 3600) / 60))}:${twoDigits(left % 60)}`;
  return hours ? `${twoDigits(hours)}:${rest}` : rest;
}

/** Adds spaces around a text, so its label is as wide as the price above it. */
const centred = (text, width) => text.padStart(Math.floor((text.length + width) / 2)).padEnd(width);

/**
 * When a candle closes. In a market with closing times, the day's last candle
 * ends with trading, and a weekly one ends when trading does on Friday.
 */
export function closeOf(time, seconds, sessionEnd) {
  const end = time + seconds;
  if (!sessionEnd || sessionEnd <= time) return end;
  if (seconds <= DAY) return Math.min(end, sessionEnd);
  const daysToFriday = 5 - new Date(sessionEnd * 1000).getUTCDay();
  return sessionEnd + daysToFriday * DAY;
}

/* One clock for all charts, so their countdowns change at the same moment. */
const listeners = new Set();
let timer = 0;
function tick() {
  for (const listener of listeners) listener();
  timer = listeners.size ? setTimeout(tick, 1000 - (Date.now() % 1000)) : 0;
}

export class Countdown {
  constructor() {
    this.target = null;
    this.redraw = () => this.target && this.requestUpdate?.();
    const label = {
      visible: () => this.target !== null && Date.now() / 1000 < this.target.closesAt + PATIENCE,
      tickVisible: () => false,
      coordinate: () => (this.series?.priceToCoordinate(this.target?.price) ?? -LABEL_HEIGHT * 2) + LABEL_HEIGHT,
      // The chart asks for these even while the label is hidden.
      text: () => (this.target ? centred(timeLeft(this.target.closesAt - Date.now() / 1000), this.target.width) : ""),
      textColor: () => "#ffffff",
      backColor: () => this.target?.color ?? "",
    };
    this.labels = [label];
  }

  /** `target` is `{ price, color, closesAt, width }`, with the width of the price in letters. Null shows nothing. */
  show(target) {
    this.target = target;
    this.requestUpdate?.();
  }

  /* Called by Lightweight Charts. */
  attached({ series, requestUpdate }) {
    Object.assign(this, { series, requestUpdate });
    listeners.add(this.redraw);
    if (!timer) tick();
  }
  detached() {
    listeners.delete(this.redraw);
    this.requestUpdate = null;
  }
  priceAxisViews() {
    return this.labels;
  }
}
