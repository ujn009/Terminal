"""
app.py: the Flask server. It serves the dashboard and passes market data from
data_source.py to the browser.

    pip install -r requirements.txt
    python app.py        then open http://127.0.0.1:5000

A web host runs it with "gunicorn app:app" instead. README.md has the steps.

    GET /api/sources     every source with its symbols and their names
    GET /api/candles     ?source=nse&symbol=RELIANCE&timeframe=5m&limit=1000
    GET /api/ticker      latest Hyperliquid prices
    GET /api/stream      live Hyperliquid 1m candles as server-sent events
    GET /api/health
"""

import gzip
import json
import mimetypes
import os
import queue
import threading
import time
from concurrent.futures import Future
from typing import Callable, Dict, Optional, Tuple

from flask import Flask, Response, jsonify, request, send_from_directory

import data_source as ds

# Some Windows setups label .js files as plain text, and browsers then refuse to run them.
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")

app = Flask(__name__, static_folder="static")

# On a public link, everyone looking at the same chart shares one answer for this
# many seconds. The feeds turn away callers that ask too often.
SHARED_FOR = 2
_answers: Dict[tuple, Tuple[float, Future]] = {}
_answers_lock = threading.Lock()


def _shared(question: tuple, fetch: Callable[[], bytes]) -> bytes:
    """What `fetch` gives, or what it gave someone else who asked the same a moment ago."""
    with _answers_lock:
        now = time.monotonic()
        for old, (since, answer) in list(_answers.items()):
            if answer.done() and now - since > SHARED_FOR:
                del _answers[old]
        found = _answers.get(question)
        if not found:
            answer = Future()
            _answers[question] = (now, answer)
    if found:
        return found[1].result(timeout=30)
    try:
        answer.set_result(fetch())
    except Exception as error:
        answer.set_exception(error)
    return answer.result()


# Each open stream keeps one of the server's threads busy, so only a few are allowed.
MOST_STREAMS = 4
_listeners: list = []
_listeners_lock = threading.Lock()


def _share_candle(coin: str, candle: dict) -> None:
    message = json.dumps({"coin": coin, "candle": candle})
    with _listeners_lock:
        for listener in _listeners:
            try:
                listener.put_nowait(message)
            except queue.Full:
                pass  # a browser tab that stopped reading


_hyperliquid: Optional[ds.HyperliquidWS] = None


def _follow_hyperliquid() -> ds.HyperliquidWS:
    """Connects the first time something needs it. The dashboard itself never does."""
    global _hyperliquid
    with _listeners_lock:
        if _hyperliquid is None:
            _hyperliquid = ds.HyperliquidWS(on_candle=_share_candle).start()
        return _hyperliquid


@app.get("/")
def index():
    if os.path.exists(os.path.join(app.static_folder, "index.html")):
        return send_from_directory(app.static_folder, "index.html")
    # Online, the whole page can also be one file, which is easier to upload than a folder.
    if os.path.exists(os.path.join(app.root_path, "page.html")):
        return send_from_directory(app.root_path, "page.html")
    return "The page is missing. Put page.html next to app.py, then deploy again.", 503


@app.get("/api/health")
def health():
    return jsonify(ok=True, sources=list(ds.SOURCES), time=int(time.time()))


@app.get("/api/sources")
def sources():
    return jsonify([
        {"id": name, "label": s.label, "symbols": list(s.symbols), "names": s.symbols if isinstance(s.symbols, dict) else {},
         "coins": s.hyperliquid}
        for name, s in ds.SOURCES.items()
    ])


def _candles_as_json(source: str, symbol: str, timeframe: str, limit: int) -> bytes:
    data = ds.get_candles(source, symbol, timeframe, limit)
    extras = {"prevClose": "prev_close", "marketOpen": "market_open", "sessionEnd": "session_end", "refresh": "refresh"}
    answer = {"candles": data, **{key: getattr(data, name, None) for key, name in extras.items()}}
    return gzip.compress(json.dumps(answer, separators=(",", ":")).encode(), 5)


@app.get("/api/candles")
def candles():
    source = request.args.get("source", "nse")
    symbol = request.args.get("symbol", "RELIANCE")
    timeframe = request.args.get("timeframe", "5m")
    limit = max(1, min(request.args.get("limit", 300, type=int), 5000))
    try:
        body = _shared((source, symbol, timeframe, limit), lambda: _candles_as_json(source, symbol, timeframe, limit))
    except ValueError as error:
        return jsonify(error=str(error)), 400
    except Exception as error:  # the source is down or refused; the chart shows why and retries
        app.logger.warning("%s %s %s: %s", source, symbol, timeframe, error)
        return jsonify(error=str(error)), 502
    response = Response(body, mimetype="application/json", headers={"Vary": "Accept-Encoding", "Cache-Control": "no-store"})
    if "gzip" in request.accept_encodings:
        response.headers["Content-Encoding"] = "gzip"
    else:
        response.set_data(gzip.decompress(body))
    return response


@app.get("/api/ticker")
def ticker():
    hyperliquid = _follow_hyperliquid()
    return jsonify(prices=hyperliquid.latest, connected=hyperliquid.connected)


@app.get("/api/stream")
def stream():
    _follow_hyperliquid()
    listener: queue.Queue = queue.Queue(maxsize=200)
    with _listeners_lock:
        if len(_listeners) >= MOST_STREAMS:
            return jsonify(error="Too many streams are open. Close one first"), 503
        _listeners.append(listener)

    def events():
        try:
            while True:
                try:
                    yield f"data: {listener.get(timeout=15)}\n\n"
                except queue.Empty:
                    yield ": still here\n\n"
        finally:
            with _listeners_lock:
                _listeners.remove(listener)

    return Response(events(), mimetype="text/event-stream", headers={"Cache-Control": "no-cache"})


if __name__ == "__main__":
    port = int(os.getenv("PORT", "5000"))
    print(f"Dashboard ready: http://127.0.0.1:{port}  (Ctrl+C to stop)")
    app.run(host="127.0.0.1", port=port, threaded=True)
