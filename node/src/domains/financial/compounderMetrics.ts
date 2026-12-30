import * as fs from "fs";
import type { Db, FundamentalsRow } from "../../core/db";
import { resolveTickerUniverse } from "./cliHelpers";
import { defaultQualityBarPath } from "./dataQuality";
import type { AnnualMetricPoint, MultiYearFundamentalSeries } from "./providers/types";

export interface CompounderTolerances {
  /** Minimum ROIC (fraction, e.g. 0.15 = 15%) for durable economic moats (Koller / Greenblatt). */
  minCompounderRoic: number;
  /** Minimum FCF margin (fraction, e.g. 0.12 = 12%) for asset-light compounders. */
  minCompounderFcfMargin: number;
  /** Maximum implied years of FCF to pay off debt for leveraged names. */
  maxDebtToFcfYears: number;
  /** Max allowed spread in percentage points between GAAP earnings growth and FCF trajectory. */
  earningsVsFcfDivergencePctPoints: number;
  /** Gross margin drop (in percentage points) below 3–5yr median that triggers moat erosion warning. */
  grossMarginDropWarnPctPoints: number;
  /** Minimum matured outcomes before calibration-review.sh may propose a global rubric edit. */
  calibrationMinTotalOutcomes: number;
  /** Minimum matured outcomes in a bucket/tier before proposing a bucket-scoped calibration edit. */
  calibrationMinBucketOutcomes: number;
}

export const DEFAULT_COMPOUNDER_TOLERANCES: CompounderTolerances = {
  minCompounderRoic: 0.15,
  minCompounderFcfMargin: 0.12,
  maxDebtToFcfYears: 4,
  earningsVsFcfDivergencePctPoints: 15,
  grossMarginDropWarnPctPoints: 3,
  calibrationMinTotalOutcomes: 12,
  calibrationMinBucketOutcomes: 5,
};

const TOLERANCE_KEYS: Array<keyof CompounderTolerances> = [
  "minCompounderRoic",
  "minCompounderFcfMargin",
  "maxDebtToFcfYears",
  "earningsVsFcfDivergencePctPoints",
  "grossMarginDropWarnPctPoints",
  "calibrationMinTotalOutcomes",
  "calibrationMinBucketOutcomes",
];

/**
 * Parse owner-tunable compounder & forensic tolerances from `references/quality-bar.md`
 * at runtime (thresholds live in `quality-bar.md`, not hardcoded in TypeScript).
 */
export function parseCompounderTolerances(markdown: string): CompounderTolerances {
  const result: CompounderTolerances = { ...DEFAULT_COMPOUNDER_TOLERANCES };
  for (const key of TOLERANCE_KEYS) {
    const re = new RegExp(`\\b${key}\\s*:\\s*([0-9]+(?:\\.[0-9]+)?)`, "i");
    const match = re.exec(markdown);
    if (match) {
      const num = Number(match[1]);
      if (Number.isFinite(num) && num > 0) {
        result[key] = num;
      }
    }
  }
  return result;
}

export function loadCompounderTolerances(
  qualityBarPath = defaultQualityBarPath()
): CompounderTolerances {
  if (!fs.existsSync(qualityBarPath)) {
    return { ...DEFAULT_COMPOUNDER_TOLERANCES };
  }
  return parseCompounderTolerances(fs.readFileSync(qualityBarPath, "utf8"));
}

export type MetricTrend = "expanding" | "stable" | "eroding" | "unknown";

export type CompounderForensicFlag =
  | {
      kind: "low_roic";
      roicLatest: number;
      minCompounderRoic: number;
      message: string;
    }
  | {
      kind: "roic_erosion";
      roicLatest: number;
      roic5YrMedian: number;
      dropPctPoints: number;
      message: string;
    }
  | {
      kind: "gross_margin_compression";
      grossMarginLatest: number;
      grossMargin5YrMedian: number;
      dropPctPoints: number;
      warnPctPoints: number;
      message: string;
    }
  | {
      kind: "earnings_fcf_divergence";
      earningsGrowth: number;
      fcfTrajectory: number | null;
      divergencePctPoints: number | null;
      warnPctPoints: number;
      message: string;
    }
  | {
      kind: "high_leverage_vs_fcf";
      debtToEquity: number;
      fcfYield: number | null;
      impliedPayoffYears: number | null;
      maxDebtToFcfYears: number;
      message: string;
    };

export interface TickerCompounderMetrics {
  ticker: string;
  ok: boolean;
  roicLatest: number | null;
  roic5YrMedian: number | null;
  roicTrend: MetricTrend;
  earningsYield: number | null;
  fcfMarginLatest: number | null;
  fcfMargin5YrMedian: number | null;
  grossMarginLatest: number | null;
  grossMargin5YrMedian: number | null;
  morningstarFcf3YrTrend: MetricTrend;
  morningstarFcf5YrForecastCagr: number | null;
  flags: CompounderForensicFlag[];
}

export interface UniverseCompounderMetricsReport {
  total: number;
  clean: string[];
  flagged: TickerCompounderMetrics[];
  tickers: TickerCompounderMetrics[];
  tolerances: CompounderTolerances;
}

function parseMultiYearSeries(
  raw: string | null | undefined
): MultiYearFundamentalSeries | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return parsed as MultiYearFundamentalSeries;
    }
    return null;
  } catch {
    return null;
  }
}

function validPoints(points: AnnualMetricPoint[] | undefined): AnnualMetricPoint[] {
  if (!Array.isArray(points)) return [];
  return points.filter(
    (p) =>
      p != null &&
      typeof p.period === "string" &&
      p.period.trim().length > 0 &&
      typeof p.value === "number" &&
      Number.isFinite(p.value)
  );
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const val =
    sorted.length % 2 === 0
      ? (sorted[mid - 1] + sorted[mid]) / 2
      : sorted[mid];
  return Number(val.toFixed(6));
}

function fmtPct(fraction: number): string {
  return `${(fraction * 100).toFixed(1)}%`;
}

function fmtSignedPct(fraction: number): string {
  const pct = fraction * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
}

/**
 * Extract up to 5 newest-first values for a Finnhub ratio/margin metric:
 * prefers `finnhub.multi_year_json`, falling back to distinct `as_of_date`
 * snapshots in `finnhubHistory` when `multi_year_json` has fewer than 2 points.
 */
function extractFinnhubSeriesValues(
  seriesPoints: AnnualMetricPoint[] | undefined,
  history: FundamentalsRow[],
  field: "roic" | "fcf_margin" | "gross_margin"
): number[] {
  const fromJson = validPoints(seriesPoints)
    .sort((a, b) => b.period.localeCompare(a.period))
    .slice(0, 5)
    .map((p) => p.value);
  if (fromJson.length >= 2) return fromJson;

  const seenDates = new Set<string>();
  const fromHistory: number[] = [];
  for (const row of history) {
    if (row.source !== "finnhub") continue;
    const val = row[field];
    if (typeof val !== "number" || !Number.isFinite(val)) continue;
    if (seenDates.has(row.as_of_date)) continue;
    seenDates.add(row.as_of_date);
    fromHistory.push(val);
    if (fromHistory.length >= 5) break;
  }

  return fromHistory.length > fromJson.length ? fromHistory : fromJson;
}

/**
 * Extract chronological (oldest-first) Morningstar actual FCF points:
 * prefers `morningstar.multi_year_json.fcf`, falling back to distinct
 * `fcf_fiscal_year` / `as_of_date` snapshots from `morningstarHistory`.
 */
function extractMorningstarActuals(
  series: MultiYearFundamentalSeries | null,
  history: FundamentalsRow[]
): AnnualMetricPoint[] {
  const fromJson = validPoints(series?.fcf).sort((a, b) =>
    a.period.localeCompare(b.period)
  );
  if (fromJson.length >= 2) return fromJson;

  const byPeriod = new Map<string, number>();
  for (const row of history) {
    if (row.source !== "morningstar") continue;
    if (typeof row.fcf !== "number" || !Number.isFinite(row.fcf)) continue;
    const period =
      row.fcf_fiscal_year != null ? String(row.fcf_fiscal_year) : row.as_of_date;
    if (!byPeriod.has(period)) {
      byPeriod.set(period, row.fcf);
    }
  }
  const fromHistory = Array.from(byPeriod.entries())
    .map(([period, value]) => ({ period, value }))
    .sort((a, b) => a.period.localeCompare(b.period));

  return fromHistory.length > fromJson.length ? fromHistory : fromJson;
}

function computeFcfTrend(actuals: AnnualMetricPoint[]): MetricTrend {
  if (actuals.length < 2) return "unknown";
  const first = actuals[0].value;
  const last = actuals[actuals.length - 1].value;
  if (first <= 0 && last > 0) return "expanding";
  if (first > 0 && last <= 0) return "eroding";
  if (first < 0 && last < 0) {
    // Less negative by >5% means moving toward breakeven (improving)
    if (last > first * 0.95) return "expanding";
    if (last < first * 1.05) return "eroding";
    return "stable";
  }
  if (first === 0 && last === 0) return "stable";
  const relChange = (last - first) / first;
  if (relChange >= 0.05) return "expanding";
  if (relChange <= -0.05) return "eroding";
  return "stable";
}

function computeForecastCagr(
  actuals: AnnualMetricPoint[],
  forecasts: AnnualMetricPoint[]
): number | null {
  if (forecasts.length === 0) return null;
  const sortedForecasts = [...forecasts].sort((a, b) =>
    a.period.localeCompare(b.period)
  );
  const endPt = sortedForecasts[sortedForecasts.length - 1];
  const latestActual = actuals.length > 0 ? actuals[actuals.length - 1] : null;
  const startPt =
    latestActual && latestActual.value > 0
      ? latestActual
      : sortedForecasts.length >= 2
        ? sortedForecasts[0]
        : null;

  if (!startPt || startPt.value <= 0 || endPt.value <= 0) return null;

  const startYear = /^\d{4}$/.test(startPt.period) ? Number(startPt.period) : null;
  const endYear = /^\d{4}$/.test(endPt.period) ? Number(endPt.period) : null;
  const years =
    startYear != null && endYear != null && endYear > startYear
      ? endYear - startYear
      : latestActual && startPt === latestActual
        ? sortedForecasts.length
        : sortedForecasts.length - 1;

  if (years <= 0) return null;
  const cagr = Math.pow(endPt.value / startPt.value, 1 / years) - 1;
  return Number.isFinite(cagr) ? Number(cagr.toFixed(4)) : null;
}

/**
 * Pure deterministic compounder & accounting-forensics calculator.
 * Reads Finnhub and Morningstar rows strictly separately (never averages across sources).
 */
export function computeTickerCompounderMetrics(opts: {
  ticker: string;
  finnhub?: FundamentalsRow | null;
  morningstar?: FundamentalsRow | null;
  finnhubHistory?: FundamentalsRow[];
  morningstarHistory?: FundamentalsRow[];
  tolerances?: CompounderTolerances;
}): TickerCompounderMetrics {
  const ticker = opts.ticker.trim().toUpperCase();
  const tolerances = opts.tolerances ?? DEFAULT_COMPOUNDER_TOLERANCES;
  const fh = opts.finnhub ?? null;
  const ms = opts.morningstar ?? null;
  const fhHistory = opts.finnhubHistory ?? [];
  const msHistory = opts.morningstarHistory ?? [];

  const fhSeries = parseMultiYearSeries(fh?.multi_year_json);
  const msSeries = parseMultiYearSeries(ms?.multi_year_json);

  // 1. Multi-year Finnhub compounding series
  const roicSeries = extractFinnhubSeriesValues(fhSeries?.roic, fhHistory, "roic");
  const roicLatest = fh?.roic ?? roicSeries[0] ?? null;
  const roic5YrMedian = roicSeries.length > 0 ? median(roicSeries) : roicLatest;

  let roicTrend: MetricTrend = "unknown";
  if (roicSeries.length >= 2 && roicLatest != null && roic5YrMedian != null) {
    const diff = roicLatest - roic5YrMedian;
    if (diff >= 0.02) roicTrend = "expanding";
    else if (diff <= -0.02) roicTrend = "eroding";
    else roicTrend = "stable";
  }

  const fcfMarginSeries = extractFinnhubSeriesValues(
    fhSeries?.fcfMargin,
    fhHistory,
    "fcf_margin"
  );
  const fcfMarginLatest = fh?.fcf_margin ?? fcfMarginSeries[0] ?? null;
  const fcfMargin5YrMedian =
    fcfMarginSeries.length > 0 ? median(fcfMarginSeries) : fcfMarginLatest;

  const grossMarginSeries = extractFinnhubSeriesValues(
    fhSeries?.grossMargin,
    fhHistory,
    "gross_margin"
  );
  const grossMarginLatest = fh?.gross_margin ?? grossMarginSeries[0] ?? null;
  const grossMargin5YrMedian =
    grossMarginSeries.length > 0 ? median(grossMarginSeries) : grossMarginLatest;

  // Earnings yield (FCF yield) — prefer Finnhub live, else Morningstar; never averaged.
  const earningsYield = fh?.fcf_yield ?? ms?.fcf_yield ?? null;

  // 2. Morningstar multi-year FCF actuals & 5-year forecast CAGR
  const msActuals = extractMorningstarActuals(msSeries, msHistory);
  const msForecasts = validPoints(msSeries?.fcfForecast);
  const morningstarFcf3YrTrend = computeFcfTrend(msActuals);
  const morningstarFcf5YrForecastCagr = computeForecastCagr(msActuals, msForecasts);

  // 3. Deterministic Forensic Flags
  const flags: CompounderForensicFlag[] = [];

  // 3a. low_roic
  if (roicLatest != null && roicLatest < tolerances.minCompounderRoic) {
    flags.push({
      kind: "low_roic",
      roicLatest,
      minCompounderRoic: tolerances.minCompounderRoic,
      message:
        `Latest ROIC (${fmtPct(roicLatest)}) is below the ${fmtPct(tolerances.minCompounderRoic)} ` +
        `compounder benchmark.`,
    });
  }

  // 3b. roic_erosion (latest ROIC >3pp below 5yr median)
  if (roicSeries.length >= 2 && roicLatest != null && roic5YrMedian != null) {
    const drop = roic5YrMedian - roicLatest;
    if (drop > 0.03) {
      const dropPctPoints = Number((drop * 100).toFixed(1));
      flags.push({
        kind: "roic_erosion",
        roicLatest,
        roic5YrMedian,
        dropPctPoints,
        message:
          `ROIC eroded ${dropPctPoints.toFixed(1)}pp below its 5-year median ` +
          `(${fmtPct(roicLatest)} vs. ${fmtPct(roic5YrMedian)} median).`,
      });
    }
  }

  // 3c. gross_margin_compression
  if (
    grossMarginSeries.length >= 2 &&
    grossMarginLatest != null &&
    grossMargin5YrMedian != null
  ) {
    const drop = grossMargin5YrMedian - grossMarginLatest;
    const dropPctPoints = Number((drop * 100).toFixed(1));
    if (drop > tolerances.grossMarginDropWarnPctPoints / 100) {
      flags.push({
        kind: "gross_margin_compression",
        grossMarginLatest,
        grossMargin5YrMedian,
        dropPctPoints,
        warnPctPoints: tolerances.grossMarginDropWarnPctPoints,
        message:
          `Gross margin dropped ${dropPctPoints.toFixed(1)}pp below multi-year median ` +
          `(${fmtPct(grossMarginLatest)} vs. ${fmtPct(grossMargin5YrMedian)}; ` +
          `warn >${tolerances.grossMarginDropWarnPctPoints}pp) — check pricing power / moat decay.`,
      });
    }
  }

  // 3d. earnings_fcf_divergence (O'Glove / Schilit accounting quality)
  const earningsGrowth = fh?.earnings_growth ?? ms?.earnings_growth ?? null;
  const hasNegativeFcf =
    fh?.fcf_positive === 0 ||
    (fh?.fcf_yield != null && fh.fcf_yield < 0) ||
    (ms?.fcf != null && ms.fcf < 0);

  if (earningsGrowth != null && earningsGrowth > 0 && hasNegativeFcf) {
    flags.push({
      kind: "earnings_fcf_divergence",
      earningsGrowth,
      fcfTrajectory: fh?.fcf_yield ?? ms?.fcf ?? null,
      divergencePctPoints: null,
      warnPctPoints: tolerances.earningsVsFcfDivergencePctPoints,
      message:
        `Positive GAAP earnings growth (${fmtSignedPct(earningsGrowth)}) paired with negative FCF — ` +
        `investigate accruals / cash-conversion quality.`,
    });
  } else if (earningsGrowth != null && earningsGrowth > 0) {
    // Check GAAP earnings growth vs FCF margin trajectory or Morningstar actual FCF growth
    let flagged = false;
    if (
      fcfMarginSeries.length >= 2 &&
      fcfMarginLatest != null &&
      fcfMargin5YrMedian != null
    ) {
      const fcfMarginDelta = fcfMarginLatest - fcfMargin5YrMedian;
      const divergencePctPoints = Number(
        ((earningsGrowth - fcfMarginDelta) * 100).toFixed(1)
      );
      if (
        fcfMarginDelta < 0 &&
        divergencePctPoints > tolerances.earningsVsFcfDivergencePctPoints
      ) {
        flags.push({
          kind: "earnings_fcf_divergence",
          earningsGrowth,
          fcfTrajectory: Number(fcfMarginDelta.toFixed(4)),
          divergencePctPoints,
          warnPctPoints: tolerances.earningsVsFcfDivergencePctPoints,
          message:
            `GAAP earnings growth (${fmtSignedPct(earningsGrowth)}) diverges from shrinking FCF margin ` +
            `(${fmtSignedPct(fcfMarginDelta)} vs. 5yr median; spread ${divergencePctPoints.toFixed(1)}pp > ` +
            `${tolerances.earningsVsFcfDivergencePctPoints}pp threshold).`,
        });
        flagged = true;
      }
    }

    if (!flagged && msActuals.length >= 2) {
      const prev = msActuals[msActuals.length - 2].value;
      const latest = msActuals[msActuals.length - 1].value;
      if (prev > 0) {
        const fcfGrowth = (latest - prev) / prev;
        const divergencePctPoints = Number(
          ((earningsGrowth - fcfGrowth) * 100).toFixed(1)
        );
        if (divergencePctPoints > tolerances.earningsVsFcfDivergencePctPoints) {
          flags.push({
            kind: "earnings_fcf_divergence",
            earningsGrowth,
            fcfTrajectory: Number(fcfGrowth.toFixed(4)),
            divergencePctPoints,
            warnPctPoints: tolerances.earningsVsFcfDivergencePctPoints,
            message:
              `GAAP earnings growth (${fmtSignedPct(earningsGrowth)}) outpaces Morningstar FCF growth ` +
              `(${fmtSignedPct(fcfGrowth)}) by ${divergencePctPoints.toFixed(1)}pp ` +
              `(>${tolerances.earningsVsFcfDivergencePctPoints}pp threshold).`,
          });
        }
      }
    }
  }

  // 3e. high_leverage_vs_fcf
  // Deterministic debt-to-FCF payoff years estimate:
  // debtShareOfCapital = D/E / (1 + D/E), impliedPayoffYears = debtShareOfCapital / fcfYield.
  // Triggered when D/E > 1.0 and either fcfYield <= 0 or impliedPayoffYears > maxDebtToFcfYears.
  const debtToEquity = fh?.debt_to_equity ?? ms?.debt_to_equity ?? null;
  if (debtToEquity != null && debtToEquity > 1.0 && earningsYield != null) {
    if (earningsYield <= 0) {
      flags.push({
        kind: "high_leverage_vs_fcf",
        debtToEquity,
        fcfYield: earningsYield,
        impliedPayoffYears: null,
        maxDebtToFcfYears: tolerances.maxDebtToFcfYears,
        message:
          `High leverage (D/E ${debtToEquity.toFixed(2)} > 1.0) paired with non-positive FCF yield ` +
          `(${fmtPct(earningsYield)}) — debt cannot be retired from current cash flow.`,
      });
    } else {
      const impliedPayoffYears = Number(
        ((debtToEquity / (1 + debtToEquity)) / earningsYield).toFixed(2)
      );
      if (impliedPayoffYears > tolerances.maxDebtToFcfYears) {
        flags.push({
          kind: "high_leverage_vs_fcf",
          debtToEquity,
          fcfYield: earningsYield,
          impliedPayoffYears,
          maxDebtToFcfYears: tolerances.maxDebtToFcfYears,
          message:
            `High leverage (D/E ${debtToEquity.toFixed(2)} > 1.0) with weak FCF yield ` +
            `(${fmtPct(earningsYield)}) implies ~${impliedPayoffYears.toFixed(1)}y debt payoff ` +
            `(>${tolerances.maxDebtToFcfYears}y limit).`,
        });
      }
    }
  }

  return {
    ticker,
    ok: flags.length === 0,
    roicLatest,
    roic5YrMedian,
    roicTrend,
    earningsYield,
    fcfMarginLatest,
    fcfMargin5YrMedian,
    grossMarginLatest,
    grossMargin5YrMedian,
    morningstarFcf3YrTrend,
    morningstarFcf5YrForecastCagr,
    flags,
  };
}

/**
 * Cache-only DB loader for a single ticker's compounder & forensic metrics.
 * Makes zero external network calls.
 */
export async function loadTickerCompounderMetricsFromDb(
  db: Db,
  rawTicker: string,
  tolerances = loadCompounderTolerances()
): Promise<TickerCompounderMetrics> {
  const ticker = rawTicker.trim().toUpperCase();
  const [finnhub, morningstar, finnhubHistory, morningstarHistory] = await Promise.all([
    db.getLatestFundamentals(ticker, "finnhub"),
    db.getLatestFundamentals(ticker, "morningstar"),
    db.getFundamentalsHistory(ticker, "finnhub", 12),
    db.getFundamentalsHistory(ticker, "morningstar", 12),
  ]);
  return computeTickerCompounderMetrics({
    ticker,
    finnhub,
    morningstar,
    finnhubHistory,
    morningstarHistory,
    tolerances,
  });
}

/**
 * Cache-only DB loader for the full tracked ticker universe (positions + watchlist).
 * Makes zero external network calls.
 */
export async function loadUniverseCompounderMetricsFromDb(
  db: Db,
  tolerances = loadCompounderTolerances()
): Promise<UniverseCompounderMetricsReport> {
  const tickers = (await resolveTickerUniverse(db)).sort();
  const results = await Promise.all(
    tickers.map((t) => loadTickerCompounderMetricsFromDb(db, t, tolerances))
  );
  return {
    total: results.length,
    clean: results.filter((r) => r.ok).map((r) => r.ticker),
    flagged: results.filter((r) => !r.ok),
    tickers: results,
    tolerances,
  };
}
