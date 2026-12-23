# TerminalCharts, Flask edition

Live charts and indicators in plain HTML, CSS and JavaScript, served by a small
local Flask app. No API keys, and this folder works on its own.

```bash
cd backend
pip install -r requirements.txt
python app.py        # then open http://127.0.0.1:5000
```

## Put it online, for a link that works on any device

This uses [Render](https://render.com), which has a free plan.

1. On [github.com](https://github.com), make a free account and a **New repository**.
2. In the new repository, choose **uploading an existing file**, then **choose
   your files**. Pick these five from this folder and press **Commit changes**:
   `app.py`, `data_source.py`, `page.html`, `gunicorn.conf.py` and
   `requirements.txt`. The `static` folder isn't needed, because `page.html` has
   the whole page in it.
3. On [render.com](https://render.com), sign up with that GitHub account. Choose
   **New**, then **Web Service**, and pick the repository.
4. Set **Start Command** to `gunicorn app:app`, choose the **Free** plan and
   press **Deploy**. The other fields can stay as they are.

When it says **Live**, your link is at the top of the page and ends in
`.onrender.com`.

- Anyone with the link can open it. Charts and custom indicators are saved in
  each browser, so every device has its own.
- On the free plan it goes to sleep after 15 minutes without visitors. The next
  visit takes about a minute to load.
- NSE, BSE and forex come from Yahoo Finance, which sometimes turns hosting
  companies away. The charts then say so and keep trying.
- The two LuxAlgo indicators may only be used non-commercially.

## Where prices come from

| Symbols | Feed | Updates |
|---|---|---|
| Crypto such as BTC and ETH | Hyperliquid | live, straight to the browser |
| XAUUSD, XAGUSD, XPTUSD, USOIL | Hyperliquid's commodity markets | live, straight to the browser |
| BTCUSD, ETHUSD and other US dollar pairs | Bitstamp | every 3 seconds, through Flask |
| EURUSD, GBPUSD, USDINR and other forex | Yahoo Finance | every 6 seconds, through Flask |
| NSE and BSE shares and indices | Yahoo Finance | every 6 seconds, through Flask |
| Crypto in USDT | Binance | every 6 seconds, through Flask |

The gold, silver, platinum and oil markets trade around the clock and follow the
spot price closely, but they aren't the exact prices your broker quotes.

2-minute candles are joined from 1-minute ones wherever a feed doesn't have them.

## On the chart

- **Heikin Ashi** switches a chart's candles. Indicators then follow those
  candles, as on TradingView, while the price on the axis stays the real one.
- **The timer** under the price counts down to the candle's close. It's hidden
  while a market is closed.

Check that every source answers with `python data_source.py`.

## Add a broker

1. In `data_source.py`, write a function that returns candles, oldest first:

   ```python
   def my_broker_candles(symbol, timeframe, limit=300):
       return [{"time": 1735689600, "open": 1.0, "high": 1.2,
                "low": 0.9, "close": 1.1, "volume": 5000.0}]
   ```

2. Add it to `SOURCES` at the bottom, with the symbols to offer:

   ```python
   "my_broker": Source("My broker", my_broker_candles, ["EURUSD", "XAUUSD"]),
   ```

   To show names in the list too, write `{"EURUSD": "Euro / US dollar"}`
   instead of the plain list.

Restart `app.py`. The symbols appear in every chart's list, and all indicators
work on them. Alpaca, Zerodha, Polygon and MetaTrader 5 (Exness, Vantage) have
starter functions that check for your keys. The call to the broker is left for
you to fill in.
