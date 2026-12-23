"""
data_source.py: every market data source, in one file. The defaults need no API keys.

To add a broker:

  1. Write one function that returns candles, oldest first:

         def my_broker_candles(symbol, timeframe, limit=300):
             return [{"time": 1735689600, "open": 1.0, "high": 1.2,
                      "low": 0.9, "close": 1.1, "volume": 5000.0}, ...]

  2. Give it a line in SOURCES at the bottom, with the symbols to offer.

It then appears in every chart's symbol list, and all indicators work on it.

  time        bar start, in whole seconds since 1970 (UTC)
  timeframe   one of 1m 2m 3m 5m 15m 30m 1h 4h 1d 1w
  limit       how many candles are wanted; a small number means "just the latest"

If something goes wrong, raise an exception. The chart shows the message and
tries again. Never return made-up prices.
"""

from __future__ import annotations

import json
import os
import threading
import time
from typing import Callable, Dict, List, NamedTuple, Optional, Tuple, Union

import requests

DAY = 86400
TIMEFRAME_SECONDS = {
    "1m": 60, "2m": 120, "3m": 180, "5m": 300, "15m": 900, "30m": 1800,
    "1h": 3600, "4h": 14400, "1d": DAY, "1w": 7 * DAY,
}


class Candles(list):
    """A list of candles that can also say something about its market.

    All of it is optional: a plain list works just as well.
    """

    prev_close: Optional[float] = None  # yesterday's close
    market_open: Optional[bool] = None
    session_end: Optional[int] = None   # when trading stops today, in seconds since 1970
    refresh: Optional[int] = None       # seconds before the chart asks again, normally 6


def _candle(t, o, h, l, c, v=0.0) -> dict:
    return {"time": int(t), "open": float(o), "high": float(h),
            "low": float(l), "close": float(c), "volume": float(v or 0)}


def _join(candles: List[dict], step: int) -> List[dict]:
    """Candles of `step` seconds each, made from shorter ones. Weeks start on Monday."""
    shift = 4 * DAY if step == 7 * DAY else 0  # 1970 began on a Thursday, four days before a Monday
    bars: List[dict] = []
    for c in candles:
        start = c["time"] - (c["time"] - shift) % step
        if bars and bars[-1]["time"] == start:
            bar = bars[-1]
            bar.update(high=max(bar["high"], c["high"]), low=min(bar["low"], c["low"]),
                       close=c["close"], volume=bar["volume"] + c["volume"])
        else:
            bars.append({**c, "time": start})
    # The first one is incomplete when the history starts partway through it.
    return bars[1:] if bars and candles[0]["time"] > bars[0]["time"] else bars


def _newest(count: int, most: int, fetch: Callable[[int, int], List[dict]]) -> List[dict]:
    """The newest `count` candles from a feed that gives at most `most` at a time.

    `fetch(count, until)` returns the candles that started at or before `until`.
    """
    candles: List[dict] = []
    until = int(time.time())
    while len(candles) < count:
        page = fetch(min(most, count - len(candles)), until)
        candles = page + candles
        if len(page) < most:
            break
        until = page[0]["time"] - 1
    return candles


# --------------------------------------------------------------------------- #
# Hyperliquid: crypto, gold, silver and oil, no key
# --------------------------------------------------------------------------- #

def hyperliquid_candles(symbol: str, timeframe: str, limit: int = 300) -> List[dict]:
    step = TIMEFRAME_SECONDS[timeframe]
    # There are no 2m candles, and weekly ones start on Thursdays. Both are joined from shorter ones.
    interval = {"2m": "1m", "1w": "1d"}.get(timeframe, timeframe)
    part = TIMEFRAME_SECONDS[interval]
    end = int(time.time() * 1000)
    start = end - part * 1000 * min(5000, limit * step // part)
    r = requests.post(
        "https://api.hyperliquid.xyz/info",
        json={"type": "candleSnapshot",
              "req": {"coin": symbol, "interval": interval, "startTime": start, "endTime": end}},
        timeout=10,
    )
    r.raise_for_status()
    candles = [_candle(x["t"] / 1000, x["o"], x["h"], x["l"], x["c"], x["v"]) for x in r.json()]
    return candles if part == step else _join(candles, step)


# Hyperliquid also has round-the-clock markets in gold and other commodities. They
# follow the spot price closely, but it's not the exact price a broker quotes.
COMMODITIES = {"XAUUSD": "xyz:GOLD", "XAGUSD": "xyz:SILVER", "XPTUSD": "xyz:PLATINUM", "USOIL": "xyz:CL"}


def commodity_candles(symbol: str, timeframe: str, limit: int = 300) -> List[dict]:
    return hyperliquid_candles(COMMODITIES[symbol], timeframe, limit)


class HyperliquidWS:
    """Live Hyperliquid prices in the background, for Python code that wants them.

        ws = HyperliquidWS(on_candle=lambda coin, candle: print(coin, candle)).start()
        ws.latest   # {"BTC": 97412.5, ...}

    The charts don't need this: the browser opens its own connection.
    """

    URL = "wss://api.hyperliquid.xyz/ws"

    def __init__(self, on_candle: Optional[Callable[[str, dict], None]] = None,
                 coins=("BTC", "ETH", "SOL", "HYPE")):
        self.on_candle = on_candle
        self.coins = list(coins)
        self.latest: Dict[str, float] = {}
        self.connected = False
        self._stop = threading.Event()

    def start(self) -> "HyperliquidWS":
        threading.Thread(target=self._run, daemon=True, name="hyperliquid-ws").start()
        return self

    def stop(self) -> None:
        self._stop.set()

    def _run(self) -> None:
        import websocket  # from the websocket-client package

        while not self._stop.is_set():
            try:
                ws = websocket.create_connection(self.URL, timeout=30)
                wanted = [{"type": "allMids"}]
                wanted += [{"type": "candle", "coin": coin, "interval": "1m"} for coin in self.coins]
                for subscription in wanted:
                    ws.send(json.dumps({"method": "subscribe", "subscription": subscription}))
                self.connected = True
                while not self._stop.is_set():
                    self._receive(json.loads(ws.recv()))
            except Exception:
                self.connected = False
                self._stop.wait(2.5)

    def _receive(self, message: dict) -> None:
        data = message.get("data")
        if message.get("channel") == "allMids":
            self.latest.update({coin: float(price) for coin, price in data["mids"].items()})
        elif message.get("channel") == "candle":
            candle = _candle(data["t"] / 1000, data["o"], data["h"], data["l"], data["c"], data["v"])
            self.latest[data["s"]] = candle["close"]
            if self.on_candle:
                self.on_candle(data["s"], candle)


# --------------------------------------------------------------------------- #
# Yahoo Finance's public chart feed: Indian shares and forex, no key
# --------------------------------------------------------------------------- #

# Yahoo answers "429 Too Many Requests" to Python calls that claim to be a full
# desktop browser. This short form is accepted.
YAHOO_HEADERS = {"User-Agent": "Mozilla/5.0"}

# How far back Yahoo goes for each of its intervals: its name for the range, and
# the trading days in it, shortest first.
_MINUTES = [("1d", 1), ("5d", 5), ("1mo", 21), ("60d", 60)]
YAHOO_RANGES = {
    "1m": [("1d", 1), ("5d", 5), ("7d", 7)], "2m": _MINUTES, "5m": _MINUTES, "15m": _MINUTES, "30m": _MINUTES,
    "1h": [("5d", 5), ("1mo", 21), ("1y", 250), ("2y", 500)],
    "1d": [("5d", 5), ("1y", 250), ("5y", 1250), ("10y", 2500)],
    "1wk": [("1mo", 21), ("5y", 1250), ("10y", 2500)],
}

# When trading starts, in seconds after midnight UTC, and how long it lasts.
NSE_HOURS = (3 * 3600 + 45 * 60, 375 * 60)  # 09:15 to 15:30 in India
ALL_DAY = (0, DAY)

INDEX_CODES = {"NIFTY 50": "^NSEI", "BANK NIFTY": "^NSEBANK", "SENSEX": "^BSESN"}


def _clean_bars(rows: List[dict], step: int, hours: Tuple[int, int]) -> List[dict]:
    """Lines Yahoo's rows up into proper bars, counted from the start of trading.

    Yahoo tacks the latest trade on as an extra row partway through a bar, and
    has no 3m or 4h bars at all. Grouping rows by the bar they belong to fixes both.
    """
    opens, length = hours
    bars: List[dict] = []
    other_sessions: Dict[int, int] = {}  # special evening sessions, such as Diwali's
    for row in rows:
        t = row["time"]
        midnight = t - t % DAY
        since_open = t - midnight - opens
        if step > DAY:
            date = (t + 6 * 3600) // DAY  # Monday in India or London starts on Sunday evening in UTC
            start = (date - (date + 3) % 7) * DAY
        elif step == DAY:
            # Forex opens late on Sunday. Those few hours count towards Monday, as on most platforms.
            is_forex_sunday = length == DAY and (t // DAY + 4) % 7 == 0
            start = midnight + opens + (DAY if is_forex_sunday else 0)
        elif 0 <= since_open <= length:
            start = midnight + opens + min(since_open, length - 1) // step * step
        else:
            first = other_sessions.setdefault(midnight, t)
            start = first + (t - first) // step * step

        if bars and bars[-1]["time"] == start:
            bar = bars[-1]
            volume = max(bar["volume"], row["volume"]) if step == DAY else bar["volume"] + row["volume"]
            bar.update(high=max(bar["high"], row["high"]), low=min(bar["low"], row["low"]), close=row["close"], volume=volume)
        else:
            bars.append({**row, "time": start})
    return bars


def _yahoo_candles(code: str, timeframe: str, limit: int, hours: Tuple[int, int] = NSE_HOURS) -> Candles:
    step = TIMEFRAME_SECONDS[timeframe]
    is_share = hours is NSE_HOURS
    interval = {"3m": "1m", "4h": "1h", "1w": "1wk"}.get(timeframe, timeframe)
    if timeframe == "1d" and not is_share:
        interval = "1h"  # about half of Yahoo's daily forex candles have the same open and close
    ranges = YAHOO_RANGES[interval]
    days = limit * step / hours[1] + 1 if step < DAY else limit * (5 if step > DAY else 1)
    is_update = limit <= 50
    reach = ranges[0][0] if is_update else next((name for name, covers in ranges if covers >= days), ranges[-1][0])
    r = requests.get(
        f"https://query1.finance.yahoo.com/v8/finance/chart/{requests.utils.quote(code)}",
        params={"interval": interval, "range": reach}, headers=YAHOO_HEADERS, timeout=10,
    )
    if r.status_code == 404:
        raise RuntimeError(f"Yahoo has no data for {code}")
    if r.status_code in (401, 403, 429):
        raise RuntimeError("Yahoo Finance is turning this server away for now")
    r.raise_for_status()
    result = r.json()["chart"]["result"][0]
    meta, quote = result["meta"], result["indicators"]["quote"][0]
    price = meta.get("regularMarketPrice") or 0
    digits = 2 if is_share else 3 if price >= 20 else 5
    columns = [quote.get(key) or [] for key in ("open", "high", "low", "close", "volume")]
    rows = []
    for t, o, h, l, c, volume in zip(result.get("timestamp") or [], *columns):
        if c is None and t // DAY == meta.get("regularMarketTime", 0) // DAY:
            c = price  # for a while after midnight, Yahoo has no close yet for the day that just ended
        if None not in (o, h, l, c):
            o, h, l, c = (round(x, digits) for x in (o, max(o, h, c), min(o, l, c), c))
            rows.append(_candle(t, o, h, l, c, volume))
    candles = Candles(_clean_bars(rows, step, hours)[-limit:])
    session = meta.get("currentTradingPeriod", {}).get("regular")
    if not is_share:
        # Yahoo says forex never closes, but it does at weekends, and the rupee closes every night.
        candles.market_open = time.time() - meta.get("regularMarketTime", 0) < 30 * 60
    elif session:
        candles.prev_close = meta.get("previousClose")
        candles.market_open = session["start"] <= time.time() < session["end"]
        candles.session_end = session["end"]
    return candles


def nse_candles(symbol: str, timeframe: str, limit: int = 300) -> List[dict]:
    return _yahoo_candles(INDEX_CODES.get(symbol, f"{symbol}.NS"), timeframe, limit)


def bse_candles(symbol: str, timeframe: str, limit: int = 300) -> List[dict]:
    return _yahoo_candles(INDEX_CODES.get(symbol, f"{symbol}.BO"), timeframe, limit)


def forex_candles(symbol: str, timeframe: str, limit: int = 300) -> List[dict]:
    return _yahoo_candles(f"{symbol}=X", timeframe, limit, ALL_DAY)


# --------------------------------------------------------------------------- #
# Bitstamp: crypto priced in real US dollars, no key
# --------------------------------------------------------------------------- #

def bitstamp_candles(symbol: str, timeframe: str, limit: int = 300) -> List[dict]:
    step = TIMEFRAME_SECONDS[timeframe]
    part = {"2m": 60, "1w": DAY}.get(timeframe, step)  # these two are joined from shorter ones

    def fetch(count: int, until: int) -> List[dict]:
        r = requests.get(f"https://www.bitstamp.net/api/v2/ohlc/{symbol.lower()}/",
                         params={"step": part, "limit": count, "end": until}, timeout=10)
        r.raise_for_status()
        return [_candle(x["timestamp"], x["open"], x["high"], x["low"], x["close"], x["volume"])
                for x in r.json()["data"]["ohlc"]]

    candles = Candles(_join(_newest(limit * step // part, 1000, fetch), step))
    candles.refresh = 3
    return candles


# --------------------------------------------------------------------------- #
# Binance: crypto priced in USDT, no key
# --------------------------------------------------------------------------- #

def binance_candles(symbol: str, timeframe: str, limit: int = 300) -> List[dict]:
    step = TIMEFRAME_SECONDS[timeframe]
    interval = "1m" if timeframe == "2m" else timeframe
    part = TIMEFRAME_SECONDS[interval]

    def fetch(count: int, until: int) -> List[dict]:
        r = requests.get("https://data-api.binance.vision/api/v3/klines",  # Binance's public-data address
                         params={"symbol": f"{symbol}USDT", "interval": interval, "limit": count, "endTime": until * 1000}, timeout=10)
        r.raise_for_status()
        return [_candle(x[0] / 1000, x[1], x[2], x[3], x[4], x[5]) for x in r.json()]

    return _join(_newest(limit * step // part, 1000, fetch), step)


# --------------------------------------------------------------------------- #
# Brokers that need an account. Fill one in, then add it to SOURCES.
# --------------------------------------------------------------------------- #

def _key(name: str, where: str) -> str:
    value = os.getenv(name)
    if not value:
        raise RuntimeError(f"Set {name} first. You get it from {where}")
    return value


def alpaca_candles(symbol: str, timeframe: str, limit: int = 300) -> List[dict]:
    _key("ALPACA_API_KEY", "alpaca.markets")
    _key("ALPACA_API_SECRET", "alpaca.markets")
    raise NotImplementedError("Call GET https://data.alpaca.markets/v2/stocks/{symbol}/bars here")


def zerodha_candles(symbol: str, timeframe: str, limit: int = 300) -> List[dict]:
    _key("KITE_API_KEY", "kite.trade")
    _key("KITE_ACCESS_TOKEN", "kite.trade, and renew it daily")
    raise NotImplementedError("Call KiteConnect.historical_data(...) here")


def polygon_candles(symbol: str, timeframe: str, limit: int = 300) -> List[dict]:
    _key("POLYGON_API_KEY", "polygon.io")
    raise NotImplementedError("Call GET https://api.polygon.io/v2/aggs/ticker/{symbol}/range/... here")


def mt5_candles(symbol: str, timeframe: str, limit: int = 300) -> List[dict]:
    """Exness and Vantage both run on MetaTrader 5, so one function covers them."""
    raise NotImplementedError("Install the MetaTrader5 package, log in to the terminal and call copy_rates_from_pos(...) here")


# --------------------------------------------------------------------------- #
# What the charts offer
# --------------------------------------------------------------------------- #

class Source(NamedTuple):
    label: str
    candles: Callable[..., List[dict]]
    symbols: Union[List[str], Dict[str, str]]  # a list of codes, or codes with the name to show beside each
    hyperliquid: Dict[str, str] = {}           # Hyperliquid's own codes, for symbols the browser can follow live there


NSE_SHARES = {
    "RELIANCE": "Reliance Industries", "TCS": "Tata Consultancy", "HDFCBANK": "HDFC Bank", "INFY": "Infosys",
    "ICICIBANK": "ICICI Bank", "SBIN": "State Bank of India", "TMPV": "Tata Motors Passenger Vehicles",
    "TMCV": "Tata Motors commercial vehicles", "ITC": "ITC Ltd", "LT": "Larsen & Toubro", "AXISBANK": "Axis Bank",
    "KOTAKBANK": "Kotak Mahindra", "MARUTI": "Maruti Suzuki", "SUNPHARMA": "Sun Pharma", "TITAN": "Titan Company",
    "BAJFINANCE": "Bajaj Finance", "BHARTIARTL": "Bharti Airtel", "HCLTECH": "HCL Technologies", "WIPRO": "Wipro",
    "ONGC": "Oil & Natural Gas", "NTPC": "NTPC Ltd",
}
COINS = {
    "BTC": "Bitcoin", "ETH": "Ethereum", "SOL": "Solana", "BNB": "BNB Chain", "XRP": "Ripple", "DOGE": "Dogecoin",
    "ADA": "Cardano", "AVAX": "Avalanche", "LINK": "Chainlink", "DOT": "Polkadot", "NEAR": "Near Protocol",
    "ARB": "Arbitrum", "OP": "Optimism", "SUI": "Sui", "APT": "Aptos", "INJ": "Injective", "TAO": "Bittensor",
    "WIF": "dogwifhat",
}

SOURCES: Dict[str, Source] = {
    # kPEPE is Hyperliquid's name for 1,000 PEPE.
    "hyperliquid": Source("Crypto (Hyperliquid)", hyperliquid_candles, {**COINS, "HYPE": "Hyperliquid", "kPEPE": "1,000 Pepe"}),
    "commodities": Source("Gold, silver and oil", commodity_candles, {
        "XAUUSD": "Gold / US dollar", "XAGUSD": "Silver / US dollar", "XPTUSD": "Platinum / US dollar", "USOIL": "US crude oil",
    }, COMMODITIES),
    "bitstamp": Source("Crypto in US dollars", bitstamp_candles, {
        "BTCUSD": "Bitcoin / US dollar", "ETHUSD": "Ethereum / US dollar", "SOLUSD": "Solana / US dollar",
        "XRPUSD": "Ripple / US dollar", "DOGEUSD": "Dogecoin / US dollar", "ADAUSD": "Cardano / US dollar",
        "LTCUSD": "Litecoin / US dollar",
    }),
    "forex": Source("Forex", forex_candles, {
        "EURUSD": "Euro / US dollar", "GBPUSD": "British pound / US dollar", "USDJPY": "US dollar / Japanese yen",
        "USDINR": "US dollar / Indian rupee", "USDCHF": "US dollar / Swiss franc", "USDCAD": "US dollar / Canadian dollar",
        "AUDUSD": "Australian dollar / US dollar", "NZDUSD": "New Zealand dollar / US dollar",
        "EURGBP": "Euro / British pound", "EURJPY": "Euro / Japanese yen", "GBPJPY": "British pound / Japanese yen",
    }),
    "nse": Source("India (NSE)", nse_candles, {"NIFTY 50": "NIFTY 50 index", "BANK NIFTY": "NIFTY Bank index", **NSE_SHARES}),
    "bse": Source("India (BSE)", bse_candles, {"SENSEX": "BSE Sensex index", **NSE_SHARES}),
    "binance": Source("Crypto (Binance)", binance_candles, {**COINS, "PEPE": "Pepe"}),
    # "alpaca": Source("US shares (Alpaca)", alpaca_candles, ["AAPL", "MSFT", "NVDA"]),
    # "zerodha": Source("India (Zerodha)", zerodha_candles, NSE_SHARES),
    # "polygon": Source("US shares (Polygon)", polygon_candles, ["AAPL", "MSFT", "NVDA"]),
    # "exness": Source("Forex (Exness)", mt5_candles, ["EURUSD", "XAUUSD"]),
    # "vantage": Source("Forex (Vantage)", mt5_candles, ["EURUSD", "XAUUSD"]),
}


def get_candles(source: str, symbol: str, timeframe: str, limit: int = 300) -> List[dict]:
    """Candles from any source. Raises ValueError for a bad request, or whatever the source raises."""
    if source not in SOURCES:
        raise ValueError(f"Unknown source '{source}'. Available: {', '.join(SOURCES)}")
    if timeframe not in TIMEFRAME_SECONDS:
        raise ValueError(f"Unknown timeframe '{timeframe}'. Available: {', '.join(TIMEFRAME_SECONDS)}")
    if symbol not in SOURCES[source].symbols:
        raise ValueError(f"Unknown symbol '{symbol}'. Add it to SOURCES first")
    candles = SOURCES[source].candles(symbol, timeframe, limit)
    if not candles:
        raise RuntimeError(f"No candles for {symbol}")
    return candles


if __name__ == "__main__":
    # A quick check of every source: python data_source.py
    for name, source in SOURCES.items():
        symbol = next(iter(source.symbols))
        try:
            print(f"{name:12} {symbol:10} {get_candles(name, symbol, '15m', 5)[-1]['close']}")
        except Exception as error:
            print(f"{name:12} {symbol:10} failed: {error}")
