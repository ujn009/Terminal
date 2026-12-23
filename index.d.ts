/** Types for the shared charting module, for the Next.js app. */

export interface Candle {
  /** Bar start, in seconds since 1970 (UTC). */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ActiveIndicator {
  uid: string;
  id: string;
  inputs: Record<string, unknown>;
  colors: Record<string, string>;
  hidden: boolean;
}

export type FeedState = "loading" | "live" | "closed" | "offline";
export type HyperliquidStatus = "idle" | "connecting" | "open";

export interface PriceChart {
  setCandles(candles: Candle[], barSeconds: number, options?: { keepView?: boolean; loadDaily?: () => Promise<Candle[]>; needBars?: (count: number) => void }): void;
  update(candle: Candle): void;
  setIndicators(list: ActiveIndicator[]): void;
  setHeikinAshi(isOn: boolean): void;
  setCountdown(market: { sessionEnd?: number | null } | null): void;
  candles(): Candle[];
  shownCandles(): Candle[];
  format(price: number): string;
  destroy(): void;
}

export function createPriceChart(options: {
  lwc: typeof import("lightweight-charts");
  host: HTMLElement;
  onIndicatorClick?: (uid: string, row: HTMLElement) => void;
}): PriceChart;

export function openIndicatorMenu(options: {
  anchor: HTMLElement;
  title: string;
  active: ActiveIndicator[];
  onChange: (next: ActiveIndicator[]) => void;
  candles: () => Candle[];
  focus?: string;
  onCopyToAll?: (active: ActiveIndicator[]) => () => void;
}): void;

/** Flashes an element green or red, for a price that just moved. */
export function flash(element: HTMLElement | null, isUp: boolean): void;

export const TIMEFRAME_SECONDS: Record<string, number>;

export function startFeed(options: {
  source: string;
  symbol: string;
  timeframe: string;
  bridge: string;
  coin?: string | null;
  onHistory: (data: {
    candles: Candle[];
    prevClose: number | null;
    isReload: boolean;
    loadDaily: () => Promise<Candle[]>;
    needBars: (count: number) => void;
  }) => void;
  onCandle: (candle: Candle) => void;
  onState: (state: FeedState, detail?: string, sessionEnd?: number | null) => void;
}): () => void;

export function priceChange(
  candles: Candle[],
  timeframe: string,
  prevClose: number | null,
): { percent: number; label: string } | null;

export function onHyperliquidStatus(listener: (status: HyperliquidStatus) => void): () => void;

export function defaultIndicators(): ActiveIndicator[];
export function cleanIndicators(saved: unknown): ActiveIndicator[];
export function findIndicator(id: string): { id: string; name: string; source: string } | null;
export const customIndicators: {
  list(): { id: string; name: string; source: string }[];
  subscribe(listener: () => void): () => void;
};
