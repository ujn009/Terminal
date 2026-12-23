/**
 * price-chart.js: one candlestick chart and its indicators, drawn with
 * Lightweight Charts v5. Indicators on the price scale share the main panel;
 * each of the others gets its own resizable panel underneath.
 */
import { heikinAshi, toHeikinAshi } from "./candles.js";
import { Countdown, closeOf } from "./countdown.js";
import { DrawingLayer } from "./drawings.js";
import { CHART_UTC_OFFSET } from "./engine.js";
import { customIndicators, describe, findIndicator, load } from "./library.js";

const UP = "#26a69a";
const DOWN = "#ef5350";
const CLEAR = "rgba(0, 0, 0, 0)";
const SERIES = {
  line: "LineSeries", step: "LineSeries", points: "LineSeries", area: "AreaSeries", histogram: "HistogramSeries",
};
const REDRAW_GAP = 200;
/** Share of the time all charts together may spend on indicators. */
const REDRAW_SHARE = 0.2;
let openCharts = 0;
/** Empty bars kept to the right of the latest candle: normally, with lines drawn ahead of it, and with labels there. */
const ROOM = 4;
const ROOM_AHEAD = 8;
const ROOM_LABELS = 14;
const DAILY_RETRY = 30_000;
const NO_DRAWINGS = { lines: [], boxes: [], labels: [], backgrounds: [], fills: [] };

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
const fixed = new Map();
function formatNumber(value, decimals) {
  if (!fixed.has(decimals)) {
    fixed.set(decimals, new Intl.NumberFormat("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }));
  }
  return fixed.get(decimals).format(value);
}

/** As many decimals as the prices themselves use, and at least two. */
function decimalsIn(candles) {
  let most = 2;
  for (const { open, high, low, close } of candles.slice(-60)) {
    for (const price of [open, high, low, close]) {
      // Rounding first drops noise such as 2.0989999999999998.
      most = Math.max(most, String(Number(price.toFixed(8))).split(".")[1]?.length ?? 0);
    }
  }
  return most;
}

/** Enough decimals to tell values of this size apart. */
function decimalsFor(plots) {
  let size = 0;
  for (const { values } of plots) {
    for (let i = Math.max(0, values.length - 200); i < values.length; i++) {
      if (Math.abs(values[i]) > size) size = Math.abs(values[i]);
    }
  }
  if (!size) return 2;
  return Math.min(8, Math.max(size >= 1000 ? 0 : 2, 3 - Math.ceil(Math.log10(size))));
}

const priceFormat = (decimals) => ({ type: "price", precision: decimals, minMove: Number((10 ** -decimals).toFixed(decimals)) });
const POINT_PARTS = ["time", "value", "color", "open", "high", "low", "close"];
const samePoint = (a, b) => b !== undefined && POINT_PARTS.every((part) => a[part] === b[part]);

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * @param {object} options
 * @param {object} options.lwc   the Lightweight Charts v5 module
 * @param {HTMLElement} options.host  a positioned element for the chart to fill
 * @param {(uid: string, row: HTMLElement) => void} [options.onIndicatorClick]
 */
export function createPriceChart({ lwc, host, onIndicatorClick }) {
  const root = element("div", "ci-chart");
  const canvas = element("div", "ci-canvas");
  const legend = element("div", "ci-legend");
  root.append(canvas, legend);
  host.append(root);

  const lines = "rgba(148, 163, 184, 0.07)";
  const crosshair = { color: "rgba(148, 163, 184, 0.4)", labelBackgroundColor: "#26314a" };
  const chart = lwc.createChart(canvas, {
    autoSize: true,
    layout: {
      background: { type: lwc.ColorType.Solid, color: "transparent" },
      textColor: "#94a3b8",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      fontSize: 11,
      // The page footer carries the TradingView credit once, instead of a logo on every chart.
      attributionLogo: false,
      panes: { separatorColor: "#26314a", separatorHoverColor: "rgba(34, 211, 238, 0.2)" },
    },
    grid: { vertLines: { color: lines }, horzLines: { color: lines } },
    rightPriceScale: { borderColor: "#26314a" },
    timeScale: { borderColor: "#26314a", timeVisible: true, secondsVisible: false, rightOffset: ROOM },
    crosshair: { mode: lwc.CrosshairMode.Normal, vertLine: crosshair, horzLine: crosshair },
    // Lets a finger scroll the page past a chart on phones.
    handleScroll: { vertTouchDrag: false },
  });
  const price = chart.addSeries(lwc.CandlestickSeries, {
    upColor: UP, downColor: DOWN, wickUpColor: UP, wickDownColor: DOWN, borderVisible: false,
  });
  chart.panes()[0].setStretchFactor(3);
  openCharts += 1;

  /** The market's own candles, and the ones on show. They differ on Heikin Ashi. */
  let real = [];
  let candles = [];
  let isHeikin = false;
  /** Marks the real price on Heikin Ashi, where the last candle closes somewhere else. */
  let realPriceLine = null;
  /** The countdown to the candle's close. It runs while `market` is set. */
  let countdown = null;
  let market = null;
  /** Asks for a longer history. */
  let needBars = null;
  let barSeconds = 60;
  let decimals = 2;
  let instances = [];
  let hovered = null;
  let redrawTimer = 0;
  let lastRedraw = 0;
  let redrawCost = 0;
  let margins = "";
  /** The symbol's daily candles, for indicators that look further back than this chart. */
  let daily = { candles: null, load: null, isBusy: false };
  /** uid to everything drawn for that indicator */
  const entries = new Map();

  /* Time runs in seconds; the axis reads it as if it were UTC, so shift it to Indian time. */
  const timeAt = (k) => {
    const n = candles.length;
    const time = k < n ? candles[k].time : candles[n - 1].time + (k - n + 1) * barSeconds;
    return time + CHART_UTC_OFFSET;
  };
  const toBar = (c) => ({ time: c.time + CHART_UTC_OFFSET, open: c.open, high: c.high, low: c.low, close: c.close });

  /* ---------------- drawing one indicator ---------------- */

  function createEntry(instance) {
    const row = element("button", "ci-legend-row");
    row.type = "button";
    row.addEventListener("click", () => onIndicatorClick?.(instance.uid, row));
    return {
      instance, row, panel: null, overlay: true, script: null, result: null, problem: null,
      layout: "", series: [], cells: [], isEmpty: false, decimals: 2,
      marks: null, marksKey: "", levels: [], levelsKey: "", bars: [], layer: null,
    };
  }

  /** Recalculates an indicator and redraws whatever changed. */
  function refresh(entry, reset = false) {
    const found = findIndicator(entry.instance.id);
    const { script, error } = found ? load(found.source) : { script: null, error: new Error("This indicator was deleted") };
    let result = null;
    let problem = error?.message ?? null;
    if (script && candles.length) {
      try {
        result = script.run(candles, entry.instance.inputs, { seconds: barSeconds, daily: daily.candles });
        if (result.wantsDaily) fetchDaily();
        if (result.wantsBars > real.length) needBars?.(result.wantsBars);
      } catch (failure) {
        problem = failure.message;
      }
    }
    const isEmpty = Boolean(result?.plots.length) && result.plots.every((p) => p.values.every(Number.isNaN));
    const relabel = problem !== entry.problem || isEmpty !== entry.isEmpty || script !== entry.script || !entry.result !== !result;
    Object.assign(entry, { script, result, problem, isEmpty });

    if (result) {
      const layout = `${script.overlay} ${script.format} ${result.plots.map((p) => p.kind)}`;
      if (layout !== entry.layout) {
        entry.layout = layout;
        build(entry);
      }
      draw(entry, reset);
    } else {
      for (const line of entry.series) send(line, [], true);
      drawExtras(entry, reset);
    }
    if (relabel) writeRow(entry);
    writeValues(entry);
  }

  /** Creates an indicator's lines, or replaces them after its script changed shape. */
  function build(entry) {
    const { script, result, series: old } = entry;
    const reuse = !script.overlay && !entry.overlay && old.length ? old[0].api.getPane().paneIndex() : null;
    const pane = script.overlay ? 0 : reuse ?? chart.panes().length;
    const isVolumeStrip = script.overlay && script.format === "volume";
    clearExtras(entry);

    entry.overlay = script.overlay;
    entry.series = result.plots.map((plot) => {
      const api = chart.addSeries(
        lwc[SERIES[plot.kind]],
        {
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          ...(isVolumeStrip && { priceScaleId: "volume" }),
          ...(!script.overlay && { autoscaleInfoProvider: (base) => includeLevels(base(), entry.result?.levels) }),
        },
        pane,
      );
      if (isVolumeStrip) api.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
      if (!script.overlay) api.priceScale().applyOptions({ scaleMargins: { top: 0.26, bottom: 0.1 } });
      return { api, points: null, optionsKey: "" };
    });
    for (const { api } of old) chart.removeSeries(api);
    placeRow(entry);
  }

  /** Keeps lines such as RSI's 70 and 30 in view even when the values stay between them. */
  function includeLevels(info, levels = []) {
    if (!info?.priceRange || !levels.length) return info;
    const { minValue, maxValue } = info.priceRange;
    const values = levels.map((level) => level.value);
    return { ...info, priceRange: { minValue: Math.min(minValue, ...values), maxValue: Math.max(maxValue, ...values) } };
  }

  function draw(entry, reset) {
    const { instance, script, result } = entry;
    entry.decimals = script.precision ?? (script.overlay ? decimals : decimalsFor(result.plots));
    const format = script.format === "volume" ? { type: "volume" } : priceFormat(entry.decimals);

    result.plots.forEach((plot, k) => {
      const line = entry.series[k];
      const options = {
        visible: !instance.hidden && !plot.hidden,
        priceFormat: format,
        ...styleOf(plot, instance.colors[k] ?? plot.color),
      };
      const key = JSON.stringify(options);
      if (key !== line.optionsKey) {
        line.optionsKey = key;
        line.api.applyOptions(options);
      }
      send(line, toPoints(plot), reset);
    });
    if (!script.overlay) {
      const pane = entry.series[0].api.getPane();
      if (pane.visible() === instance.hidden) pane.setVisible(!instance.hidden);
    }
    drawExtras(entry, reset);
  }

  function drawExtras(entry, reset) {
    drawShapes(entry);
    drawLevels(entry);
    drawBars(entry, reset);
    drawDrawings(entry);
  }

  /** The series an indicator's arrows, levels and drawings belong to. */
  const anchorOf = (entry) => (entry.overlay ? price : entry.series[0].api);

  /** Candles a script colours in itself, laid over the normal ones. */
  function drawBars(entry, reset) {
    const wanted = entry.result && !entry.instance.hidden ? entry.result.candles : [];
    while (entry.bars.length > wanted.length) chart.removeSeries(entry.bars.pop().api);
    wanted.forEach((list, k) => {
      if (!entry.bars[k]) {
        const options = { priceLineVisible: false, lastValueVisible: false };
        const api = chart.addSeries(lwc.CandlestickSeries, options, anchorOf(entry).getPane().paneIndex());
        api.setSeriesOrder(1); // straight above the candles, under every line
        entry.bars[k] = { api, points: null };
      }
      send(entry.bars[k], list.map((bar, i) => ({ time: timeAt(i), ...bar })), reset);
    });
  }

  function drawDrawings(entry) {
    const wanted = entry.result && !entry.instance.hidden ? entry.result.drawings : NO_DRAWINGS;
    if (!entry.layer) {
      if (Object.values(wanted).every((list) => !list.length)) return;
      entry.layer = new DrawingLayer();
      anchorOf(entry).attachPrimitive(entry.layer);
    }
    entry.layer.show(wanted, candles.length - 1);
  }

  function styleOf(plot, color) {
    if (plot.kind === "histogram") return { color, base: 0 };
    if (plot.kind === "area") {
      const solid = color.slice(0, 7);
      return { lineColor: color, topColor: `${solid}4d`, bottomColor: `${solid}05`, lineWidth: plot.width };
    }
    if (plot.kind === "points") {
      return { color, lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 0.8 + plot.width * 0.6 };
    }
    return { color, lineWidth: plot.width, lineType: plot.kind === "step" ? lwc.LineType.WithSteps : lwc.LineType.Simple };
  }

  function toPoints({ values, colors, offset, kind, gaps }) {
    const n = values.length;
    const joinsUp = kind === "line" || kind === "step";
    return Array.from({ length: n + Math.max(0, offset) }, (_, k) => {
      const i = k - offset;
      const time = timeAt(k);
      const value = values[i];
      if (value === undefined || Number.isNaN(value)) return { time };
      if (!joinsUp) return colors && kind !== "area" ? { time, value, color: colors[i] ?? CLEAR } : { time, value };
      // The library colours the stretch after a point, while scripts colour the stretch before it.
      const isLast = i + 1 >= n;
      if (gaps && !isLast && Number.isNaN(values[i + 1])) return { time, value, color: CLEAR };
      return colors ? { time, value, color: colors[isLast ? i : i + 1] ?? CLEAR } : { time, value };
    });
  }

  /** On a live bar only the newest points change, so usually only those are sent. */
  function send(line, points, reset) {
    const old = line.points;
    line.points = points;
    const kept = old ? old.length - 1 : -1;
    const isExtension = !reset && kept >= 0 && points.length > kept && points.every((p, k) => k >= kept || samePoint(p, old[k]));
    if (!isExtension) {
      line.api.setData(points);
      return;
    }
    for (let k = kept; k < points.length; k++) if (!samePoint(points[k], old[k])) line.api.update(points[k]);
  }

  function drawShapes(entry) {
    const shapes = entry.result && !entry.instance.hidden ? entry.result.shapes : [];
    const marks = shapes
      .flatMap(({ bars, position, shape, color, text }) => bars.map((i) => ({ time: timeAt(i), position, shape, color, text })))
      .sort((a, b) => a.time - b.time);
    const key = JSON.stringify(marks);
    if (key === entry.marksKey || (!marks.length && !entry.marks)) return;
    entry.marksKey = key;
    if (entry.marks) entry.marks.setMarkers(marks);
    else entry.marks = lwc.createSeriesMarkers(anchorOf(entry), marks);
  }

  function drawLevels(entry) {
    const wanted = entry.result && !entry.instance.hidden ? entry.result.levels : [];
    const key = JSON.stringify(wanted);
    if (key === entry.levelsKey) return;
    entry.levelsKey = key;
    for (const { api, line } of entry.levels) api.removePriceLine(line);
    const api = entry.series[0]?.api ?? price;
    const styles = { solid: lwc.LineStyle.Solid, dotted: lwc.LineStyle.Dotted };
    entry.levels = wanted.map(({ value, color, style }) => ({
      api,
      line: api.createPriceLine({ price: value, color, lineWidth: 1, lineStyle: styles[style] ?? lwc.LineStyle.Dashed, axisLabelVisible: false, title: "" }),
    }));
  }

  function clearExtras(entry) {
    entry.marks?.detach();
    for (const { api, line } of entry.levels) api.removePriceLine(line);
    for (const { api } of entry.bars) chart.removeSeries(api);
    if (entry.layer) anchorOf(entry).detachPrimitive(entry.layer);
    Object.assign(entry, { marks: null, marksKey: "", levels: [], levelsKey: "", bars: [], layer: null });
  }

  function removeEntry(entry) {
    clearExtras(entry);
    for (const { api } of entry.series) chart.removeSeries(api);
    entry.row.remove();
    entry.panel?.remove();
  }

  /* ---------------- names and values over the chart ---------------- */

  function placeRow(entry) {
    if (entry.overlay) {
      entry.panel?.remove();
      entry.panel = null;
      return;
    }
    if (entry.panel) return;
    entry.panel = element("div", "ci-legend");
    entry.panel.append(entry.row);
    root.append(entry.panel);
  }

  function writeRow(entry) {
    const { instance, result, problem, isEmpty, row } = entry;
    const name = describe(instance);
    const parts = [element("span", "ci-legend-name", name)];
    entry.cells = [];
    if (problem) {
      parts.push(element("span", "ci-legend-problem", problem));
    } else if (isEmpty) {
      const source = findIndicator(instance.id).source;
      const needsVolume = /\b(volume|vwap|vwma|mfi|obv|accdist)\b/.test(source) && candles.every((c) => !c.volume);
      parts.push(element("span", "ci-legend-note", needsVolume ? "no volume for this symbol" : "not enough data"));
    } else {
      result?.plots.forEach((plot, k) => {
        if (plot.hidden) return;
        const cell = element("span", "ci-legend-value");
        entry.cells.push({ cell, k });
        parts.push(cell);
      });
    }
    row.replaceChildren(...parts);
    const main = result?.plots.findIndex((plot) => !plot.hidden) ?? -1;
    row.style.setProperty("--ci-row", main < 0 ? "inherit" : (instance.colors[main] ?? result.plots[main].color).slice(0, 7));
    row.classList.toggle("is-hidden", instance.hidden);
    row.title = `Change ${name}`;
  }

  /** Shows values at the crosshair, or the latest ones when it's away. */
  function writeValues(entry) {
    const { result, script, instance } = entry;
    const at = hovered ?? candles.length - 1;
    for (const { cell, k } of entry.cells) {
      const plot = result.plots[k];
      const value = plot.values[at - plot.offset];
      const isMissing = value === undefined || Number.isNaN(value);
      const text = isMissing ? "" : script.format === "volume" ? compact.format(value) : formatNumber(value, entry.decimals);
      if (cell.textContent !== text) cell.textContent = text;
      cell.style.color = (plot.colors?.[at] ?? instance.colors[k] ?? plot.color).slice(0, 7);
    }
  }

  chart.subscribeCrosshairMove(({ time }) => {
    let next = null;
    if (time !== undefined) {
      const wanted = time - CHART_UTC_OFFSET;
      let low = 0;
      let high = candles.length - 1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        if (candles[mid].time === wanted) {
          next = mid;
          break;
        }
        if (candles[mid].time < wanted) low = mid + 1;
        else high = mid - 1;
      }
    }
    if (next === hovered) return;
    hovered = next;
    for (const entry of entries.values()) writeValues(entry);
  });

  /** How many bars past the latest candle are drawn on, as Ichimoku's cloud is. */
  function barsAhead() {
    let most = 0;
    for (const { result, instance } of entries.values()) {
      if (!result || instance.hidden) continue;
      for (const { values, offset, hidden } of result.plots) {
        if (offset <= 0 || hidden) continue;
        const last = values.findLastIndex((value) => !Number.isNaN(value));
        if (last >= 0) most = Math.max(most, last + offset - (values.length - 1));
      }
    }
    return most;
  }

  /** How many empty bars belong to the right of the latest candle. */
  function wantedRoom() {
    const shown = [...entries.values()].filter((e) => e.result && !e.instance.hidden);
    if (shown.some((e) => e.result.drawings.labels.some((label) => label.x > candles.length))) return ROOM_LABELS;
    return barsAhead() ? ROOM_AHEAD : ROOM;
  }

  /** Lines each legend up with its panel and leaves the names some room above the candles. */
  function arrange() {
    const rootTop = root.getBoundingClientRect().top;
    let isWaiting = false;
    for (const entry of entries.values()) {
      if (!entry.panel) continue;
      const pane = entry.series[0]?.api.getPane().getHTMLElement();
      if (!pane) {
        isWaiting = true;
        continue;
      }
      watcher.observe(pane);
      const box = pane.getBoundingClientRect();
      entry.panel.hidden = entry.instance.hidden || box.height < 20;
      entry.panel.style.top = `${box.top - rootTop}px`;
    }
    if (isWaiting) requestAnimationFrame(() => root.isConnected && arrange());

    const mainHeight = chart.panes()[0].getHeight() || 1;
    // When many names would cover the candles, show their values only while hovering.
    legend.classList.remove("is-compact");
    legend.classList.toggle("is-compact", legend.offsetHeight > mainHeight * 0.25);
    const hasVolume = [...entries.values()].some((e) => e.overlay && e.script?.format === "volume" && !e.instance.hidden);
    const top = Math.min(0.2, Math.max(0.08, (legend.offsetHeight + 8) / mainHeight));
    const next = { top: Math.round(top * 100) / 100, bottom: hasVolume ? 0.2 : 0.07 };
    if (JSON.stringify(next) !== margins) {
      margins = JSON.stringify(next);
      price.priceScale().applyOptions({ scaleMargins: next });
    }
  }
  const watcher = new ResizeObserver(() => arrange());
  watcher.observe(root);

  /* ---------------- live updates ---------------- */

  function redraw() {
    redrawTimer = 0;
    const started = performance.now();
    for (const entry of entries.values()) refresh(entry);
    lastRedraw = performance.now();
    redrawCost = lastRedraw - started;
  }

  function scheduleRedraw() {
    if (redrawTimer) return;
    // Heavy scripts redraw less often, so eight busy charts stay smooth. Prices themselves never wait.
    const gap = Math.max(REDRAW_GAP, (redrawCost * openCharts) / REDRAW_SHARE);
    redrawTimer = setTimeout(redraw, Math.max(0, lastRedraw + gap - performance.now()));
  }

  /** Gets the daily candles once, and draws again when they're here. */
  async function fetchDaily() {
    const request = daily;
    if (!request.load || request.isBusy) return;
    request.isBusy = true;
    try {
      request.candles = await request.load();
      if (request === daily) redraw();
    } catch {
      // The chart's own feed already says when a connection is down.
      setTimeout(() => {
        request.isBusy = false;
        if (request === daily) scheduleRedraw();
      }, DAILY_RETRY);
    }
  }

  function setIndicators(list) {
    const timeScale = chart.timeScale();
    const before = { ahead: barsAhead(), room: wantedRoom() };
    const roomNow = timeScale.scrollPosition() + before.ahead;
    instances = list.filter((x) => findIndicator(x.id));
    const wanted = new Set(instances.map((x) => x.uid));
    for (const [uid, entry] of entries) {
      if (wanted.has(uid)) continue;
      removeEntry(entry);
      entries.delete(uid);
    }
    for (const instance of instances) {
      const entry = entries.get(instance.uid) ?? createEntry(instance);
      entries.set(instance.uid, entry);
      entry.instance = instance;
      refresh(entry);
      writeRow(entry);
      writeValues(entry);
    }
    const rows = instances.map((x) => entries.get(x.uid)).filter((e) => e.overlay).map((e) => e.row);
    if (rows.length !== legend.children.length || rows.some((row, k) => row !== legend.children[k])) legend.replaceChildren(...rows);
    const ahead = barsAhead();
    const room = wantedRoom();
    if (ahead !== before.ahead || room !== before.room) {
      // The library scrolls to the furthest point drawn. Keep the latest candle in
      // place instead, or give it the room it needs now if nobody had scrolled.
      const isUntouched = Math.abs(roomNow - before.room) < 1;
      timeScale.scrollToPosition((isUntouched ? room : roomNow) - ahead, false);
    }
    arrange();
  }

  const stopWatchingCustom = customIndicators.subscribe(() => setIndicators(instances));

  /* ---------------- the price on the axis ---------------- */

  function markPrice() {
    const last = real[real.length - 1];
    const shown = candles[candles.length - 1];
    const color = last && shown.close >= shown.open ? UP : DOWN;
    if (isHeikin && last) {
      const options = { price: last.close, color, axisLabelVisible: true, lineWidth: 1, lineStyle: price.options().priceLineStyle, title: "" };
      if (realPriceLine) realPriceLine.applyOptions(options);
      else realPriceLine = price.createPriceLine(options);
    } else if (realPriceLine) {
      price.removePriceLine(realPriceLine);
      realPriceLine = null;
    }
    if (!countdown) return;
    const width = last ? price.priceFormatter().format(last.close).length : 0;
    countdown.show(market && last ? { price: last.close, color, closesAt: closeOf(last.time, barSeconds, market.sessionEnd), width } : null);
  }

  function showAll() {
    price.setData(candles.map(toBar));
    for (const entry of entries.values()) refresh(entry, true);
    markPrice();
  }

  return {
    /**
     * Replaces the whole history. `keepView` is for the same symbol again: it leaves
     * the zoom and scroll where they are. `loadDaily` fetches the symbol's daily candles,
     * and `needBars` asks for a longer history.
     */
    setCandles(next, seconds, options = {}) {
      const { keepView = false, loadDaily = null } = options;
      if (!keepView || !daily.candles) daily = { candles: null, load: loadDaily, isBusy: false };
      needBars = options.needBars ?? null;
      real = next.slice();
      candles = isHeikin ? toHeikinAshi(real) : real;
      barSeconds = seconds;
      decimals = decimalsIn(real);
      hovered = null;
      price.applyOptions({ priceFormat: priceFormat(decimals) });
      chart.applyOptions({ timeScale: { timeVisible: seconds < 86400 } });
      showAll();
      if (!keepView) {
        chart.timeScale().resetTimeScale();
        chart.timeScale().scrollToPosition(wantedRoom() - barsAhead(), false);
      }
      arrange();
    },
    /** Adds a new candle or updates the latest one. */
    update(candle) {
      const last = real[real.length - 1];
      if (!last || candle.time < last.time) return;
      const at = candle.time === last.time ? real.length - 1 : real.length;
      real[at] = candle;
      if (isHeikin) candles[at] = heikinAshi(candle, candles[at - 1]);
      price.update(toBar(candles[at]));
      markPrice();
      scheduleRedraw();
    },
    /** Switches Heikin Ashi candles on or off. Indicators follow the candles on show, as on TradingView. */
    setHeikinAshi(isOn) {
      if (isOn === isHeikin) return;
      isHeikin = isOn;
      candles = isHeikin ? toHeikinAshi(real) : real;
      price.applyOptions({ lastValueVisible: !isHeikin, priceLineVisible: !isHeikin });
      showAll();
    },
    /**
     * Runs the countdown to the candle's close while the market is open. `next` is
     * null when it isn't, and has `sessionEnd` when trading stops later today.
     */
    setCountdown(next) {
      market = next;
      if (market && !countdown) {
        countdown = new Countdown();
        price.attachPrimitive(countdown);
      }
      markPrice();
    },
    setIndicators,
    /** The market's own candles. */
    candles: () => real,
    /** The candles on show, which indicators are worked out from. */
    shownCandles: () => candles,
    format: (value) => formatNumber(value, decimals),
    destroy() {
      clearTimeout(redrawTimer);
      daily = { candles: null, load: null, isBusy: false };
      openCharts -= 1;
      if (countdown) price.detachPrimitive(countdown);
      stopWatchingCustom();
      watcher.disconnect();
      chart.remove();
      root.remove();
    },
  };
}
