/**
 * drawings.js: paints a script's lines, labels, boxes and shading on a chart, as a
 * Lightweight Charts "primitive". Positions come in as bar numbers and prices,
 * so a drawing can reach past the latest candle.
 */

const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const TEXT_SIZES = { tiny: 10, small: 11, auto: 11, normal: 13, large: 17, huge: 24 };
const DASHES = { dashed: [5, 4], dotted: [1.5, 3] };
const EDGE = 3;

/** Which way a label's text sits from its point: sideways, then up or down. */
const SIDES = {
  label_down: [0, -1], label_up: [0, 1], label_left: [1, 0], label_right: [-1, 0],
  label_lower_left: [1, -1], label_lower_right: [-1, -1], label_upper_left: [1, 1], label_upper_right: [-1, 1],
};
/** Labels that are a small sign, with any text under it. */
const SIGNS = {
  arrowup: "↑", arrowdown: "↓", triangleup: "▲", triangledown: "▼", circle: "●", square: "■", diamond: "◆",
  cross: "+", xcross: "✕", flag: "⚑",
};

const textSize = (size) => (typeof size === "number" && size > 0 ? size : (TEXT_SIZES[size] ?? TEXT_SIZES.normal));
const reaches = (extend, side) => extend === side || extend === "both";

export class DrawingLayer {
  constructor() {
    this.drawings = { lines: [], boxes: [], labels: [], backgrounds: [], fills: [] };
    this.lastBar = 0;
    const view = (zOrder, paint) => {
      const renderer = { draw: (target) => target.useMediaCoordinateSpace((space) => this.paint(space, paint)) };
      return { zOrder: () => zOrder, renderer: () => renderer };
    };
    // Shading and boxes go behind the candles so prices stay readable. Lines and labels go in front.
    this.views = [
      view("bottom", (...space) => {
        for (const background of this.drawings.backgrounds) paintBackground(background, ...space);
        for (const fill of this.drawings.fills) paintFill(fill, ...space);
        for (const box of this.drawings.boxes) paintBox(box, ...space);
      }),
      view("top", (...space) => {
        for (const line of this.drawings.lines) paintLine(line, ...space);
        for (const label of this.drawings.labels) paintLabel(label, ...space);
      }),
    ];
  }

  /* Called by Lightweight Charts. */
  attached({ chart, series, requestUpdate }) {
    Object.assign(this, { chart, series, requestUpdate });
  }
  detached() {
    this.chart = null;
  }
  paneViews() {
    return this.views;
  }

  /** Replaces everything drawn. `lastBar` is the number of the latest candle. */
  show(drawings, lastBar) {
    this.drawings = drawings;
    this.lastBar = lastBar;
    this.requestUpdate?.();
  }

  paint({ context, mediaSize }, paint) {
    const time = this.chart?.timeScale();
    const start = time?.logicalToCoordinate(0) ?? null;
    const next = time?.logicalToCoordinate(1) ?? null;
    if (start === null || next === null) return;
    const { width, height } = mediaSize;
    const barWidth = next - start;
    const place = (bar) => start + bar * barWidth;
    const last = place(this.lastBar);
    context.save();
    const squeeze = last < width ? this.squeeze(context, place, width) : 1;
    const x = (bar) => (bar > this.lastBar ? last + (place(bar) - last) * squeeze : place(bar));
    const y = (price) => this.series.priceToCoordinate(price) ?? NaN;
    const [first, end] = [Math.floor(-start / barWidth) - 1, Math.ceil((width - start) / barWidth) + 1];
    paint(context, { x, y, width, height, barWidth, first, end });
    context.restore();
  }

  /**
   * How much to shrink the stretch after the latest candle, so labels waiting
   * there fit beside it. Scripts often put them 20 bars ahead, which a small
   * chart has no room for.
   */
  squeeze(context, place, width) {
    const ahead = this.drawings.labels.filter((label) => label.x > this.lastBar);
    if (!ahead.length) return 1;
    const last = place(this.lastBar);
    const furthest = place(Math.max(...ahead.map((label) => label.x)));
    const room = width - EDGE - Math.max(...ahead.map((label) => layoutOf(label, context).reach));
    return Math.min(1, Math.max(0, room - last) / (furthest - last));
  }
}

/** The size of a label and which way it sits from its point, measured once. */
function layoutOf(label, context) {
  if (label.layout) return label.layout;
  const sign = SIGNS[label.style];
  const size = textSize(label.size);
  const rows = label.text ? label.text.split("\n") : [];
  const [across, updown] = label.isAbove ? [0, -1] : label.isBelow ? [0, 1] : (SIDES[label.style] ?? [0, 0]);
  const hasBubble = Boolean(label.color) && !sign && label.style !== "none" && label.style !== "text_outline";
  context.font = `500 ${size}px ${FONT}`;
  const width = Math.max(0, ...rows.map((row) => context.measureText(row).width)) + (hasBubble ? 10 : 0);
  const height = Math.max(rows.length, 1) * size * 1.25 + (hasBubble ? 4 : 0);
  /** How far it sticks out to the right of its point. */
  const reach = (width / 2) * (1 + across) + across * EDGE;
  label.layout = { sign, size, rows, across, updown, hasBubble, width, height, reach };
  return label.layout;
}

function setStroke(context, color, width, style) {
  context.strokeStyle = color;
  context.lineWidth = width;
  context.setLineDash(DASHES[style] ?? []);
}

/** Lands a thin line on whole pixels, so it stays sharp. */
const sharp = (position, width) => (Math.round(width) % 2 ? Math.floor(position) + 0.5 : Math.round(position));

/** Calls `paint` with the first and last bar of every visible stretch that has one colour. */
function forStretches(colors, offset, { first, end }, isUsable, paint) {
  const last = Math.min(colors.length - 1, end - offset);
  for (let i = Math.max(0, first - offset); i <= last; i++) {
    if (!colors[i] || !isUsable(i)) continue;
    const from = i;
    while (i < last && colors[i + 1] === colors[from] && isUsable(i + 1)) i += 1;
    paint(from, i, colors[from]);
  }
}

function paintBackground({ colors, offset }, context, space) {
  const { x, height, barWidth } = space;
  forStretches(colors, offset, space, () => true, (from, to, color) => {
    const left = Math.round(x(from + offset) - barWidth / 2);
    const right = Math.round(x(to + offset) + barWidth / 2);
    context.fillStyle = color;
    context.fillRect(left, 0, right - left, height);
  });
}

function paintFill({ top, bottom, colors, offset }, context, space) {
  const { x, y } = space;
  const isUsable = (i) => Number.isFinite(top[i]) && Number.isFinite(bottom[i]);
  forStretches(colors, offset, space, isUsable, (from, to, color) => {
    // A bar's colour covers the way there from the bar before it, like the lines themselves.
    const start = from > 0 && isUsable(from - 1) ? from - 1 : from;
    context.fillStyle = color;
    context.beginPath();
    for (let i = start; i <= to; i++) context.lineTo(x(i + offset), y(top[i]));
    for (let i = to; i >= start; i--) context.lineTo(x(i + offset), y(bottom[i]));
    context.fill();
  });
}

function paintLine(line, context, { x, y, width }) {
  let [x1, y1, x2, y2] = [x(line.x1), y(line.y1), x(line.x2), y(line.y2)];
  if (x1 > x2) [x1, y1, x2, y2] = [x2, y2, x1, y1];
  const slope = x2 === x1 ? 0 : (y2 - y1) / (x2 - x1);
  // "Right" on TradingView means past the second point.
  const isFlipped = line.x1 > line.x2;
  if (reaches(line.extend, isFlipped ? "left" : "right") && x2 < width) [x2, y2] = [width, y2 + slope * (width - x2)];
  if (reaches(line.extend, isFlipped ? "right" : "left") && x1 > 0) [x1, y1] = [0, y1 - slope * x1];
  if (x2 < 0 || x1 > width || Number.isNaN(y1 + y2)) return;
  if (slope === 0) y1 = y2 = sharp(y1, line.width);

  setStroke(context, line.color, line.width, line.style);
  context.beginPath();
  context.moveTo(x1, y1);
  context.lineTo(x2, y2);
  context.stroke();
}

function paintBox(box, context, { x, y, width }) {
  const left = reaches(box.extend, "left") ? 0 : Math.min(x(box.x1), x(box.x2));
  const right = reaches(box.extend, "right") ? width : Math.max(x(box.x1), x(box.x2));
  const [top, bottom] = [y(box.y1), y(box.y2)].sort((a, b) => a - b);
  if (right < 0 || left > width || Number.isNaN(top + bottom)) return;

  if (box.fill) {
    context.fillStyle = box.fill;
    context.fillRect(left, top, right - left, bottom - top);
  }
  if (box.border && box.borderWidth > 0) {
    setStroke(context, box.border, box.borderWidth, box.borderStyle);
    context.strokeRect(left, top, right - left, bottom - top);
  }
  if (!box.text || !box.textColor) return;
  const size = textSize(box.textSize);
  const rows = box.text.split("\n");
  const align = { left: [left + EDGE, "left"], right: [right - EDGE, "right"] }[box.alignX.replace("align_", "")] ?? [(left + right) / 2, "center"];
  const height = rows.length * size * 1.25;
  const middle = { top: top + EDGE + height / 2, bottom: bottom - EDGE - height / 2 }[box.alignY.replace("align_", "")] ?? (top + bottom) / 2;
  write(context, rows, size, box.textColor, align[0], middle, align[1]);
}

function paintLabel(label, context, { x, y, width }) {
  const pointX = x(label.x);
  const pointY = y(label.y);
  if (Number.isNaN(pointX + pointY) || pointX < -width || pointX > 2 * width) return;
  const { sign, size, rows, across, updown, hasBubble, width: boxWidth, height } = layoutOf(label, context);
  if (!rows.length && !sign && !hasBubble) return;
  const middleX = pointX + across * (boxWidth / 2 + EDGE);
  const middleY = pointY + updown * (height / 2 + EDGE);

  if (sign) {
    write(context, [sign], size * 1.2, label.color ?? label.textColor, middleX, middleY, "center");
    if (label.textColor) write(context, rows, size, label.textColor, middleX, middleY + height + size * 0.3, "center");
    return;
  }
  if (hasBubble) {
    context.fillStyle = label.color;
    context.beginPath();
    context.roundRect(middleX - boxWidth / 2, middleY - height / 2, boxWidth, height, 3);
    context.fill();
  }
  if (label.textColor) write(context, rows, size, label.textColor, middleX, middleY, "center");
}

function write(context, rows, size, color, x, y, align) {
  context.font = `500 ${size}px ${FONT}`;
  context.fillStyle = color;
  context.textAlign = align;
  context.textBaseline = "middle";
  rows.forEach((row, k) => context.fillText(row, x, y + (k - (rows.length - 1) / 2) * size * 1.25));
}
