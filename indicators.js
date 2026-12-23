/**
 * indicators.js: indicators that only this edition has. To add one, paste its
 * script here and give it an entry at the bottom.
 */
import { addIndicators } from "./charting/index.js";
import { RANGE_DETECTOR } from "./range-detector.js";

const MOVING_AVERAGES = String.raw`//@version=6
indicator(title="LSMA + EMA + SMA Combo", shorttitle="LSMA/EMA/SMA", overlay=true, timeframe="", timeframe_gaps=true)

// ============ LSMA ============
lsmaLength = input.int(25, title="Length", group="LSMA")
lsmaOffsetIn = input.int(0, title="Offset", group="LSMA")
lsmaSrc = input(close, title="Source", group="LSMA")
lsma = ta.linreg(lsmaSrc, lsmaLength, lsmaOffsetIn)
plot(lsma, "LSMA", color=color.orange)

// ============ EMA ============
emaLen = input.int(9, minval=1, title="Length", group="EMA")
emaSrc = input(close, title="Source", group="EMA")
emaOffset = input.int(title="Offset", defval=0, minval=-500, maxval=500, display=display.none, group="EMA")
emaOut = ta.ema(emaSrc, emaLen)
plot(emaOut, title="EMA", color=color.blue, offset=emaOffset)

// ============ SMA ============
smaLen = input.int(9, minval=1, title="Length", group="SMA")
smaSrc = input(close, title="Source", group="SMA")
smaOffset = input.int(title="Offset", defval=0, minval=-500, maxval=500, display=display.none, group="SMA")
smaOut = ta.sma(smaSrc, smaLen)
plot(smaOut, title="SMA", color=color.purple, offset=smaOffset)

// ============ Shared smoothing MA function ============
ma(source, length, MAtype) =>
    switch MAtype
        "SMA"                   => ta.sma(source, length)
        "SMA + Bollinger Bands" => ta.sma(source, length)
        "EMA"                   => ta.ema(source, length)
        "SMMA (RMA)"            => ta.rma(source, length)
        "WMA"                   => ta.wma(source, length)
        "VWMA"                  => ta.vwma(source, length)

// ---- Smoothing for the EMA ----
emaMaTypeInput = input.string("None", "Type", options=["None", "SMA", "SMA + Bollinger Bands", "EMA", "SMMA (RMA)", "WMA", "VWMA"], group="EMA Smoothing", display=display.none)
var emaIsBB = emaMaTypeInput == "SMA + Bollinger Bands"
emaMaLengthInput = input.int(14, "Length", group="EMA Smoothing", display=display.none, active=emaMaTypeInput != "None")
emaBbMultInput = input.float(2.0, "BB StdDev", minval=0.001, maxval=50, step=0.5, group="EMA Smoothing", display=display.none, active=emaIsBB)
var emaEnableMA = emaMaTypeInput != "None"
emaSmoothingMA = emaEnableMA ? ma(emaOut, emaMaLengthInput, emaMaTypeInput) : na
emaSmoothingStDev = emaIsBB ? ta.stdev(emaOut, emaMaLengthInput) * emaBbMultInput : na
plot(emaSmoothingMA, "EMA-based MA", color=color.yellow, display=emaEnableMA ? display.all : display.none, editable=emaEnableMA)
emaBbUpper = plot(emaSmoothingMA + emaSmoothingStDev, title="EMA Upper BB", color=color.green, display=emaIsBB ? display.all : display.none, editable=emaIsBB)
emaBbLower = plot(emaSmoothingMA - emaSmoothingStDev, title="EMA Lower BB", color=color.green, display=emaIsBB ? display.all : display.none, editable=emaIsBB)
fill(emaBbUpper, emaBbLower, color=emaIsBB ? color.new(color.green, 90) : na, title="EMA BB Fill", display=emaIsBB ? display.all : display.none, editable=emaIsBB)

// ---- Smoothing for the SMA ----
smaMaTypeInput = input.string("None", "Type", options=["None", "SMA", "SMA + Bollinger Bands", "EMA", "SMMA (RMA)", "WMA", "VWMA"], group="SMA Smoothing", display=display.none)
var smaIsBB = smaMaTypeInput == "SMA + Bollinger Bands"
smaMaLengthInput = input.int(14, "Length", group="SMA Smoothing", display=display.none, active=smaMaTypeInput != "None")
smaBbMultInput = input.float(2.0, "BB StdDev", minval=0.001, maxval=50, step=0.5, group="SMA Smoothing", display=display.none, active=smaIsBB)
var smaEnableMA = smaMaTypeInput != "None"
smaSmoothingMA = smaEnableMA ? ma(smaOut, smaMaLengthInput, smaMaTypeInput) : na
smaSmoothingStDev = smaIsBB ? ta.stdev(smaOut, smaMaLengthInput) * smaBbMultInput : na
plot(smaSmoothingMA, "SMA-based MA", color=color.yellow, display=smaEnableMA ? display.all : display.none, editable=smaEnableMA)
smaBbUpper = plot(smaSmoothingMA + smaSmoothingStDev, title="SMA Upper BB", color=color.green, display=smaIsBB ? display.all : display.none, editable=smaIsBB)
smaBbLower = plot(smaSmoothingMA - smaSmoothingStDev, title="SMA Lower BB", color=color.green, display=smaIsBB ? display.all : display.none, editable=smaIsBB)
fill(smaBbUpper, smaBbLower, color=smaIsBB ? color.new(color.green, 90) : na, title="SMA BB Fill", display=smaIsBB ? display.all : display.none, editable=smaIsBB)
`;

addIndicators([
  {
    id: "range-detector", group: "Smart money", name: "Range Detector [LuxAlgo]", short: "Ranges",
    keywords: "range consolidation sideways box breakout", source: RANGE_DETECTOR,
  },
  {
    id: "lsma-ema-sma", group: "Trend", name: "LSMA + EMA + SMA Combo", short: "Combo",
    keywords: "least squares linear regression exponential simple moving average smoothing", source: MOVING_AVERAGES,
  },
]);
