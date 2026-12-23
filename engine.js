/**
 * engine.js: runs Pine-style indicator scripts over an array of candles.
 *
 *   const script = compile('indicator("EMA", overlay=true)\nplot(ema(close, 21))');
 *   const { plots, shapes, levels, drawings } = script.run(candles, inputValues);
 *
 * It is a small interpreter: no eval, no DOM, no network, no dependencies. A
 * pasted script can only do maths on the bars it is given. parser.js reads the
 * text, bars.js holds the candles, and objects.js has the lists and drawings.
 *
 * To give scripts a new function, add one `define(...)` in section 2. It then
 * works in every script and appears in the editor's reference list.
 */
import { Bars, DAY, timeframeSeconds } from "./bars.js";
import {
  Drawing, GROUPED_FUNCTIONS, Item, LIST_METHOD_NAMES, List, POINT_FIELDS, createDrawing, drawingOptions, finishDrawings,
  isMethodName, isNa, kindOf, methodFor, num, truthy,
} from "./objects.js";
import { ScriptError, parseExpression, parseProgram } from "./parser.js";

/** The time axis, and hour/minute/dayofweek inside scripts, use Indian time. */
export const CHART_UTC_OFFSET = 19800;

/* ------------------------------------------------------------------ */
/* 1. Building blocks for the functions below                          */
/* ------------------------------------------------------------------ */

/* Each "step" is called once per bar and keeps its own running state. */

/** Applies `reduce` to the last `n` values, skipping na. na until there are `n`. */
const overWindow = (reduce) => () => {
  const seen = [];
  return (x, n, extra) => {
    if (!Number.isNaN(x)) seen.push(x);
    return seen.length < n ? NaN : reduce(seen, seen.length - n, n, extra);
  };
};

/** Recursive average, seeded with the simple average of its first `n` values. */
const recursiveAverage = (weight) => () => {
  let count = 0;
  let total = 0;
  let value = NaN;
  let seeded = false;
  return (x, n) => {
    if (Number.isNaN(x)) return value;
    if (seeded) {
      value += (x - value) * weight(n);
      return value;
    }
    count += 1;
    total += x;
    if (count >= n) {
      value = total / count;
      seeded = true;
    }
    return value;
  };
};

const total = (values, from) => {
  let sum = 0;
  for (let k = from; k < values.length; k++) sum += values[k];
  return sum;
};

const sumStep = overWindow(total);
const smaStep = overWindow((v, from, n) => total(v, from) / n);
const emaStep = recursiveAverage((n) => 2 / (n + 1));
const rmaStep = recursiveAverage((n) => 1 / n);
const wmaStep = overWindow((v, from, n) => {
  let sum = 0;
  for (let k = 0; k < n; k++) sum += v[from + k] * (k + 1);
  return sum / ((n * (n + 1)) / 2);
});
const stdevStep = overWindow((v, from, n) => {
  const mean = total(v, from) / n;
  let sum = 0;
  for (let k = from; k < v.length; k++) sum += (v[k] - mean) ** 2;
  return Math.sqrt(sum / n);
});
const meanDeviationStep = overWindow((v, from, n) => {
  const mean = total(v, from) / n;
  let sum = 0;
  for (let k = from; k < v.length; k++) sum += Math.abs(v[k] - mean);
  return sum / n;
});
const highestStep = overWindow((v, from) => {
  let best = v[from];
  for (let k = from + 1; k < v.length; k++) if (v[k] > best) best = v[k];
  return best;
});
const lowestStep = overWindow((v, from) => {
  let best = v[from];
  for (let k = from + 1; k < v.length; k++) if (v[k] < best) best = v[k];
  return best;
});
/** Bars back to the extreme, as a negative number like Pine's highestbars(). */
const extremeBarsStep = (better) =>
  overWindow((v, from) => {
    let at = v.length - 1;
    for (let k = at - 1; k >= from; k--) if (better(v[k], v[at])) at = k;
    return at - (v.length - 1);
  });
const linregStep = overWindow((v, from, n, offset) => {
  if (n === 1) return v[from];
  let sy = 0;
  let sxy = 0;
  for (let k = 0; k < n; k++) {
    sy += v[from + k];
    sxy += k * v[from + k];
  }
  const sx = (n * (n - 1)) / 2;
  const sxx = ((n - 1) * n * (2 * n - 1)) / 6;
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  return (sy - slope * sx) / n + slope * (n - 1 - offset);
});
const medianStep = overWindow((v, from) => {
  const sorted = v.slice(from).sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
});
const hmaStep = () => {
  const half = wmaStep();
  const full = wmaStep();
  const smooth = wmaStep();
  return (x, n) =>
    smooth(2 * half(x, Math.max(1, Math.floor(n / 2))) - full(x, n), Math.max(1, Math.floor(Math.sqrt(n))));
};
/** The value `n` bars ago. */
const lagStep = () => {
  const past = [];
  return (x, n) => {
    past.push(x);
    return past.length > n ? past[past.length - 1 - n] : NaN;
  };
};
const rsiStep = () => {
  const up = rmaStep();
  const down = rmaStep();
  let previous = NaN;
  return (x, n) => {
    const change = x - previous;
    if (!Number.isNaN(x)) previous = x;
    if (Number.isNaN(change)) return NaN;
    const gain = up(Math.max(change, 0), n);
    const loss = down(Math.max(-change, 0), n);
    if (Number.isNaN(gain)) return NaN;
    return gain + loss === 0 ? 50 : (100 * gain) / (gain + loss);
  };
};

const trueRange = (c, i) =>
  i === 0
    ? c.high[0] - c.low[0]
    : Math.max(c.high[i] - c.low[i], Math.abs(c.high[i] - c.close[i - 1]), Math.abs(c.low[i] - c.close[i - 1]));

const vwapStep = (c) => {
  let money = 0;
  let volume = 0;
  return (i, x, restarts) => {
    if (restarts) money = volume = 0;
    money += x * c.volume[i];
    volume += c.volume[i];
    return volume > 0 ? money / volume : NaN;
  };
};

/** Turns a step that ignores the bar index into a function definition. */
const plain = (makeStep) => () => {
  const step = makeStep();
  return (_i, ...args) => step(...args);
};
const pure = (fn) => Object.assign(() => (_i, ...args) => fn(...args), { isPure: true });

/* ------------------------------------------------------------------ */
/* 2. Functions scripts can call                                       */
/* ------------------------------------------------------------------ */

/*
 * define(group, "name(params)", description, make)
 *
 * `make(bars)` runs once per use in a script and returns `(i, ...values) => result`.
 * Params: `#x` is a whole number of bars, `?x` is a condition, `~x` is passed
 * through untouched, anything else is a number. `x=1` gives a default.
 */
const FUNCTIONS = Object.create(null);

function parseParam(text) {
  const [, mark, name, fallback] = /^([#?~]?)(\w+)(?:=(.+))?$/.exec(text);
  return { mark, name, fallback: fallback === undefined ? null : parseExpression(fallback) };
}

function define(group, signature, doc, make, extra = {}) {
  const [, name, list] = /^([\w.]+)\((.*)\)$/.exec(signature);
  const variadic = list.endsWith("...");
  const params = variadic || !list ? [] : list.split(", ").map(parseParam);
  FUNCTIONS[name] = { name, group, doc, make, params, variadic, signature: signature.replace(/[#?~]/g, ""), ...extra };
}

define("Averages", "sma(source, #length)", "Simple moving average", plain(smaStep));
define("Averages", "ema(source, #length)", "Exponential moving average", plain(emaStep));
define("Averages", "wma(source, #length)", "Weighted moving average", plain(wmaStep));
define("Averages", "rma(source, #length)", "Wilder's average, used inside RSI and ATR", plain(rmaStep));
define("Averages", "hma(source, #length)", "Hull moving average", plain(hmaStep));
define("Averages", "vwma(source, #length)", "Volume-weighted moving average", (c) => {
  const money = sumStep();
  const volume = sumStep();
  return (i, x, n) => {
    const top = money(x * c.volume[i], n);
    const bottom = volume(c.volume[i], n);
    return bottom > 0 ? top / bottom : NaN;
  };
});
define("Averages", "vwap(source=hlc3, ?restart=new_day)", "Volume-weighted average price, restarting each day", vwapStep);
define("Averages", "linreg(source, #length, offset=0)", "Linear regression line", plain(linregStep));
define("Averages", "alma(source, #length, offset=0.85, sigma=6)", "Arnaud Legoux moving average", () => {
  const step = overWindow((v, from, n, [offset, sigma]) => {
    const centre = offset * (n - 1);
    const width = n / sigma;
    let sum = 0;
    let weights = 0;
    for (let k = 0; k < n; k++) {
      const w = Math.exp(-((k - centre) ** 2) / (2 * width * width));
      sum += v[from + k] * w;
      weights += w;
    }
    return sum / weights;
  })();
  return (_i, x, n, offset, sigma) => step(x, n, [offset, sigma]);
});

define("Momentum", "rsi(source, #length)", "Relative strength index, 0 to 100", plain(rsiStep));
define("Momentum", "macd(source, #fast, #slow, #signal)", "Returns [macd, signal, histogram]", () => {
  const quick = emaStep();
  const slowly = emaStep();
  const smooth = emaStep();
  return (_i, x, fast, slow, signal) => {
    const line = quick(x, fast) - slowly(x, slow);
    const average = smooth(line, signal);
    return [line, average, line - average];
  };
}, { returns: "line, signal, gap" });
define("Momentum", "stoch(source, high, low, #length)", "Where source sits in its recent range, 0 to 100", () => {
  const highest = highestStep();
  const lowest = lowestStep();
  return (_i, x, high, low, n) => {
    const top = highest(high, n);
    const bottom = lowest(low, n);
    return top === bottom ? 50 : (100 * (x - bottom)) / (top - bottom);
  };
});
define("Momentum", "cci(source, #length)", "Commodity channel index", () => {
  const mean = smaStep();
  const deviation = meanDeviationStep();
  return (_i, x, n) => {
    const gap = x - mean(x, n);
    const spread = deviation(x, n);
    return spread === 0 ? 0 : gap / (0.015 * spread);
  };
});
define("Momentum", "mfi(source, #length)", "Money flow index, 0 to 100", (c) => {
  const up = sumStep();
  const down = sumStep();
  let previous = NaN;
  return (i, x, n) => {
    const change = x - previous;
    previous = x;
    if (Number.isNaN(change)) return NaN;
    const money = x * c.volume[i];
    const isFlat = Math.abs(change) < x * 1e-12; // equal prices can differ by a rounding error
    const inflow = up(change > 0 && !isFlat ? money : 0, n);
    const outflow = down(change < 0 && !isFlat ? money : 0, n);
    return inflow + outflow > 0 ? (100 * inflow) / (inflow + outflow) : NaN;
  };
});
define("Momentum", "wpr(#length)", "Williams %R, -100 to 0", (c) => {
  const highest = highestStep();
  const lowest = lowestStep();
  return (i, n) => {
    const top = highest(c.high[i], n);
    const bottom = lowest(c.low[i], n);
    return top === bottom ? -50 : (100 * (c.close[i] - top)) / (top - bottom);
  };
});
define("Momentum", "change(source, #length=1)", "Difference from some bars ago", () => {
  const lag = lagStep();
  return (_i, x, n) => x - lag(x, n);
});
define("Momentum", "mom(source, #length)", "Momentum: the same as change()", () => {
  const lag = lagStep();
  return (_i, x, n) => x - lag(x, n);
});
define("Momentum", "roc(source, #length)", "Rate of change in %", () => {
  const lag = lagStep();
  return (_i, x, n) => {
    const old = lag(x, n);
    return old === 0 ? NaN : (100 * (x - old)) / old;
  };
});
define("Momentum", "dmi(#length, #smoothing)", "Returns [+DI, -DI, ADX]", (c) => {
  const range = rmaStep();
  const up = rmaStep();
  const down = rmaStep();
  const smooth = rmaStep();
  return (i, length, smoothing) => {
    if (i === 0) return [NaN, NaN, NaN];
    const rise = c.high[i] - c.high[i - 1];
    const fall = c.low[i - 1] - c.low[i];
    const spread = range(trueRange(c, i), length);
    const plusMove = up(rise > fall && rise > 0 ? rise : 0, length);
    const minusMove = down(fall > rise && fall > 0 ? fall : 0, length);
    if (Number.isNaN(spread)) return [NaN, NaN, NaN];
    const plus = spread === 0 ? 0 : (100 * plusMove) / spread;
    const minus = spread === 0 ? 0 : (100 * minusMove) / spread;
    const gap = plus + minus === 0 ? 0 : (100 * Math.abs(plus - minus)) / (plus + minus);
    return [plus, minus, smooth(gap, smoothing)];
  };
}, { returns: "plus, minus, strength" });

define("Volatility", "atr(#length)", "Average true range", (c) => {
  const average = rmaStep();
  return (i, n) => average(trueRange(c, i), n);
});
define("Volatility", "tr(?handle_na=true)", "True range of this bar", (c) => (i) => trueRange(c, i));
define("Volatility", "stdev(source, #length)", "Standard deviation", plain(stdevStep));
define("Volatility", "bb(source, #length, mult)", "Bollinger Bands: [middle, upper, lower]", () => {
  const mean = smaStep();
  const deviation = stdevStep();
  return (_i, x, n, mult) => {
    const middle = mean(x, n);
    const width = mult * deviation(x, n);
    return [middle, middle + width, middle - width];
  };
}, { returns: "middle, upper, lower" });
define("Volatility", "kc(source, #length, mult)", "Keltner Channels: [middle, upper, lower]", (c) => {
  const mean = emaStep();
  const range = emaStep();
  return (i, x, n, mult) => {
    const middle = mean(x, n);
    const width = mult * range(trueRange(c, i), n);
    return [middle, middle + width, middle - width];
  };
}, { returns: "middle, upper, lower" });
define("Volatility", "supertrend(factor, #length)", "Returns [line, direction]. Direction is -1 in an uptrend, 1 in a downtrend", (c) => {
  const average = rmaStep();
  let upper = NaN;
  let lower = NaN;
  let direction = 1;
  return (i, factor, n) => {
    const width = factor * average(trueRange(c, i), n);
    if (Number.isNaN(width)) return [NaN, NaN];
    const middle = (c.high[i] + c.low[i]) / 2;
    let top = middle + width;
    let bottom = middle - width;
    if (!Number.isNaN(upper)) {
      const before = c.close[i - 1];
      if (!(bottom > lower || before < lower)) bottom = lower;
      if (!(top < upper || before > upper)) top = upper;
      if (direction === 1) direction = c.close[i] > top ? -1 : 1;
      else direction = c.close[i] < bottom ? 1 : -1;
    }
    upper = top;
    lower = bottom;
    return [direction === -1 ? bottom : top, direction];
  };
}, { returns: "line, direction" });
define("Volatility", "sar(start, increment, maximum)", "Parabolic SAR", (c) => {
  let rising = false;
  let stop = NaN;
  let extreme = NaN;
  let speed = 0;
  return (i, start, increment, maximum) => {
    if (i === 0) return NaN;
    const high = c.high[i];
    const low = c.low[i];
    let turned = false;
    if (i === 1) {
      rising = c.close[1] > c.close[0];
      extreme = rising ? high : low;
      stop = rising ? c.low[0] : c.high[0];
      speed = start;
      turned = true;
    }
    stop += speed * (extreme - stop);
    if (rising ? stop > low : stop < high) {
      turned = true;
      rising = !rising;
      stop = rising ? Math.min(low, extreme) : Math.max(high, extreme);
      extreme = rising ? high : low;
      speed = start;
    }
    if (!turned && (rising ? high > extreme : low < extreme)) {
      extreme = rising ? high : low;
      speed = Math.min(speed + increment, maximum);
    }
    const back = Math.max(0, i - 2);
    stop = rising
      ? Math.min(stop, c.low[i - 1], c.low[back])
      : Math.max(stop, c.high[i - 1], c.high[back]);
    return stop;
  };
});

define("Recent bars", "highest(source, #length)", "Highest value in the last bars", plain(highestStep), { implicit: "high" });
define("Recent bars", "lowest(source, #length)", "Lowest value in the last bars", plain(lowestStep), { implicit: "low" });
define("Recent bars", "highestbars(source, #length)", "Bars back to the highest value, as a negative number", plain(extremeBarsStep((a, b) => a > b)), { implicit: "high" });
define("Recent bars", "lowestbars(source, #length)", "Bars back to the lowest value, as a negative number", plain(extremeBarsStep((a, b) => a < b)), { implicit: "low" });
define("Recent bars", "sum(source, #length)", "Total of the last bars", plain(sumStep));
define("Recent bars", "cum(source)", "Running total since the first bar", () => {
  let running = 0;
  return (_i, x) => (running += Number.isNaN(x) ? 0 : x);
});
define("Recent bars", "median(source, #length)", "Middle value of the last bars", plain(medianStep));
define("Recent bars", "percentrank(source, #length)", "% of recent bars at or below this one", () => {
  const past = [];
  return (_i, x, n) => {
    past.push(x);
    if (past.length <= n) return NaN;
    let count = 0;
    for (let k = past.length - 1 - n; k < past.length - 1; k++) if (past[k] <= x) count += 1;
    return (100 * count) / n;
  };
});
define("Recent bars", "correlation(source1, source2, #length)", "Correlation, -1 to 1", () => {
  const a = [];
  const b = [];
  return (_i, x, y, n) => {
    a.push(x);
    b.push(y);
    if (a.length < n) return NaN;
    const from = a.length - n;
    const meanA = total(a, from) / n;
    const meanB = total(b, from) / n;
    let ab = 0;
    let aa = 0;
    let bb = 0;
    for (let k = from; k < a.length; k++) {
      ab += (a[k] - meanA) * (b[k] - meanB);
      aa += (a[k] - meanA) ** 2;
      bb += (b[k] - meanB) ** 2;
    }
    return aa * bb === 0 ? NaN : ab / Math.sqrt(aa * bb);
  };
});

const crossing = (test) => () => {
  let before = NaN;
  let other = NaN;
  return (_i, a, b) => {
    const crossed = test(a, b, before, other);
    before = a;
    other = b;
    return crossed;
  };
};
const crossedUp = (a, b, a1, b1) => a > b && a1 <= b1;
const crossedDown = (a, b, a1, b1) => a < b && a1 >= b1;
define("Signals", "crossover(a, b)", "True when a crosses above b", crossing(crossedUp));
define("Signals", "crossunder(a, b)", "True when a crosses below b", crossing(crossedDown));
define("Signals", "cross(a, b)", "True when a and b cross either way", crossing((...v) => crossedUp(...v) || crossedDown(...v)));
define("Signals", "rising(source, #length)", "True if above every one of the last bars", () => {
  const top = highestStep();
  const lag = lagStep();
  return (_i, x, n) => x > top(lag(x, 1), n);
});
define("Signals", "falling(source, #length)", "True if below every one of the last bars", () => {
  const bottom = lowestStep();
  const lag = lagStep();
  return (_i, x, n) => x < bottom(lag(x, 1), n);
});
define("Signals", "barssince(?condition)", "Bars since the condition was last true", () => {
  let last = NaN;
  return (i, yes) => {
    if (yes) last = i;
    return i - last;
  };
});
define("Signals", "valuewhen(?condition, source, occurrence=0)", "Source the last time the condition was true", () => {
  const hits = [];
  return (_i, yes, x, back) => {
    if (yes) hits.push(x);
    return hits[hits.length - 1 - back] ?? NaN;
  };
});
define("Signals", "timeframe.change(~timeframe)", 'True when a new "60", "D", "W" or "M" candle starts', (c, line) => {
  let opens = null;
  return (i, text) => {
    opens ??= c.opens(String(text), line);
    return i === 0 || opens[i] !== opens[i - 1];
  };
});
define("Signals", "time(~timeframe)", 'When the current "60", "D", "W" or "M" candle started, in milliseconds', (c, line) => {
  let opens = null;
  return (i, text) => (opens ??= c.opens(String(text), line))[i] * 1000;
});
define("Signals", 'timeframe.in_seconds(~timeframe="")', "How long a candle is, in seconds", (c, line) => (_i, text) => c.secondsOf(String(text), line));
const pivot = (beats) => () => {
  const past = [];
  return (_i, x, left, right) => {
    past.push(x);
    const at = past.length - 1 - right;
    if (at < left) return NaN;
    for (let k = at - left; k <= at + right; k++) if (k !== at && !beats(past[at], past[k])) return NaN;
    return past[at];
  };
};
define("Signals", "pivothigh(source, #left, #right)", "Swing high, confirmed `right` bars later", pivot((a, b) => a > b), { implicit: "high" });
define("Signals", "pivotlow(source, #left, #right)", "Swing low, confirmed `right` bars later", pivot((a, b) => a < b), { implicit: "low" });

define("Maths", "max(a, b, ...)", "Largest value", pure(Math.max));
define("Maths", "min(a, b, ...)", "Smallest value", pure(Math.min));
define("Maths", "avg(a, b, ...)", "Average of the values", pure((...v) => total(v, 0) / v.length));
define("Maths", "abs(x)", "Size without the sign", pure(Math.abs));
define("Maths", "round(x, precision=0)", "Rounded to some decimals", pure((x, d) => Math.round(x * 10 ** d) / 10 ** d));
define("Maths", "floor(x)", "Rounded down", pure(Math.floor));
define("Maths", "ceil(x)", "Rounded up", pure(Math.ceil));
define("Maths", "sign(x)", "-1, 0 or 1", pure(Math.sign));
define("Maths", "sqrt(x)", "Square root", pure(Math.sqrt));
define("Maths", "pow(x, power)", "x to a power", pure((x, y) => x ** y));
define("Maths", "exp(x)", "e to the power x", pure(Math.exp));
define("Maths", "log(x)", "Natural logarithm", pure(Math.log));
define("Maths", "log10(x)", "Base-10 logarithm", pure(Math.log10));
define("Maths", "sin(x)", "Sine", pure(Math.sin));
define("Maths", "cos(x)", "Cosine", pure(Math.cos));
define("Maths", "tan(x)", "Tangent", pure(Math.tan));

define("Missing values", "na(~x)", "True when there is no value", pure(isNa));
define("Missing values", "nz(~x, ~replacement=0)", "Swaps a missing value for another", pure((x, r) => (isNa(x) ? r : x)));
define("Missing values", "fixnan(x)", "Keeps the last known value", () => {
  let last = NaN;
  return (_i, x) => (last = Number.isNaN(x) ? last : x);
});

const hex = (n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");
const fade = (color, percent) =>
  typeof color === "string" ? `${color.slice(0, 7)}${hex(255 * (1 - num(percent) / 100))}` : NaN;
define("Colours", "color.new(~color, transparency)", "A see-through colour, 0 solid to 100 invisible", pure(fade));
define("Colours", "color.rgb(red, green, blue, transparency=0)", "A colour from 0-255 parts", pure((r, g, b, t) => fade(`#${hex(r)}${hex(g)}${hex(b)}`, t)));

/* Turning a value into a type. Mostly seen as color(na). */
define("Maths", "int(x)", "Whole part of a number", pure(Math.trunc));
define("Maths", "float(x)", "The same number", pure((x) => x), { isListed: false });
define("Maths", "bool(~x)", "True for anything but 0 and na", pure(truthy), { isListed: false });
for (const type of ["string", "color", "line", "label", "box"]) {
  define("Missing values", `${type}(~x)`, "The same value", pure((x) => x), { isListed: false });
}

/* Accepted so pasted scripts still run, but nothing is drawn. */
const IGNORED = [
  [/^(barcolor|alertcondition|alert|max_bars_back)$/],
  [/^table\./, "Tables are ignored"],
  [/^linefill\./, "Fills between lines are ignored"],
  [/^polyline\./, "Polylines are ignored"],
];
const TABLE_METHODS = /^(cell|merge_cells|cell_set_\w+|set_position|set_frame_\w+)$/;

const UNSUPPORTED_CALLS = [
  [/^(request\.|security$)/, "other timeframes are read with request.security(), and only for this chart's own symbol"],
  [/^strategy/, "only indicators run here, not strategies. Mark entries with plotshape() instead"],
  [/^(matrix|map|str|ticker|chart|log|runtime|syminfo|timeframe|session)\./, "that part of Pine Script isn't supported"],
];

/* ------------------------------------------------------------------ */
/* 3. Values scripts can read                                          */
/* ------------------------------------------------------------------ */

const VARIABLES = Object.create(null);
const variable = (name, doc, make) => (VARIABLES[name] = { doc, make });
const column = (key) => (c) => (i) => c[key][i];
const dayColumn = (key) => (c) => {
  const values = c.days()[key];
  return (i) => values[i];
};
const clock = (read) => (c) => (i) => read(new Date((c.time[i] + CHART_UTC_OFFSET) * 1000));

variable("open", "Opening price of the bar", column("open"));
variable("high", "Highest price of the bar", column("high"));
variable("low", "Lowest price of the bar", column("low"));
variable("close", "Closing price, or the latest price while the bar is open", column("close"));
variable("volume", "Volume of the bar", column("volume"));
variable("hl2", "(high + low) / 2", (c) => (i) => (c.high[i] + c.low[i]) / 2);
variable("hlc3", "(high + low + close) / 3", (c) => (i) => (c.high[i] + c.low[i] + c.close[i]) / 3);
variable("ohlc4", "(open + high + low + close) / 4", (c) => (i) => (c.open[i] + c.high[i] + c.low[i] + c.close[i]) / 4);
variable("tr", "True range of the bar", (c) => (i) => trueRange(c, i));
variable("vwap", "Today's volume-weighted average price", (c) => {
  const step = vwapStep(c);
  const { first } = c.days();
  return (i) => step(i, (c.high[i] + c.low[i] + c.close[i]) / 3, first[i]);
});
variable("obv", "On-balance volume", (c) => {
  let running = 0;
  return (i) => (running += i === 0 ? 0 : Math.sign(c.close[i] - c.close[i - 1]) * c.volume[i]);
});
variable("accdist", "Accumulation/distribution line", (c) => {
  let running = 0;
  return (i) => {
    const spread = c.high[i] - c.low[i];
    running += spread === 0 ? 0 : ((2 * c.close[i] - c.low[i] - c.high[i]) / spread) * c.volume[i];
    return running;
  };
});
variable("new_day", "True on the first bar of each day", dayColumn("first"));
variable("day_open", "Today's opening price", dayColumn("open"));
variable("day_high", "Today's high so far", dayColumn("high"));
variable("day_low", "Today's low so far", dayColumn("low"));
variable("prev_day_open", "Yesterday's open", dayColumn("prevOpen"));
variable("prev_day_high", "Yesterday's high", dayColumn("prevHigh"));
variable("prev_day_low", "Yesterday's low", dayColumn("prevLow"));
variable("prev_day_close", "Yesterday's close", dayColumn("prevClose"));
variable("bar_index", "Bar number, starting at 0", () => (i) => i);
variable("time", "Bar start time in milliseconds", (c) => (i) => c.time[i] * 1000);
variable("hour", "Hour of the bar, Indian time", clock((d) => d.getUTCHours()));
variable("minute", "Minute of the bar", clock((d) => d.getUTCMinutes()));
variable("dayofweek", "1 is Sunday, 7 is Saturday", clock((d) => d.getUTCDay() + 1));
variable("dayofmonth", "Day of the month", clock((d) => d.getUTCDate()));
variable("month", "Month, 1 to 12", clock((d) => d.getUTCMonth() + 1));
variable("year", "Year", clock((d) => d.getUTCFullYear()));
variable("last_bar_index", "Number of the latest bar", (c) => () => c.n - 1);
variable("last_bar_time", "Start time of the latest bar in milliseconds", (c) => () => c.time[c.n - 1] * 1000);
variable("barstate.islast", "True on the latest bar", (c) => (i) => i === c.n - 1);

/** What syminfo.tickerid gives, so request.security() can tell it's about this chart. */
const OWN_SYMBOL = "this chart";
const isLive = (c) => (i) => i === c.n - 1;
const isClosed = (c) => (i) => i < c.n - 1;
const PINE_ONLY = {
  "session.isfirstbar": VARIABLES.new_day.make,
  "barstate.isfirst": () => (i) => i === 0,
  "barstate.isnew": () => () => true,
  "barstate.isrealtime": isLive,
  "barstate.ishistory": isClosed,
  "barstate.isconfirmed": isClosed,
  "barstate.islastconfirmedhistory": (c) => (i) => i === c.n - 2,
  "syminfo.tickerid": () => () => OWN_SYMBOL,
  "timeframe.period": ({ seconds }) => () => (seconds < DAY ? String(seconds / 60) : seconds === DAY ? "D" : "W"),
  "timeframe.multiplier": ({ seconds }) => () => (seconds < DAY ? seconds / 60 : 1),
  "timeframe.isintraday": ({ seconds }) => () => seconds < DAY,
  "timeframe.isminutes": ({ seconds }) => () => seconds < DAY,
  "timeframe.isdwm": ({ seconds }) => () => seconds >= DAY,
  "timeframe.isdaily": ({ seconds }) => () => seconds === DAY,
  "timeframe.isweekly": ({ seconds }) => () => seconds === 7 * DAY,
  "timeframe.ismonthly": () => () => false,
};
for (const [name, make] of Object.entries(PINE_ONLY)) VARIABLES[name] = { make };

/** What the "Source" setting offers. */
export const SOURCES = ["close", "open", "high", "low", "hl2", "hlc3", "ohlc4", "volume"];

const COLORS = {
  aqua: "#00bcd4", black: "#363a45", blue: "#2962ff", fuchsia: "#e040fb", gray: "#787b86", green: "#4caf50",
  lime: "#00e676", maroon: "#880e4f", navy: "#311b92", olive: "#808000", orange: "#ff9800", purple: "#9c27b0",
  red: "#f23645", silver: "#b2b5be", teal: "#089981", white: "#ffffff", yellow: "#fdd835",
};
const PALETTE = ["#38bdf8", "#facc15", "#a78bfa", "#34d399", "#fb923c", "#f472b6"];

const isStyle = (name) => /^(plot|hline|line|label)\.style_/.test(name);
const NAME_GROUPS = /^(shape|location|size|display|format|text|scale|xloc|yloc|extend|barmerge|order|position|font|currency|alert)$/;

/** Fixed names such as color.red, plot.style_columns or shape.triangleup. */
function constantOf(name) {
  if (name === "math.pi") return Math.PI;
  if (name === "math.e") return Math.E;
  const [group, key] = name.split(".");
  if (group === "color") return Object.hasOwn(COLORS, key ?? "") ? COLORS[key] : undefined;
  if (isStyle(name)) return key.slice(6);
  return key && NAME_GROUPS.test(group) ? key : undefined;
}

/** ta.ema and math.max are the same as ema and max. */
const bare = (name) => name.replace(/^(ta|math)\./, "");

/* ------------------------------------------------------------------ */
/* 4. Checking a script and collecting its settings and plots           */
/* ------------------------------------------------------------------ */

const PLOT_REST = ["editable", "show_last", "display", "format", "precision", "force_overlay"];
const OUTPUTS = {
  plot: ["series", "title", "color", "linewidth", "style", "trackprice", "histbase", "offset", "join", ...PLOT_REST],
  plotshape: ["series", "title", "style", "location", "color", "offset", "text", "textcolor", "editable", "size", ...PLOT_REST.slice(1)],
  plotchar: ["series", "title", "char", "location", "color", "offset", "text", "textcolor", "editable", "size", ...PLOT_REST.slice(1)],
  plotcandle: ["open", "high", "low", "close", "title", "color", "wickcolor", "editable", "show_last", "bordercolor", ...PLOT_REST.slice(2)],
  plotbar: ["open", "high", "low", "close", "title", "color", ...PLOT_REST],
  hline: ["price", "title", "color", "linestyle", "linewidth", "editable", "display"],
  bgcolor: ["color", "offset", "editable", "show_last", "title", "display", "force_overlay"],
  fill: ["plot1", "plot2", "color", "title", "editable", "show_last", "fillgaps", "display"],
};
/* fill() can also shade from one colour to another. Only the first of the two is used. */
const GRADIENT_FILL = ["plot1", "plot2", "top_value", "bottom_value", "color", "bottom_color", "title", "display", "fillgaps", "editable"];
const DRAWN_AS = { plotchar: "plotshape", plotbar: "plotcandle" };

const PLAIN = ["defval", "title", "tooltip", "inline", "group"];
const CHOICE = ["defval", "title", "options", "tooltip", "inline", "group"];
const NUMBER = ["defval", "title", "minval", "maxval", "step", "tooltip", "inline", "group"];
/* Every way to ask for a setting: its type, and the order of its values. */
const INPUTS = {
  input: [null, PLAIN], "input.int": ["int", NUMBER], "input.float": ["float", NUMBER], "input.price": ["float", PLAIN],
  "input.bool": ["bool", PLAIN], "input.source": ["source", PLAIN], "input.color": ["color", PLAIN],
  "input.string": ["text", CHOICE], "input.text_area": ["text", PLAIN], "input.session": ["text", CHOICE],
  "input.timeframe": ["timeframe", CHOICE],
};
const HEADERS = ["indicator", "study"];

/** For a node with indented lines under it: its own values, then each list of lines. Null for the rest. */
function partsOf(node) {
  switch (node.k) {
    case "if": return [[node.test], [node.then, node.otherwise]];
    case "switch": return [[node.subject, ...node.arms.map((arm) => arm.test)].filter(Boolean), node.arms.map((arm) => arm.body)];
    case "for": return [[node.from, node.to, node.by].filter(Boolean), [node.body]];
    case "each": return [[node.list], [node.body]];
    case "while": return [[node.test], [node.body]];
    default: return null;
  }
}

function childrenOf(node) {
  const block = partsOf(node);
  if (block) return [...block[0], ...block[1].flat()];
  switch (node.k) {
    case "set": case "do": case "neg": case "not": return [node.expr];
    case "put": return [node.base, node.expr];
    case "member": return [node.base];
    case "method": return [node.base, ...node.args, ...Object.values(node.named)];
    case "fn": return [...node.params.map((p) => p.fallback).filter(Boolean), ...node.body];
    case "type": return node.fields.map((f) => f.fallback).filter(Boolean);
    case "bin": return [node.left, node.right];
    case "cond": return [node.test, node.yes, node.no];
    case "past": return [node.base, node.offset];
    case "list": return node.items;
    case "call": return [...node.args, ...Object.values(node.named)];
    default: return [];
  }
}

/** True when working something out also draws or changes a list, so it may only happen when it's chosen. */
function hasEffects(node) {
  node.hasEffects ??=
    node.k === "method" || (node.k === "call" && !node.input && !FUNCTIONS[bare(node.name)]) || childrenOf(node).some(hasEffects);
  return node.hasEffects;
}

/** The closest known name to a typo, if one is close enough. */
function closest(name, names) {
  const distance = (a, b) => {
    let row = Array.from({ length: b.length + 1 }, (_, k) => k);
    for (let i = 1; i <= a.length; i++) {
      const nextRow = [i];
      for (let j = 1; j <= b.length; j++) {
        nextRow[j] = Math.min(row[j] + 1, nextRow[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      row = nextRow;
    }
    return row[b.length];
  };
  let best = null;
  let bestScore = Math.min(3, Math.ceil(name.length / 2));
  for (const candidate of names) {
    const score = distance(name.toLowerCase(), candidate.toLowerCase());
    if (score < bestScore) [best, bestScore] = [candidate, score];
  }
  return best;
}

const didYouMean = (name, names) => {
  const guess = closest(name, names);
  return guess ? `. Did you mean ${guess}?` : "";
};

function unknownName({ name, line }, known) {
  const fn = FUNCTIONS[bare(name)];
  if (Object.hasOwn(COLORS, name)) return new ScriptError(`Write colours as color.${name}`, line);
  if (fn && fn.isListed !== false) return new ScriptError(`${name} needs brackets: ${fn.signature}`, line);
  const hint = UNSUPPORTED_CALLS.find(([pattern]) => pattern.test(name));
  if (hint) return new ScriptError(`${name} isn't available: ${hint[1]}`, line);
  return new ScriptError(`Unknown name "${name}"${didYouMean(name, [...known, ...Object.keys(VARIABLES)])}`, line);
}

function unknownCall({ name, line }, functions) {
  const hint = UNSUPPORTED_CALLS.find(([pattern]) => pattern.test(name));
  if (hint) return new ScriptError(`${name}() isn't available: ${hint[1]}`, line);
  const names = [...functions.keys(), ...Object.keys(FUNCTIONS), ...Object.keys(GROUPED_FUNCTIONS), ...Object.keys(OUTPUTS), ...Object.keys(INPUTS)];
  return new ScriptError(`Unknown function "${name}()"${didYouMean(bare(name), names)}`, line);
}

/** The value of something that has to be fixed when the script loads, or undefined. */
function fixedValue(node, constants) {
  if (!node) return undefined;
  if (["num", "str", "bool", "color"].includes(node.k)) return node.v;
  if (node.k === "id") return constants?.get(node.name) ?? constantOf(node.name);
  if (node.k === "list") return node.items.map((item) => fixedValue(item, constants));
  if (node.k === "neg") {
    const value = fixedValue(node.expr, constants);
    return typeof value === "number" ? -value : undefined;
  }
  if (node.k === "call" && node.name.startsWith("color.") && FUNCTIONS[node.name]) {
    const fn = FUNCTIONS[node.name];
    const values = fn.params.map((p, k) => fixedValue(node.args[k] ?? node.named[p.name] ?? p.fallback, constants));
    return values.includes(undefined) ? undefined : fn.make()(0, ...values);
  }
  return undefined;
}

function readHeader(body) {
  const at = body.find((s) => s.k === "do" && s.expr.k === "call" && HEADERS.includes(s.expr.name));
  if (!at) {
    const strategy = body.find((s) => s.k === "do" && s.expr.k === "call" && s.expr.name === "strategy");
    if (strategy) throw unknownCall(strategy.expr, new Map());
    throw new ScriptError('Start with a name, like indicator("My indicator", overlay=true)', body[0]?.line ?? 1);
  }
  const { args, named, line } = at.expr;
  const option = (key, index) => fixedValue(named[key] ?? args[index]);
  const most = (key) => Math.min(500, Math.max(1, option(key) ?? 50));
  const title = option("title", 0);
  if (typeof title !== "string" || !title.trim()) {
    throw new ScriptError('Give the indicator a name in quotes, like indicator("My indicator")', line);
  }
  return {
    title: title.trim(),
    shortTitle: String(option("shorttitle", 1) ?? title).trim(),
    overlay: option("overlay", 2) === true,
    format: option("format", 3) === "volume" ? "volume" : "price",
    precision: option("precision", 4) ?? null,
    limits: { line: most("max_lines_count"), label: most("max_labels_count"), box: most("max_boxes_count") },
  };
}

/** A variable's name as words: swingsLengthInput becomes "Swings length". */
function readable(name) {
  const words = name.replace(/_/g, " ").replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/\s*\binput$/i, "").toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : "Setting";
}

function readInput(node, key, constants) {
  const { name, line, named } = node;
  const [fixedType, order] = INPUTS[name];
  const fixed = (arg) => fixedValue(arg, constants);
  const arg = (option) => named[option] ?? (order.includes(option) ? node.args[order.indexOf(option)] : undefined);
  let value = arg("defval");
  let title = arg("title");
  // Older scripts write input("Length", 14).
  if (name === "input" && value?.k === "str" && title && typeof fixed(title) !== "string") [value, title] = [title, value];
  if (!value) throw new ScriptError(`${name}() needs a starting value, like ${name}(14, "Length")`, line);

  const isSource = value.k === "id" && SOURCES.includes(value.name);
  const start = isSource ? value.name : fixed(value);
  const guess = () => {
    if (isSource) return "source";
    if (typeof start === "number") return (value.expr ?? value).float || !Number.isInteger(start) ? "float" : "int";
    if (typeof start === "string") return /^#[\da-f]{6}/i.test(start) ? "color" : "text";
    return typeof start === "boolean" ? "bool" : null;
  };
  const type = fixedType ?? guess();
  const wanted = { int: "number", float: "number", bool: "boolean" }[type] ?? "string";
  if (!type || typeof start !== wanted || (type === "source" && !isSource)) {
    throw new ScriptError(`The starting value of ${name}() has to be a fixed ${type ?? "value"}`, line);
  }
  const isNumber = type === "int" || type === "float";
  const text = fixed(title);
  return {
    key,
    type,
    label: text || readable(key),
    /** A setting without a name shares the line of the one before it. */
    isUnnamed: !text,
    group: fixed(arg("group")) ?? null,
    inline: fixed(arg("inline")) ?? null,
    tooltip: fixed(arg("tooltip")) ?? null,
    /** An expression that says whether the setting does anything, given the others. */
    active: named.active ?? null,
    default: start,
    min: isNumber ? fixed(arg("minval")) ?? null : null,
    max: isNumber ? fixed(arg("maxval")) ?? null : null,
    step: isNumber ? fixed(arg("step")) ?? (type === "int" ? 1 : "any") : null,
    options: isNumber ? null : fixed(arg("options")) ?? null,
    inLabel: isNumber && fixed(named.display) !== "none",
  };
}

/**
 * Reads list.push(x) and array.push(list, x) the same way, as something the list
 * does. Null when the call isn't of that kind.
 */
function asMethod({ name, args, named, line }, names, types) {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return null;
  const owner = name.slice(0, dot);
  const verb = name.slice(dot + 1);
  const isOwnValue = names.has(owner.split(".")[0]);
  const isCopy = verb === "copy" && (types.has(owner) || owner === "chart.point");
  const method = isCopy ? [[]] : methodFor(owner, verb);
  // Someone's variable can be called "line" too. Then line.delete() is about that variable.
  if (method && !(isOwnValue && args.length + Object.keys(named).length <= method[0].length)) {
    const { id = args[0], ...rest } = named;
    if (!id) throw new ScriptError(`${name}() needs to know which ${owner} to use`, line);
    return { k: "method", base: id, name: verb, args: named.id ? args : args.slice(1), named: rest };
  }
  return isOwnValue ? { k: "method", base: { k: "id", name: owner, line }, name: verb, args, named } : null;
}

function analyse(body) {
  const header = readHeader(body);
  const inputs = [];
  const outputs = [];
  const functions = new Map();
  const types = new Map(body.filter((s) => s.k === "type").map((s) => [s.name, s]));
  const fields = new Set([...POINT_FIELDS, ...[...types.values()].flatMap((type) => type.fields.map((f) => f.name))]);
  /** Top-level names with a fixed value, which settings can use for their defaults, options and groups. */
  const constants = new Map();
  const notes = new Set();
  /** Names that get a new value with := or += somewhere. */
  const changed = new Set();
  /** Names that ended with the block they were made in, with the line of that block. */
  const ended = new Map();
  let draws = false;

  const inputKey = (wanted) => {
    let key = wanted;
    for (let n = 2; inputs.some((x) => x.key === key); n++) key = `${wanted}_${n}`;
    return key;
  };

  const checkField = (name, line) => {
    if (!fields.has(name)) throw new ScriptError(`Nothing here has a field called "${name}"${didYouMean(name, fields)}`, line);
  };

  const checkName = (node, names) => {
    const { name, line } = node;
    if (names.has(name) || VARIABLES[bare(name)]) return;
    const [root, ...path] = name.split(".");
    if (path.length && names.has(root) && !isStyle(name)) path.forEach((field) => checkField(field, line));
    else if (ended.has(root)) {
      throw new ScriptError(`"${root}" only exists inside the block that starts on line ${ended.get(root)}. Create it before that block`, line);
    } else if (constantOf(name) === undefined) throw unknownName(node, names);
  };

  /** Checks a call. Returns false when what's inside it has been looked at already. */
  const checkCall = (node, at, owner) => {
    const { name, line, args, named } = node;
    const short = bare(name);
    if (functions.has(name) || HEADERS.includes(name)) return true;
    if (Object.hasOwn(INPUTS, name)) {
      const text = fixedValue(named.title ?? args[1], constants);
      const fallback = typeof text === "string" && text ? text.toLowerCase().replace(/\W+/g, "_") : "input";
      node.input = readInput(node, inputKey(owner ?? fallback), constants);
      inputs.push(node.input);
      if (named.active) check(named.active, at);
      return false;
    }
    if (Object.hasOwn(OUTPUTS, short)) {
      if (at.place !== "top") {
        const place = at.place === "block" ? "an if, loop or switch" : "a function";
        throw new ScriptError(`${short}() can't go inside ${place}. Use ${short}(condition ? value : na)`, line);
      }
      const options = short === "fill" ? [...OUTPUTS.fill, "top_color", ...GRADIENT_FILL] : OUTPUTS[short];
      if (!args.length && !(options[0] in named)) throw new ScriptError(`${short}() needs something to draw`, line);
      const wrong = Object.keys(named).find((key) => !options.includes(key));
      if (wrong) throw new ScriptError(`${short}() has no option called "${wrong}"${didYouMean(wrong, options)}`, line);
      node.output = outputs.length;
      outputs.push({ type: DRAWN_AS[short] ?? short, line });
      return true;
    }
    if (/^(line|label|box)\.new$/.test(name)) {
      draws = true;
      const options = drawingOptions(name.split(".")[0]);
      const wrong = Object.keys(named).find((key) => !options.has(key));
      if (wrong) throw new ScriptError(`${name}() has no option called "${wrong}"${didYouMean(wrong, options)}`, line);
      return true;
    }
    if (name === "request.security" || Object.hasOwn(GROUPED_FUNCTIONS, name) || FUNCTIONS[short]) return true;
    if (name.endsWith(".new") && types.has(name.slice(0, -4))) return true;
    const ignored = IGNORED.find(([pattern]) => pattern.test(name));
    if (ignored) {
      notes.add(ignored[1] ?? `${name}() is ignored`);
      return true;
    }
    const method = asMethod(node, at.names, types);
    if (!method) throw unknownCall(node, functions);
    Object.assign(node, method);
    check(node, at);
    return false;
  };

  /*
   * `at` says where a piece of script sits. `names` is all it can read, `outer`
   * is what could be read before the if or loop it's in, and `fromBlocks` holds
   * names first used inside one. `own` has those that end with the block: the
   * counter of a loop, and anything made with var.
   */
  const check = (node, at, owner) => {
    const { names, fromBlocks, place } = at;
    const { line } = node;
    const block = partsOf(node);
    if (block) {
      const [values, bodies] = block;
      for (const value of values) check(value, at);
      const own = new Set([node.index, node.name].filter((name) => name && !names.has(name)));
      for (const name of own) names.add(name);
      const inside = { ...at, place: "block", outer: new Set(names), own, inLoop: at.inLoop || ["for", "each", "while"].includes(node.k) };
      for (const statement of bodies.flat()) check(statement, inside);
      for (const name of own) {
        names.delete(name);
        ended.set(name, line);
      }
      return;
    }
    switch (node.k) {
      case "id":
        checkName(node, names);
        return;
      case "break": case "continue":
        if (!at.inLoop) throw new ScriptError(`${node.k} only works inside a loop`, line);
        return;
      case "fn": {
        if (place !== "top") throw new ScriptError("Functions can't be defined inside other blocks", line);
        if (functions.has(node.name)) throw new ScriptError(`There are two functions called ${node.name}(). Rename one of them`, line);
        functions.set(node.name, node);
        for (const { fallback } of node.params) if (fallback) check(fallback, at);
        const inside = { names: new Set([...names, ...node.params.map((p) => p.name)]), fromBlocks: new Set(), place: "function", outer: null, inLoop: false };
        for (const statement of node.body) check(statement, inside);
        return;
      }
      case "set": {
        for (const name of node.names) {
          if (node.op !== "=") {
            if (!names.has(name)) throw new ScriptError(`"${name}" doesn't exist yet. Create it first with ${name} = ...`, line);
            changed.add(name);
          } else if (place !== "block") {
            fromBlocks.delete(name);
          } else if (!at.outer.has(name)) {
            (node.persist ? at.own : fromBlocks).add(name);
          } else if (!fromBlocks.has(name)) {
            notes.add(`Line ${line} makes a second "${name}". To change the first one, write ${name} := instead`);
          }
          names.add(name);
        }
        check(node.expr, at, node.names[0]);
        const value = place === "top" && node.op === "=" && !node.tuple ? fixedValue(node.expr, constants) : undefined;
        if (value !== undefined) constants.set(node.names[0], value);
        return;
      }
      case "put": case "member":
        checkField(node.name, line);
        break;
      case "method":
        if (!functions.has(node.name) && !isMethodName(node.name) && !TABLE_METHODS.test(node.name)) {
          throw new ScriptError(`There's no .${node.name}() here${didYouMean(node.name, [...functions.keys(), ...LIST_METHOD_NAMES])}`, line);
        }
        break;
      case "call":
        if (!checkCall(node, at, owner)) return;
        break;
      default:
    }
    for (const child of childrenOf(node)) check(child, at);
  };

  const top = { names: new Set(), fromBlocks: new Set(), place: "top", outer: null, inLoop: false };
  for (const statement of body) check(statement, top);

  if (!outputs.length && !draws) throw new ScriptError("Nothing to draw yet. Add a line like plot(ema(close, 21))", body[body.length - 1].line);
  if (!header.overlay && !outputs.some((o) => o.type === "plot")) {
    throw new ScriptError("A separate panel needs at least one plot(). To draw on the price chart, add overlay=true to indicator()", 1);
  }
  return { header, inputs, outputs, functions, types, changed, notes: [...notes] };
}

/* ------------------------------------------------------------------ */
/* 5. Running a script                                                 */
/* ------------------------------------------------------------------ */

/** How many times its length an average needs before the candles it started from stop mattering. */
const SETTLES = { ema: 3, macd: 3, kc: 3, rma: 5, rsi: 5, atr: 5, dmi: 5, supertrend: 5 };

/** Turns of all loops together before a script is stopped, so a mistake can't freeze the page. */
const LOOP_LIMIT = 5_000_000;

/*
 * A "reader" is what an expression becomes: give it a bar, get the value there.
 * One marked isFixed gives the same value on every bar. Whatever is built only
 * from those is worked out once, and a choice that depends on them is settled
 * before the first bar. In a script with many settings that's most of the work.
 */
const always = (value) => Object.assign(() => value, { isFixed: true });
const NOTHING = always(NaN);
const mapped = (read, work) => (read.isFixed ? always(work(read(0))) : (i) => work(read(i)));

/** Variables that change are stored as one value per bar, so x[1] is just the previous entry. */
class Scope {
  constructor(parent = null, isBlock = false) {
    this.parent = parent;
    this.values = new Map();
    /** Readers of variables that keep the value they start with. */
    this.settled = new Map();
    /** The function or script this is part of. An if or loop has its own scope inside that one. */
    this.owner = isBlock ? parent.owner : this;
    this.fromBlocks = new Set();
    /** What a function was called with, by the name of each value. */
    this.given = new Map();
  }
  home(name) {
    return this.values.has(name) || this.settled.has(name) ? this : (this.parent?.home(name) ?? null);
  }
  /** The stored values of a variable, or null when it has none. */
  find(name) {
    return this.home(name)?.values.get(name) ?? null;
  }
  read(name) {
    const home = this.home(name);
    if (!home) return null;
    if (home.settled.has(name)) return home.settled.get(name);
    const values = home.values.get(name);
    return (i) => values[i] ?? NaN;
  }
  add(name) {
    this.settled.delete(name);
    this.values.set(name, []);
    return this.values.get(name);
  }
  settle(name, reader) {
    this.values.delete(name);
    this.settled.set(name, reader);
  }
  /**
   * Makes room for a new variable. One made inside an if or loop can still be
   * read after it, unless there was already a variable with that name outside.
   */
  create(name, isOwn = false) {
    if (this.values.has(name)) return this.values.get(name);
    const { owner } = this;
    if (owner === this || isOwn) return this.add(name);
    if (owner.fromBlocks.has(name)) return owner.values.get(name) ?? owner.add(name);
    if (this.home(name)) return this.add(name);
    owner.fromBlocks.add(name);
    return owner.add(name);
  }
}

const OPERATORS = {
  "+": (a, b) => (typeof a === "string" || typeof b === "string" ? `${a}${b}` : num(a) + num(b)),
  "-": (a, b) => num(a) - num(b),
  "*": (a, b) => num(a) * num(b),
  "/": (a, b) => (num(b) === 0 ? NaN : num(a) / num(b)),
  "%": (a, b) => num(a) % num(b),
  "<": (a, b) => num(a) < num(b),
  "<=": (a, b) => num(a) <= num(b),
  ">": (a, b) => num(a) > num(b),
  ">=": (a, b) => num(a) >= num(b),
  "==": (a, b) => (typeof a === "string" ? a === b : num(a) === num(b)),
  "!=": (a, b) => (isNa(a) || isNa(b) ? false : typeof a === "string" ? a !== b : num(a) !== num(b)),
  and: (a, b) => truthy(a) && truthy(b),
  or: (a, b) => truthy(a) || truthy(b),
};

/** One field of an object, or a clear error when there's no object to read. */
function fieldOf(target, name, line) {
  const value = target instanceof Item ? target.fields[name] : undefined;
  if (value === undefined) noField(target, name, line);
  return value;
}
function noField(target, name, line) {
  throw new ScriptError(target instanceof Item ? `${target.type} has no field called ${name}` : `This is na here, so it has no ${name}`, line);
}

/** Runs lines in order and gives the last one's value, stopping early at break or continue. */
function block(statements, scope, run) {
  const steps = statements.map((s) => statement(s, scope, run)).filter((step, k) => !step.isFixed || k === statements.length - 1);
  if (steps.length < 2) return steps[0] ?? NOTHING;
  return (i) => {
    let result = NaN;
    for (const step of steps) {
      result = step(i);
      if (run.jump) break;
    }
    return result;
  };
}

/** Builds the reader for an expression. */
function expression(node, scope, run) {
  switch (node.k) {
    case "num": case "str": case "bool": case "color":
      return always(node.v);
    case "na":
      return NOTHING;
    case "id":
      return nameExpression(node, scope, run);
    case "member": {
      const base = expression(node.base, scope, run);
      return (i) => fieldOf(base(i), node.name, node.line);
    }
    case "neg":
      return mapped(expression(node.expr, scope, run), (x) => -num(x));
    case "not":
      return mapped(expression(node.expr, scope, run), (x) => !truthy(x));
    case "bin":
      return binaryExpression(node, scope, run);
    case "cond": {
      const test = expression(node.test, scope, run);
      if (test.isFixed) return expression(truthy(test(0)) ? node.yes : node.no, scope, run);
      const yes = expression(node.yes, scope, run);
      const no = expression(node.no, scope, run);
      if (hasEffects(node)) return (i) => (truthy(test(i)) ? yes(i) : no(i));
      // Otherwise both sides always run, so an average inside either one never misses a bar.
      return (i) => {
        const chosen = truthy(test(i));
        const a = yes(i);
        const b = no(i);
        return chosen ? a : b;
      };
    }
    case "past":
      return pastExpression(node, scope, run);
    case "list": {
      const items = node.items.map((item) => expression(item, scope, run));
      return (i) => items.map((item) => item(i));
    }
    case "if": {
      const test = expression(node.test, scope, run);
      if (test.isFixed) return block(truthy(test(0)) ? node.then : node.otherwise, new Scope(scope, true), run);
      const then = block(node.then, new Scope(scope, true), run);
      const otherwise = block(node.otherwise, new Scope(scope, true), run);
      return (i) => (truthy(test(i)) ? then(i) : otherwise(i));
    }
    case "switch":
      return switchExpression(node, scope, run);
    case "for": case "each": case "while":
      return loopExpression(node, scope, run);
    case "method":
      return methodExpression(node, scope, run);
    default:
      return callExpression(node, scope, run);
  }
}

function binaryExpression(node, scope, run) {
  const { op } = node;
  const apply = OPERATORS[op];
  const left = expression(node.left, scope, run);
  const right = expression(node.right, scope, run);
  if (left.isFixed && right.isFixed) return always(apply(left(0), right(0)));
  if ((op === "and" || op === "or") && !hasEffects(node)) {
    const decides = (side) => side.isFixed && truthy(side(0)) === (op === "or");
    if (decides(left) || decides(right)) return always(op === "or");
  }
  return (i) => apply(left(i), right(i));
}

function nameExpression({ name, line }, scope, run) {
  const own = scope.read(name);
  if (own) return own;
  const builtIn = VARIABLES[bare(name)];
  if (builtIn) {
    const values = run.bars.series(bare(name), builtIn.make);
    return (i) => values[i];
  }
  const [root, field, ...rest] = name.split(".");
  const holder = field && !isStyle(name) ? scope.read(root) : null;
  if (holder && !rest.length) return (i) => fieldOf(holder(i), field, line);
  if (holder) return (i) => rest.reduce((value, next) => fieldOf(value, next, line), fieldOf(holder(i), field, line));
  return always(constantOf(name) ?? NaN);
}

function pastExpression({ base, offset, line }, scope, run) {
  const distance = mapped(expression(offset, scope, run), (x) => Math.round(num(x)));
  const back = (i) => {
    const bars = distance(i);
    if (bars < 0) throw new ScriptError("Future bars can't be read. Use 0 or more inside [ ]", line);
    return i - bars;
  };
  const own = base.k === "id" ? scope.home(base.name) : null;
  const builtIn = base.k === "id" && !own ? VARIABLES[bare(base.name)] : null;
  const history = own?.values.get(base.name) ?? (builtIn && run.bars.series(bare(base.name), builtIn.make));
  if (history) return (i) => history[back(i)] ?? NaN;
  const value = expression(base, scope, run);
  if (own || value.isFixed) return (i) => (back(i) >= 0 ? value(i) : NaN);
  const seen = [];
  return (i) => {
    seen[i] = value(i);
    return seen[back(i)] ?? NaN;
  };
}

function switchExpression(node, scope, run) {
  const subject = node.subject && expression(node.subject, scope, run);
  const arms = node.arms.map(({ test, body }) => ({
    test: test && expression(test, scope, run),
    result: block(body, new Scope(scope, true), run),
    // Plain values run on every bar, so an average inside one never misses a bar.
    alwaysRuns: body.length === 1 && body[0].k === "do" && !hasEffects(body[0]),
  }));
  return (i) => {
    const wanted = subject?.(i);
    let result = NaN;
    let isDone = false;
    for (const arm of arms) {
      const found = arm.test?.(i);
      const isMatch = !arm.test || (subject ? OPERATORS["=="](wanted, found) : truthy(found));
      const isChosen = isMatch && !isDone;
      if (!isChosen && !arm.alwaysRuns) continue;
      const value = arm.result(i);
      if (isChosen) {
        result = value;
        isDone = true;
      }
    }
    return result;
  };
}

function loopExpression(node, scope, run) {
  const { line } = node;
  const inner = new Scope(scope, true);
  const values = partsOf(node)[0].map((value) => expression(value, node.k === "while" ? inner : scope, run));
  const counter = node.name && inner.create(node.name, true);
  const index = node.index && inner.create(node.index, true);
  const body = block(node.body, inner, run);
  let result = NaN;

  /** Goes round once. False when it's time to stop. */
  const turn = (i) => {
    run.shared.turns += 1;
    if (run.shared.turns > LOOP_LIMIT) throw new ScriptError("This loop goes round too many times", line);
    result = body(i);
    const isOver = run.jump === "break";
    run.jump = null;
    return !isOver;
  };

  if (node.k === "while") {
    return (i) => {
      result = NaN;
      while (truthy(values[0](i)) && turn(i));
      return result;
    };
  }
  if (node.k === "each") {
    return (i) => {
      result = NaN;
      const list = values[0](i);
      if (!(list instanceof List)) throw new ScriptError("for ... in needs a list", line);
      // The size is read again on every turn. TradingView does the same, so removing
      // the current item skips the one after it.
      for (let k = 0; k < list.items.length; k++) {
        if (index) index[i] = k;
        counter[i] = list.items[k];
        if (!turn(i)) break;
      }
      return result;
    };
  }
  return (i) => {
    result = NaN;
    const [from, to, by = 1] = values.map((value) => num(value(i)));
    const size = Math.abs(by);
    if (size === 0) throw new ScriptError("The step after by can't be 0", line);
    const step = from <= to ? size : -size;
    for (let x = from; step > 0 ? x <= to : x >= to; x += step) {
      counter[i] = x;
      if (!turn(i)) break;
    }
    return result;
  };
}

/* ---------------- calls ---------------- */

function callExpression(node, scope, run) {
  const { name, line } = node;
  if (node.input) return inputExpression(node.input, run);
  if (node.output !== undefined) return outputExpression(node, scope, run);
  const own = run.functions.get(name);
  if (own) return ownFunction(own, node, scope, run);
  if (name === "request.security") return securityExpression(node, scope, run);
  if (/^(line|label|box)\.new$/.test(name)) return drawingExpression(node, scope, run);
  if (Object.hasOwn(GROUPED_FUNCTIONS, name)) return groupedExpression(node, scope, run);
  const type = name.endsWith(".new") && run.types.get(name.slice(0, -4));
  if (type) return itemExpression(type, node, scope, run);
  const fn = FUNCTIONS[bare(name)];
  if (!fn) return NOTHING; // the header line, or an ignored call

  const values = bindValues(node, fn, scope, run);
  fn.params.forEach((p, k) => {
    if (p.mark !== "#" || !values[k].isFixed) return;
    run.shared.wantsBars = Math.max(run.shared.wantsBars, values[k](0) * (SETTLES[fn.name] ?? 2));
  });
  const step = fn.make(run.bars, line);
  if (fn.make.isPure && values.every((value) => value.isFixed)) return always(step(0, ...values.map((value) => value(0))));
  const lengths = fn.params.flatMap((p, k) => (p.mark === "#" && !values[k].isFixed ? [k] : []));
  if (!lengths.length) {
    const [a, b, c] = values;
    if (values.length === 1) return (i) => step(i, a(i));
    if (values.length === 2) return (i) => step(i, a(i), b(i));
    if (values.length === 3) return (i) => step(i, a(i), b(i), c(i));
  }
  return (i) => {
    const now = values.map((value) => value(i));
    if (lengths.some((k) => Number.isNaN(now[k]))) return NaN;
    return step(i, ...now);
  };
}

function bindValues(node, fn, scope, run) {
  const { line, named } = node;
  if (fn.variadic) {
    if (node.args.length < 2) throw new ScriptError(`${fn.name}() needs two or more values`, line);
    return node.args.map((arg) => mapped(expression(arg, scope, run), num));
  }
  let given = node.args;
  const required = fn.params.filter((p) => !p.fallback).length;
  if (fn.implicit && given.length + Object.keys(named).length < required && !named.source) {
    given = [{ k: "id", name: fn.implicit, line }, ...given];
  }
  if (given.length > fn.params.length) throw new ScriptError(`Too many values. It's ${fn.signature}`, line);
  const wrong = Object.keys(named).find((key) => !fn.params.some((p) => p.name === key));
  if (wrong) throw new ScriptError(`${fn.name}() has no "${wrong}". It's ${fn.signature}`, line);

  return fn.params.map((param, k) => {
    const arg = given[k] ?? named[param.name] ?? param.fallback;
    if (!arg) throw new ScriptError(`${fn.name}() is missing ${param.name}. It's ${fn.signature}`, line);
    const value = expression(arg, scope, run);
    if (param.mark === "~") return value;
    if (param.mark === "?") return mapped(value, truthy);
    if (param.mark !== "#") return mapped(value, num);
    if (value.isFixed && num(value(0)) >= 1) return always(Math.floor(num(value(0))));
    return (i) => {
      const n = num(value(i));
      if (n < 1) throw new ScriptError(`${fn.name}() needs ${param.name} to be 1 or more`, line);
      return Math.floor(n);
    };
  });
}

/** Puts named values where they belong among `names`, and refuses any that don't fit. */
function arrange(label, names, { args, named, line }) {
  const values = [...args];
  for (const [key, arg] of Object.entries(named)) {
    // With a single value there's no doubt which one is meant.
    const place = names.length === 1 ? 0 : names.indexOf(key);
    if (place < 0) throw new ScriptError(`${label}() has no "${key}"`, line);
    values[place] = arg;
  }
  if (values.length > names.length) throw new ScriptError(`${label}() takes ${names.length} value${names.length === 1 ? "" : "s"}`, line);
  return values;
}

/** Readers for values given to a function in objects.js, where a missing one is undefined. */
const readAll = (args, scope, run) => Array.from(args, (arg) => (arg ? expression(arg, scope, run) : always(undefined)));

function ownFunction(fn, node, scope, run) {
  if (run.depth > 30) throw new ScriptError(`${fn.name}() calls itself, which isn't supported`, node.line);
  const given = arrange(fn.name, fn.params.map((p) => p.name), node);
  const local = new Scope(run.scope);
  const changing = [];
  fn.params.forEach(({ name, fallback }, k) => {
    const arg = given[k] ?? fallback;
    if (!arg) throw new ScriptError(`${fn.name}() is missing ${name}`, node.line);
    const value = expression(arg, scope, run);
    local.given.set(name, { node: arg, scope });
    if (value.isFixed && !run.changed.has(name)) local.settle(name, value);
    else changing.push([local.create(name), value]);
  });
  run.depth += 1;
  const body = block(fn.body, local, run);
  run.depth -= 1;
  if (!changing.length) return body;
  return (i) => {
    for (const [target, value] of changing) target[i] = value(i);
    return body(i);
  };
}

function groupedExpression(node, scope, run) {
  const { line, name } = node;
  const { shared } = run;
  const [names, work] = GROUPED_FUNCTIONS[name];
  const values = readAll(names ? arrange(name, names, node) : [...node.args, ...Object.values(node.named)], scope, run);
  const context = { bars: run.bars, i: 0 };
  return (i) => {
    shared.line = line;
    context.i = i;
    return work(values.map((value) => value(i)), context);
  };
}

function drawingExpression(node, scope, run) {
  const kind = node.name.split(".")[0];
  const values = node.args.map((arg) => expression(arg, scope, run));
  const named = Object.entries(node.named).map(([key, arg]) => [key, expression(arg, scope, run)]);
  return (i) => {
    const drawing = createDrawing(kind, values.map((value) => value(i)), Object.fromEntries(named.map(([key, value]) => [key, value(i)])));
    run.drawings.push(drawing);
    return drawing;
  };
}

/** pivot.new(...): an object of one of the script's own types. */
function itemExpression(type, node, scope, run) {
  const given = arrange(node.name, type.fields.map((f) => f.name), node);
  const reads = type.fields.map((field, k) => {
    if (given[k]) return [field.name, expression(given[k], scope, run)];
    return [field.name, field.fallback ? expression(field.fallback, run.scope, run) : NOTHING];
  });
  return (i) => {
    const fields = {};
    for (const [name, read] of reads) fields[name] = read(i) ?? NaN;
    return new Item(type.name, fields);
  };
}

/** list.push(x), box.set_right(x), or the script's own function written after its first value. */
function methodExpression(node, scope, run) {
  const { name, line } = node;
  const own = run.functions.get(name);
  const ownCall = own && ownFunction(own, { ...node, args: [node.base, ...node.args] }, scope, run);
  if (ownCall && !isMethodName(name)) return ownCall;

  const target = expression(node.base, scope, run);
  const { shared } = run;
  let kind;
  let method;
  let values;
  return (i) => {
    const value = target(i);
    const found = kindOf(value);
    if (found !== kind || !method) {
      kind = found;
      method = methodFor(kind, name);
      values = method && readAll(arrange(name, method[0], node), scope, run);
    }
    if (method) {
      const now = values.map((read) => read(i));
      shared.line = line;
      const result = method[1](value, ...now);
      if (name === "copy" && result instanceof Drawing) run.drawings.push(result);
      return result ?? NaN;
    }
    if (ownCall) return ownCall(i);
    // Deleting or moving a drawing that isn't there does nothing, as on TradingView.
    if (kind === null && !LIST_METHOD_NAMES.includes(name)) return NaN;
    throw new ScriptError(kind === null ? "This list is na. Create it first, with array.new<float>()" : `.${name}() doesn't work on this`, line);
  };
}

function inputExpression(input, run) {
  const value = resolveInput(input, run.inputs[input.key]);
  if (input.type !== "source") return always(value);
  const values = run.bars.series(value, VARIABLES[value].make);
  return (i) => values[i];
}

function outputExpression(node, scope, run) {
  const name = bare(node.name);
  const slot = run.slots[node.output];
  const params = name === "fill" && node.args.length > 4 ? GRADIENT_FILL : OUTPUTS[name];
  const reads = {};
  node.args.forEach((arg, k) => (reads[params[k]] = expression(arg, scope, run)));
  for (const [key, arg] of Object.entries(node.named)) reads[key] = expression(arg, scope, run);
  if (slot.type === "plotcandle") {
    // Scripts turn these candles off by giving na, usually because of a setting.
    if (reads.open?.isFixed && isNa(reads.open(0))) return NOTHING;
    const all = Object.entries(reads);
    return (i) => {
      slot.values[i] = Object.fromEntries(all.map(([key, read]) => [key, read(i)]));
      return node.output;
    };
  }
  if (slot.type === "bgcolor" || slot.type === "fill") {
    const { top_color: topColor, color = topColor ?? NOTHING, ...rest } = reads;
    const others = Object.entries(rest);
    return (i) => {
      slot.colors[i] = color(i);
      for (const [key, read] of others) slot.options[key] = read(i);
      return node.output;
    };
  }
  const { [params[0]]: series, color, ...rest } = reads;
  const others = Object.entries(rest);
  return (i) => {
    const value = series(i);
    slot.values[i] = slot.type === "plotshape" ? truthy(value) : num(value);
    if (color) slot.colors[i] = color(i);
    for (const [key, read] of others) slot.options[key] = read(i);
    return node.output;
  };
}

/* ---------------- request.security() ---------------- */

const SECURITY_VALUES = ["symbol", "timeframe", "expression", "gaps", "lookahead", "ignore_invalid_symbol", "currency", "calc_bars_count"];

/** Works out an expression on this symbol's larger candles, and reads it from this chart's bars. */
function securityExpression(node, scope, run) {
  const { line } = node;
  const [symbolNode, timeframeNode, valueNode, , lookaheadNode] = arrange("request.security", SECURITY_VALUES, node);
  if (!symbolNode || !timeframeNode || !valueNode) {
    throw new ScriptError('request.security() needs a symbol, a timeframe and a value, like request.security(syminfo.tickerid, "D", close)', line);
  }
  const symbol = expression(symbolNode, scope, run);
  const timeframe = expression(timeframeNode, scope, run);
  const lookahead = lookaheadNode ? expression(lookaheadNode, scope, run) : NOTHING;
  const here = expression(valueNode, scope, run);
  const { bars, shared } = run;

  const open = (i) => {
    if (symbol(i) !== OWN_SYMBOL) throw new ScriptError("request.security() only reads this chart's own symbol. Use syminfo.tickerid", line);
    const text = String(timeframe(i));
    const higher = bars.higher(text, line);
    if (!higher) return here;
    if (timeframeSeconds(text) >= DAY && bars.seconds !== DAY && !bars.daily) shared.wantsDaily = true;
    const values = valuesOn(higher.bars, valueNode, scope, run);
    const isAhead = lookahead(i) === "lookahead_on";
    const { at } = higher;
    return (k) => {
      // Without lookahead, a larger candle's value only arrives once that candle has closed.
      const isClosing = k === bars.n - 1 || at[k + 1] > at[k];
      return values[isAhead || isClosing ? at[k] : at[k] - 1] ?? NaN;
    };
  };
  let read = null;
  return (i) => (read ??= open(i))(i);
}

/** An expression's value on every one of another set of bars. */
function valuesOn(bars, node, scope, run) {
  const target = withoutParams(node, scope);
  const inner = { ...run, bars, scope: new Scope(), drawings: [], slots: emptySlots(run.outputs) };
  const steps = neededFor(target, run).map((s) => statement(s, inner.scope, inner));
  const value = expression(target, inner.scope, inner);
  return Array.from({ length: bars.n }, (_, k) => {
    for (const step of steps) step(k);
    return value(k);
  });
}

/** Swaps a function's own values for what it was called with, since they mean nothing on other bars. */
function withoutParams(node, scope) {
  const swap = (part) => {
    if (Array.isArray(part)) return part.map(swap);
    if (part === null || typeof part !== "object") return part;
    if (part.k === "id") {
      const home = scope.home(part.name.split(".")[0]);
      if (home?.parent) {
        const given = home.given.get(part.name);
        if (!given) throw new ScriptError(`request.security() can't use ${part.name}, because it's made inside a function or block. Make it outside first`, part.line);
        return withoutParams(given.node, given.scope);
      }
    }
    return Object.fromEntries(Object.entries(part).map(([key, value]) => [key, swap(value)]));
  };
  return swap(node);
}

/** The script's top-level lines that decide the value of an expression, in order. */
function neededFor(node, { body, functions }) {
  const names = new Set();
  const read = (part) => {
    if (part.k === "id") names.add(part.name.split(".")[0]);
    const called = part.k === "call" && functions.get(part.name);
    if (called && !names.has(called)) {
      names.add(called);
      called.body.forEach(read);
    }
    childrenOf(part).forEach(read);
  };
  const rootOf = (part) => (part.k === "id" ? part.name.split(".")[0] : part.base && rootOf(part.base));
  const changes = (part) =>
    (part.k === "set" && part.names.some((name) => names.has(name))) ||
    ((part.k === "put" || part.k === "method") && names.has(rootOf(part.base))) ||
    (part.k === "call" && Boolean(functions.get(part.name)?.body.some(changes))) ||
    childrenOf(part).some(changes);

  read(node);
  const kept = new Set();
  let size;
  do {
    size = kept.size;
    for (const s of body) {
      if (s.k === "fn" || kept.has(s) || !changes(s)) continue;
      kept.add(s);
      read(s);
    }
  } while (kept.size > size);
  return body.filter((s) => kept.has(s));
}

/* ---------------- statements ---------------- */

function statement(node, scope, run) {
  switch (node.k) {
    case "fn": case "type":
      return NOTHING;
    case "do":
      return expression(node.expr, scope, run);
    case "set":
      return setStatement(node, scope, run);
    case "put":
      return putStatement(node, scope, run);
    case "break": case "continue":
      return () => {
        run.jump = node.k;
        return NaN;
      };
    default:
      return expression(node, scope, run);
  }
}

function setStatement(node, scope, run) {
  const { names, op, persist, line } = node;
  const createAll = () => names.map((name) => scope.create(name, persist));
  // When nothing else has this name, x = nz(x[1]) + 1 is about the new variable's own past.
  if (op === "=" && !names.some((name) => scope.home(name))) createAll();
  const value = expression(node.expr, scope, run);

  if (node.tuple) {
    const targets = createAll();
    return (i) => {
      const parts = value(i);
      if (Array.isArray(parts) ? parts.length !== targets.length : !isNa(parts)) {
        const count = Array.isArray(parts) ? parts.length : 1;
        throw new ScriptError(`This gives ${count} value${count === 1 ? "" : "s"}, but there are ${targets.length} names in [ ]`, line);
      }
      targets.forEach((target, k) => (target[i] = Array.isArray(parts) ? parts[k] : NaN));
      return parts;
    };
  }

  const [name] = names;
  const single = (next) => {
    if (Array.isArray(next)) throw new ScriptError(`This gives ${next.length} values. Name them all, like [a, b] = ...`, line);
    return next ?? NaN;
  };
  if (op === "=" && !run.changed.has(name)) {
    if (value.isFixed && (persist || scope.owner === scope)) {
      scope.settle(name, value);
      return value;
    }
    if (persist) {
      let kept;
      scope.settle(name, () => kept ?? NaN);
      return (i) => (kept ??= single(value(i)));
    }
  }

  const target = op === "=" ? createAll()[0] : (scope.find(name) ?? scope.create(name));
  if (persist) {
    let last = -1;
    return (i) => {
      const next = last < 0 ? single(value(i)) : target[last];
      last = i;
      return (target[i] = next);
    };
  }
  if (op === "=" || op === ":=") return (i) => (target[i] = single(value(i)));
  const apply = OPERATORS[op[0]];
  return (i) => (target[i] = apply(target[i], value(i)));
}

function putStatement({ base, name, op, expr, line }, scope, run) {
  const target = expression(base, scope, run);
  const value = expression(expr, scope, run);
  const apply = op === ":=" ? null : OPERATORS[op[0]];
  return (i) => {
    const next = value(i) ?? NaN;
    const object = target(i);
    if (!(object instanceof Item) || object.fields[name] === undefined) noField(object, name, line);
    return (object.fields[name] = apply ? apply(object.fields[name], next) : next);
  };
}

/** What the "Timeframe" setting offers. "" is the chart's own. */
export const TIMEFRAMES = ["", "1", "2", "3", "5", "15", "30", "60", "240", "D", "W", "M"];

/** A setting's value: what the user chose if it is usable, otherwise the default. */
export function resolveInput(input, given) {
  const { type } = input;
  if (given === undefined || given === null) return input.default;
  if (type === "int" || type === "float") {
    let n = Number(given);
    if (!Number.isFinite(n)) return input.default;
    if (type === "int") n = Math.round(n);
    if (input.min !== null) n = Math.max(input.min, n);
    if (input.max !== null) n = Math.min(input.max, n);
    return n;
  }
  if (type === "bool") return given === true;
  if (type === "source") return SOURCES.includes(given) ? given : input.default;
  if (type === "timeframe") return TIMEFRAMES.includes(given) ? given : input.default;
  if (type === "color") return /^#[\da-f]{6}([\da-f]{2})?$/i.test(given) ? given : input.default;
  return !input.options || input.options.includes(given) ? String(given) : input.default;
}

/* ---------------- results ---------------- */

const KINDS = {
  line: "line", linebr: "line", stepline: "step", steplinebr: "step", stepline_diamond: "step", area: "area", areabr: "area",
  histogram: "histogram", columns: "histogram", circles: "points", cross: "points",
};

const emptySlots = (outputs) => outputs.map((o) => ({ ...o, values: [], colors: [], options: {} }));

function readPlot(slot, index, header) {
  const { options, values } = slot;
  const colors = slot.colors.map((c) => (typeof c === "string" ? c : null));
  const lastColor = colors.findLast((c) => c !== null) ?? PALETTE[index % PALETTE.length];
  const style = options.style ?? "line";
  if (!Object.hasOwn(KINDS, style)) throw new ScriptError(`Unknown plot style "${style}"`, slot.line);
  return {
    title: typeof options.title === "string" && options.title ? options.title : header.shortTitle,
    kind: KINDS[style],
    gaps: style.endsWith("br"),
    width: Math.min(4, Math.max(1, Math.round(options.linewidth ?? 1))),
    offset: Math.round(options.offset ?? 0),
    hidden: options.display === "none",
    values: values.map((v) => (Number.isFinite(v) ? v : NaN)),
    color: lastColor,
    /** One colour per bar, or null when the whole line shares `color`. */
    colors: colors.length && colors.some((c) => c !== lastColor) ? colors : null,
  };
}

function readShape(slot) {
  const { options, values } = slot;
  const style = String(options.style ?? "circle");
  const isUp = /up$/.test(style);
  const isDown = /down$/.test(style);
  const place = options.location ?? (isUp ? "belowbar" : "abovebar");
  return {
    title: options.title ?? "",
    shape: isUp ? "arrowUp" : isDown ? "arrowDown" : style === "square" ? "square" : "circle",
    position: /below|bottom/.test(place) ? "belowBar" : place === "absolute" ? "inBar" : "aboveBar",
    text: typeof options.text === "string" ? options.text : typeof options.char === "string" ? options.char : "",
    color: slot.colors.findLast((c) => typeof c === "string") ?? (isDown ? "#ef5350" : "#26a69a"),
    bars: options.display === "none" ? [] : values.flatMap((yes, i) => (yes ? [i] : [])),
  };
}

/** plotcandle(): one candle per bar, or null where nothing is drawn. */
function readCandles({ values }) {
  return values.map(({ open, high, low, close, color, wickcolor, bordercolor, display }) => {
    if (display === "none" || ![open, high, low, close].every(Number.isFinite)) return null;
    const body = typeof color === "string" ? color : close >= open ? "#26a69a" : "#ef5350";
    const orBody = (other) => (typeof other === "string" ? other : body);
    return { open, high, low, close, color: body, wickColor: orBody(wickcolor), borderColor: orBody(bordercolor) };
  });
}

const colorOrNull = (color) => (typeof color === "string" ? color : null);

/** bgcolor(): one colour per bar for the whole height of the chart, or null. */
const readBackground = ({ colors, options }) => ({ colors: colors.map(colorOrNull), offset: Math.round(options.offset ?? 0) });

/** fill(): the values of the two lines it sits between, and one colour per bar. */
function readFill({ colors, options }, slots) {
  const [top, bottom] = [slots[options.plot1], slots[options.plot2]];
  if (!top || !bottom) return { top: [], bottom: [], colors: [], offset: 0 };
  return { top: top.values, bottom: bottom.values, colors: colors.map(colorOrNull), offset: Math.round(top.options.offset ?? 0) };
}

/** The smallest step between candles, for when nobody says how long they are. */
const candleSeconds = (candles) => {
  const steps = candles.slice(1).map((c, k) => c.time - candles[k].time);
  return steps.length ? steps.reduce((least, step) => Math.min(least, step)) : 60;
};

function sampleCandles() {
  return Array.from({ length: 160 }, (_, i) => {
    const middle = 100 + 10 * Math.sin(i / 9) + i / 20;
    const close = middle + Math.cos(i);
    return { time: i * 1800, open: middle, high: Math.max(middle, close) + 1, low: Math.min(middle, close) - 1, close, volume: 100 + (i % 7) };
  });
}

/**
 * Checks a script and gets it ready to run. Throws a ScriptError with a line
 * number when something is wrong.
 */
export function compile(source) {
  const body = parseProgram(source);
  if (!body.length) throw new ScriptError('Start with a name, like indicator("My indicator", overlay=true)');
  const { header, inputs, notes, ...script } = analyse(body);
  const { outputs } = script;

  const newState = (bars, inputValues) => ({
    ...script, body, bars, inputs: inputValues, scope: new Scope(), slots: emptySlots(outputs), drawings: [], depth: 0, jump: null,
    shared: { turns: 0, wantsDaily: false, wantsBars: 0, line: 1 },
  });

  /** The keys of settings that change nothing right now, because of how another one is set. */
  const inactive = (inputValues = {}) => {
    if (!inputs.some((input) => input.active)) return new Set();
    const state = newState(new Bars([], 60), inputValues);
    for (const s of body) statement(s, state.scope, state);
    const isOff = ({ active }) => {
      const read = active && expression(active, state.scope, state);
      return Boolean(read?.isFixed) && !truthy(read(0));
    };
    return new Set(inputs.filter(isOff).map((input) => input.key));
  };

  /**
   * @param {object[]} candles
   * @param {Record<string, unknown>} [inputValues]
   * @param {{ seconds?: number, daily?: object[] | null }} [market]  how long a candle is, and
   *   the symbol's daily candles. The result has `wantsDaily` when it would be better with
   *   them, and `wantsBars` says how many candles it takes for its averages to settle.
   */
  const run = (candles, inputValues = {}, { seconds = candleSeconds(candles), daily = null } = {}) => {
    const state = newState(new Bars(candles, seconds, daily), inputValues);
    const { bars, slots, shared } = state;
    try {
      const steps = body.map((s) => statement(s, state.scope, state)).filter((step) => !step.isFixed);
      for (let i = 0; i < candles.length; i++) for (const step of steps) step(i);
    } catch (error) {
      if (error instanceof ScriptError) {
        error.line ??= shared.line; // objects.js doesn't know which line called it
        throw error;
      }
      throw new ScriptError(`This script couldn't run (${error.message})`);
    }
    const shown = (type) => slots.filter((s) => s.type === type && s.options.display !== "none");
    const levels = shown("hline")
      .map((s) => ({
        value: s.values[s.values.length - 1],
        title: s.options.title ?? "",
        color: s.colors.findLast((c) => typeof c === "string") ?? "#64748b",
        style: s.options.linestyle ?? "dashed",
      }))
      .filter((level) => Number.isFinite(level.value));
    return {
      plots: slots.filter((s) => s.type === "plot").map((slot, k) => readPlot(slot, k, header)),
      shapes: slots.filter((s) => s.type === "plotshape").map(readShape),
      candles: slots.filter((s) => s.type === "plotcandle").map(readCandles).filter((list) => list.some(Boolean)),
      drawings: {
        ...finishDrawings(state.drawings, bars, header.limits),
        backgrounds: shown("bgcolor").map(readBackground),
        fills: shown("fill").map((slot) => readFill(slot, slots)),
      },
      levels,
      wantsDaily: shared.wantsDaily,
      wantsBars: shared.wantsBars,
    };
  };

  run(sampleCandles()); // surfaces wrong values now, not later on a live chart
  return { ...header, inputs, notes, run, inactive };
}

/* ------------------------------------------------------------------ */
/* 6. Reference list for the editor                                    */
/* ------------------------------------------------------------------ */

const EXAMPLE_VALUES = {
  source: "close", source1: "close", source2: "volume", length: "14", fast: "12", slow: "26", signal: "9", mult: "2",
  factor: "3", smoothing: "14", start: "0.02", increment: "0.02", maximum: "0.2", left: "5", right: "5",
  condition: "close > open", a: "close", b: "open", x: "close", power: "2", color: "color.teal", transparency: "70",
  red: "56", green: "189", blue: "248", high: "high", low: "low", timeframe: '"D"',
};

/** Everything a script can use, grouped, with text ready to insert. */
export function reference() {
  const groups = new Map([
    ["Drawing", [
      ["plot(series, title, color)", "Draws a line. Add style=plot.style_columns for bars", 'plot(close, "Line", color=#38bdf8)'],
      ["plotshape(condition, title, style, location, color)", "Puts an arrow on every bar where the condition is true", 'plotshape(crossover(close, sma(close, 20)), "Signal", shape.triangleup, location.belowbar, color=#26a69a)'],
      ["hline(price, title, color)", "A fixed horizontal level", 'hline(70, "Overbought")'],
      ["bgcolor(color)", "Colours the background of a bar, or nothing when it's na", "bgcolor(new_day ? color.new(#38bdf8, 85) : na)"],
      ["fill(plot1, plot2, color)", "Shades the space between two lines", "fill(plot(high), plot(low), color=color.new(#38bdf8, 85))"],
    ]],
    ["Settings", [
      ["input.int(value, title)", "A whole-number setting", 'length = input.int(14, "Length", minval=1)'],
      ["input.float(value, title)", "A decimal setting", 'mult = input.float(2.0, "Multiplier", step=0.1)'],
      ["input.source(value, title)", "Lets you pick close, open, hl2 and so on", 'src = input.source(close, "Source")'],
      ["input.bool(value, title)", "An on/off setting", 'show = input.bool(true, "Show arrows")'],
    ]],
    ["Lines, labels and boxes", [
      ["line.new(x1, y1, x2, y2, color, style, width)", "A line between two points. Each x is a bar number", "line.new(bar_index - 10, low, bar_index, low, color=#38bdf8)"],
      ["label.new(x, y, text, style, textcolor)", "Text at a point on the chart", 'label.new(bar_index, high, "High", textcolor=color.white)'],
      ["box.new(left, top, right, bottom, bgcolor)", "A shaded rectangle", "box.new(bar_index - 10, high, bar_index, low, bgcolor=color.new(#38bdf8, 80))"],
    ]],
    ["Lists and loops", [
      ["array.new<float>()", "A list, with push(), get(), size(), max() and more", "var prices = array.new<float>()"],
      ["for i = 0 to 9", "Repeats the lines indented under it", "total = 0.0\nfor i = 0 to 9\n    total += close[i]"],
    ]],
    ["Larger timeframes", [
      ['request.security(syminfo.tickerid, "D", value)', "A value from this symbol's daily, weekly or hourly candles", 'request.security(syminfo.tickerid, "D", close)'],
    ]],
    ["Bar values", Object.entries(VARIABLES).filter(([, v]) => v.doc).map(([name, v]) => [name, v.doc, name])],
  ]);
  for (const fn of Object.values(FUNCTIONS)) {
    if (fn.isListed === false) continue;
    const values = fn.variadic ? ["close", "open"] : fn.params.filter((p) => !p.fallback).map((p) => EXAMPLE_VALUES[p.name] ?? p.name);
    if (!groups.has(fn.group)) groups.set(fn.group, []);
    const call = `${fn.name}(${values.join(", ")})`;
    groups.get(fn.group).push([fn.signature, fn.doc, fn.returns ? `[${fn.returns}] = ${call}` : call]);
  }
  return [...groups].map(([group, items]) => ({
    group,
    items: items.map(([signature, doc, insert]) => ({ signature, doc, insert })),
  }));
}
