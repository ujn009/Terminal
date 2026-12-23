/**
 * library.js: the built-in indicators, the user's own, and the list a chart has on.
 *
 * Every built-in is a script in the same language as custom indicators, so any of
 * them can be opened in the editor as a starting point. To add one, add an entry
 * to LIBRARY.
 */
import { compile, resolveInput } from "./engine.js";
import { SMART_MONEY_CONCEPTS } from "./smart-money-concepts.js";

export const GROUPS = ["Smart money", "Trend", "Momentum", "Volatility", "Volume", "Daily levels"];

/* `short` is shown beside the name when the script's own title is long. Search also looks through `keywords`. */
export const LIBRARY = [
  {
    id: "smc", group: "Smart money", name: "Smart Money Concepts [LuxAlgo]", short: "SMC",
    keywords: "ict market structure bos choch order blocks ob fair value gaps fvg liquidity equal highs lows eqh eql premium discount",
    source: SMART_MONEY_CONCEPTS,
  },
  {
    id: "sma", group: "Trend", name: "Simple moving average",
    source: `indicator("SMA", overlay=true)
length = input.int(20, "Length", minval=1)
src = input.source(close, "Source")
plot(sma(src, length), "SMA", color=#facc15)`,
  },
  {
    id: "ema", group: "Trend", name: "Exponential moving average",
    source: `indicator("EMA", overlay=true)
length = input.int(21, "Length", minval=1)
src = input.source(close, "Source")
plot(ema(src, length), "EMA", color=#38bdf8)`,
  },
  {
    id: "ema4", group: "Trend", name: "Four EMAs (9, 21, 50, 200)",
    source: `indicator("EMAs", overlay=true)
a = input.int(9, "First", minval=1)
b = input.int(21, "Second", minval=1)
c = input.int(50, "Third", minval=1)
d = input.int(200, "Fourth", minval=1)
plot(ema(close, a), "First", color=#38bdf8)
plot(ema(close, b), "Second", color=#facc15)
plot(ema(close, c), "Third", color=#fb923c)
plot(ema(close, d), "Fourth", color=#f472b6)`,
  },
  {
    id: "wma", group: "Trend", name: "Weighted moving average",
    source: `indicator("WMA", overlay=true)
length = input.int(20, "Length", minval=1)
src = input.source(close, "Source")
plot(wma(src, length), "WMA", color=#a78bfa)`,
  },
  {
    id: "hma", group: "Trend", name: "Hull moving average",
    source: `indicator("HMA", overlay=true)
length = input.int(21, "Length", minval=1)
src = input.source(close, "Source")
plot(hma(src, length), "HMA", color=#f472b6)`,
  },
  {
    id: "supertrend", group: "Trend", name: "Supertrend",
    source: `indicator("Supertrend", overlay=true)
length = input.int(10, "ATR length", minval=1)
factor = input.float(3, "Factor", minval=0.1, step=0.1)
arrows = input.bool(true, "Arrows when it flips")
[line, direction] = supertrend(factor, length)
isUp = direction < 0
plot(isUp ? line : na, "Up", color=#26a69a, linewidth=2, style=plot.style_linebr)
plot(isUp ? na : line, "Down", color=#ef5350, linewidth=2, style=plot.style_linebr)
plotshape(arrows and isUp and direction[1] > 0, "Turned up", shape.triangleup, location.belowbar, color=#26a69a)
plotshape(arrows and direction > 0 and direction[1] < 0, "Turned down", shape.triangledown, location.abovebar, color=#ef5350)`,
  },
  {
    id: "ichimoku", group: "Trend", name: "Ichimoku cloud lines",
    source: `indicator("Ichimoku", overlay=true)
conversion = input.int(9, "Conversion length", minval=1)
base = input.int(26, "Base length", minval=1)
span = input.int(52, "Span B length", minval=1)
shift = input.int(26, "Shift", minval=1, display=display.none)
middle(n) => avg(highest(high, n), lowest(low, n))
fast = middle(conversion)
slow = middle(base)
plot(fast, "Conversion", color=#38bdf8)
plot(slow, "Base", color=#ef5350)
plot(avg(fast, slow), "Span A", color=#26a69a, offset=shift - 1)
plot(middle(span), "Span B", color=#fb923c, offset=shift - 1)
plot(close, "Lagging", color=#94a3b8, offset=1 - shift)`,
  },
  {
    id: "sar", group: "Trend", name: "Parabolic SAR",
    source: `indicator("SAR", overlay=true)
start = input.float(0.02, "Start", minval=0, step=0.01)
increment = input.float(0.02, "Increment", minval=0, step=0.01)
maximum = input.float(0.2, "Maximum", minval=0, step=0.01)
plot(sar(start, increment, maximum), "SAR", color=#38bdf8, style=plot.style_circles)`,
  },
  {
    id: "adx", group: "Trend", name: "ADX and directional movement",
    source: `indicator("ADX")
length = input.int(14, "Length", minval=1)
smoothing = input.int(14, "Smoothing", minval=1)
[plus, minus, strength] = dmi(length, smoothing)
plot(strength, "ADX", color=#facc15, linewidth=2)
plot(plus, "+DI", color=#26a69a)
plot(minus, "-DI", color=#ef5350)
hline(25, "Trending")`,
  },
  {
    id: "rsi", group: "Momentum", name: "Relative strength index",
    source: `indicator("RSI")
length = input.int(14, "Length", minval=1)
src = input.source(close, "Source")
upper = input.int(70, "Overbought level", display=display.none)
lower = input.int(30, "Oversold level", display=display.none)
plot(rsi(src, length), "RSI", color=#a78bfa, linewidth=2)
hline(upper, "Overbought")
hline(lower, "Oversold")`,
  },
  {
    id: "macd", group: "Momentum", name: "Moving average convergence divergence",
    source: `indicator("MACD")
fast = input.int(12, "Fast length", minval=1)
slow = input.int(26, "Slow length", minval=1)
smooth = input.int(9, "Signal length", minval=1)
src = input.source(close, "Source")
[line, signal, gap] = macd(src, fast, slow, smooth)
growing = gap > gap[1]
shade = gap >= 0 ? (growing ? #26a69a : #26a69a80) : (growing ? #ef535080 : #ef5350)
plot(gap, "Histogram", color=shade, style=plot.style_columns)
plot(line, "MACD", color=#38bdf8)
plot(signal, "Signal", color=#fb923c)`,
  },
  {
    id: "stoch", group: "Momentum", name: "Stochastic",
    source: `indicator("Stoch")
length = input.int(14, "%K length", minval=1)
smoothK = input.int(3, "%K smoothing", minval=1)
smoothD = input.int(3, "%D smoothing", minval=1)
k = sma(stoch(close, high, low, length), smoothK)
plot(k, "%K", color=#38bdf8)
plot(sma(k, smoothD), "%D", color=#fb923c)
hline(80, "Overbought")
hline(20, "Oversold")`,
  },
  {
    id: "stochrsi", group: "Momentum", name: "Stochastic RSI",
    source: `indicator("Stoch RSI")
rsiLength = input.int(14, "RSI length", minval=1)
length = input.int(14, "Stochastic length", minval=1)
smoothK = input.int(3, "%K smoothing", minval=1)
smoothD = input.int(3, "%D smoothing", minval=1)
r = rsi(close, rsiLength)
k = sma(stoch(r, r, r, length), smoothK)
plot(k, "%K", color=#38bdf8)
plot(sma(k, smoothD), "%D", color=#fb923c)
hline(80, "Overbought")
hline(20, "Oversold")`,
  },
  {
    id: "cci", group: "Momentum", name: "Commodity channel index",
    source: `indicator("CCI")
length = input.int(20, "Length", minval=1)
src = input.source(hlc3, "Source")
plot(cci(src, length), "CCI", color=#38bdf8)
hline(100, "High")
hline(-100, "Low")`,
  },
  {
    id: "wpr", group: "Momentum", name: "Williams %R",
    source: `indicator("%R")
length = input.int(14, "Length", minval=1)
plot(wpr(length), "%R", color=#a78bfa)
hline(-20, "Overbought")
hline(-80, "Oversold")`,
  },
  {
    id: "ao", group: "Momentum", name: "Awesome oscillator",
    source: `indicator("AO")
ao = sma(hl2, 5) - sma(hl2, 34)
plot(ao, "AO", color=ao >= ao[1] ? #26a69a : #ef5350, style=plot.style_columns)`,
  },
  {
    id: "roc", group: "Momentum", name: "Rate of change",
    source: `indicator("ROC")
length = input.int(9, "Length", minval=1)
src = input.source(close, "Source")
plot(roc(src, length), "ROC", color=#38bdf8)
hline(0, "Zero")`,
  },
  {
    id: "bb", group: "Volatility", name: "Bollinger Bands",
    source: `indicator("BB", overlay=true)
length = input.int(20, "Length", minval=1)
mult = input.float(2, "Standard deviations", minval=0.1, step=0.1)
src = input.source(close, "Source")
[middle, upper, lower] = bb(src, length, mult)
plot(middle, "Middle", color=#94a3b8)
plot(upper, "Upper", color=#38bdf8)
plot(lower, "Lower", color=#38bdf8)`,
  },
  {
    id: "kc", group: "Volatility", name: "Keltner Channels",
    source: `indicator("KC", overlay=true)
length = input.int(20, "Length", minval=1)
mult = input.float(2, "Multiplier", minval=0.1, step=0.1)
src = input.source(close, "Source")
[middle, upper, lower] = kc(src, length, mult)
plot(middle, "Middle", color=#94a3b8)
plot(upper, "Upper", color=#2dd4bf)
plot(lower, "Lower", color=#2dd4bf)`,
  },
  {
    id: "dc", group: "Volatility", name: "Donchian Channels",
    source: `indicator("DC", overlay=true)
length = input.int(20, "Length", minval=1)
upper = highest(high, length)
lower = lowest(low, length)
plot(avg(upper, lower), "Middle", color=#94a3b8)
plot(upper, "Upper", color=#818cf8)
plot(lower, "Lower", color=#818cf8)`,
  },
  {
    id: "atr", group: "Volatility", name: "Average true range",
    source: `indicator("ATR")
length = input.int(14, "Length", minval=1)
plot(atr(length), "ATR", color=#fb923c)`,
  },
  {
    id: "volume", group: "Volume", name: "Volume bars",
    source: `indicator("Volume", overlay=true, format=format.volume)
plot(volume > 0 ? volume : na, "Volume", color=close >= open ? #26a69a73 : #ef535073, style=plot.style_columns)`,
  },
  {
    id: "vwap", group: "Volume", name: "Volume-weighted average price",
    source: `indicator("VWAP", overlay=true)
src = input.source(hlc3, "Source")
bands = input.bool(false, "Show bands")
mult = input.float(2, "Band width (standard deviations)", minval=0.1, step=0.1, display=display.none)
average = vwap(src)
spread = mult * sqrt(max(vwap(src * src) - average * average, 0))
plot(average, "VWAP", color=#e879f9, linewidth=2)
plot(bands ? average + spread : na, "Upper", color=#e879f980)
plot(bands ? average - spread : na, "Lower", color=#e879f980)`,
  },
  {
    id: "vwma", group: "Volume", name: "Volume-weighted moving average",
    source: `indicator("VWMA", overlay=true)
length = input.int(20, "Length", minval=1)
src = input.source(close, "Source")
plot(vwma(src, length), "VWMA", color=#fb923c)`,
  },
  {
    id: "obv", group: "Volume", name: "On-balance volume",
    source: `indicator("OBV", format=format.volume)
plot(obv, "OBV", color=#38bdf8)`,
  },
  {
    id: "mfi", group: "Volume", name: "Money flow index",
    source: `indicator("MFI")
length = input.int(14, "Length", minval=1)
plot(mfi(hlc3, length), "MFI", color=#34d399)
hline(80, "Overbought")
hline(20, "Oversold")`,
  },
  {
    id: "cmf", group: "Volume", name: "Chaikin money flow",
    source: `indicator("CMF")
length = input.int(20, "Length", minval=1)
spread = high - low
flow = spread == 0 ? 0 : (2 * close - low - high) / spread * volume
plot(sum(flow, length) / sum(volume, length), "CMF", color=#34d399)
hline(0, "Zero")`,
  },
  {
    id: "ad", group: "Volume", name: "Accumulation/distribution",
    source: `indicator("A/D", format=format.volume)
plot(accdist, "A/D", color=#facc15)`,
  },
  {
    id: "cpr", group: "Daily levels", name: "Central pivot range",
    source: `indicator("CPR", overlay=true)
pivot = (prev_day_high + prev_day_low + prev_day_close) / 3
middle = (prev_day_high + prev_day_low) / 2
other = 2 * pivot - middle
plot(max(middle, other), "Top", color=#38bdf8, style=plot.style_stepline)
plot(pivot, "Pivot", color=#facc15, style=plot.style_stepline)
plot(min(middle, other), "Bottom", color=#38bdf8, style=plot.style_stepline)`,
  },
  {
    id: "pivots", group: "Daily levels", name: "Pivot points (classic)",
    source: `indicator("Pivots", overlay=true)
pivot = (prev_day_high + prev_day_low + prev_day_close) / 3
spread = prev_day_high - prev_day_low
plot(pivot, "P", color=#facc15, style=plot.style_stepline)
plot(2 * pivot - prev_day_low, "R1", color=#ef5350, style=plot.style_stepline)
plot(2 * pivot - prev_day_high, "S1", color=#26a69a, style=plot.style_stepline)
plot(pivot + spread, "R2", color=#ef535099, style=plot.style_stepline)
plot(pivot - spread, "S2", color=#26a69a99, style=plot.style_stepline)`,
  },
  {
    id: "prevday", group: "Daily levels", name: "Previous day high, low and close",
    source: `indicator("Prev day", overlay=true)
plot(prev_day_high, "High", color=#26a69a, style=plot.style_stepline)
plot(prev_day_low, "Low", color=#ef5350, style=plot.style_stepline)
plot(prev_day_close, "Close", color=#94a3b8, style=plot.style_stepline)`,
  },
  {
    id: "orb", group: "Daily levels", name: "Opening range",
    source: `indicator("ORB", overlay=true)
minutes = input.int(15, "Opening range in minutes", minval=1)
var opened = 0
var top = na
var bottom = na
if new_day
    opened := time
    top := high
    bottom := low
else if time - opened < minutes * 60000
    top := max(top, high)
    bottom := min(bottom, low)
plot(top, "High", color=#26a69a, style=plot.style_stepline)
plot(bottom, "Low", color=#ef5350, style=plot.style_stepline)`,
  },
];

/** Adds a page's own indicators, first in their groups. Call it before anything is shown. */
export const addIndicators = (indicators) => LIBRARY.unshift(...indicators);

/** Starting points offered when writing a custom indicator. The first is the default. */
export const EXAMPLES = [
  {
    name: "EMA cross with arrows",
    source: `// Two moving averages, with an arrow each time they cross.
indicator("My EMA cross", overlay=true)

fast = input.int(9, "Fast length", minval=1)
slow = input.int(21, "Slow length", minval=1)

fastLine = ema(close, fast)
slowLine = ema(close, slow)

plot(fastLine, "Fast", color=#38bdf8)
plot(slowLine, "Slow", color=#fb923c)

plotshape(crossover(fastLine, slowLine), "Cross up", shape.triangleup, location.belowbar, color=#26a69a)
plotshape(crossunder(fastLine, slowLine), "Cross down", shape.triangledown, location.abovebar, color=#ef5350)`,
  },
  {
    name: "RSI with an average line",
    source: `// RSI and its own average, in a panel under the price.
indicator("My RSI", overlay=false)

length = input.int(14, "RSI length", minval=1)
smooth = input.int(9, "Average length", minval=1)

r = rsi(close, length)

plot(r, "RSI", color=#a78bfa, linewidth=2)
plot(ema(r, smooth), "Average", color=#facc15)
hline(60, "Strong")
hline(40, "Weak")`,
  },
  {
    name: "Signal when two indicators agree",
    source: `// Buy and sell marks only when Supertrend and RSI agree.
indicator("Supertrend + RSI", overlay=true)

factor = input.float(3, "Supertrend factor", minval=0.1, step=0.1)
level = input.int(55, "RSI needed", minval=50, maxval=99)

[line, direction] = supertrend(factor, 10)
r = rsi(close, 14)

isUp = direction < 0 and r > level
isDown = direction > 0 and r < 100 - level

plot(line, "Supertrend", color=direction < 0 ? #26a69a : #ef5350)
plotshape(isUp and not isUp[1], "Buy", shape.triangleup, location.belowbar, color=#26a69a, text="Buy")
plotshape(isDown and not isDown[1], "Sell", shape.triangledown, location.abovebar, color=#ef5350, text="Sell")`,
  },
  {
    name: "Breakout of the recent range",
    source: `// Marks a close outside the high or low of the last few bars.
indicator("Breakout", overlay=true)

bars = input.int(20, "Bars to look back", minval=2)

top = highest(high, bars)[1]
bottom = lowest(low, bars)[1]

plot(top, "Top", color=#38bdf8, style=plot.style_stepline)
plot(bottom, "Bottom", color=#fb923c, style=plot.style_stepline)
plotshape(close > top and not (close[1] > top[1]), "Breakout", shape.triangleup, location.belowbar, color=#26a69a)
plotshape(close < bottom and not (close[1] < bottom[1]), "Breakdown", shape.triangledown, location.abovebar, color=#ef5350)`,
  },
  {
    name: "Blank",
    source: `indicator("My indicator", overlay=true)

plot(close, "Line", color=#38bdf8)`,
  },
];

/* ------------------------------------------------------------------ */
/* The user's own indicators, saved in this browser                    */
/* ------------------------------------------------------------------ */

const STORAGE_KEY = "charting:custom-indicators";
const CUSTOM = "custom:";
const listeners = new Set();
const newId = () => Math.random().toString(36).slice(2, 10);

const nameIn = (source) => /(?:indicator|study)\s*\(\s*(?:title\s*=\s*)?["']([^"']+)["']/.exec(source)?.[1] ?? "Custom indicator";

export const customIndicators = {
  /** @returns {{ id: string, name: string, source: string }[]} */
  list() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
      return saved
        .filter((x) => typeof x?.id === "string" && typeof x?.source === "string")
        .map((x) => ({ id: x.id, name: nameIn(x.source), source: x.source }));
    } catch {
      return [];
    }
  },
  /** Saves a new script, or replaces the one with this id. Returns the id. */
  save({ id, source }) {
    const list = this.list();
    const target = id ?? `${CUSTOM}${newId()}`;
    const at = list.findIndex((x) => x.id === target);
    if (at < 0) list.push({ id: target, source });
    else list[at] = { id: target, source };
    this.write(list);
    return target;
  },
  remove(id) {
    this.write(this.list().filter((x) => x.id !== id));
  },
  write(list) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.map(({ id, source }) => ({ id, source }))));
    for (const listener of listeners) listener();
  },
  /** Calls back after any save or delete. Returns a function that stops it. */
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/** A script's text with "My" in front of its name, for changing a copy of it. */
export const asMyOwn = (source) => source.replace(/((?:indicator|study)\s*\(\s*)(["'])(.*?)\2/, "$1$2My $3$2");

/* ------------------------------------------------------------------ */
/* Looking indicators up                                               */
/* ------------------------------------------------------------------ */

export function findIndicator(id) {
  if (id.startsWith(CUSTOM)) return customIndicators.list().find((x) => x.id === id) ?? null;
  return LIBRARY.find((x) => x.id === id) ?? null;
}

const compiled = new Map();

/** Compiles a script once and remembers the outcome: `{ script }` or `{ error }`. */
export function load(source) {
  if (!compiled.has(source)) {
    if (compiled.size > 200) compiled.clear();
    try {
      compiled.set(source, { script: compile(source), error: null });
    } catch (error) {
      compiled.set(source, { script: null, error });
    }
  }
  return compiled.get(source);
}

/* ------------------------------------------------------------------ */
/* The indicators switched on for one chart                            */
/* ------------------------------------------------------------------ */

/**
 * `inputs` and `colors` hold only what the user changed, so everything else
 * follows the script's defaults.
 * @typedef {{ uid: string, id: string, inputs: Record<string, unknown>, colors: Record<string, string>, hidden: boolean }} ActiveIndicator
 */

/** What a chart shows until the user picks something else. */
export const defaultIndicators = () => [
  { uid: "volume", id: "volume", inputs: {}, colors: {}, hidden: false },
  { uid: "sma", id: "sma", inputs: {}, colors: {}, hidden: false },
];

const SPARE_COLORS = ["#38bdf8", "#fb923c", "#a78bfa", "#34d399", "#f472b6", "#facc15", "#f87171", "#2dd4bf"];

/** A new entry for `list`, in a colour that isn't already used by the same indicator. */
export function newIndicator(id, list) {
  const added = { uid: newId(), id, inputs: {}, colors: {}, hidden: false };
  const twins = list.filter((x) => x.id === id);
  const source = findIndicator(id)?.source ?? "";
  if (twins.length && (source.match(/\bplot\(/g) ?? []).length === 1) {
    const own = /#[\da-f]{6}/i.exec(source)?.[0];
    const used = twins.map((x) => x.colors[0] ?? own);
    const free = SPARE_COLORS.find((color) => !used.includes(color));
    if (free) added.colors[0] = free;
  }
  return added;
}

const isRecord = (x) => typeof x === "object" && x !== null && !Array.isArray(x);

/** Makes a list read from storage safe to use, dropping indicators that no longer exist. */
export function cleanIndicators(saved) {
  if (!Array.isArray(saved)) return defaultIndicators();
  return saved
    .filter((x) => typeof x?.id === "string" && findIndicator(x.id))
    .map((x) => ({
      uid: typeof x.uid === "string" ? x.uid : newId(),
      id: x.id,
      inputs: isRecord(x.inputs) ? x.inputs : {},
      colors: isRecord(x.colors) ? x.colors : {},
      hidden: x.hidden === true,
    }));
}

/** Scripts with more numbers than this show none, since nobody can tell them apart. */
const MOST_NUMBERS = 4;

/** Short label with its numbers, such as "EMA 21" or "BB 20 2". */
export function describe(active) {
  const found = findIndicator(active.id);
  const script = found && load(found.source).script;
  if (!script) return found?.name ?? "Deleted indicator";
  const numbers = script.inputs.filter((x) => x.inLabel).map((x) => resolveInput(x, active.inputs[x.key]));
  return [script.shortTitle, ...(numbers.length > MOST_NUMBERS ? [] : numbers)].join(" ");
}
