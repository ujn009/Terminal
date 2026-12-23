/**
 * The charting module shared by both dashboards: the Flask page loads it as is,
 * and the Next.js app imports it through src/lib/charting.ts.
 */
export { flash } from "./dom.js";
export { compile } from "./engine.js";
export { TIMEFRAME_SECONDS, priceChange, startFeed } from "./feed.js";
export { onHyperliquidStatus } from "./hyperliquid.js";
export { addIndicators, cleanIndicators, customIndicators, defaultIndicators, findIndicator } from "./library.js";
export { openIndicatorMenu } from "./menu.js";
export { createPriceChart } from "./price-chart.js";
