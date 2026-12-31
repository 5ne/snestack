import { newDb } from "pg-mem";
import { Db } from "../../src/core/db";
import { equityDataFromCache, quoteDataFromCache } from "../../src/domains/financial/fundamentalsCache";
import { openTestDb } from "../helpers/testDb";

describe("Db", () => {
  let db: Db;

  beforeEach(async () => {
    db = await openTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  // ── Tickers ──────────────────────────────────────────────────────────────

  describe("addTicker", () => {
    it("adds a ticker successfully", async () => {
      expect(await db.addTicker("NVDA", "NVIDIA", "PUBLIC")).toBe(true);
    });

    it("ignores duplicate ticker", async () => {
      await db.addTicker("NVDA", "NVIDIA", "PUBLIC");
      expect(await db.addTicker("NVDA", "NVIDIA", "PUBLIC")).toBe(true); // INSERT OR IGNORE
    });
  });

  // ── Positions ─────────────────────────────────────────────────────────────

  describe("positions", () => {
    beforeEach(async () => {
      await db.addTicker("NVDA", "NVIDIA", "PUBLIC");
    });

    it("adds a position", async () => {
      expect(await db.addPosition("NVDA", 100, 850.0)).toBe(true);
      const pos = await db.getPosition("NVDA");
      expect(pos).toBeDefined();
      expect(pos?.shares).toBe(100);
      expect(pos?.cost_basis).toBe(850.0);
    });

    it("returns undefined for missing position", async () => {
      expect(await db.getPosition("AAPL")).toBeUndefined();
    });

    it("returns all positions", async () => {
      await db.addPosition("NVDA", 100, 850.0);
      expect(await db.getAllPositions()).toHaveLength(1);
    });

    it("removes a position", async () => {
      await db.addPosition("NVDA", 100, 850.0);
      expect(await db.removePosition("NVDA")).toBe(true);
      expect(await db.getPosition("NVDA")).toBeUndefined();
    });

    it("removePosition returns false for non-existent", async () => {
      expect(await db.removePosition("AAPL")).toBe(false);
    });

    it("upserts position", async () => {
      await db.addPosition("NVDA", 100, 850.0);
      await db.addPosition("NVDA", 200, 900.0);
      const pos = await db.getPosition("NVDA");
      expect(pos?.shares).toBe(200);
    });

    it("defaults strategy to long-term when not specified", async () => {
      await db.addPosition("NVDA", 100, 850.0);
      expect((await db.getPosition("NVDA"))?.strategy).toBe("long-term");
    });

    it("accepts an explicit strategy", async () => {
      await db.addPosition("NVDA", 100, 850.0, null, "swing");
      expect((await db.getPosition("NVDA"))?.strategy).toBe("swing");
    });

    it("preserves existing strategy on update when not re-specified", async () => {
      await db.addPosition("NVDA", 100, 850.0, null, "both");
      await db.addPosition("NVDA", 200, 900.0); // no strategy passed — should not reset to long-term
      expect((await db.getPosition("NVDA"))?.strategy).toBe("both");
    });

    it("preserves existing notes on update when not re-specified", async () => {
      await db.addPosition("NVDA", 100, 850.0, "AI thesis");
      await db.addPosition("NVDA", 200, 900.0); // no notes passed — should not wipe them
      expect((await db.getPosition("NVDA"))?.notes).toBe("AI thesis");
    });

    it("updatePositionStrategy changes just the strategy", async () => {
      await db.addPosition("NVDA", 100, 850.0);
      expect(await db.updatePositionStrategy("NVDA", "swing")).toBe(true);
      const pos = await db.getPosition("NVDA");
      expect(pos?.strategy).toBe("swing");
      expect(pos?.shares).toBe(100); // untouched
    });

    it("updatePositionStrategy rejects an invalid strategy", async () => {
      await db.addPosition("NVDA", 100, 850.0);
      expect(await db.updatePositionStrategy("NVDA", "yolo")).toBe(false);
    });

    it("updatePositionStrategy returns false for a non-existent position", async () => {
      expect(await db.updatePositionStrategy("AAPL", "swing")).toBe(false);
    });
  });

  // ── Watchlist ─────────────────────────────────────────────────────────────

  describe("watchlist", () => {
    beforeEach(async () => {
      await db.addTicker("TSLA", "Tesla", "PUBLIC");
    });

    it("adds to watchlist", async () => {
      expect(await db.addWatchlist("TSLA", "wait for dip")).toBe(true);
      const wl = await db.getWatchlist();
      expect(wl).toHaveLength(1);
      expect(wl[0].thesis).toBe("wait for dip");
    });

    it("removes from watchlist", async () => {
      await db.addWatchlist("TSLA", "wait for dip");
      expect(await db.removeWatchlist("TSLA")).toBe(true);
      expect(await db.getWatchlist()).toHaveLength(0);
    });

    it("removeWatchlist returns false for non-existent", async () => {
      expect(await db.removeWatchlist("AAPL")).toBe(false);
    });
  });

  // ── Quotes ────────────────────────────────────────────────────────────────

  describe("quotes", () => {
    beforeEach(async () => {
      await db.addTicker("NVDA", "NVIDIA", "PUBLIC");
    });

    it("adds a quote", async () => {
      expect(
        await db.addQuote("NVDA", "2024-01-15", 900, 910, 895, 905, 45000000, 65, 900, 850)
      ).toBe(true);
    });

    it("gets latest quote", async () => {
      await db.addQuote("NVDA", "2024-01-14", 890, 900, 885, 895, 40000000);
      await db.addQuote("NVDA", "2024-01-15", 900, 910, 895, 905, 45000000, 65, 900, 850);
      const q = await db.getLatestQuote("NVDA");
      expect(q?.close).toBe(905);
      expect(q?.rsi).toBe(65);
    });

    it("returns undefined for missing quote", async () => {
      expect(await db.getLatestQuote("AAPL")).toBeUndefined();
    });

    it("getQuotes returns ordered by date desc", async () => {
      await db.addQuote("NVDA", "2024-01-13", 880, 890, 875, 885, 30000000);
      await db.addQuote("NVDA", "2024-01-14", 890, 900, 885, 895, 40000000);
      await db.addQuote("NVDA", "2024-01-15", 900, 910, 895, 905, 45000000);
      const quotes = await db.getQuotes("NVDA");
      expect(quotes[0].date).toBe("2024-01-15");
      expect(quotes[2].date).toBe("2024-01-13");
    });

    it("stores null indicators", async () => {
      await db.addQuote("NVDA", "2024-01-15", 900, 910, 895, 905, 45000000);
      const q = await db.getLatestQuote("NVDA");
      expect(q?.rsi).toBeNull();
      expect(q?.ma_50).toBeNull();
    });

    it("defaults fetched_at to now when not specified", async () => {
      const before = Date.now();
      await db.addQuote("NVDA", "2024-01-15", 900, 910, 895, 905, 45000000);
      const q = await db.getLatestQuote("NVDA");
      expect(q?.fetched_at).not.toBeNull();
      expect(Date.parse(q!.fetched_at!)).toBeGreaterThanOrEqual(before);
    });

    it("accepts an explicit fetched_at", async () => {
      await db.addQuote("NVDA", "2024-01-15", 900, 910, 895, 905, 45000000, null, null, null, "2024-01-15T09:30:00Z");
      expect((await db.getLatestQuote("NVDA"))?.fetched_at).toBe("2024-01-15T09:30:00Z");
    });

    describe("getQuoteIfFresh", () => {
      it("returns the row within maxAgeMs", async () => {
        await db.addQuote("NVDA", "2024-01-15", 900, 910, 895, 905, 45000000, null, null, null, new Date().toISOString());
        expect((await db.getQuoteIfFresh("NVDA", 60_000))?.close).toBe(905);
      });

      it("returns undefined past maxAgeMs", async () => {
        const stale = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
        await db.addQuote("NVDA", "2024-01-15", 900, 910, 895, 905, 45000000, null, null, null, stale);
        expect(await db.getQuoteIfFresh("NVDA", 60 * 60 * 1000)).toBeUndefined();
      });

      it("returns undefined when no quote exists", async () => {
        expect(await db.getQuoteIfFresh("AAPL", 60_000)).toBeUndefined();
      });
    });
  });

  // ── Fundamentals ──────────────────────────────────────────────────────────

  describe("fundamentals", () => {
    beforeEach(async () => {
      await db.addTicker("NVDA", "NVIDIA", "PUBLIC");
    });

    it("adds and reads back a finnhub row", async () => {
      expect(
        await db.addFundamentals({
          ticker: "NVDA",
          as_of_date: "2024-01-15",
          source: "finnhub",
          pe_ratio: 65.2,
          pb_ratio: null,
          debt_to_equity: null,
          fcf: null,
          fcf_fiscal_year: null,
          fcf_yield: 0.02,
          fcf_margin: null,
          fcf_positive: 1,
          dividend_yield: null,
          earnings_growth: null,
          revenue_growth: null,
          fair_value: null,
          price_to_fair_value: null,
          economic_moat: null,
          morningstar_rating: null,
          uncertainty: null,
          capital_allocation: null,
          red_flags: null,
        })
      ).toBe(true);
      const row = await db.getLatestFundamentals("NVDA", "finnhub");
      expect(row?.pe_ratio).toBe(65.2);
      expect(row?.fcf_positive).toBe(1);
    });

    it("keeps finnhub and morningstar rows separate for the same ticker+date", async () => {
      const base = {
        ticker: "NVDA",
        as_of_date: "2024-01-15",
        pe_ratio: null,
        pb_ratio: null,
        debt_to_equity: null,
        fcf: null,
        fcf_fiscal_year: null,
        fcf_yield: null,
        fcf_margin: null,
        fcf_positive: null,
        dividend_yield: null,
        earnings_growth: null,
        revenue_growth: null,
        fair_value: null,
        price_to_fair_value: null,
        economic_moat: null,
        morningstar_rating: null,
        uncertainty: null,
        capital_allocation: null,
        red_flags: null,
      };
      await db.addFundamentals({ ...base, source: "finnhub", pe_ratio: 65.2 });
      await db.addFundamentals({ ...base, source: "morningstar", pe_ratio: 64.8 });
      expect((await db.getLatestFundamentals("NVDA", "finnhub"))?.pe_ratio).toBe(65.2);
      expect((await db.getLatestFundamentals("NVDA", "morningstar"))?.pe_ratio).toBe(64.8);
    });

    it("upserts on (ticker, as_of_date, source)", async () => {
      const base = {
        ticker: "NVDA",
        as_of_date: "2024-01-15",
        source: "finnhub" as const,
        pe_ratio: 65.2,
        pb_ratio: null,
        debt_to_equity: null,
        fcf: null,
        fcf_fiscal_year: null,
        fcf_yield: null,
        fcf_margin: null,
        fcf_positive: null,
        dividend_yield: null,
        earnings_growth: null,
        revenue_growth: null,
        fair_value: null,
        price_to_fair_value: null,
        economic_moat: null,
        morningstar_rating: null,
        uncertainty: null,
        capital_allocation: null,
        red_flags: null,
      };
      await db.addFundamentals(base);
      await db.addFundamentals({ ...base, pe_ratio: 70.1 });
      expect((await db.getLatestFundamentals("NVDA", "finnhub"))?.pe_ratio).toBe(70.1);
    });

    it("getLatestFundamentals returns undefined when missing", async () => {
      expect(await db.getLatestFundamentals("AAPL", "finnhub")).toBeUndefined();
    });

    describe("getFundamentalsIfFresh", () => {
      const base = {
        ticker: "NVDA",
        as_of_date: "2024-01-15",
        source: "morningstar" as const,
        pe_ratio: null,
        pb_ratio: null,
        debt_to_equity: null,
        fcf: null,
        fcf_fiscal_year: null,
        fcf_yield: null,
        fcf_margin: null,
        fcf_positive: null,
        dividend_yield: null,
        earnings_growth: null,
        revenue_growth: null,
        fair_value: null,
        price_to_fair_value: null,
        economic_moat: null,
        morningstar_rating: null,
        uncertainty: null,
        capital_allocation: null,
        red_flags: null,
      };

      it("returns the row within maxAgeMs", async () => {
        await db.addFundamentals({ ...base, fetched_at: new Date().toISOString() });
        expect(await db.getFundamentalsIfFresh("NVDA", "morningstar", 60_000)).toBeDefined();
      });

      it("returns undefined past maxAgeMs", async () => {
        const stale = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString();
        await db.addFundamentals({ ...base, fetched_at: stale });
        expect(await db.getFundamentalsIfFresh("NVDA", "morningstar", 14 * 24 * 60 * 60 * 1000)).toBeUndefined();
      });

      it("returns undefined when no row exists", async () => {
        expect(await db.getFundamentalsIfFresh("AAPL", "morningstar", 60_000)).toBeUndefined();
      });
    });
  });

  // ── Signals ───────────────────────────────────────────────────────────────

  describe("signals", () => {
    beforeEach(async () => {
      await db.addTicker("NVDA", "NVIDIA", "PUBLIC");
    });

    it("adds a signal and returns ID", async () => {
      const id = await db.addSignal("NVDA", new Date().toISOString(), "BUY", 0.85, "Strong buy", false);
      expect(typeof id).toBe("number");
      expect(id).toBeGreaterThan(0);
    });

    it("gets signal by ID", async () => {
      const id = await db.addSignal("NVDA", new Date().toISOString(), "HOLD", 0.5, "Neutral", false);
      const sig = await db.getSignalById(id);
      expect(sig?.recommendation).toBe("HOLD");
      expect(sig?.confidence).toBe(0.5);
    });

    it("getAllSignals returns all", async () => {
      await db.addSignal("NVDA", new Date().toISOString(), "BUY", 0.8, "Good", false);
      await db.addSignal("NVDA", new Date().toISOString(), "SELL", 0.7, "Overvalued", false);
      expect(await db.getAllSignals()).toHaveLength(2);
    });
  });

  // ── Edge cases ────────────────────────────────────────────────────────────

  describe("edge cases", () => {
    it("getAllPositions returns empty array when none", async () => {
      expect(await db.getAllPositions()).toEqual([]);
    });

    it("getWatchlist returns empty array when none", async () => {
      expect(await db.getWatchlist()).toEqual([]);
    });
  });

  // ── Opening ───────────────────────────────────────────────────────────────

  describe("open", () => {
    it("creates its schema idempotently (every CREATE is IF NOT EXISTS, so re-opening is safe)", async () => {
      // pg-mem can't re-run CREATE TABLE IF NOT EXISTS over existing tables, so assert on the SQL sent instead.
      const sent: string[] = [];
      const pool = {
        query: jest.fn(async (text: string) => {
          sent.push(text);
          return { rows: [], rowCount: 0 };
        }),
        end: jest.fn().mockResolvedValue(undefined),
      };
      await Db.open(undefined, { pool, enableRls: false });
      const creates = sent.join("\n").match(/CREATE (TABLE|INDEX)[^(]*/g) ?? [];
      expect(creates.length).toBeGreaterThanOrEqual(10);
      for (const c of creates) expect(c).toContain("IF NOT EXISTS");
    });

    it("enables row level security on every table for real connections", async () => {
      const sent: string[] = [];
      const pool = {
        query: jest.fn(async (text: string) => {
          sent.push(text);
          return { rows: [], rowCount: 0 };
        }),
        end: jest.fn().mockResolvedValue(undefined),
      };
      await Db.open(undefined, { pool, enableRls: true });
      for (const t of [
        "tickers",
        "positions",
        "watchlist",
        "quotes",
        "fundamentals",
        "signals",
        "gate_runs",
        "signal_outcomes",
        "thesis_checkpoints",
      ]) {
        expect(sent).toContain(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
      }
    });

    it("migrates an older fundamentals table lacking compounder columns via ALTER TABLE IF NOT EXISTS", async () => {
      const mem = newDb();
      const { Pool } = mem.adapters.createPg();
      const rawPool = new Pool();
      await rawPool.query(`
        CREATE TABLE tickers (
          symbol TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          type TEXT NOT NULL,
          sector TEXT,
          added_date TEXT NOT NULL,
          notes TEXT
        );
        CREATE TABLE fundamentals (
          ticker TEXT NOT NULL REFERENCES tickers(symbol),
          as_of_date TEXT NOT NULL,
          source TEXT NOT NULL,
          pe_ratio DOUBLE PRECISION,
          pb_ratio DOUBLE PRECISION,
          debt_to_equity DOUBLE PRECISION,
          fcf DOUBLE PRECISION,
          fcf_fiscal_year INTEGER,
          fcf_yield DOUBLE PRECISION,
          fcf_margin DOUBLE PRECISION,
          fcf_positive INTEGER,
          dividend_yield DOUBLE PRECISION,
          earnings_growth DOUBLE PRECISION,
          revenue_growth DOUBLE PRECISION,
          fair_value DOUBLE PRECISION,
          price_to_fair_value DOUBLE PRECISION,
          economic_moat TEXT,
          morningstar_rating INTEGER,
          uncertainty TEXT,
          capital_allocation TEXT,
          red_flags TEXT,
          fetched_at TEXT NOT NULL,
          PRIMARY KEY (ticker, as_of_date, source)
        );
      `);
      // Apply the same idempotent column migrations used in SCHEMA onto the legacy table shape.
      await rawPool.query(`
        ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS roic DOUBLE PRECISION;
        ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS roe DOUBLE PRECISION;
        ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS gross_margin DOUBLE PRECISION;
        ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS operating_margin DOUBLE PRECISION;
        ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS revenue_growth_5y DOUBLE PRECISION;
        ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS eps_growth_5y DOUBLE PRECISION;
        ALTER TABLE fundamentals ADD COLUMN IF NOT EXISTS multi_year_json TEXT;
      `);
      await rawPool.query(
        `INSERT INTO tickers (symbol, name, type, added_date) VALUES ('AAPL', 'Apple', 'PUBLIC', '2026-01-01')`
      );
      await rawPool.query(
        `INSERT INTO fundamentals (ticker, as_of_date, source, roic, multi_year_json, fetched_at)
         VALUES ('AAPL', '2026-10-01', 'finnhub', 0.31, '{"roic":[{"period":"2025","value":0.31}]}', '2026-10-01T00:00:00Z')`
      );
      const res = await rawPool.query("SELECT roic, multi_year_json FROM fundamentals WHERE ticker = 'AAPL'");
      expect(res.rows[0].roic).toBeCloseTo(0.31);
      expect(JSON.parse(res.rows[0].multi_year_json).roic[0].value).toBeCloseTo(0.31);
      await rawPool.end();
    });

    it("fails fast with a DatabaseError (and no connection string in the message) when the database is unreachable", async () => {
      const pool = {
        query: jest.fn().mockRejectedValue(new Error("connect ECONNREFUSED postgres://snestack:hunter2@db.example.supabase.co:5432/postgres")),
        end: jest.fn().mockResolvedValue(undefined),
      };
      const err = await Db.open(undefined, { pool }).catch((e) => e);
      expect(err.name).toBe("DatabaseError");
      expect(err.message).toContain("Failed to open database");
      expect(err.message).not.toContain("hunter2");
      expect(pool.end).toHaveBeenCalled();
    });

    it("requires SNESTACK_DATABASE_URL when no pool is injected", async () => {
      await expect(Db.open(undefined)).rejects.toThrow(/SNESTACK_DATABASE_URL/);
    });

    it("retries transient EMAXCONNSESSION errors on open and succeeds", async () => {
      let calls = 0;
      const pool = {
        query: jest.fn(async () => {
          calls++;
          if (calls <= 2) {
            const err = new Error("max clients reached in session mode - max clients are limited to pool_size: 15") as Error & { code?: string };
            err.code = "EMAXCONNSESSION";
            throw err;
          }
          return { rows: [], rowCount: 0 };
        }),
        end: jest.fn().mockResolvedValue(undefined),
      };
      const db = await Db.open(undefined, { pool, enableRls: false, retryDelaysMs: [1, 1] });
      expect(db).toBeInstanceOf(Db);
      expect(calls).toBe(5); // 2 failed SELECT 1 + 1 succeeded SELECT 1 + 1 schema check + 1 SCHEMA
      expect(pool.end).not.toHaveBeenCalled();
    });

    it("fails with DatabaseError after exhausting EMAXCONNSESSION retries", async () => {
      const pool = {
        query: jest.fn(async () => {
          const err = new Error("(EMAXCONNSESSION) max clients reached in session mode") as Error & { code?: string };
          err.code = "EMAXCONNSESSION";
          throw err;
        }),
        end: jest.fn().mockResolvedValue(undefined),
      };
      const err = await Db.open(undefined, { pool, enableRls: false, retryDelaysMs: [1, 1] }).catch((e) => e);
      expect(err.name).toBe("DatabaseError");
      expect(err.message).toContain("EMAXCONNSESSION");
      expect(pool.query).toHaveBeenCalledTimes(3);
      expect(pool.end).toHaveBeenCalledTimes(1);
    });

    it("skips DDL (SCHEMA and RLS) when information_schema and pg_class report schema is already up to date", async () => {
      const sent: string[] = [];
      const pool = {
        query: jest.fn(async (text: string) => {
          sent.push(text);
          if (text.includes("information_schema.tables")) return { rows: [{ cnt: 9 }], rowCount: 1 };
          if (text.includes("information_schema.columns")) return { rows: [{ cnt: 7 }], rowCount: 1 };
          if (text.includes("pg_catalog.pg_class")) return { rows: [{ cnt: 9 }], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        }),
        end: jest.fn().mockResolvedValue(undefined),
      };

      const opened = await Db.open(undefined, { pool, enableRls: true });
      expect(opened).toBeInstanceOf(Db);
      expect(sent.some((q) => /CREATE TABLE|ALTER TABLE|pg_advisory_lock/i.test(q))).toBe(false);
    });

    it("serializes DDL behind transaction-scoped pg_advisory_xact_lock and double-checks schema", async () => {
      const sent: string[] = [];
      let locked = false;
      const pool = {
        query: jest.fn(async (text: string) => {
          sent.push(text);
          if (text.includes("pg_advisory_xact_lock")) {
            locked = true;
            return { rows: [], rowCount: 0 };
          }
          // Simulate a racing process finishing migration before we acquired the advisory lock
          if (locked && text.includes("information_schema.tables")) return { rows: [{ cnt: 9 }], rowCount: 1 };
          if (locked && text.includes("information_schema.columns")) return { rows: [{ cnt: 7 }], rowCount: 1 };
          if (locked && text.includes("pg_catalog.pg_class")) return { rows: [{ cnt: 9 }], rowCount: 1 };
          return { rows: [{ cnt: 0 }], rowCount: 1 };
        }),
        end: jest.fn().mockResolvedValue(undefined),
      };

      await Db.open(undefined, { pool, enableRls: true });
      expect(sent).toContain("BEGIN");
      expect(sent.some((q) => q.includes("pg_advisory_xact_lock"))).toBe(true);
      expect(sent).toContain("COMMIT");
      // Because the double-check saw the schema was already migrated, no DDL ran.
      expect(sent.some((q) => /CREATE TABLE|ALTER TABLE/i.test(q))).toBe(false);
    });

    it("single-flights concurrent in-process Db.open calls for the same connectionString", async () => {
      Db._resetSchemaInitCache();
      let ddlRuns = 0;
      const makePool = () => ({
        query: jest.fn(async (text: string) => {
          if (text.includes("CREATE TABLE")) {
            ddlRuns++;
            await new Promise((r) => setTimeout(r, 15));
          }
          return { rows: [], rowCount: 0 };
        }),
        end: jest.fn().mockResolvedValue(undefined),
      });

      const url = "postgres://test-single-flight/db";
      await Promise.all([
        Db.open(url, { pool: makePool(), enableRls: false }),
        Db.open(url, { pool: makePool(), enableRls: false }),
        Db.open(url, { pool: makePool(), enableRls: false }),
        Db.open(url, { pool: makePool(), enableRls: false }),
      ]);
      expect(ddlRuns).toBe(1);
      Db._resetSchemaInitCache();
    });

    it("retries transient Postgres [40P01] deadlock errors on open and succeeds", async () => {
      let ddlAttempts = 0;
      const pool = {
        query: jest.fn(async (text: string) => {
          if (text.includes("CREATE TABLE")) {
            ddlAttempts++;
            if (ddlAttempts <= 2) {
              const err = new Error("deadlock detected") as Error & { code?: string };
              err.code = "40P01";
              throw err;
            }
          }
          return { rows: [], rowCount: 0 };
        }),
        end: jest.fn().mockResolvedValue(undefined),
      };

      const opened = await Db.open(undefined, { pool, enableRls: false, retryDelaysMs: [1, 1] });
      expect(opened).toBeInstanceOf(Db);
      expect(ddlAttempts).toBe(3);
      expect(pool.end).not.toHaveBeenCalled();
    });
  });

  // ── Gate runs ─────────────────────────────────────────────────────────────

  describe("gate_runs", () => {
    beforeEach(async () => {
      await db.addTicker("NVDA", "NVIDIA", "PUBLIC");
    });

    it("records and returns the latest gate run (including NONE verdicts)", async () => {
      expect(await db.getLastGateRun("NVDA", "swing-trading-large-cap")).toBeUndefined();
      expect(
        await db.recordGateRun({
          ticker: "NVDA",
          skill: "swing-trading-large-cap",
          runAt: "2026-11-10T15:00:00.000Z",
          verdict: "NONE",
          rsi: 26.98,
          price: 140.5,
        })
      ).toBe(true);
      expect(
        await db.recordGateRun({
          ticker: "NVDA",
          skill: "swing-trading-large-cap",
          runAt: "2026-11-10T16:00:00.000Z",
          verdict: "NONE",
          rsi: 27.1,
          price: 141.0,
        })
      ).toBe(true);
      const latest = await db.getLastGateRun("NVDA", "swing-trading-large-cap");
      expect(latest).toMatchObject({
        ticker: "NVDA",
        skill: "swing-trading-large-cap",
        run_at: "2026-11-10T16:00:00.000Z",
        verdict: "NONE",
        rsi: 27.1,
        price: 141.0,
      });
    });
  });

  // ── Multi-year compounder fundamentals & history ──────────────────────────

  describe("multi-year fundamentals & history", () => {
    beforeEach(async () => {
      await db.addTicker("MSFT", "Microsoft", "PUBLIC");
    });

    it("persists compounder columns, maps through fundamentalsCache, and queries source-isolated history", async () => {
      const seriesJson = JSON.stringify({
        roic: [
          { period: "2025", value: 0.28 },
          { period: "2024", value: 0.26 },
        ],
        grossMargin: [
          { period: "2025", value: 0.69 },
          { period: "2024", value: 0.68 },
        ],
      });
      const base = {
        ticker: "MSFT",
        pe_ratio: 32.5,
        pb_ratio: 11.2,
        debt_to_equity: 0.35,
        fcf: null,
        fcf_fiscal_year: null,
        fcf_yield: 0.028,
        fcf_margin: 0.33,
        fcf_positive: 1,
        dividend_yield: 0.008,
        earnings_growth: 0.16,
        revenue_growth: 0.14,
        fair_value: null,
        price_to_fair_value: null,
        economic_moat: null,
        morningstar_rating: null,
        uncertainty: null,
        capital_allocation: null,
        red_flags: null,
      };
      await db.addFundamentals({
        ...base,
        as_of_date: "2026-06-01",
        source: "finnhub",
        roic: 0.26,
        roe: 0.35,
        gross_margin: 0.68,
        operating_margin: 0.43,
        revenue_growth_5y: 0.14,
        eps_growth_5y: 0.17,
        multi_year_json: seriesJson,
        fetched_at: "2026-06-01T12:00:00Z",
      });
      await db.addFundamentals({
        ...base,
        as_of_date: "2026-10-01",
        source: "finnhub",
        roic: 0.28,
        roe: 0.37,
        gross_margin: 0.69,
        operating_margin: 0.44,
        revenue_growth_5y: 0.15,
        eps_growth_5y: 0.18,
        multi_year_json: seriesJson,
        fetched_at: "2026-10-01T12:00:00Z",
      });
      await db.addFundamentals({
        ...base,
        as_of_date: "2026-09-15",
        source: "morningstar",
        fcf: 74_000_000_000,
        fcf_fiscal_year: 2025,
        fair_value: 490,
        price_to_fair_value: 0.88,
        economic_moat: "Wide",
        uncertainty: "Medium",
        capital_allocation: "Exemplary",
        multi_year_json: JSON.stringify({ fcf: [{ period: "2025", value: 74_000_000_000 }] }),
        fetched_at: "2026-09-15T12:00:00Z",
      });

      const finnhubHist = await db.getFundamentalsHistory("MSFT", "finnhub", 5);
      expect(finnhubHist).toHaveLength(2);
      expect(finnhubHist[0].as_of_date).toBe("2026-10-01");
      expect(finnhubHist[0].roic).toBeCloseTo(0.28);
      expect(finnhubHist[0].gross_margin).toBeCloseTo(0.69);
      expect(finnhubHist[0].operating_margin).toBeCloseTo(0.44);
      expect(finnhubHist[0].revenue_growth_5y).toBeCloseTo(0.15);
      expect(finnhubHist[0].eps_growth_5y).toBeCloseTo(0.18);
      expect(finnhubHist[1].as_of_date).toBe("2026-06-01");

      const mstarHist = await db.getFundamentalsHistory("MSFT", "morningstar");
      expect(mstarHist).toHaveLength(1);
      expect(mstarHist[0].economic_moat).toBe("Wide");

      await db.addQuote("MSFT", "2026-10-01", 425, 432, 422, 430, 18_000_000, 48, 420, 410, "2026-10-01T12:00:00Z");
      const quoteRow = (await db.getLatestQuote("MSFT"))!;
      const quoteData = quoteDataFromCache(quoteRow, finnhubHist[0]);
      expect(quoteData.roic).toBeCloseTo(0.28);
      expect(quoteData.grossMargin).toBeCloseTo(0.69);
      expect(quoteData.multiYearJson).toBe(seriesJson);

      const equityData = equityDataFromCache(mstarHist[0]);
      expect(equityData.fairValue).toBe(490);
      expect(equityData.multiYearJson).toContain("74000000000");
    });
  });

  // ── Thesis checkpoints ────────────────────────────────────────────────────

  describe("thesis_checkpoints", () => {
    beforeEach(async () => {
      await db.addTicker("MSFT", "Microsoft", "PUBLIC");
      await db.addTicker("NVDA", "NVIDIA", "PUBLIC");
    });

    it("upserts checkpoints, preserves evaluated status on re-sync, and rejects invalid operators", async () => {
      expect(
        await db.upsertThesisCheckpoint({
          ticker: "MSFT",
          target_date: "2027-12-31",
          metric: "fcf_margin",
          operator: ">=",
          target_value: "0.30",
          description: "Cloud pricing power holds",
          created_at: "2026-12-30T00:00:00Z",
        })
      ).toBe(true);

      let rows = await db.getThesisCheckpoints("MSFT");
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("pending");
      expect(rows[0].evaluated_at).toBeNull();

      // Mark checkpoint passed
      expect(
        await db.upsertThesisCheckpoint({
          ticker: "MSFT",
          target_date: "2027-12-31",
          metric: "fcf_margin",
          operator: ">=",
          target_value: "0.30",
          description: "Cloud pricing power holds",
          status: "passed",
          evaluated_at: "2028-01-02T00:00:00Z",
          actual_value: "0.33",
        })
      ).toBe(true);

      // Re-syncing markdown description without passing status preserves evaluated state
      expect(
        await db.upsertThesisCheckpoint({
          ticker: "MSFT",
          target_date: "2027-12-31",
          metric: "fcf_margin",
          operator: ">=",
          target_value: "0.30",
          description: "Cloud pricing power holds post-Copilot rollout",
        })
      ).toBe(true);

      rows = await db.getThesisCheckpoints("MSFT");
      expect(rows).toHaveLength(1);
      expect(rows[0].description).toBe("Cloud pricing power holds post-Copilot rollout");
      expect(rows[0].status).toBe("passed");
      expect(rows[0].actual_value).toBe("0.33");
      expect(rows[0].evaluated_at).toBe("2028-01-02T00:00:00Z");

      // Invalid operator is rejected cleanly by CHECK constraint
      expect(
        await db.upsertThesisCheckpoint({
          ticker: "NVDA",
          target_date: "2027-06-30",
          metric: "roic",
          operator: "!=" as unknown as ">=",
          target_value: "0.20",
          description: "Invalid operator",
        })
      ).toBe(false);

      await db.upsertThesisCheckpoint({
        ticker: "NVDA",
        target_date: "2027-06-30",
        metric: "economic_moat",
        operator: "==",
        target_value: "Wide",
        description: "CUDA ecosystem moat intact",
      });
      expect(await db.getThesisCheckpoints()).toHaveLength(2);
    });
  });

  // ── Signal outcomes (Tetlock Brier calibration) ───────────────────────────

  describe("signal_outcomes & getUnevaluatedSignals", () => {
    beforeEach(async () => {
      await db.addTicker("MSFT", "Microsoft", "PUBLIC");
      await db.addTicker("NVDA", "NVIDIA", "PUBLIC");
    });

    it("finds matured unevaluated signals across date formats and upserts Brier outcomes idempotently", async () => {
      const s1 = await db.addSignal("MSFT", "2026-01-10", "BUY", 0.8, "[Buffett] Wide moat at discount", false);
      const s2 = await db.addSignal("NVDA", "2026-03-15 16:00:00", "HOLD", 0.75, "[Buffett] Hold compounder", false);
      const s3 = await db.addSignal("MSFT", "2026-04-05T14:00:00.000Z", "BUY", 0.9, "[Long-term] Recent add", false);

      // At 2026-04-20 (100 days after s1, 36 days after s2, 15 days after s3): only s1 has matured at 90d
      const due90 = await db.getUnevaluatedSignals(90, "2026-04-20T16:00:00.000Z");
      expect(due90.map((s) => s.id)).toEqual([s1]);

      // Record 90-day outcome for s1: confidence 0.80, thesis held (1) -> Brier (0.8 - 1)^2 = 0.04
      expect(
        await db.upsertSignalOutcome({
          signal_id: s1,
          ticker: "MSFT",
          strategy_prefix: "[Buffett]",
          horizon_days: 90,
          evaluated_at: "2026-04-20T16:00:00.000Z",
          entry_price: 400,
          eval_price: 435,
          entry_fair_value: 470,
          eval_fair_value: 490,
          entry_moat: "Wide",
          eval_moat: "Wide",
          entry_fcf_margin: 0.31,
          eval_fcf_margin: 0.33,
          fundamental_thesis_held: 1,
          brier_score: 0.04,
          notes: "Fair value compounded +4.3% and Wide moat held",
        })
      ).toBe(true);

      // s1 is no longer returned for 90d, but IS returned for 365d once a year passes
      expect(await db.getUnevaluatedSignals(90, "2026-04-20T16:00:00.000Z")).toEqual([]);
      const due365 = await db.getUnevaluatedSignals(365, "2027-01-15T00:00:00.000Z");
      expect(due365.map((s) => s.id)).toEqual([s1]);

      // Upsert updates existing (signal_id, horizon_days) row cleanly
      expect(
        await db.upsertSignalOutcome({
          signal_id: s1,
          ticker: "MSFT",
          strategy_prefix: "[Buffett]",
          horizon_days: 90,
          evaluated_at: "2026-04-21T00:00:00.000Z",
          entry_price: 400,
          eval_price: 438,
          entry_fair_value: 470,
          eval_fair_value: 490,
          entry_moat: "Wide",
          eval_moat: "Wide",
          entry_fcf_margin: 0.31,
          eval_fcf_margin: 0.33,
          fundamental_thesis_held: 1,
          brier_score: 0.04,
          notes: "Re-evaluated with updated quote",
        })
      ).toBe(true);

      // Record an outcome for s2 so we can test filtering
      await db.upsertSignalOutcome({
        signal_id: s2,
        ticker: "NVDA",
        strategy_prefix: "[Buffett]",
        horizon_days: 90,
        evaluated_at: "2026-06-20T00:00:00.000Z",
        entry_price: 130,
        eval_price: 118,
        entry_fair_value: 140,
        eval_fair_value: 125,
        entry_moat: "Wide",
        eval_moat: "Wide",
        entry_fcf_margin: 0.45,
        eval_fcf_margin: 0.41,
        fundamental_thesis_held: 0,
        brier_score: Math.pow(0.75 - 0, 2),
        notes: "Fair value cut >10%",
      });
      void s3;

      const allBuffett = await db.getSignalOutcomes({ strategyPrefix: "[Buffett]" });
      expect(allBuffett).toHaveLength(2);
      expect(allBuffett[0].ticker).toBe("NVDA"); // newest evaluated_at first

      const msftOnly = await db.getSignalOutcomes({ ticker: "MSFT", limit: 1 });
      expect(msftOnly).toHaveLength(1);
      expect(msftOnly[0].eval_price).toBe(438);
      expect(msftOnly[0].brier_score).toBeCloseTo(0.04);
    });
  });
});
