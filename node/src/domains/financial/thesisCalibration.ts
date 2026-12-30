import * as fs from "fs";
import type {
  Db,
  FundamentalsRow,
  QuoteRow,
  SignalOutcomeRow,
  SignalRow,
  ThesisCheckpointOperator,
  ThesisCheckpointRow,
} from "../../core/db";
import { resolveTickerUniverse } from "./cliHelpers";
import { defaultQualityBarPath } from "./dataQuality";
import {
  readTickerCheckpointsFromBrain,
  type ParsedThesisCheckpoint,
  type SupportedCheckpointMetric,
} from "./thesisCoverage";

export const CALIBRATION_HORIZONS = [90, 365, 1095] as const;
export type CalibrationHorizonDays = (typeof CALIBRATION_HORIZONS)[number];

export const CALIBRATED_STRATEGY_PREFIXES = ["[Buffett]", "[Long-term]"] as const;
export type CalibratedStrategyPrefix = (typeof CALIBRATED_STRATEGY_PREFIXES)[number];

export interface CalibrationTolerances {
  calibrationMinTotalOutcomes: number;
  calibrationMinBucketOutcomes: number;
  calibrationMinDistinctTickers: number;
  calibrationAnomalyBrierThreshold: number;
  calibrationAnomalyGapThreshold: number;
}

export const DEFAULT_CALIBRATION_TOLERANCES: CalibrationTolerances = {
  calibrationMinTotalOutcomes: 12,
  calibrationMinBucketOutcomes: 5,
  calibrationMinDistinctTickers: 4,
  calibrationAnomalyBrierThreshold: 0.22,
  calibrationAnomalyGapThreshold: 0.15,
};

export interface CalibrationBucketStats {
  bucket: string;
  count: number;
  avgConfidence: number | null;
  hitRate: number | null;
  overconfidenceGap: number | null;
  meanBrierScore: number | null;
}

export interface CalibrationAnomaly {
  dimension: "confidence_bucket" | "uncertainty_tier";
  bucket: string;
  count: number;
  avgConfidence: number;
  hitRate: number;
  overconfidenceGap: number;
  meanBrierScore: number;
}

export interface CalibrationSampleGate {
  passed: boolean;
  scoredOutcomeCount: number;
  distinctTickerCount: number;
  minTotalOutcomes: number;
  minDistinctTickers: number;
  minBucketOutcomes: number;
  anomalousBuckets: CalibrationAnomaly[];
  reason: string;
}

export interface CalibrationSummary {
  strategyPrefix: string;
  totalOutcomes: number;
  scoredOutcomeCount: number;
  insufficientDataCount: number;
  distinctTickers: string[];
  overallMeanBrierScore: number | null;
  overallHitRate: number | null;
  overallAvgConfidence: number | null;
  overallOverconfidenceGap: number | null;
  byConfidenceBucket: CalibrationBucketStats[];
  byUncertaintyTier: CalibrationBucketStats[];
  sampleGate: CalibrationSampleGate;
}

export interface CalibrationContextPayload {
  ticker: string | null;
  tickerCheckpoints: Array<
    ThesisCheckpointRow | (ParsedThesisCheckpoint & { ticker: string; status: "pending" })
  >;
  tickerOutcomes: SignalOutcomeRow[];
  strategyCalibration: Record<string, CalibrationSummary>;
}

const CONFIDENCE_BUCKETS = [
  { label: "0.50-0.69", min: 0.5, max: 0.7 },
  { label: "0.70-0.84", min: 0.7, max: 0.85 },
  { label: "0.85-1.00", min: 0.85, max: 1.000001 },
] as const;

const UNCERTAINTY_TIERS = ["Low", "Medium", "High", "Very High"] as const;

const MOAT_RANK: Record<string, number> = {
  none: 0,
  narrow: 1,
  wide: 2,
};

const CAP_ALLOC_RANK: Record<string, number> = {
  poor: 0,
  standard: 1,
  exemplary: 2,
};

const CHECKPOINT_EXPIRY_GRACE_DAYS = 180;

export function parseCalibrationTolerances(markdown: string): CalibrationTolerances {
  const result: CalibrationTolerances = { ...DEFAULT_CALIBRATION_TOLERANCES };
  const keys: Array<keyof Pick<CalibrationTolerances, "calibrationMinTotalOutcomes" | "calibrationMinBucketOutcomes">> =
    ["calibrationMinTotalOutcomes", "calibrationMinBucketOutcomes"];
  for (const key of keys) {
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

export function loadCalibrationTolerances(qualityBarPath = defaultQualityBarPath()): CalibrationTolerances {
  if (!fs.existsSync(qualityBarPath)) {
    return { ...DEFAULT_CALIBRATION_TOLERANCES };
  }
  return parseCalibrationTolerances(fs.readFileSync(qualityBarPath, "utf8"));
}

function toDayIso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function parseDayMs(raw: string): number {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return Date.parse(`${trimmed}T00:00:00.000Z`);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(trimmed)) {
    return Date.parse(`${trimmed.replace(" ", "T")}Z`);
  }
  return Date.parse(trimmed);
}

function round4(n: number): number {
  return Number(n.toFixed(4));
}

function extractMetricValueForCheckpoint(
  metric: SupportedCheckpointMetric,
  finnhub: FundamentalsRow | undefined,
  morningstar: FundamentalsRow | undefined,
  quote: QuoteRow | undefined
): string | number | null {
  switch (metric) {
    // Morningstar-exclusive valuation & analyst moat/allocation judgments
    case "fair_value":
      return morningstar?.fair_value ?? null;
    case "price_to_fair_value": {
      if (morningstar?.price_to_fair_value != null) return morningstar.price_to_fair_value;
      if (quote?.close != null && morningstar?.fair_value != null && morningstar.fair_value > 0) {
        return round4(quote.close / morningstar.fair_value);
      }
      return null;
    }
    case "economic_moat":
      return morningstar?.economic_moat ?? null;
    case "capital_allocation":
      return morningstar?.capital_allocation ?? null;

    // Finnhub primary ratio & margin metrics (never averaged with Morningstar)
    case "fcf_margin":
      return finnhub?.fcf_margin ?? null;
    case "roic":
      return finnhub?.roic ?? null;
    case "gross_margin":
      return finnhub?.gross_margin ?? null;
    case "fcf_yield":
      return finnhub?.fcf_yield ?? morningstar?.fcf_yield ?? null;
    case "revenue_growth":
      return finnhub?.revenue_growth ?? morningstar?.revenue_growth ?? null;
    case "earnings_growth":
      return finnhub?.earnings_growth ?? morningstar?.earnings_growth ?? null;
    case "debt_to_equity":
      return finnhub?.debt_to_equity ?? morningstar?.debt_to_equity ?? null;
  }
}

export function compareCheckpointValue(
  metric: string,
  actual: string | number,
  operator: ThesisCheckpointOperator,
  targetRaw: string
): boolean | null {
  if (metric === "economic_moat" || metric === "capital_allocation") {
    const rankTable = metric === "economic_moat" ? MOAT_RANK : CAP_ALLOC_RANK;
    const actualNorm = String(actual).trim().toLowerCase();
    const targetNorm = targetRaw.trim().toLowerCase();
    if (operator === "==") return actualNorm === targetNorm;
    const aRank = rankTable[actualNorm];
    const tRank = rankTable[targetNorm];
    if (aRank === undefined || tRank === undefined) return null;
    return compareNumbers(aRank, operator, tRank);
  }

  const aNum = typeof actual === "number" ? actual : Number(actual);
  const tNum = Number(targetRaw);
  if (!Number.isFinite(aNum) || !Number.isFinite(tNum)) return null;
  return compareNumbers(aNum, operator, tNum);
}

function compareNumbers(a: number, op: ThesisCheckpointOperator, b: number): boolean {
  switch (op) {
    case ">=":
      return a >= b - 1e-12;
    case "<=":
      return a <= b + 1e-12;
    case "==":
      return Math.abs(a - b) <= 1e-9;
    case ">":
      return a > b;
    case "<":
      return a < b;
  }
}

/**
 * Syncs read-only `## Checkpoints` bullets from a ticker's brain markdown file into
 * `thesis_checkpoints` and deterministically evaluates matured (`target_date <= today`)
 * checkpoints against cached `fundamentals` (Finnhub for ratios/margins, Morningstar
 * for `fair_value` / `economic_moat` / `capital_allocation`). Zero network calls and
 * zero writes to brain markdown files.
 */
export async function evaluateTickerCheckpoints(opts: {
  db: Db;
  ticker: string;
  brainRoot?: string;
  now?: Date;
}): Promise<ThesisCheckpointRow[]> {
  const ticker = opts.ticker.trim().toUpperCase();
  const now = opts.now ?? new Date();
  const todayIso = toDayIso(now);

  if (opts.brainRoot) {
    const parsed = readTickerCheckpointsFromBrain(opts.brainRoot, ticker);
    if (parsed.length > 0) {
      const existingTicker = await opts.db.query<{ symbol: string }>(
        "SELECT symbol FROM tickers WHERE symbol = $1",
        [ticker]
      );
      if (existingTicker.length > 0) {
        for (const cp of parsed) {
          await opts.db.upsertThesisCheckpoint({
            ticker,
            target_date: cp.targetDate,
            metric: cp.metric,
            operator: cp.operator,
            target_value: cp.targetValue,
            description: cp.description,
            created_at: now.toISOString(),
          });
        }
      }
    }
  }

  const checkpoints = await opts.db.getThesisCheckpoints(ticker);
  if (checkpoints.length === 0) return [];

  const [finnhub, morningstar, quote] = await Promise.all([
    opts.db.getLatestFundamentals(ticker, "finnhub"),
    opts.db.getLatestFundamentals(ticker, "morningstar"),
    opts.db.getLatestQuote(ticker),
  ]);

  let mutated = false;
  for (const cp of checkpoints) {
    if (cp.status !== "pending") continue;
    if (cp.target_date > todayIso) continue;

    const actual = extractMetricValueForCheckpoint(
      cp.metric as SupportedCheckpointMetric,
      finnhub,
      morningstar,
      quote
    );
    if (actual == null) {
      const ageDays = Math.floor((now.getTime() - parseDayMs(cp.target_date)) / 86_400_000);
      if (ageDays > CHECKPOINT_EXPIRY_GRACE_DAYS) {
        await opts.db.upsertThesisCheckpoint({
          ticker: cp.ticker,
          target_date: cp.target_date,
          metric: cp.metric,
          operator: cp.operator,
          target_value: cp.target_value,
          description: cp.description,
          status: "expired",
          evaluated_at: now.toISOString(),
          actual_value: null,
        });
        mutated = true;
      }
      continue;
    }

    const passed = compareCheckpointValue(cp.metric, actual, cp.operator, cp.target_value);
    if (passed === null) continue;

    await opts.db.upsertThesisCheckpoint({
      ticker: cp.ticker,
      target_date: cp.target_date,
      metric: cp.metric,
      operator: cp.operator,
      target_value: cp.target_value,
      description: cp.description,
      status: passed ? "passed" : "failed",
      evaluated_at: now.toISOString(),
      actual_value: String(actual),
    });
    mutated = true;
  }

  return mutated ? opts.db.getThesisCheckpoints(ticker) : checkpoints;
}

export async function evaluateUniverseCheckpoints(opts: {
  db: Db;
  brainRoot?: string;
  now?: Date;
}): Promise<ThesisCheckpointRow[]> {
  const tickers = (await resolveTickerUniverse(opts.db)).sort();
  const rows: ThesisCheckpointRow[] = [];
  for (const ticker of tickers) {
    const evaluated = await evaluateTickerCheckpoints({
      db: opts.db,
      ticker,
      brainRoot: opts.brainRoot,
      now: opts.now,
    });
    rows.push(...evaluated);
  }
  return rows;
}

export function extractCalibratedStrategyPrefix(reasoning: string): CalibratedStrategyPrefix | null {
  for (const prefix of CALIBRATED_STRATEGY_PREFIXES) {
    if (reasoning.startsWith(prefix)) return prefix;
  }
  return null;
}

function pickEntryRow<T extends { as_of_date?: string; date?: string }>(
  rowsDesc: T[],
  entryDay: string,
  evalDay: string
): T | undefined {
  const getDay = (r: T) => (r.as_of_date ?? r.date ?? "").slice(0, 10);
  // Rows arrive DESC: first row <= entryDay is the most recent snapshot at/before signal creation.
  const onOrBefore = rowsDesc.find((r) => getDay(r) <= entryDay);
  if (onOrBefore) return onOrBefore;

  // Fallback: earliest snapshot within +14d of signal creation (strictly before evalDay).
  const graceEnd = toDayIso(new Date(parseDayMs(entryDay) + 14 * 86_400_000));
  const nearEntry = rowsDesc.filter((r) => {
    const d = getDay(r);
    return d > entryDay && d <= graceEnd && d < evalDay;
  });
  return nearEntry[nearEntry.length - 1];
}

function pickEvalRow<T extends { as_of_date?: string; date?: string }>(
  rowsDesc: T[],
  entryRowDay: string | undefined,
  entryDay: string,
  evalDay: string
): T | undefined {
  const getDay = (r: T) => (r.as_of_date ?? r.date ?? "").slice(0, 10);
  const minAfterDay = entryRowDay && entryRowDay > entryDay ? entryRowDay : entryDay;
  const windowStart = toDayIso(new Date(parseDayMs(evalDay) - 14 * 86_400_000));
  const candidates = rowsDesc.filter((r) => {
    const d = getDay(r);
    return d > minAfterDay && d >= windowStart;
  });
  if (candidates.length === 0) return undefined;

  const targetMs = parseDayMs(evalDay);
  let best = candidates[0];
  let bestDist = Math.abs(parseDayMs(getDay(best)) - targetMs);
  for (const c of candidates.slice(1)) {
    const dist = Math.abs(parseDayMs(getDay(c)) - targetMs);
    if (dist < bestDist) {
      best = c;
      bestDist = dist;
    }
  }
  return best;
}

function resolveFcfPositive(
  finnhub: FundamentalsRow | undefined,
  morningstar: FundamentalsRow | undefined
): number | null {
  if (finnhub?.fcf_positive != null) return finnhub.fcf_positive;
  if (finnhub?.fcf_margin != null) return finnhub.fcf_margin > 0 ? 1 : 0;
  if (finnhub?.fcf_yield != null) return finnhub.fcf_yield > 0 ? 1 : 0;
  if (morningstar?.fcf != null) return morningstar.fcf > 0 ? 1 : 0;
  if (morningstar?.fcf_yield != null) return morningstar.fcf_yield > 0 ? 1 : 0;
  return null;
}

/**
 * Pure fundamental outcome scorer (`1` = thesis held/compounded, `0` = thesis impaired,
 * `null` = insufficient post-entry fundamental data). Scores business value progression
 * rather than short-term stock price momentum.
 */
export function scoreFundamentalSignalOutcome(opts: {
  recommendation: string;
  confidence: number;
  entryPrice: number | null;
  evalPrice: number | null;
  entryFinnhub?: FundamentalsRow;
  evalFinnhub?: FundamentalsRow;
  entryMorningstar?: FundamentalsRow;
  evalMorningstar?: FundamentalsRow;
  failedCheckpointsCount?: number;
}): {
  fundamentalThesisHeld: 1 | 0 | null;
  brierScore: number | null;
  notes: string;
} {
  const failedCp = opts.failedCheckpointsCount ?? 0;
  const entryFv = opts.entryMorningstar?.fair_value ?? null;
  const evalFv = opts.evalMorningstar?.fair_value ?? null;
  const fvChange =
    entryFv != null && entryFv > 0 && evalFv != null ? (evalFv - entryFv) / entryFv : null;

  const entryMoat = opts.entryMorningstar?.economic_moat ?? null;
  const evalMoat = opts.evalMorningstar?.economic_moat ?? null;
  const entryMoatRank = entryMoat ? MOAT_RANK[entryMoat.trim().toLowerCase()] : undefined;
  const evalMoatRank = evalMoat ? MOAT_RANK[evalMoat.trim().toLowerCase()] : undefined;
  const moatDowngraded =
    entryMoatRank !== undefined && evalMoatRank !== undefined && evalMoatRank < entryMoatRank;

  const entryCap = opts.entryMorningstar?.capital_allocation?.trim().toLowerCase();
  const evalCap = opts.evalMorningstar?.capital_allocation?.trim().toLowerCase();
  const capDroppedToPoor = evalCap === "poor" && entryCap !== "poor";

  const entryFcfPos = resolveFcfPositive(opts.entryFinnhub, opts.entryMorningstar);
  const evalFcfPos = resolveFcfPositive(opts.evalFinnhub, opts.evalMorningstar);

  const hasEvalFundamentals = Boolean(opts.evalMorningstar || opts.evalFinnhub);
  if (!hasEvalFundamentals && failedCp === 0) {
    return {
      fundamentalThesisHeld: null,
      brierScore: null,
      notes: "Insufficient post-signal fundamental snapshots to score outcome.",
    };
  }

  let outcome: 1 | 0 | null = null;
  const reasons: string[] = [];

  if (opts.recommendation === "BUY" || opts.recommendation === "HOLD") {
    if (fvChange != null && fvChange < -0.05) {
      reasons.push(`fair_value cut ${(fvChange * 100).toFixed(1)}%`);
    }
    if (moatDowngraded) {
      reasons.push(`economic_moat downgraded (${entryMoat} -> ${evalMoat})`);
    }
    if (capDroppedToPoor) {
      reasons.push("capital_allocation dropped to Poor");
    }
    if (failedCp > 0) {
      reasons.push(`${failedCp} thesis checkpoint(s) failed`);
    }
    if (evalFcfPos === 0 && (entryFcfPos === 1 || entryFcfPos == null)) {
      reasons.push("free cash flow turned negative");
    }

    if (reasons.length > 0) {
      outcome = 0;
    } else {
      const fvHeld = fvChange == null || fvChange >= -0.03;
      const moatHeld = !moatDowngraded && (evalMoatRank !== undefined || fvChange !== null || evalFcfPos !== null);
      const fcfHeld = evalFcfPos === 1 || (evalFcfPos == null && failedCp === 0 && fvChange != null);
      if (fvHeld && moatHeld && fcfHeld) {
        outcome = 1;
        const summaryParts: string[] = [];
        if (fvChange != null) {
          summaryParts.push(`fair_value ${fvChange >= 0 ? "+" : ""}${(fvChange * 100).toFixed(1)}%`);
        }
        if (evalMoat) summaryParts.push(`moat ${evalMoat}`);
        if (evalFcfPos === 1) summaryParts.push("FCF positive");
        reasons.push(summaryParts.join(", ") || "fundamental checks held");
      } else {
        return {
          fundamentalThesisHeld: null,
          brierScore: null,
          notes: "Post-signal snapshot lacked conclusive fair_value/moat/FCF change.",
        };
      }
    }
  } else if (opts.recommendation === "SELL") {
    const entryPfv =
      opts.entryMorningstar?.price_to_fair_value ??
      (opts.entryPrice != null && entryFv != null && entryFv > 0 ? opts.entryPrice / entryFv : null);
    const evalPfv =
      opts.evalMorningstar?.price_to_fair_value ??
      (opts.evalPrice != null && evalFv != null && evalFv > 0 ? opts.evalPrice / evalFv : null);
    const valuationCompressed =
      entryPfv != null && entryPfv > 1.05 && evalPfv != null && evalPfv <= entryPfv - 0.05;

    if (
      (fvChange != null && fvChange < -0.03) ||
      moatDowngraded ||
      evalCap === "poor" ||
      evalFcfPos === 0 ||
      failedCp > 0 ||
      valuationCompressed
    ) {
      outcome = 1;
      reasons.push(
        valuationCompressed
          ? `valuation compressed (${entryPfv!.toFixed(2)}x -> ${evalPfv!.toFixed(2)}x FVE)`
          : "subsequent fundamentals deteriorated as warned"
      );
    } else if (
      (fvChange != null && fvChange >= 0.03 && !moatDowngraded && evalFcfPos !== 0) ||
      (fvChange != null && fvChange >= 0 && evalFcfPos === 1 && !moatDowngraded)
    ) {
      outcome = 0;
      reasons.push("business continued compounding cleanly after SELL");
    } else {
      return {
        fundamentalThesisHeld: null,
        brierScore: null,
        notes: "Insufficient post-SELL fundamental divergence to score.",
      };
    }
  }

  if (outcome === null) {
    return {
      fundamentalThesisHeld: null,
      brierScore: null,
      notes: "Unrecognized recommendation or inconclusive fundamental data.",
    };
  }

  const clampedConfidence = Math.min(1, Math.max(0, opts.confidence));
  const brierScore = Number(Math.pow(clampedConfidence - outcome, 2).toFixed(6));
  return {
    fundamentalThesisHeld: outcome,
    brierScore,
    notes: reasons.join("; "),
  };
}

/**
 * Evaluates matured `[Buffett]` and `[Long-term]` signals across `[90, 365, 1095]`
 * day horizons using cached historical `fundamentals` and `quotes`, persisting
 * results into `signal_outcomes`. Zero external API calls.
 */
export async function evaluateMaturedSignals(opts: {
  db: Db;
  brainRoot?: string;
  horizons?: readonly number[];
  now?: Date;
}): Promise<{ evaluatedCount: number; outcomes: SignalOutcomeRow[] }> {
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const horizons = opts.horizons ?? CALIBRATION_HORIZONS;

  if (opts.brainRoot) {
    await evaluateUniverseCheckpoints({ db: opts.db, brainRoot: opts.brainRoot, now });
  }

  const allCheckpoints = await opts.db.getThesisCheckpoints();
  const checkpointsByTicker = new Map<string, ThesisCheckpointRow[]>();
  for (const cp of allCheckpoints) {
    const list = checkpointsByTicker.get(cp.ticker) ?? [];
    list.push(cp);
    checkpointsByTicker.set(cp.ticker, list);
  }

  const historyCache = new Map<
    string,
    { finnhub: FundamentalsRow[]; morningstar: FundamentalsRow[]; quotes: QuoteRow[] }
  >();
  const getTickerHistory = async (ticker: string) => {
    const cached = historyCache.get(ticker);
    if (cached) return cached;
    const [finnhub, morningstar, quotes] = await Promise.all([
      opts.db.getFundamentalsHistory(ticker, "finnhub", 60),
      opts.db.getFundamentalsHistory(ticker, "morningstar", 60),
      opts.db.getQuotes(ticker, 1500),
    ]);
    const loaded = { finnhub, morningstar, quotes };
    historyCache.set(ticker, loaded);
    return loaded;
  };

  let evaluatedCount = 0;

  for (const horizonDays of horizons) {
    const unevaluated = await opts.db.getUnevaluatedSignals(horizonDays, nowIso);
    for (const sig of unevaluated) {
      const strategyPrefix = extractCalibratedStrategyPrefix(sig.reasoning);
      if (!strategyPrefix) continue;

      const sigMs = parseDayMs(sig.date);
      if (!Number.isFinite(sigMs)) continue;
      const entryDay = toDayIso(new Date(sigMs));
      const evalDay = toDayIso(new Date(sigMs + horizonDays * 86_400_000));

      const hist = await getTickerHistory(sig.ticker);
      const entryFinnhub = pickEntryRow(hist.finnhub, entryDay, evalDay);
      const evalFinnhub = pickEvalRow(hist.finnhub, entryFinnhub?.as_of_date, entryDay, evalDay);
      const entryMorningstar = pickEntryRow(hist.morningstar, entryDay, evalDay);
      const evalMorningstar = pickEvalRow(hist.morningstar, entryMorningstar?.as_of_date, entryDay, evalDay);
      const entryQuote = pickEntryRow(hist.quotes, entryDay, evalDay);
      const evalQuote = pickEvalRow(hist.quotes, entryQuote?.date, entryDay, evalDay);

      const failedCheckpointsCount = (checkpointsByTicker.get(sig.ticker) ?? []).filter(
        (cp) => cp.status === "failed" && cp.target_date >= entryDay && cp.target_date <= toDayIso(now)
      ).length;

      const scored = scoreFundamentalSignalOutcome({
        recommendation: sig.recommendation,
        confidence: sig.confidence,
        entryPrice: entryQuote?.close ?? null,
        evalPrice: evalQuote?.close ?? null,
        entryFinnhub,
        evalFinnhub,
        entryMorningstar,
        evalMorningstar,
        failedCheckpointsCount,
      });

      const ok = await opts.db.upsertSignalOutcome({
        signal_id: sig.id,
        ticker: sig.ticker,
        strategy_prefix: strategyPrefix,
        horizon_days: horizonDays,
        evaluated_at: nowIso,
        entry_price: entryQuote?.close ?? null,
        eval_price: evalQuote?.close ?? null,
        entry_fair_value: entryMorningstar?.fair_value ?? null,
        eval_fair_value: evalMorningstar?.fair_value ?? null,
        entry_moat: entryMorningstar?.economic_moat ?? null,
        eval_moat: evalMorningstar?.economic_moat ?? null,
        entry_fcf_margin: entryFinnhub?.fcf_margin ?? null,
        eval_fcf_margin: evalFinnhub?.fcf_margin ?? null,
        fundamental_thesis_held: scored.fundamentalThesisHeld,
        brier_score: scored.brierScore,
        notes: scored.notes,
      });
      if (ok) evaluatedCount++;
    }
  }

  const outcomes = await opts.db.getSignalOutcomes();
  return { evaluatedCount, outcomes };
}

interface EnrichedScoredOutcome {
  outcome: SignalOutcomeRow;
  confidence: number;
  uncertaintyTier: string;
}

function computeBucketStats(label: string, items: EnrichedScoredOutcome[]): CalibrationBucketStats {
  if (items.length === 0) {
    return {
      bucket: label,
      count: 0,
      avgConfidence: null,
      hitRate: null,
      overconfidenceGap: null,
      meanBrierScore: null,
    };
  }
  const count = items.length;
  const avgConfidence = items.reduce((sum, i) => sum + i.confidence, 0) / count;
  const hitRate = items.reduce((sum, i) => sum + (i.outcome.fundamental_thesis_held ?? 0), 0) / count;
  const meanBrierScore = items.reduce((sum, i) => sum + (i.outcome.brier_score ?? 0), 0) / count;
  return {
    bucket: label,
    count,
    avgConfidence: round4(avgConfidence),
    hitRate: round4(hitRate),
    overconfidenceGap: round4(avgConfidence - hitRate),
    meanBrierScore: round4(meanBrierScore),
  };
}

/**
 * Pure Tetlock Brier calibration aggregator by confidence bucket (`0.50-0.69`,
 * `0.70-0.84`, `0.85-1.00`) and Morningstar `uncertainty` tier (`Low`, `Medium`,
 * `High`, `Very High`), plus the two-tier statistical sample gate parsed from
 * `references/quality-bar.md`.
 */
export function buildCalibrationSummary(opts: {
  strategyPrefix?: string;
  outcomes: SignalOutcomeRow[];
  signalsById: Map<number, Pick<SignalRow, "confidence">> | Record<number, Pick<SignalRow, "confidence">>;
  uncertaintyByTicker?: Map<string, string | null | undefined> | Record<string, string | null | undefined>;
  tolerances?: CalibrationTolerances;
}): CalibrationSummary {
  const strategyPrefix = opts.strategyPrefix ?? "[Buffett]";
  const tolerances = opts.tolerances ?? loadCalibrationTolerances();
  const filtered = opts.outcomes.filter((o) => o.strategy_prefix === strategyPrefix);

  const getSignal = (id: number) =>
    opts.signalsById instanceof Map ? opts.signalsById.get(id) : opts.signalsById[id];
  const getUncertainty = (ticker: string) => {
    if (!opts.uncertaintyByTicker) return undefined;
    return opts.uncertaintyByTicker instanceof Map
      ? opts.uncertaintyByTicker.get(ticker)
      : opts.uncertaintyByTicker[ticker];
  };

  const scored: EnrichedScoredOutcome[] = [];
  let insufficientDataCount = 0;

  for (const o of filtered) {
    if (o.fundamental_thesis_held == null || o.brier_score == null) {
      insufficientDataCount++;
      continue;
    }
    const sig = getSignal(o.signal_id);
    // Recover confidence deterministically from Brier score if signal lookup is omitted.
    const inferredConf =
      o.fundamental_thesis_held === 1
        ? 1 - Math.sqrt(Math.max(0, o.brier_score))
        : Math.sqrt(Math.max(0, o.brier_score));
    const confidence = sig ? sig.confidence : round4(inferredConf);
    const rawUnc = getUncertainty(o.ticker)?.trim();
    const matchedTier = UNCERTAINTY_TIERS.find((t) => t.toLowerCase() === (rawUnc ?? "").toLowerCase());
    scored.push({
      outcome: o,
      confidence,
      uncertaintyTier: matchedTier ?? "Unknown",
    });
  }

  const distinctTickers = [...new Set(scored.map((s) => s.outcome.ticker))].sort();
  const overall = computeBucketStats("overall", scored);

  const byConfidenceBucket = CONFIDENCE_BUCKETS.map((b) =>
    computeBucketStats(
      b.label,
      scored.filter((s) => s.confidence >= b.min && s.confidence < b.max)
    )
  );

  const byUncertaintyTier = UNCERTAINTY_TIERS.map((tier) =>
    computeBucketStats(
      tier,
      scored.filter((s) => s.uncertaintyTier === tier)
    )
  );

  const anomalousBuckets: CalibrationAnomaly[] = [];
  const checkAnomalies = (
    dimension: "confidence_bucket" | "uncertainty_tier",
    buckets: CalibrationBucketStats[]
  ) => {
    for (const b of buckets) {
      if (
        b.count >= tolerances.calibrationMinBucketOutcomes &&
        b.meanBrierScore != null &&
        b.overconfidenceGap != null &&
        b.avgConfidence != null &&
        b.hitRate != null &&
        (b.meanBrierScore > tolerances.calibrationAnomalyBrierThreshold ||
          Math.abs(b.overconfidenceGap) > tolerances.calibrationAnomalyGapThreshold)
      ) {
        anomalousBuckets.push({
          dimension,
          bucket: b.bucket,
          count: b.count,
          avgConfidence: b.avgConfidence,
          hitRate: b.hitRate,
          overconfidenceGap: b.overconfidenceGap,
          meanBrierScore: b.meanBrierScore,
        });
      }
    }
  };
  checkAnomalies("confidence_bucket", byConfidenceBucket);
  checkAnomalies("uncertainty_tier", byUncertaintyTier);

  const meetsTotal = scored.length >= tolerances.calibrationMinTotalOutcomes;
  const meetsTickers = distinctTickers.length >= tolerances.calibrationMinDistinctTickers;
  const hasAnomaly = anomalousBuckets.length > 0;
  const passed = meetsTotal && meetsTickers && hasAnomaly;

  let reason: string;
  if (!meetsTotal || !meetsTickers) {
    reason =
      `Insufficient sample size (${scored.length}/${tolerances.calibrationMinTotalOutcomes} outcomes across ` +
      `${distinctTickers.length}/${tolerances.calibrationMinDistinctTickers} distinct tickers).`;
  } else if (!hasAnomaly) {
    reason =
      `Calibration within bounds across ${scored.length} outcomes (${distinctTickers.length} tickers); ` +
      `no bucket with >=${tolerances.calibrationMinBucketOutcomes} outcomes exceeded Brier > ${tolerances.calibrationAnomalyBrierThreshold} or |gap| > ${tolerances.calibrationAnomalyGapThreshold}.`;
  } else {
    reason =
      `Sample gate passed (${scored.length} outcomes across ${distinctTickers.length} tickers) with ` +
      `${anomalousBuckets.length} miscalibrated bucket(s).`;
  }

  return {
    strategyPrefix,
    totalOutcomes: filtered.length,
    scoredOutcomeCount: scored.length,
    insufficientDataCount,
    distinctTickers,
    overallMeanBrierScore: overall.meanBrierScore,
    overallHitRate: overall.hitRate,
    overallAvgConfidence: overall.avgConfidence,
    overallOverconfidenceGap: overall.overconfidenceGap,
    byConfidenceBucket,
    byUncertaintyTier,
    sampleGate: {
      passed,
      scoredOutcomeCount: scored.length,
      distinctTickerCount: distinctTickers.length,
      minTotalOutcomes: tolerances.calibrationMinTotalOutcomes,
      minDistinctTickers: tolerances.calibrationMinDistinctTickers,
      minBucketOutcomes: tolerances.calibrationMinBucketOutcomes,
      anomalousBuckets,
      reason,
    },
  };
}

/**
 * Read-only loader for `contextTools["calibration"]` and `GET /api/domains/financial/calibration`:
 * reads cached `thesis_checkpoints` (plus any unsynced brain markdown checkpoints),
 * `signal_outcomes`, `signals`, and Morningstar `uncertainty` tiers from Postgres
 * without making any external network calls or DB mutations.
 */
export async function loadCalibrationContextFromDb(opts: {
  db: Db;
  subject?: string;
  brainRoot?: string;
  tolerances?: CalibrationTolerances;
}): Promise<CalibrationContextPayload> {
  const trimmed = (opts.subject ?? "").trim();
  const isAll = trimmed === "" || trimmed === "*" || trimmed.toLowerCase() === "all";
  const ticker = isAll ? null : trimmed.toUpperCase();

  const [dbCheckpoints, allOutcomes, allSignals, universeTickers] = await Promise.all([
    ticker ? opts.db.getThesisCheckpoints(ticker) : opts.db.getThesisCheckpoints(),
    opts.db.getSignalOutcomes({ limit: 1000 }),
    opts.db.getAllSignals(1000),
    resolveTickerUniverse(opts.db),
  ]);

  // Merge any read-only brain markdown checkpoints not yet persisted in thesis_checkpoints.
  const tickerCheckpoints: CalibrationContextPayload["tickerCheckpoints"] = [...dbCheckpoints];
  if (ticker && opts.brainRoot) {
    const existingKeys = new Set(
      dbCheckpoints.map(
        (c) => `${c.ticker}|${c.target_date}|${c.metric}|${c.operator}|${c.target_value}`
      )
    );
    for (const cp of readTickerCheckpointsFromBrain(opts.brainRoot, ticker)) {
      const key = `${ticker}|${cp.targetDate}|${cp.metric}|${cp.operator}|${cp.targetValue}`;
      if (!existingKeys.has(key)) {
        tickerCheckpoints.push({ ...cp, ticker, status: "pending" });
      }
    }
  }

  const signalsById = new Map<number, Pick<SignalRow, "confidence">>();
  for (const s of allSignals) signalsById.set(s.id, { confidence: s.confidence });

  const distinctOutcomeTickers = [...new Set([...universeTickers, ...allOutcomes.map((o) => o.ticker)])];
  const uncertaintyByTicker = new Map<string, string | null | undefined>();
  await Promise.all(
    distinctOutcomeTickers.map(async (t) => {
      const mstar = await opts.db.getLatestFundamentals(t, "morningstar");
      uncertaintyByTicker.set(t, mstar?.uncertainty ?? null);
    })
  );

  const tolerances = opts.tolerances ?? loadCalibrationTolerances();
  const strategyCalibration: Record<string, CalibrationSummary> = {};
  for (const prefix of CALIBRATED_STRATEGY_PREFIXES) {
    strategyCalibration[prefix] = buildCalibrationSummary({
      strategyPrefix: prefix,
      outcomes: allOutcomes,
      signalsById,
      uncertaintyByTicker,
      tolerances,
    });
  }

  const tickerOutcomes = ticker ? allOutcomes.filter((o) => o.ticker === ticker) : allOutcomes;

  return {
    ticker,
    tickerCheckpoints,
    tickerOutcomes,
    strategyCalibration,
  };
}
