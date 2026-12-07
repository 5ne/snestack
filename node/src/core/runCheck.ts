import * as fs from "fs";
import * as path from "path";
import type { RunSummary } from "./runLog";

/**
 * Deterministic health check over the run summaries automations leave behind
 * (see core/runLog.ts). This is the half of "watch the automations" that needs
 * no judgment: was a run expected, did it happen, did it finish, did anything
 * fail or get truncated, did cost jump. A Claude watcher agent reads the
 * findings and does the investigating; this just makes the facts cheap to get.
 */

export interface RunExpectation {
  /** Domain/automation name shown in findings, e.g. "financial". */
  name: string;
  /**
   * Directory holding one YYYY-MM-DD subdirectory per run day. In single-run
   * mode (minRunsPerDay unset) that day directory IS the run (run.json lives
   * directly in it). In multi-run mode, the day directory instead holds one
   * timestamped subdirectory per run that day (e.g. HHMMSS/run.json) — for
   * automations like intraday refresh or swing-check that fire several times
   * a day rather than once.
   */
  runsRoot: string;
  /** Whether a run should exist for this local day. */
  expectedOn: (day: Date) => boolean;
  /** A run for today isn't expected until the local clock passes this hour. */
  graceHour: number;
  /** Don't expect runs before this date (YYYY-MM-DD) — e.g. before run logging existed. */
  since?: string;
  /**
   * For automations that run multiple times a day: the minimum number of
   * completed runs expected for the day once graceHour has passed. Switches
   * runsRoot/<date> from "is a run" to "holds runs" (see runsRoot above).
   * Cost-anomaly comparison is skipped in this mode — a single day's typical
   * per-run cost isn't a stable enough baseline across a handful of runs.
   */
  minRunsPerDay?: number;
}

export type Severity = "error" | "warn";

export interface Finding {
  severity: Severity;
  domain: string;
  date: string;
  code: "missing_run" | "incomplete_run" | "failed" | "degraded" | "model_errors" | "usage_limit" | "api_fallback" | "api_credit_exhausted" | "cost_anomaly" | "cache_stale" | "missing_thesis" | "database_unreachable" | "host_outage" | "brain_root_unreadable" | "stale_dryrun";
  message: string;
}

export function dayString(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function readSummary(dir: string): RunSummary | null {
  const file = path.join(dir, "run.json");
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as RunSummary;
  } catch {
    return null;
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Real (non-dry-run) summaries in a runs root, keyed by day, for cost comparison. */
function historicalCosts(runsRoot: string): Map<string, number> {
  const costs = new Map<string, number>();
  if (!fs.existsSync(runsRoot)) return costs;
  for (const name of fs.readdirSync(runsRoot)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(name)) continue;
    const s = readSummary(path.join(runsRoot, name));
    if (s && !s.dry_run && s.model_calls.est_cost_usd != null && s.model_calls.est_cost_usd > 0) {
      costs.set(name, s.model_calls.est_cost_usd);
    }
  }
  return costs;
}

/** Findings that only need one run's own summary — failed/degraded/errored/cost-anomalous. */
function findingsForSummary(
  exp: RunExpectation,
  date: string,
  summary: RunSummary,
  costs: Map<string, number>,
  labelSuffix: string
): Finding[] {
  const findings: Finding[] = [];

  if (summary.status === "failed") {
    const detail = summary.failed_steps
      .slice(0, 5)
      .map((f) => `${f.step}${f.subject ? ` ${f.subject}` : ""}${f.error ? ` — ${f.error.slice(0, 120)}` : ""}`)
      .join("; ");
    findings.push({
      severity: "error",
      domain: exp.name,
      date,
      code: "failed",
      message: `${labelSuffix}${summary.steps.failed} step(s) failed${detail ? `: ${detail}` : ""}${
        summary.failed_steps.length > 5 ? " …" : ""
      }`,
    });
  }
  if (summary.status === "degraded" || summary.truncated_steps.length || summary.model_calls.truncated) {
    findings.push({
      severity: "warn",
      domain: exp.name,
      date,
      code: "degraded",
      message: `${labelSuffix}${summary.model_calls.truncated} model call(s) hit max_tokens and were cut off${
        summary.truncated_steps.length
          ? ` (${summary.truncated_steps.map((t) => `${t.step}${t.subject ? ` ${t.subject}` : ""}`).join(", ")})`
          : ""
      }.`,
    });
  }
  const usageLimit = summary.model_calls.usage_limit ?? 0;
  const fallbacks = summary.model_calls.api_fallbacks ?? 0;
  const subFallbacks = summary.model_calls.subscription_fallbacks ?? 0;
  const rescuedFallbacks = fallbacks + subFallbacks;
  const unrescuedUsageLimit = Math.max(0, usageLimit - rescuedFallbacks);
  if (unrescuedUsageLimit > 0) {
    findings.push({
      severity: "error",
      domain: exp.name,
      date,
      code: "usage_limit",
      message: `${labelSuffix}${unrescuedUsageLimit} model call(s) hit the subscription usage limit; the run stopped (no fallback remained). Re-run later or on the next scheduled firing.`,
    });
  }
  if (fallbacks > 0) {
    findings.push({
      severity: "warn",
      domain: exp.name,
      date,
      code: "api_fallback",
      message: `${labelSuffix}${fallbacks} model call(s) fell back from a subscription CLI to the metered API (real spend).`,
    });
  }
  const exhausted = summary.model_calls.api_credit_exhausted ?? 0;
  if (exhausted > 0) {
    findings.push({
      severity: "error",
      domain: exp.name,
      date,
      code: "api_credit_exhausted",
      message: `${labelSuffix}The Anthropic API account is out of credit; the run stopped. Add credit; the next run picks the work up.`,
    });
  }
  // Only usage_limit errors are expected to be silently absorbed by a subscription fallback;
  // auth/missing-CLI errors (e.g. login_expired) still surface as model_errors warnings.
  const otherErrors = Math.max(0, summary.model_calls.errors - usageLimit - exhausted);
  if (otherErrors > 0) {
    findings.push({
      severity: "warn",
      domain: exp.name,
      date,
      code: "model_errors",
      message: `${labelSuffix}${otherErrors} model call(s) errored.`,
    });
  }

  const cost = summary.model_calls.est_cost_usd;
  if (cost != null && !summary.dry_run && !exp.minRunsPerDay) {
    const prior = [...costs.entries()].filter(([d]) => d < date).map(([, c]) => c);
    if (prior.length >= 3) {
      const typical = median(prior);
      if (cost > typical * 2) {
        findings.push({
          severity: "warn",
          domain: exp.name,
          date,
          code: "cost_anomaly",
          message: `${labelSuffix}Estimated cost $${cost.toFixed(2)} is more than 2x the typical $${typical.toFixed(
            2
          )} (median of ${prior.length} earlier runs).`,
        });
      }
    }
  }
  return findings;
}

function evaluatePerAutomation(opts: { now: Date; days: number; expectations: RunExpectation[] }): Finding[] {
  const findings: Finding[] = [];
  const { now, days } = opts;
  const today = dayString(now);

  for (const exp of opts.expectations) {
    const costs = exp.minRunsPerDay ? new Map<string, number>() : historicalCosts(exp.runsRoot);

    for (let offset = 0; offset < days; offset++) {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
      const date = dayString(day);
      if (exp.since && date < exp.since) continue;
      if (!exp.expectedOn(day)) continue;
      if (date === today && now.getHours() < exp.graceHour) continue;

      const dayDir = path.join(exp.runsRoot, date);

      if (exp.minRunsPerDay) {
        const runDirs = fs.existsSync(dayDir)
          ? fs
              .readdirSync(dayDir)
              .filter((name) => fs.existsSync(path.join(dayDir, name, "run.json")))
              .sort()
          : [];

        if (runDirs.length === 0) {
          findings.push({
            severity: "error",
            domain: exp.name,
            date,
            code: "missing_run",
            message: `No runs recorded for a day at least ${exp.minRunsPerDay} were expected (cron didn't fire, the machine was asleep, or every run died before logging).`,
          });
          continue;
        }
        if (runDirs.length < exp.minRunsPerDay) {
          findings.push({
            severity: "warn",
            domain: exp.name,
            date,
            code: "missing_run",
            message: `Only ${runDirs.length} of the ${exp.minRunsPerDay}+ expected runs were recorded today.`,
          });
        }
        for (const runDir of runDirs) {
          const summary = readSummary(path.join(dayDir, runDir));
          if (!summary) continue; // filtered on run.json existing above, but keep the null check honest
          findings.push(...findingsForSummary(exp, date, summary, costs, `[${runDir}] `));
        }
        continue;
      }

      const summary = readSummary(dayDir);
      const started = fs.existsSync(path.join(dayDir, "run.jsonl"));

      if (!summary) {
        findings.push(
          started
            ? {
                severity: "error",
                domain: exp.name,
                date,
                code: "incomplete_run",
                message: "run.jsonl exists but run.json was never written — the run crashed or was killed before finishing.",
              }
            : {
                severity: "error",
                domain: exp.name,
                date,
                code: "missing_run",
                message: "No run recorded for a day one was expected (cron didn't fire, the machine was asleep, or the script died before logging).",
              }
        );
        continue;
      }

      findings.push(...findingsForSummary(exp, date, summary, costs, ""));
    }
  }
  return findings;
}

/** Every recorded run start time (epoch ms) under a runs root, covering both one-run-per-day and runs-per-day layouts. */
function recordedStartTimes(runsRoot: string): number[] {
  const times: number[] = [];
  if (!fs.existsSync(runsRoot)) return times;
  for (const day of fs.readdirSync(runsRoot)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const dayDir = path.join(runsRoot, day);
    const dirs = [dayDir, ...fs.readdirSync(dayDir).map((n) => path.join(dayDir, n))];
    for (const d of dirs) {
      const t = Date.parse(readSummary(d)?.started_at ?? "");
      if (!Number.isNaN(t)) times.push(t);
    }
  }
  return times;
}

const MAX_OUTAGE_GAP_DAYS = 3; // a weekend between two expected days must not split one outage

/**
 * Runs the per-automation checks, then collapses days on which EVERY automation
 * expected that day logged missing_run (two or more of them) into one
 * "host_outage" finding per contiguous window. Several automations going silent
 * and coming back together points at one cause (the machine asleep or off), not
 * N independent failures. Days where only some automations are missing stay as
 * ordinary per-automation findings.
 */
function isReadableDirectory(dir: string): boolean {
  try {
    fs.accessSync(dir, fs.constants.R_OK);
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

export function evaluateRuns(opts: { now: Date; days: number; expectations: RunExpectation[]; brainRoot?: string }): Finding[] {
  if (opts.brainRoot && !isReadableDirectory(opts.brainRoot)) {
    return [
      {
        severity: "error",
        domain: "_host",
        date: dayString(opts.now),
        code: "brain_root_unreadable",
        message:
          `Brain root is missing or unreadable: ${opts.brainRoot} — check SNESTACK_BRAIN_ROOT ` +
          `or whether Google Drive is mounted; skipping run-history checks.`,
      },
    ];
  }

  const findings = evaluatePerAutomation(opts);
  const { now, days, expectations } = opts;
  const today = dayString(now);

  const outageDates: string[] = [];
  for (let offset = 0; offset < days; offset++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const date = dayString(day);
    const expected = expectations.filter(
      (e) => (!e.since || date >= e.since) && e.expectedOn(day) && !(date === today && now.getHours() < e.graceHour)
    );
    if (expected.length < 2) continue;
    const allMissing = expected.every((e) =>
      findings.some((f) => f.domain === e.name && f.date === date && f.code === "missing_run" && f.severity === "error")
    );
    if (allMissing) outageDates.push(date);
  }
  if (outageDates.length === 0) return findings;

  outageDates.sort();
  const groups: string[][] = [];
  for (const d of outageDates) {
    const last = groups[groups.length - 1];
    const gapDays = last ? (Date.parse(d) - Date.parse(last[last.length - 1])) / 86400000 : Infinity;
    if (last && gapDays <= MAX_OUTAGE_GAP_DAYS) last.push(d);
    else groups.push([d]);
  }

  const allTimes = expectations.flatMap((e) => recordedStartTimes(e.runsRoot));
  const fmt = (t: number | undefined) => (t == null ? "unknown" : new Date(t).toISOString());
  const names = expectations.map((e) => e.name).join(", ");
  const covered = new Set<string>();
  const outageFindings: Finding[] = [];

  for (const g of groups) {
    const startOfWindow = Date.parse(`${g[0]}T00:00:00`);
    const endOfWindow = Date.parse(`${g[g.length - 1]}T23:59:59`);
    const before = Math.max(...allTimes.filter((t) => t < startOfWindow), -Infinity);
    // Require at least one earlier recorded run so an empty/uninitialized root never looks like a host outage.
    if (!Number.isFinite(before)) continue;
    for (const d of g) covered.add(d);
    const after = Math.min(...allTimes.filter((t) => t > endOfWindow), Infinity);
    outageFindings.push({
      severity: "error",
      domain: "_host",
      date: g[g.length - 1],
      code: "host_outage",
      message:
        `Likely host outage: every automation expected on ${g.length === 1 ? g[0] : `${g[0]} to ${g[g.length - 1]}`} ` +
        `(${names}) recorded no run — one cause (machine asleep/off or cron down), not separate failures. ` +
        `Last recorded run before: ${fmt(before)}; ` +
        `first run after: ${fmt(Number.isFinite(after) ? after : undefined)}.`,
    });
  }

  if (outageFindings.length === 0) return findings;
  const remaining = findings.filter(
    (f) => !(covered.has(f.date) && f.code === "missing_run" && expectations.some((e) => e.name === f.domain))
  );
  return [...remaining, ...outageFindings];
}

export const QUOTE_MAX_AGE_MS = 48 * 60 * 60 * 1000;
export const FINNHUB_FUNDAMENTALS_MAX_AGE_MS = 48 * 60 * 60 * 1000;

/** Observed date for a fixed-date US holiday (Sat -> Fri, Sun -> Mon). */
function observedHoliday(year: number, month: number, day: number): string {
  const d = new Date(year, month, day);
  if (d.getDay() === 6) d.setDate(d.getDate() - 1);
  else if (d.getDay() === 0) d.setDate(d.getDate() + 1);
  return dayString(d);
}

/** Nth weekday of a month (1-indexed; weekday 0=Sun..6=Sat), or last if n < 0. */
function nthWeekdayOfMonth(year: number, month: number, weekday: number, n: number): string {
  if (n > 0) {
    const first = new Date(year, month, 1).getDay();
    const day = 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
    return dayString(new Date(year, month, day));
  }
  const lastDate = new Date(year, month + 1, 0);
  const diff = (lastDate.getDay() - weekday + 7) % 7;
  lastDate.setDate(lastDate.getDate() - diff);
  return dayString(lastDate);
}

/** Anonymous Gregorian Easter algorithm -> Good Friday (2 days before Easter). */
function goodFriday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31) - 1; // 0-indexed
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  const gf = new Date(year, month, day - 2);
  return dayString(gf);
}

function usMarketHolidays(year: number): Set<string> {
  return new Set([
    observedHoliday(year, 0, 1),          // New Year's Day
    nthWeekdayOfMonth(year, 0, 1, 3),     // MLK Jr. Day
    nthWeekdayOfMonth(year, 1, 1, 3),     // Presidents' Day
    goodFriday(year),                     // Good Friday
    nthWeekdayOfMonth(year, 4, 1, -1),    // Memorial Day
    observedHoliday(year, 5, 19),         // Juneteenth
    observedHoliday(year, 6, 4),          // Independence Day
    nthWeekdayOfMonth(year, 8, 1, 1),     // Labor Day
    nthWeekdayOfMonth(year, 10, 4, 4),    // Thanksgiving
    observedHoliday(year, 11, 25),        // Christmas
  ]);
}

export function isUsTradingDay(d: Date): boolean {
  const dow = d.getDay();
  if (dow === 0 || dow === 6) return false;
  return !usMarketHolidays(d.getFullYear()).has(dayString(d));
}

/**
 * Elapsed milliseconds between `fromMs` and `toMs` counting only US trading days
 * (weekdays excluding US market holidays). Used so Friday's quotes and Finnhub
 * fundamentals remain fresh across weekends and market holidays instead of tripping
 * the 48h safety-net window.
 */
export function elapsedMarketMs(fromMs: number, toMs: number): number {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return Infinity;
  if (toMs <= fromMs) return 0;
  let total = 0;
  let cursor = fromMs;
  while (cursor < toMs) {
    const d = new Date(cursor);
    const nextMidnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    const chunkEnd = Math.min(toMs, nextMidnight);
    if (isUsTradingDay(d)) {
      total += chunkEnd - cursor;
    }
    cursor = chunkEnd;
  }
  return total;
}

export function isQuoteFresh(fetchedAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!fetchedAt) return false;
  const age = elapsedMarketMs(Date.parse(fetchedAt), now.getTime());
  return Number.isFinite(age) && age <= QUOTE_MAX_AGE_MS;
}

export function isFinnhubFundamentalsFresh(fetchedAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!fetchedAt) return false;
  const age = elapsedMarketMs(Date.parse(fetchedAt), now.getTime());
  return Number.isFinite(age) && age <= FINNHUB_FUNDAMENTALS_MAX_AGE_MS;
}

/**
 * Checks whether any tracked ticker's latest cached fundamentals/quote row is
 * older than its tier's safety-net max-age (see domains/financial/contextTools.ts,
 * Phase 4 of the pipeline migration). Unlike evaluateRuns, this isn't about
 * whether a refresh ran — it's about whether the refreshes that did run
 * actually landed fresh data (e.g. Finnhub was down for the whole window).
 */
export function checkCacheStaleness(opts: {
  now: Date;
  tickers: string[];
  getLatestQuoteAge: (ticker: string) => number | null;
  getLatestFundamentalsAge: (ticker: string, source: "finnhub" | "morningstar") => number | null;
}): Finding[] {
  const findings: Finding[] = [];
  const date = dayString(opts.now);
  const nowMs = opts.now.getTime();
  const MORNINGSTAR_STALE_MS = 21 * 24 * 60 * 60 * 1000;

  const staleTickers = (ageMs: (ticker: string) => number | null, thresholdMs: number): string[] =>
    opts.tickers.filter((t) => {
      const age = ageMs(t);
      return age == null || age > thresholdMs;
    });

  const report = (label: string, thresholdHours: string, tickers: string[]) => {
    if (tickers.length === 0) return;
    findings.push({
      severity: "warn",
      domain: "financial",
      date,
      code: "cache_stale",
      message: `${label} stale (>${thresholdHours}) or missing for: ${tickers.join(", ")} — is data-refresh running?`,
    });
  };

  report(
    "quotes",
    "48h trading",
    staleTickers((t) => {
      const wallAge = opts.getLatestQuoteAge(t);
      return wallAge == null ? null : elapsedMarketMs(nowMs - wallAge, nowMs);
    }, QUOTE_MAX_AGE_MS)
  );
  report(
    "finnhub fundamentals",
    "48h trading",
    staleTickers((t) => {
      const wallAge = opts.getLatestFundamentalsAge(t, "finnhub");
      return wallAge == null ? null : elapsedMarketMs(nowMs - wallAge, nowMs);
    }, FINNHUB_FUNDAMENTALS_MAX_AGE_MS)
  );
  report(
    "morningstar fundamentals",
    "21d",
    staleTickers((t) => opts.getLatestFundamentalsAge(t, "morningstar"), MORNINGSTAR_STALE_MS)
  );

  return findings;
}

const DEFAULT_STALE_DRYRUN_DAYS = 7;

/** Read `stale_dryrun_days` from `core/skills/references/run-retention.md`. */
export function readStaleDryRunDays(refPath?: string): number {
  const candidates = refPath
    ? [refPath]
    : [
        path.resolve(__dirname, "skills/references/run-retention.md"),
        path.resolve(__dirname, "../../src/core/skills/references/run-retention.md"),
      ];
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    const m = /^stale_dryrun_days:\s*(\d+)/m.exec(fs.readFileSync(p, "utf8"));
    if (m) return parseInt(m[1], 10);
  }
  return DEFAULT_STALE_DRYRUN_DAYS;
}

function dirSizeBytes(dir: string): number {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSizeBytes(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Count `YYYY-MM-DD-dryrun` directories older than `maxAgeDays` across the
 * given runs roots and report a low-severity `stale_dryrun` finding with count
 * and total size. Never deletes anything.
 */
export function checkStaleDryRuns(opts: {
  now: Date;
  runsRoots: string[];
  maxAgeDays?: number;
}): Finding[] {
  const maxAgeDays = opts.maxAgeDays ?? readStaleDryRunDays();
  const nowDayMs = Date.parse(`${dayString(opts.now)}T00:00:00Z`);
  let staleCount = 0;
  let totalBytes = 0;

  for (const root of new Set(opts.runsRoots)) {
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const m = /^(\d{4}-\d{2}-\d{2})-dryrun$/.exec(entry.name);
      if (!m) continue;
      const dirDayMs = Date.parse(`${m[1]}T00:00:00Z`);
      if (Number.isNaN(dirDayMs)) continue;
      const ageDays = (nowDayMs - dirDayMs) / 86_400_000;
      if (ageDays > maxAgeDays) {
        staleCount++;
        totalBytes += dirSizeBytes(path.join(root, entry.name));
      }
    }
  }

  if (staleCount === 0) return [];
  return [
    {
      severity: "warn",
      domain: "_system",
      date: dayString(opts.now),
      code: "stale_dryrun",
      message:
        `${staleCount} stale *-dryrun director${staleCount === 1 ? "y" : "ies"} older than ${maxAgeDays}d ` +
        `(${formatBytes(totalBytes)} total) — prune manually when no longer needed.`,
    },
  ];
}
