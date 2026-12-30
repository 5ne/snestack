import type { MorningstarData } from "../tools/morningstarParser";

export interface QuoteSnapshot {
  price: number;
  open?: number;
  high?: number;
  low?: number;
  volume?: number;
}

export interface AnnualMetricPoint {
  period: string; // e.g. "2025" or "2025-12-31"
  value: number;
}

export interface MultiYearFundamentalSeries {
  roic?: AnnualMetricPoint[];
  roe?: AnnualMetricPoint[];
  fcfMargin?: AnnualMetricPoint[];
  grossMargin?: AnnualMetricPoint[];
  operatingMargin?: AnnualMetricPoint[];
  /** Morningstar actual FCF (up to 3 fiscal years). */
  fcf?: AnnualMetricPoint[];
  /** Morningstar forecast FCF (up to 5 fiscal years). */
  fcfForecast?: AnnualMetricPoint[];
}

/** Live fundamentals pulled alongside a quote (e.g. Finnhub's Basic Financials). */
export interface LiveFundamentals {
  peRatio: number | null;
  pbRatio: number | null;
  debtToEquity: number | null;
  fcfYield: number | null;
  dividendYield: number | null;
  earningsGrowth: number | null;
  revenueGrowth: number | null;
  /** Latest annual FCF / revenue, as a fraction. */
  fcfMargin: number | null;
  /** Sign of FCF yield: true = positive FCF, false = negative, null = unknown. */
  fcfPositive: boolean | null;
  /** Return on invested capital (TTM or annual), as a fraction. */
  roic?: number | null;
  /** Return on equity (TTM or annual), as a fraction. */
  roe?: number | null;
  /** Gross margin (TTM or annual), as a fraction. */
  grossMargin?: number | null;
  /** Operating margin (TTM or annual), as a fraction. */
  operatingMargin?: number | null;
  /** 5-year compound annual revenue growth, as a fraction. */
  revenueGrowth5Y?: number | null;
  /** 5-year compound annual EPS growth, as a fraction. */
  epsGrowth5Y?: number | null;
  /** Multi-year annual fundamental series (up to 5 most recent periods per metric). */
  series?: MultiYearFundamentalSeries | null;
}

/**
 * A source of live price/technical data for a ticker. QuoteAgent depends on
 * this interface, not a concrete vendor — swapping Finnhub for another quote
 * vendor means writing a new QuoteProvider, not touching QuoteAgent.
 */
export interface QuoteProvider {
  /** Latest price snapshot, or null if unavailable. */
  getQuote(ticker: string): Promise<QuoteSnapshot | null>;
  /** Historical daily closes, oldest-first, or null if unavailable. */
  getHistoricalCloses(ticker: string, days: number): Promise<number[] | null>;
  /** Live fundamentals alongside the quote (best-effort — null on any failure). */
  getFundamentals(ticker: string): Promise<LiveFundamentals | null>;
}

/**
 * A source of fundamentals + analyst judgments for a ticker (e.g. a
 * Morningstar report). EquityAgent depends on this interface, not a concrete
 * source — swapping the PDF parser for a Morningstar API subscription later
 * means writing a new FundamentalsProvider, not touching EquityAgent.
 *
 * One call returns both raw fundamentals (P/E, D/E, FCF...) and analyst-only
 * judgments (fair value, moat, rating...) together, since today's single
 * implementation parses both out of the same PDF in one pass — splitting them
 * into two methods would mean parsing the same document twice for no benefit.
 */
export interface FundamentalsProvider {
  getFundamentals(ticker: string): Promise<MorningstarData | null>;
}
