/**
 * dashboard.js: the Flask edition's page. It lays out the charts, runs the bar
 * above each one, and remembers everything for next time.
 */
import { h, icon } from "./charting/dom.js";
import {
  TIMEFRAME_SECONDS, cleanIndicators, createPriceChart, customIndicators, flash, onHyperliquidStatus,
  openIndicatorMenu, priceChange, startFeed,
} from "./charting/index.js";
import "./indicators.js";

/** The numbers of charts to choose from, with the columns each is laid out in. */
const LAYOUTS = { 1: 1, 2: 2, 3: 3, 4: 2, 6: 3, 8: 4 };
const STARTING_CHARTS = [
  ["hyperliquid", "BTC", "15m"], ["hyperliquid", "ETH", "15m"], ["nse", "RELIANCE", "5m"], ["hyperliquid", "SOL", "1h"],
  ["nse", "TCS", "15m"], ["hyperliquid", "HYPE", "5m"], ["nse", "HDFCBANK", "1h"], ["nse", "NIFTY 50", "15m"],
];
const RENAMED = { PEPE: "kPEPE", TATAMOTORS: "TMPV" };

const sources = await fetch("/api/sources").then((response) => response.json());
const sourceOf = (id) => sources.find((s) => s.id === id);
const offers = (source, symbol) => Boolean(sourceOf(source)?.symbols.includes(symbol));
/** Hyperliquid's own code for a symbol, when the browser can follow it live there. */
const coinOf = (source, symbol) => (source === "hyperliquid" ? symbol : sourceOf(source).coins[symbol]);

/* ---------------- what's remembered ---------------- */

function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

/** Panes saved by the first version were { s: symbol, t: timeframe }. */
function restorePane([source, symbol, timeframe], saved) {
  const wanted = saved?.symbol ?? RENAMED[saved?.s] ?? saved?.s;
  const from = saved?.source ?? sources.find((s) => s.symbols.includes(wanted))?.id;
  const pane = offers(from, wanted) ? { source: from, symbol: wanted } : { source, symbol };
  if (!offers(pane.source, pane.symbol)) Object.assign(pane, { source: sources[0].id, symbol: sources[0].symbols[0] });
  const time = saved?.timeframe ?? saved?.t;
  return {
    ...pane,
    timeframe: time in TIMEFRAME_SECONDS ? time : timeframe,
    isHeikin: saved?.isHeikin === true,
    indicators: cleanIndicators(saved?.indicators),
  };
}

const savedPanes = read("tc:panes");
let panes = STARTING_CHARTS.map((start, i) => restorePane(start, savedPanes?.[i]));
let count = read("tc:count") in LAYOUTS ? read("tc:count") : 4;

function save() {
  localStorage.setItem("tc:count", JSON.stringify(count));
  localStorage.setItem("tc:panes", JSON.stringify(panes));
}

/* ---------------- one chart ---------------- */

function createPane(index) {
  const dot = h("i", { class: "dot loading" });
  const symbol = h("select", { class: "symbol", "aria-label": `Symbol for chart ${index + 1}` },
    sources.map((s) => h("optgroup", { label: s.label }, s.symbols.map((name) => h("option", { value: `${s.id}|${name}` }, name)))));
  const timeframe = h("select", { "aria-label": `Timeframe for chart ${index + 1}` },
    Object.keys(TIMEFRAME_SECONDS).map((name) => h("option", { value: name }, name)));
  const heikin = h("button", { type: "button", title: "Heikin Ashi candles", "aria-label": "Heikin Ashi candles", onclick: switchCandles },
    h("span", { class: "long" }, "Heikin Ashi"), h("span", { class: "short" }, "HA"));
  const active = h("b");
  const indicators = h("button", { type: "button", "aria-haspopup": "dialog", title: "Indicators", onclick: () => openMenu(indicators) },
    icon("indicators"), h("span", { class: "long" }, "Indicators"), active);
  const closed = h("span", { class: "closed", hidden: true }, "Closed");
  const price = h("span", { class: "price" });
  const change = h("span", { class: "change" });
  const bar = h("div", { class: "bar" }, dot, symbol, timeframe, heikin, indicators, h("div", { class: "quote" }, closed, price, change));
  const notice = h("p", { class: "notice" });
  const host = h("div", { class: "chart" }, notice);
  const element = h("section", { class: "pane", "data-chart": index + 1, "aria-label": `Chart ${index + 1}` }, bar, host);

  /** The open list shows full names. The closed box only has room for the code. */
  function nameSymbols() {
    for (const option of symbol.options) {
      const [source, code] = option.value.split("|");
      const name = sourceOf(source).names[code];
      option.textContent = name && !option.selected ? `${code} · ${name}` : code;
    }
  }

  let stopFeed = null;
  let lastPrice = null;
  let prevClose = null;

  const chart = createPriceChart({ lwc: window.LightweightCharts, host, onIndicatorClick: (uid, row) => openMenu(row, uid) });
  symbol.value = `${panes[index].source}|${panes[index].symbol}`;
  timeframe.value = panes[index].timeframe;
  nameSymbols();

  function openMenu(anchor, focus) {
    openIndicatorMenu({
      anchor, focus,
      title: `${panes[index].symbol} ${panes[index].timeframe}`,
      active: panes[index].indicators,
      onChange: (next) => setIndicators(index, next),
      candles: chart.shownCandles,
      onCopyToAll: count > 1 ? copyIndicators : undefined,
    });
  }

  function showCandleStyle() {
    const { isHeikin } = panes[index];
    heikin.ariaPressed = String(isHeikin);
    chart.setHeikinAshi(isHeikin);
  }

  function switchCandles() {
    changePane(index, { isHeikin: !panes[index].isHeikin });
    showCandleStyle();
  }

  function showIndicators() {
    const list = panes[index].indicators;
    active.textContent = list.length || "";
    indicators.ariaLabel = `Indicators, ${list.length} on chart ${index + 1}`;
    chart.setIndicators(list);
  }

  function showPrice(next) {
    if (lastPrice !== null && next !== lastPrice) {
      flash(bar, next > lastPrice);
      flash(price, next > lastPrice);
    }
    lastPrice = next;
    price.textContent = chart.format(next);
    const moved = priceChange(chart.candles(), panes[index].timeframe, prevClose);
    if (!moved) return;
    change.className = `change ${moved.percent < 0 ? "down" : "up"}`;
    change.replaceChildren(`${moved.percent > 0 ? "+" : ""}${moved.percent.toFixed(2)}% `, h("small", {}, moved.label));
  }

  function showState(state, detail = "", sessionEnd = null) {
    const name = panes[index].symbol;
    if (state === "loading") {
      lastPrice = null;
      price.textContent = "";
      change.textContent = "";
    }
    const isEmpty = lastPrice === null;
    if (state === "offline" && isEmpty) chart.setCandles([], 60);
    chart.setCountdown(state === "live" ? { sessionEnd } : null);
    dot.className = `dot ${state}`;
    dot.title = { loading: "Loading", live: "Live", closed: "Market closed", offline: `Not connected. ${detail}` }[state];
    closed.hidden = state !== "closed";
    host.classList.toggle("stale", isEmpty);
    notice.hidden = !isEmpty;
    notice.replaceChildren(...(state === "offline" ? [`Can't load ${name} right now. Trying again.`, h("small", {}, detail)] : [`Loading ${name}`]));
  }

  function start() {
    stopFeed?.();
    const { source, symbol: name, timeframe: size } = panes[index];
    stopFeed = startFeed({
      source, symbol: name, timeframe: size, bridge: "/api/candles", coin: coinOf(source, name),
      onHistory: ({ isReload: keepView, loadDaily, needBars, ...data }) => {
        prevClose = data.prevClose;
        chart.setCandles(data.candles, TIMEFRAME_SECONDS[size], { keepView, loadDaily, needBars });
        showPrice(data.candles[data.candles.length - 1].close);
      },
      onCandle: (candle) => {
        chart.update(candle);
        showPrice(candle.close);
      },
      onState: showState,
    });
  }

  symbol.onchange = () => {
    const [source, name] = symbol.value.split("|");
    nameSymbols();
    changePane(index, { source, symbol: name });
    start();
  };
  timeframe.onchange = () => {
    changePane(index, { timeframe: timeframe.value });
    start();
  };

  showCandleStyle();
  showIndicators();
  start();
  return {
    element,
    showIndicators,
    destroy() {
      stopFeed();
      chart.destroy();
      element.remove();
    },
  };
}

/* ---------------- all charts ---------------- */

const grid = document.getElementById("grid");
const mounted = [];

function changePane(index, patch) {
  panes[index] = { ...panes[index], ...patch };
  keepForUndo(null);
  save();
}

function setIndicators(index, next) {
  changePane(index, { indicators: next });
  mounted[index]?.showIndicators();
}

/** Puts one chart's indicators on every chart. Returns a function that undoes it. */
function copyIndicators(list) {
  const before = panes.map((pane) => pane.indicators);
  panes.forEach((_, i) => setIndicators(i, structuredClone(list)));
  return () => before.forEach((old, i) => setIndicators(i, old));
}

function setCount(next) {
  count = next;
  grid.dataset.count = next;
  while (mounted.length > next) mounted.pop().destroy();
  while (mounted.length < next) {
    const pane = createPane(mounted.length);
    mounted.push(pane);
    grid.append(pane.element);
  }
  for (const button of document.querySelectorAll("#counts button")) button.ariaPressed = String(Number(button.value) === next);
}

document.getElementById("counts").append(
  ...Object.entries(LAYOUTS).map(([n, columns]) => h("button", {
    type: "button", value: n, "aria-label": `${n} chart${n > 1 ? "s" : ""}`,
    onclick: () => {
      setCount(Number(n));
      save();
    },
  }, h("span", { class: "dots", style: `--columns: ${columns}`, "aria-hidden": "true" }, Array.from({ length: n }, () => h("i"))), n)),
);
setCount(count);

/* A reset can be undone until something else is changed. */
const reset = document.getElementById("reset");
let beforeReset = null;

function keepForUndo(before) {
  beforeReset = before;
  reset.textContent = before ? "Undo reset" : "Reset charts";
}

reset.onclick = () => {
  const before = beforeReset ? null : panes;
  panes = STARTING_CHARTS.map((start, i) => restorePane(start, beforeReset?.[i]));
  keepForUndo(before);
  while (mounted.length) mounted.pop().destroy();
  setCount(count);
  save();
};

// A deleted custom indicator disappears from every chart.
customIndicators.subscribe(() => panes.forEach((pane, i) => {
  const kept = cleanIndicators(pane.indicators);
  if (kept.length !== pane.indicators.length) setIndicators(i, kept);
}));

onHyperliquidStatus((status) => (document.getElementById("hyperliquid").className = `dot ${status}`));

const clock = document.getElementById("clock");
const tick = () => (clock.textContent = `${new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata" })} IST`);
tick();
setInterval(tick, 1000);
