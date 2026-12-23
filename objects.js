/**
 * objects.js: what a script can hold besides numbers. That's lists, text, objects
 * of its own types, and the lines, labels and boxes it draws.
 */
import { ScriptError } from "./parser.js";

/* "na" (no value) is NaN, as in Pine. */
export const isNa = (x) => x === undefined || x === null || (typeof x === "number" && Number.isNaN(x));
export const num = (x) => (typeof x === "number" ? x : x === true ? 1 : x === false ? 0 : NaN);
export const truthy = (x) => x === true || (typeof x === "number" && x !== 0 && !Number.isNaN(x));

/** A Pine array. */
export class List {
  constructor(items = []) {
    this.items = items;
  }
}

/** An object of one of the script's own types, or a chart.point. */
export class Item {
  constructor(type, fields) {
    this.type = type;
    this.fields = fields;
  }
}

/** A line, label or box. Its options are kept under Pine's own names. */
export class Drawing {
  constructor(kind, options) {
    this.kind = kind;
    this.isDeleted = false;
    Object.assign(this, options);
  }
}

/** What a value is, for choosing which methods it has. Null for na. */
export function kindOf(value) {
  if (value instanceof List) return "array";
  if (value instanceof Drawing) return value.kind;
  if (value instanceof Item) return "object";
  return isNa(value) ? null : typeof value;
}

/* The engine fills in the line of the call that went wrong. */
const refuse = (message) => {
  throw new ScriptError(message, null);
};

/* ------------------------------------------------------------------ */
/* Lists                                                               */
/* ------------------------------------------------------------------ */

const numbers = (items) => items.filter((x) => typeof x === "number" && !Number.isNaN(x));
const total = (items) => items.reduce((sum, x) => sum + x, 0);
const mean = (items) => (items.length ? total(items) / items.length : NaN);
const variance = (items, isBiased = true) => {
  const middle = mean(items);
  return total(items.map((x) => (x - middle) ** 2)) / (items.length - (isBiased ? 0 : 1));
};
const sorted = (items, order) => {
  const result = [...items].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return order === "descending" ? result.reverse() : result;
};
const extreme = (items, order, nth = 0) => {
  const usable = numbers(items);
  if (nth > 0) return sorted(usable, order)[nth] ?? NaN;
  return usable.reduce((best, x) => ((order === "descending" ? x > best : x < best) ? x : best), usable[0] ?? NaN);
};

/** The real position of an item. Negative ones count back from the end. */
function place(items, index) {
  const k = Math.trunc(index < 0 ? items.length + index : index);
  if (!(k >= 0 && k < items.length)) refuse(`There's no item ${index} in this list, which has ${items.length}`);
  return k;
}

/** The first position in a sorted list that isn't below `value`. */
function firstNotBelow(items, value) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (items[mid] < value) low = mid + 1;
    else high = mid;
  }
  return low;
}

/* name: [names of its values, what it does] */
const LIST_METHODS = {
  push: [["value"], ({ items }, value) => void items.push(value)],
  unshift: [["value"], ({ items }, value) => void items.unshift(value)],
  pop: [[], ({ items }) => items.splice(place(items, -1), 1)[0]],
  shift: [[], ({ items }) => items.splice(place(items, 0), 1)[0]],
  get: [["index"], ({ items }, index) => items[place(items, index)]],
  set: [["index", "value"], ({ items }, index, value) => void (items[place(items, index)] = value)],
  insert: [["index", "value"], ({ items }, index, value) => void items.splice(index, 0, value)],
  remove: [["index"], ({ items }, index) => items.splice(place(items, index), 1)[0]],
  clear: [[], ({ items }) => void (items.length = 0)],
  size: [[], ({ items }) => items.length],
  first: [[], ({ items }) => items[place(items, 0)]],
  last: [[], ({ items }) => items[place(items, -1)]],
  slice: [["index_from", "index_to"], ({ items }, from, to) => new List(items.slice(from, to))],
  copy: [[], ({ items }) => new List([...items])],
  concat: [["id2"], (list, other) => (list.items.push(...other.items), list)],
  fill: [["value", "index_from", "index_to"], ({ items }, value, from, to) => void items.fill(value, from, to)],
  reverse: [[], ({ items }) => void items.reverse()],
  sort: [["order"], (list, order) => void list.items.splice(0, Infinity, ...sorted(list.items, order))],
  sort_indices: [["order"], ({ items }, order) => {
    const places = items.map((_, k) => k).sort((a, b) => (items[a] < items[b] ? -1 : items[a] > items[b] ? 1 : 0));
    return new List(order === "descending" ? places.reverse() : places);
  }],
  indexof: [["value"], ({ items }, value) => items.indexOf(value)],
  lastindexof: [["value"], ({ items }, value) => items.lastIndexOf(value)],
  includes: [["value"], ({ items }, value) => items.includes(value)],
  join: [["separator"], ({ items }, separator = ",") => items.map((x) => textOf(x)).join(separator)],
  max: [["nth"], ({ items }, nth) => extreme(items, "descending", nth)],
  min: [["nth"], ({ items }, nth) => extreme(items, "ascending", nth)],
  range: [[], ({ items }) => extreme(items, "descending") - extreme(items, "ascending")],
  sum: [[], ({ items }) => total(numbers(items))],
  avg: [[], ({ items }) => mean(numbers(items))],
  median: [[], ({ items }) => {
    const usable = sorted(numbers(items));
    return mean(usable.slice(Math.floor((usable.length - 1) / 2), Math.floor(usable.length / 2) + 1));
  }],
  variance: [["biased"], ({ items }, isBiased) => variance(numbers(items), isBiased)],
  stdev: [["biased"], ({ items }, isBiased) => Math.sqrt(variance(numbers(items), isBiased))],
  abs: [[], ({ items }) => new List(items.map((x) => Math.abs(x)))],
  every: [[], ({ items }) => items.every(truthy)],
  some: [[], ({ items }) => items.some(truthy)],
  binary_search: [["val"], ({ items }, value) => {
    const k = firstNotBelow(items, value);
    return items[k] === value ? k : -1;
  }],
  binary_search_leftmost: [["val"], ({ items }, value) => {
    const k = firstNotBelow(items, value);
    return items[k] === value ? k : k - 1;
  }],
  binary_search_rightmost: [["val"], ({ items }, value) => {
    let k = firstNotBelow(items, value);
    while (items[k] === value && items[k + 1] === value) k += 1;
    return k;
  }],
};

/* ------------------------------------------------------------------ */
/* Text                                                                */
/* ------------------------------------------------------------------ */

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 3 });
const formatters = new Map();
function withDecimals(value, least, most, useGrouping) {
  const key = `${least} ${most} ${useGrouping}`;
  if (!formatters.has(key)) {
    formatters.set(key, new Intl.NumberFormat("en-US", { minimumFractionDigits: least, maximumFractionDigits: most, useGrouping }));
  }
  return formatters.get(key).format(value);
}

/** A value as text. `format` is a pattern such as "#.##" or one of Pine's format.* names. */
function textOf(value, format) {
  if (value instanceof List) return `[${value.items.map((x) => textOf(x, format)).join(", ")}]`;
  if (isNa(value)) return "NaN";
  if (typeof value !== "number") return String(value);
  if (format === "percent") return `${withDecimals(value, 0, 2, false)}%`;
  if (format === "volume") return compact.format(value);
  if (!/[#0]/.test(format ?? "")) return withDecimals(value, 0, 8, false);
  const [whole, part = ""] = format.split(".");
  return withDecimals(value, part.split("0").length - 1, part.replace(/[^#0]/g, "").length, whole.includes(","));
}

/** Fills {0}, {1,number,#.##} and so on into a sentence. */
function fillIn(sentence, values) {
  return sentence.replace(/\{(\d+)(?:,\s*number,\s*([^}]+))?\}/g, (_, index, format) => {
    const value = values[index];
    if (typeof value !== "number" || Number.isNaN(value)) return textOf(value);
    if (format === "integer") return withDecimals(value, 0, 0, true);
    if (format === "percent") return `${withDecimals(value * 100, 0, 0, true)}%`;
    return format ? textOf(value, format) : withDecimals(value, 0, 3, true);
  });
}

/* ------------------------------------------------------------------ */
/* Functions written with their group, such as str.format()             */
/* ------------------------------------------------------------------ */

export const POINT_FIELDS = ["time", "index", "price"];
const point = (time, index, price) => new Item("chart.point", { time, index, price });
const newList = [["size", "initial_value"], ([size = 0, value = NaN]) => new List(new Array(size).fill(value))];

/* name: [names of its values, what it does with them]. Null names take any number of values. */
export const GROUPED_FUNCTIONS = {
  "array.new": newList,
  "array.from": [null, (values) => new List(values)],
  "chart.point.new": [POINT_FIELDS, ([time, index, price]) => point(time, index, price)],
  "chart.point.now": [["price"], ([price], { bars, i }) => point(bars.time[i] * 1000, i, price ?? bars.close[i])],
  "chart.point.from_index": [["index", "price"], ([index, price]) => point(NaN, index, price)],
  "chart.point.from_time": [["time", "price"], ([time, price]) => point(time, NaN, price)],
  "str.tostring": [["value", "format"], ([value, format]) => textOf(value, format)],
  "str.format": [null, ([sentence, ...values]) => fillIn(String(sentence), values)],
  "str.length": [["string"], ([text]) => text.length],
  "str.upper": [["source"], ([text]) => text.toUpperCase()],
  "str.lower": [["source"], ([text]) => text.toLowerCase()],
  "str.trim": [["source"], ([text]) => text.trim()],
  "str.contains": [["source", "str"], ([text, part]) => text.includes(part)],
  "str.startswith": [["source", "str"], ([text, part]) => text.startsWith(part)],
  "str.endswith": [["source", "str"], ([text, part]) => text.endsWith(part)],
  "str.pos": [["source", "str"], ([text, part]) => (text.includes(part) ? text.indexOf(part) : NaN)],
  "str.substring": [["source", "begin_pos", "end_pos"], ([text, from, to]) => text.slice(from, to)],
  "str.replace_all": [["source", "target", "replacement"], ([text, target, next]) => text.replaceAll(target, next)],
  "str.split": [["string", "separator"], ([text, separator]) => new List(text.split(separator))],
  "str.tonumber": [["string"], ([text]) => (text.trim() ? Number(text) : NaN)],
};
for (const type of ["float", "int", "bool", "string", "color", "line", "label", "box"]) {
  GROUPED_FUNCTIONS[`array.new_${type}`] = newList;
}

/* ------------------------------------------------------------------ */
/* Lines, labels and boxes                                             */
/* ------------------------------------------------------------------ */

const LABEL_REST = "text xloc yloc color style textcolor size textalign tooltip text_font_family force_overlay text_formatting";
const BOX_REST =
  "border_color border_width border_style extend xloc bgcolor text text_size text_color text_halign text_valign text_wrap text_font_family force_overlay text_formatting";

/*
 * Each can be made from points or from plain positions, so there are two orders
 * for the values given to line.new() and the rest. `points` says which two
 * positions a point stands for.
 */
const DRAWINGS = {
  line: {
    points: { first_point: ["x1", "y1"], second_point: ["x2", "y2"] },
    pairs: { xy1: ["x1", "y1"], xy2: ["x2", "y2"] },
    rest: "xloc extend color style width force_overlay",
    defaults: { xloc: "bar_index", extend: "none", color: "#2962ff", style: "solid", width: 1 },
  },
  label: {
    points: { point: ["x", "y"] },
    pairs: { xy: ["x", "y"] },
    rest: LABEL_REST,
    defaults: { text: "", xloc: "bar_index", yloc: "price", color: "#2962ff", style: "label_down", textcolor: "#ffffff", size: "normal" },
  },
  box: {
    points: { top_left: ["left", "top"], bottom_right: ["right", "bottom"] },
    pairs: { lefttop: ["left", "top"], rightbottom: ["right", "bottom"] },
    rest: BOX_REST,
    defaults: {
      border_color: "#2962ff", border_width: 1, border_style: "solid", extend: "none", xloc: "bar_index",
      bgcolor: "#2962ff", text: "", text_size: "auto", text_color: "#000000", text_halign: "center", text_valign: "center",
    },
  },
};
for (const shape of Object.values(DRAWINGS)) {
  shape.positions = Object.values(shape.points).flat();
  shape.byPoint = [...Object.keys(shape.points), ...shape.rest.split(" ")];
  shape.byPosition = [...shape.positions, ...shape.rest.split(" ")];
}

/** Everything line.new(), label.new() or box.new() can be told by name. */
export const drawingOptions = (kind) => new Set([...DRAWINGS[kind].byPoint, ...DRAWINGS[kind].byPosition]);

function moveTo(drawing, [x, y], target) {
  const { time, index, price } = target instanceof Item ? target.fields : {};
  drawing[x] = drawing.xloc === "bar_time" ? time : index;
  drawing[y] = price;
}

export function createDrawing(kind, values, named) {
  const { defaults, points, byPoint, byPosition } = DRAWINGS[kind];
  const isByPoint = values[0] instanceof Item || Object.keys(points).some((name) => name in named);
  const order = isByPoint ? byPoint : byPosition;
  const options = { ...defaults, ...Object.fromEntries(values.map((value, k) => [order[k], value])), ...named };
  const drawing = new Drawing(kind, options);
  if (isByPoint) for (const [name, position] of Object.entries(points)) moveTo(drawing, position, options[name]);
  return drawing;
}

/** Methods such as set_x1, get_y2, set_xy1, set_point and delete, read from the tables above. */
function drawingMethod(kind, name) {
  const { points, pairs, positions, byPosition } = DRAWINGS[kind];
  if (name === "delete") return [[], (drawing) => void (drawing.isDeleted = true)];
  if (name === "copy") return [[], (drawing) => new Drawing(kind, drawing)];
  if (name === "get_price" && kind === "line") {
    return [["x"], ({ x1, y1, x2, y2 }, x) => y1 + ((y2 - y1) * (x - x1)) / (x2 - x1)];
  }
  const [, verb, key] = /^(get|set)_(\w+)$/.exec(name) ?? [];
  if (verb === "get") return byPosition.includes(key) ? [[], (drawing) => drawing[key]] : null;
  if (verb !== "set") return null;
  if (key === "xloc") {
    const across = positions.filter((_, k) => k % 2 === 0);
    return [[...across, "xloc"], (drawing, ...values) => void [...across, "xloc"].forEach((option, k) => (drawing[option] = values[k]))];
  }
  const corner = points[key] ?? points[key.replace(/_point$/, "")];
  if (corner) return [["point"], (drawing, target) => moveTo(drawing, corner, target)];
  if (pairs[key]) return [["x", "y"], (drawing, x, y) => void ([drawing[pairs[key][0]], drawing[pairs[key][1]]] = [x, y])];
  return byPosition.includes(key) ? [[key], (drawing, value) => void (drawing[key] = value)] : null;
}

/** `[names of its values, what it does]` for a method on this kind of value, or null when it has none. */
export function methodFor(kind, name) {
  if (kind === "array") return Object.hasOwn(LIST_METHODS, name) ? LIST_METHODS[name] : null;
  if (Object.hasOwn(DRAWINGS, kind ?? "")) return drawingMethod(kind, name);
  return kind === "object" && name === "copy" ? [[], ({ type, fields }) => new Item(type, { ...fields })] : null;
}

export const LIST_METHOD_NAMES = Object.keys(LIST_METHODS);
export const isMethodName = (name) => ["array", ...Object.keys(DRAWINGS)].some((kind) => methodFor(kind, name));

/** Where a time falls, counted in bars. Between two bars, it belongs to the earlier one. */
function barAt({ n, time, seconds }, milliseconds) {
  const t = milliseconds / 1000;
  if (Number.isNaN(t)) return NaN;
  if (t < time[0]) return (t - time[0]) / seconds;
  if (t >= time[n - 1]) return n - 1 + (t - time[n - 1]) / seconds;
  let low = 0;
  let high = n - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (time[mid] <= t) low = mid;
    else high = mid;
  }
  return low;
}

/**
 * The drawings a script leaves on the chart, with every position as a bar number
 * and a price. Like TradingView, only the newest `limits` of each kind are kept.
 */
export function finishDrawings(drawings, bars, limits) {
  const color = (value) => (typeof value === "string" ? value : null);
  const left = (kind) => {
    const { positions } = DRAWINGS[kind];
    const kept = drawings.filter((d) => d.kind === kind && !d.isDeleted).slice(-limits[kind]);
    return kept.flatMap((d) => {
      const [x1, y1, x2 = 0, y2 = 0] = positions.map((key, k) => (k % 2 === 0 && d.xloc === "bar_time" ? barAt(bars, d[key]) : num(d[key])));
      return [x1, y1, x2, y2].every(Number.isFinite) || (kind === "label" && Number.isFinite(x1) && d.yloc !== "price") ? [{ d, x1, y1, x2, y2 }] : [];
    });
  };
  return {
    lines: left("line")
      .map(({ d, ...at }) => ({ ...at, color: color(d.color), width: d.width, style: d.style, extend: d.extend }))
      .filter((line) => line.color),
    boxes: left("box").map(({ d, ...at }) => ({
      ...at, extend: d.extend, fill: color(d.bgcolor), border: color(d.border_color), borderWidth: d.border_width, borderStyle: d.border_style,
      text: textOf(d.text), textColor: color(d.text_color), textSize: d.text_size, alignX: d.text_halign, alignY: d.text_valign,
    })),
    labels: left("label").map(({ d, x1: x, y1 }) => {
      const beside = { abovebar: bars.high, belowbar: bars.low }[d.yloc];
      return {
        x, y: beside ? beside[Math.round(x)] : y1, isAbove: d.yloc === "abovebar", isBelow: d.yloc === "belowbar",
        text: isNa(d.text) ? "" : textOf(d.text), color: color(d.color), textColor: color(d.textcolor), style: d.style, size: d.size,
      };
    }),
  };
}
