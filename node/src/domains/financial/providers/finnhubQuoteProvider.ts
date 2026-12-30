import * as https from "https";
import { APIError } from "../../../core/errors";
import type {
  QuoteProvider,
  QuoteSnapshot,
  LiveFundamentals,
  AnnualMetricPoint,
  MultiYearFundamentalSeries,
} from "./types";

interface FinnhubQuote {
  c: number;   // current price
  h: number;   // high
  l: number;   // low
  o: number;   // open
  pc: number;  // previous close
  v?: number;  // volume (not always present in /quote)
  t: number;   // timestamp
}

interface FinnhubCandles {
  c: number[];  // close prices
  s: string;    // status: "ok" | "no_data"
}

// Field names per Finnhub's public "Basic Financials" (/stock/metric?metric=all)
// docs. NOT independently verified against a live response in the session that
// wrote this (that sandbox had no network route to finnhub.io) — every field is
// read defensively (multiple candidate names, resolved to null on any miss), so
// a wrong/renamed field degrades to "fall back to Morningstar" rather than
// crashing or silently mis-scaling a number. If a field consistently comes back
// null for tickers where a value is expected, log the raw `metric` object once
// and true up the field name here.
interface FinnhubMetric {
  peTTM?: number | null;
  peBasicExclExtraTTM?: number | null;
  peExclExtraTTM?: number | null;
  peNormalizedAnnual?: number | null;
  pbQuarterly?: number | null;
  pbAnnual?: number | null;
  currentDividendYieldTTM?: number | null;
  dividendYieldIndicatedAnnual?: number | null;
  "totalDebt/totalEquityQuarterly"?: number | null;
  "totalDebt/totalEquityAnnual"?: number | null;
  "longTermDebt/equityQuarterly"?: number | null;
  "longTermDebt/equityAnnual"?: number | null;
  freeCashFlowTTM?: number | null;
  freeCashFlowAnnual?: number | null;
  // The free tier does NOT return an absolute freeCashFlowTTM (verified live), but
  // does return price-to-FCF-per-share, which is enough to derive a yield and sign.
  pfcfShareTTM?: number | null;
  pfcfShareAnnual?: number | null;
  marketCapitalization?: number | null;
  epsGrowthTTMYoy?: number | null;
  epsGrowth5Y?: number | null;
  revenueGrowthTTMYoy?: number | null;
  revenueGrowth5Y?: number | null;
  roicTTM?: number | null;
  roicAnnual?: number | null;
  roeTTM?: number | null;
  roeAnnual?: number | null;
  grossMarginTTM?: number | null;
  grossMarginAnnual?: number | null;
  operatingMarginTTM?: number | null;
  operatingMarginAnnual?: number | null;
}

interface FinnhubSeriesPoint {
  period: string;
  v: number;
}

interface FinnhubAnnualSeries {
  roic?: FinnhubSeriesPoint[];
  roe?: FinnhubSeriesPoint[];
  fcfMargin?: FinnhubSeriesPoint[];
  grossMargin?: FinnhubSeriesPoint[];
  operatingMargin?: FinnhubSeriesPoint[];
}

export interface FinnhubMetricResponse {
  metric?: FinnhubMetric;
  series?: { annual?: FinnhubAnnualSeries };
}

function numOrNull(v: number | null | undefined): number | null {
  return typeof v === "number" && isFinite(v) ? v : null;
}

function pctOrNull(v: number | null | undefined): number | null {
  const n = numOrNull(v);
  return n != null ? n / 100 : null;
}

const MAX_ANNUAL_SERIES_POINTS = 5;

/**
 * Extract up to the 5 most recent annual points from a Finnhub `series.annual.*`
 * array. Finnhub's `series.annual` ratios/margins (e.g. `fcfMargin`, `roic`,
 * `grossMargin`) are already reported as fractions (e.g. 0.245 for 24.5%);
 * values with `Math.abs(v) > 2` are defensively normalized by `/ 100`.
 */
function extractAnnualSeries(
  points: FinnhubSeriesPoint[] | undefined
): AnnualMetricPoint[] | undefined {
  if (!Array.isArray(points) || points.length === 0) return undefined;
  const cleaned: AnnualMetricPoint[] = [];
  for (const pt of points) {
    if (!pt || typeof pt.period !== "string") continue;
    const period = pt.period.trim();
    const raw = numOrNull(pt.v);
    if (!period || raw == null) continue;
    const value = Math.abs(raw) > 2 ? raw / 100 : raw;
    cleaned.push({ period, value });
  }
  if (cleaned.length === 0) return undefined;
  cleaned.sort((a, b) => b.period.localeCompare(a.period));
  return cleaned.slice(0, MAX_ANNUAL_SERIES_POINTS);
}

/**
 * Parse a Finnhub `/stock/metric?metric=all` payload into `LiveFundamentals`.
 * Exported for unit testing.
 */
export function parseFinnhubMetricResponse(
  parsed: FinnhubMetricResponse
): LiveFundamentals | null {
  const m = parsed.metric;
  if (!m) return null;

  const { fcfYield, fcfPositive, fcfMargin } = deriveFcf(m, parsed.series);

  const peRatio = numOrNull(
    m.peTTM ?? m.peBasicExclExtraTTM ?? m.peExclExtraTTM ?? m.peNormalizedAnnual
  );
  const pbRatio = numOrNull(m.pbQuarterly ?? m.pbAnnual);
  // Taken as-is (no /100 normalization) on the assumption Finnhub reports
  // this as a plain ratio (e.g. 1.5 meaning 1.5x), matching the convention
  // detectRedFlags() already assumes (its "High debt" threshold is > 1.5).
  const debtToEquity = numOrNull(
    m["totalDebt/totalEquityQuarterly"] ??
      m["totalDebt/totalEquityAnnual"] ??
      m["longTermDebt/equityQuarterly"] ??
      m["longTermDebt/equityAnnual"]
  );

  // Finnhub reports `metric.*` yields, growth rates, returns, and margins as
  // percentage points (e.g. 24.5 for 24.5%) — divide by 100 to normalize to
  // fractions matching EquityData/Morningstar conventions.
  const dividendYield = pctOrNull(
    m.currentDividendYieldTTM ?? m.dividendYieldIndicatedAnnual
  );
  const earningsGrowth = pctOrNull(m.epsGrowthTTMYoy ?? m.epsGrowth5Y);
  const revenueGrowth = pctOrNull(m.revenueGrowthTTMYoy ?? m.revenueGrowth5Y);
  const roic = pctOrNull(m.roicTTM ?? m.roicAnnual);
  const roe = pctOrNull(m.roeTTM ?? m.roeAnnual);
  const grossMargin = pctOrNull(m.grossMarginTTM ?? m.grossMarginAnnual);
  const operatingMargin = pctOrNull(m.operatingMarginTTM ?? m.operatingMarginAnnual);
  const revenueGrowth5Y = pctOrNull(m.revenueGrowth5Y);
  const epsGrowth5Y = pctOrNull(m.epsGrowth5Y);

  const annual = parsed.series?.annual;
  const seriesObj: MultiYearFundamentalSeries = {};
  const roicSeries = extractAnnualSeries(annual?.roic);
  if (roicSeries) seriesObj.roic = roicSeries;
  const roeSeries = extractAnnualSeries(annual?.roe);
  if (roeSeries) seriesObj.roe = roeSeries;
  const fcfMarginSeries = extractAnnualSeries(annual?.fcfMargin);
  if (fcfMarginSeries) seriesObj.fcfMargin = fcfMarginSeries;
  const grossMarginSeries = extractAnnualSeries(annual?.grossMargin);
  if (grossMarginSeries) seriesObj.grossMargin = grossMarginSeries;
  const operatingMarginSeries = extractAnnualSeries(annual?.operatingMargin);
  if (operatingMarginSeries) seriesObj.operatingMargin = operatingMarginSeries;

  const series = Object.keys(seriesObj).length > 0 ? seriesObj : null;

  return {
    peRatio,
    pbRatio,
    debtToEquity,
    fcfYield,
    fcfMargin,
    fcfPositive,
    dividendYield,
    earningsGrowth,
    revenueGrowth,
    roic,
    roe,
    grossMargin,
    operatingMargin,
    revenueGrowth5Y,
    epsGrowth5Y,
    series,
  };
}

/**
 * FCF-derived fields from a /stock/metric payload. Yield, in order of preference:
 * raw FCF / market cap when Finnhub supplies freeCashFlowTTM (units cancel in the
 * ratio), else 1 / price-to-FCF-per-share — the free tier's only FCF-bearing
 * fields. A negative P/FCF means negative FCF, so the derived yield keeps its
 * sign. The absolute FCF dollar figure is intentionally NOT derived here — see
 * the fcf field comment on QuoteData.
 */
export function deriveFcf(
  m: FinnhubMetric,
  series?: FinnhubMetricResponse["series"]
): { fcfYield: number | null; fcfPositive: boolean | null; fcfMargin: number | null } {
  const fcf = numOrNull(m.freeCashFlowTTM ?? m.freeCashFlowAnnual);
  const marketCap = numOrNull(m.marketCapitalization);
  const pfcf = numOrNull(m.pfcfShareTTM ?? m.pfcfShareAnnual);
  const fcfYield =
    fcf != null && marketCap ? fcf / marketCap : pfcf != null && pfcf !== 0 ? 1 / pfcf : null;
  return {
    fcfYield,
    fcfPositive: fcfYield == null ? null : fcfYield > 0,
    // Latest annual FCF / revenue as a fraction; series are newest-first.
    fcfMargin: numOrNull(series?.annual?.fcfMargin?.[0]?.v),
  };
}

/** Finnhub-backed QuoteProvider: REST calls for quote, candles, and basic financials. */
export class FinnhubQuoteProvider implements QuoteProvider {
  constructor(private readonly apiKey: string) {}

  async getQuote(ticker: string): Promise<QuoteSnapshot | null> {
    const quote = await this.fetchCurrentQuote(ticker);
    if (!quote) return null;
    return { price: quote.c, open: quote.o, high: quote.h, low: quote.l, volume: quote.v };
  }

  getHistoricalCloses(ticker: string, days: number): Promise<number[] | null> {
    return this.fetchHistoricalCloses(ticker, days);
  }

  /** Fetch current quote from Finnhub REST API. */
  private fetchCurrentQuote(ticker: string): Promise<FinnhubQuote | null> {
    return new Promise((resolve, reject) => {
      const url = `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(ticker)}&token=${this.apiKey}`;
      https
        .get(url, (res) => {
          let data = "";
          res.on("data", (chunk) => (data += chunk));
          res.on("end", () => {
            try {
              const parsed = JSON.parse(data) as FinnhubQuote;
              if (!parsed.c || parsed.c === 0) {
                resolve(null);
              } else {
                resolve(parsed);
              }
            } catch (e) {
              reject(new APIError(`Finnhub parse error: ${e}`));
            }
          });
        })
        .on("error", (e) => reject(new APIError(`Finnhub request failed: ${e}`)));
    });
  }

  /** Fetch historical close prices from Finnhub candles API. */
  private async fetchHistoricalCloses(
    ticker: string,
    days: number
  ): Promise<number[] | null> {
    const to = Math.floor(Date.now() / 1000);
    const from = to - days * 24 * 60 * 60;
    const url =
      `https://finnhub.io/api/v1/stock/candle` +
      `?symbol=${encodeURIComponent(ticker)}&resolution=D` +
      `&from=${from}&to=${to}&token=${this.apiKey}`;

    return new Promise((resolve) => {
      https
        .get(url, (res) => {
          let data = "";
          res.on("data", (chunk) => (data += chunk));
          res.on("end", () => {
            try {
              const parsed = JSON.parse(data) as FinnhubCandles;
              if (parsed.s !== "ok" || !parsed.c?.length) {
                resolve(null);
              } else {
                resolve(parsed.c); // oldest-first (Finnhub returns chronological order)
              }
            } catch {
              resolve(null);
            }
          });
        })
        .on("error", () => resolve(null));
    });
  }

  /**
   * Fetch live fundamentals (P/E, P/B, D/E, FCF yield, dividend yield, earnings
   * and revenue growth) from Finnhub's Basic Financials endpoint. Best-effort in
   * two senses: (1) the whole call resolves null rather than throwing on any
   * failure (network error, bad JSON), so a Finnhub hiccup never fails the whole
   * quote — the caller falls back to EquityData's Morningstar figures in that
   * case; (2) each individual field is read independently, so a single renamed
   * or missing field doesn't blank out the others.
   */
  getFundamentals(ticker: string): Promise<LiveFundamentals | null> {
    return new Promise((resolve) => {
      const url =
        `https://finnhub.io/api/v1/stock/metric` +
        `?symbol=${encodeURIComponent(ticker)}&metric=all&token=${this.apiKey}`;
      https
        .get(url, (res) => {
          let data = "";
          res.on("data", (chunk) => (data += chunk));
          res.on("end", () => {
            try {
              const parsed = JSON.parse(data) as FinnhubMetricResponse;
              resolve(parseFinnhubMetricResponse(parsed));
            } catch {
              resolve(null);
            }
          });
        })
        .on("error", () => resolve(null));
    });
  }
}
