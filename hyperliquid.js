/**
 * hyperliquid.js: candle history and live candles from Hyperliquid's public API.
 * No key needed. All charts share one WebSocket.
 */

const HISTORY_URL = "https://api.hyperliquid.xyz/info";
const SOCKET_URL = "wss://api.hyperliquid.xyz/ws";

const toCandle = (c) => ({
  time: Math.floor(c.t / 1000),
  open: Number(c.o),
  high: Number(c.h),
  low: Number(c.l),
  close: Number(c.c),
  volume: Number(c.v),
});

/** The last `count` candles, oldest first. Hyperliquid keeps the latest 5,000. */
export async function hyperliquidHistory(coin, interval, seconds, count) {
  const endTime = Date.now();
  const startTime = endTime - seconds * 1000 * count;
  const response = await fetch(HISTORY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "candleSnapshot", req: { coin, interval, startTime, endTime } }),
  }).catch(() => {
    throw new Error("Hyperliquid isn't answering. Check your internet connection");
  });
  if (!response.ok) throw new Error(`Hyperliquid answered with error ${response.status}`);
  const rows = await response.json();
  if (!Array.isArray(rows) || !rows.length) throw new Error(`Hyperliquid has no candles for ${coin}`);
  return rows.map(toCandle);
}

/** "BTC|15m" to the callbacks that want those candles. */
const channels = new Map();
const statusListeners = new Set();
let socket = null;
let status = "idle";
let attempts = 0;

function setStatus(next) {
  status = next;
  for (const listener of statusListeners) listener(next);
}

function send(method, channel) {
  if (socket?.readyState !== WebSocket.OPEN) return;
  const [coin, interval] = channel.split("|");
  socket.send(JSON.stringify({ method, subscription: { type: "candle", coin, interval } }));
}

function connect() {
  if (socket || !channels.size) return;
  setStatus("connecting");
  const ws = new WebSocket(SOCKET_URL);
  socket = ws;
  let heartbeat = 0;

  ws.onopen = () => {
    attempts = 0;
    setStatus("open");
    for (const channel of channels.keys()) send("subscribe", channel);
    // Hyperliquid drops connections that stay quiet for a minute.
    heartbeat = setInterval(() => ws.send('{"method":"ping"}'), 45_000);
  };
  ws.onmessage = (event) => {
    const { channel, data } = JSON.parse(event.data);
    if (channel !== "candle") return;
    for (const candle of [data].flat()) {
      for (const handler of channels.get(`${candle.s}|${candle.i}`) ?? []) handler(toCandle(candle));
    }
  };
  ws.onclose = () => {
    clearInterval(heartbeat);
    socket = null;
    setStatus(channels.size ? "connecting" : "idle");
    if (channels.size) setTimeout(connect, Math.min(15_000, 1000 * 2 ** attempts++));
  };
}

/** Calls `handler` with every update to the current candle. Returns a function that stops it. */
export function subscribeCandles(coin, interval, handler) {
  const channel = `${coin}|${interval}`;
  if (!channels.has(channel)) {
    channels.set(channel, new Set());
    send("subscribe", channel);
  }
  channels.get(channel).add(handler);
  connect();

  return () => {
    const handlers = channels.get(channel);
    if (!handlers?.delete(handler) || handlers.size) return;
    channels.delete(channel);
    send("unsubscribe", channel);
    // Wait a moment: switching symbol leaves and joins in quick succession.
    setTimeout(() => !channels.size && socket?.close(), 3000);
  };
}

/** Reports "idle", "connecting" or "open", now and on every change. */
export function onHyperliquidStatus(listener) {
  statusListeners.add(listener);
  listener(status);
  return () => {
    statusListeners.delete(listener);
  };
}
