import * as fs from "fs";
import { getConfig } from "../../core/config";
import { Db } from "../../core/db";
import { getLogger } from "../../core/logger";
import { isFinnhubFundamentalsFresh, isQuoteFresh } from "../../core/runCheck";
import type { ContextToolMap } from "../../core/contextTools";
import { QuoteAgent } from "./agents/quoteAgent";
import { EquityAgent } from "./agents/equityAgent";
import { quoteDataFromCache, equityDataFromCache } from "./fundamentalsCache";
import { resolveTickerUniverse } from "./cliHelpers";
import { companyBrainPath, evaluateThesisCoverage } from "./thesisCoverage";
import { loadTickerDataQualityFromDb, loadUniverseDataQualityFromDb } from "./dataQuality";
import { loadTickerCompounderMetricsFromDb, loadUniverseCompounderMetricsFromDb } from "./compounderMetrics";
import { loadCalibrationContextFromDb } from "./thesisCalibration";

const logger = getLogger("financial/contextTools");

/**
 * Safety-net freshness windows for the cache read path below. These exist
 * only to catch "ingestion never ran" or "has been broken for days" — they
 * are deliberately generous, not each strategy's ideal freshness (that's
 * what the separate data-refresh cron cadences are for). A hit inside the
 * window never calls a live provider at all; a miss/stale falls through to
 * today's live fetch-and-persist path, so a skill never silently runs on
 * nothing, and the fallback is logged so a persistently-triggering one is
 * visible rather than silently eating the cost savings this exists for.
 */
const MORNINGSTAR_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export { isQuoteFresh };
export { gateFacts } from "./gate";

interface SharedDbLease {
  promise: Promise<Db>;
  refs: number;
}

const activeContextDbs = new Map<string, SharedDbLease>();

/**
 * Reference-counted `Db` lease for concurrent `contextTools` calls in the same
 * tick (e.g. `runSkill`'s `Promise.all(requires.map(...))` across `quote`,
 * `fundamentals`, `data-quality`, `compounder-metrics`, and `calibration`).
 * Collapses 4–5 concurrent `pg.Pool` TLS connections down to a single shared
 * `Db` connection per skill run and closes it once the last caller finishes.
 */
async function withSharedContextDb<T>(
  connectionString: string | undefined,
  fn: (db: Db) => Promise<T>
): Promise<T> {
  const key = connectionString ?? "";
  let lease = activeContextDbs.get(key);
  if (!lease) {
    lease = {
      promise: Db.open(connectionString),
      refs: 1,
    };
    activeContextDbs.set(key, lease);
  } else {
    lease.refs++;
  }

  let db: Db;
  try {
    db = await lease.promise;
  } catch (err) {
    lease.refs--;
    if (lease.refs <= 0 && activeContextDbs.get(key) === lease) {
      activeContextDbs.delete(key);
    }
    throw err;
  }

  try {
    return await fn(db);
  } finally {
    lease.refs--;
    if (lease.refs <= 0) {
      if (activeContextDbs.get(key) === lease) {
        activeContextDbs.delete(key);
      }
      await db.close();
    }
  }
}

/**
 * The financial domain's contextTools map — what the skill frontmatter's
 * `requires: [quote, fundamentals, brain]` actually resolves to. core/ never
 * imports this file directly; the harness loads it dynamically by domain name
 * via config/domains.json.
 *
 * `quote` and `fundamentals` read from the cache data-refresh populates
 * first — a fresh hit never calls Finnhub/Morningstar at all. A miss or
 * stale row falls back to a live fetch (today's old behavior), so a skill
 * still works even if data-refresh hasn't run recently, just slower.
 */
export const contextTools: ContextToolMap = {
  quote: async (subject) => {
    const ticker = subject.toUpperCase();
    const config = getConfig();
    return withSharedContextDb(config.getDatabaseUrl(), async (db) => {
      const latestQuote = await db.getLatestQuote(ticker);
      const quoteRow = latestQuote && isQuoteFresh(latestQuote.fetched_at) ? latestQuote : undefined;
      const latestFund = quoteRow ? await db.getLatestFundamentals(ticker, "finnhub") : undefined;
      const fundRow = latestFund && isFinnhubFundamentalsFresh(latestFund.fetched_at) ? latestFund : undefined;
      if (quoteRow && fundRow) {
        return quoteDataFromCache(quoteRow, fundRow);
      }

      logger.warn(
        `Cache miss/stale for ${ticker} (quote) — falling back to a live fetch. Is data-refresh running?`
      );
      // Passing db lets QuoteAgent reuse today's RSI/MA if data-dump (or an
      // earlier run-skill call today) already computed them, instead of
      // burning another Twelve Data request for the same numbers.
      return await new QuoteAgent(config.getFinnhubApiKey(), db).safeAnalyze(ticker);
    });
  },

  fundamentals: async (subject) => {
    const ticker = subject.toUpperCase();
    const config = getConfig();
    return withSharedContextDb(config.getDatabaseUrl(), async (db) => {
      const row = await db.getFundamentalsIfFresh(ticker, "morningstar", MORNINGSTAR_MAX_AGE_MS);
      if (row) return equityDataFromCache(row);

      logger.warn(
        `Cache miss/stale for ${ticker} (fundamentals) — falling back to a live fetch. Is data-refresh running?`
      );
      return await new EquityAgent(undefined, undefined, db).safeAnalyze(ticker);
    });
  },

  brain: async (subject) => {
    const brainRoot = getConfig().getBrainRoot();
    const file = companyBrainPath(brainRoot, subject);
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  },

  "thesis-coverage": async (subject) => {
    const config = getConfig();
    const brainRoot = config.getBrainRoot();
    const trimmed = subject.trim();
    const isFullUniverse = trimmed === "" || trimmed === "*" || trimmed.toLowerCase() === "all";
    if (!isFullUniverse) {
      const explicitTickers = trimmed
        .split(",")
        .map((t) => t.trim().toUpperCase())
        .filter(Boolean);
      return evaluateThesisCoverage(brainRoot, explicitTickers);
    }

    return withSharedContextDb(config.getDatabaseUrl(), async (db) => {
      const tickers = await resolveTickerUniverse(db);
      return evaluateThesisCoverage(brainRoot, tickers);
    });
  },

  "data-quality": async (subject) => {
    const config = getConfig();
    return withSharedContextDb(config.getDatabaseUrl(), async (db) => {
      const trimmed = subject.trim();
      const isFullUniverse = trimmed === "" || trimmed === "*" || trimmed.toLowerCase() === "all";
      if (isFullUniverse) {
        return await loadUniverseDataQualityFromDb(db);
      }
      return await loadTickerDataQualityFromDb(db, trimmed);
    });
  },

  "compounder-metrics": async (subject) => {
    const config = getConfig();
    return withSharedContextDb(config.getDatabaseUrl(), async (db) => {
      const trimmed = subject.trim();
      const isFullUniverse = trimmed === "" || trimmed === "*" || trimmed.toLowerCase() === "all";
      if (isFullUniverse) {
        return await loadUniverseCompounderMetricsFromDb(db);
      }
      return await loadTickerCompounderMetricsFromDb(db, trimmed);
    });
  },

  calibration: async (subject) => {
    const config = getConfig();
    return withSharedContextDb(config.getDatabaseUrl(), async (db) => {
      return await loadCalibrationContextFromDb({
        db,
        subject,
        brainRoot: config.getBrainRoot(),
      });
    });
  },
};
