/** Types for candles.js, for the online preview. */
import type { Candle } from "./index.js";

/** Candles of `seconds` each, made from shorter ones. Weeks start on Monday. */
export function toLonger(candles: Candle[], seconds: number): Candle[];
