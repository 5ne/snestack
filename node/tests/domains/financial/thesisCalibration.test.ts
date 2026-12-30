import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { Db, FundamentalsRow } from "../../../src/core/db";
import { companyBrainPath } from "../../../src/domains/financial/thesisCoverage";
import {
  buildCalibrationSummary,
  compareCheckpointValue,
  evaluateMaturedSignals,
  evaluateTickerCheckpoints,
  loadCalibrationContextFromDb,
  loadCalibrationTolerances,
  parseCalibrationTolerances,
  scoreFundamentalSignalOutcome,
} from "../../../src/domains/financial/thesisCalibration";
import { openTestDb } from "../../helpers/testDb";

function baseFundamentals(
  ticker: string,
  as_of_date: string,
  source: "finnhub" | "morningstar",
  overrides: Partial<FundamentalsRow> = {}
): Omit<FundamentalsRow, "fetched_at"> & { fetched_at?: string } {
  return {
    ticker,
    as_of_date,
    source,
    pe_ratio: 25,
    pb_ratio: 6,
    debt_to_equity: 0.4,
    fcf: source === "morningstar" ? 50_000_000_000 : null,
    fcf_fiscal_year: source === "morningstar" ? 2025 : null,
    fcf_yield: 0.035,
    fcf_margin: source === "finnhub" ? 0.28 : null,
    fcf_positive: source === "finnhub" ? 1 : null,
    dividend_yield: 0.01,
    earnings_growth: 0.14,
    revenue_growth: 0.12,
    roic: source === "finnhub" ? 0.24 : null,
    roe: source === "finnhub" ? 0.31 : null,
    gross_margin: source === "finnhub" ? 0.65 : null,
    operating_margin: source === "finnhub" ? 0.38 : null,
    revenue_growth_5y: null,
    eps_growth_5y: null,
    multi_year_json: null,
    fair_value: source === "morningstar" ? 450 : null,
    price_to_fair_value: source === "morningstar" ? 0.89 : null,
    economic_moat: source === "morningstar" ? "Wide" : null,
    morningstar_rating: source === "morningstar" ? 4 : null,
    uncertainty: source === "morningstar" ? "Medium" : null,
    capital_allocation: source === "morningstar" ? "Exemplary" : null,
    red_flags: null,
    fetched_at: `${as_of_date}T12:00:00.000Z`,
    ...overrides,
  };
}

describe("thesisCalibration", () => {
  let db: Db;
  let brainRoot: string;

  beforeEach(async () => {
    db = await openTestDb();
    brainRoot = fs.mkdtempSync(path.join(os.tmpdir(), "snestack-calibration-"));
  });

  afterEach(async () => {
    await db.close();
    fs.rmSync(brainRoot, { recursive: true, force: true });
  });

  function writeBrainCompany(ticker: string, content: string): void {
    const p = companyBrainPath(brainRoot, ticker);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content, "utf8");
  }

  it("parses calibration sample-gate tolerances dynamically from references/quality-bar.md", () => {
    const loaded = loadCalibrationTolerances();
    expect(loaded.calibrationMinTotalOutcomes).toBe(12);
    expect(loaded.calibrationMinBucketOutcomes).toBe(5);

    const custom = parseCalibrationTolerances("- `calibrationMinTotalOutcomes: 20`\n- `calibrationMinBucketOutcomes: 8`");
    expect(custom.calibrationMinTotalOutcomes).toBe(20);
    expect(custom.calibrationMinBucketOutcomes).toBe(8);
  });

  it("syncs brain checkpoints and deterministically marks matured checkpoints passed or failed against source-isolated fundamentals", async () => {
    await db.addTicker("MSFT", "Microsoft", "PUBLIC");
    await db.addFundamentals(baseFundamentals("MSFT", "2026-12-01", "finnhub", { fcf_margin: 0.31, roic: 0.14 }));
    await db.addFundamentals(
      baseFundamentals("MSFT", "2026-12-01", "morningstar", {
        fair_value: 500,
        economic_moat: "Wide",
        capital_allocation: "Exemplary",
      })
    );

    writeBrainCompany(
      "MSFT",
      [
        "# MSFT",
        "## Checkpoints",
        "- [2026-12-15] fcf_margin >= 0.25 | Enterprise cloud margin holds",
        "- [2026-12-15] roic >= 0.18 | Incremental AI capex earns >=18% ROIC",
        "- [2026-12-15] economic_moat == Wide | Moat stays Wide",
        "- [2028-12-31] fair_value >= 550 | Future 2028 checkpoint stays pending",
      ].join("\n")
    );

    const rows = await evaluateTickerCheckpoints({
      db,
      ticker: "MSFT",
      brainRoot,
      now: new Date("2026-12-30T16:00:00.000Z"),
    });

    expect(rows).toHaveLength(4);
    const byMetric = Object.fromEntries(rows.map((r) => [r.metric, r]));
    expect(byMetric.fcf_margin.status).toBe("passed");
    expect(byMetric.fcf_margin.actual_value).toBe("0.31");

    expect(byMetric.roic.status).toBe("failed");
    expect(byMetric.roic.actual_value).toBe("0.14");

    expect(byMetric.economic_moat.status).toBe("passed");
    expect(byMetric.economic_moat.actual_value).toBe("Wide");

    expect(byMetric.fair_value.status).toBe("pending");
    expect(byMetric.fair_value.evaluated_at).toBeNull();

    // Ordinal moat/capital_allocation operators work cleanly
    expect(compareCheckpointValue("economic_moat", "Wide", ">=", "Narrow")).toBe(true);
    expect(compareCheckpointValue("capital_allocation", "Poor", ">=", "Standard")).toBe(false);
  });

  it("scores matured [Buffett] and [Long-term] signals on fundamental progression (not price momentum) and computes Tetlock Brier scores", async () => {
    await db.addTicker("MSFT", "Microsoft", "PUBLIC");
    await db.addTicker("INTC", "Intel", "PUBLIC");

    // MSFT: stock price dipped slightly ($420 -> $405), BUT fair_value compounded ($470 -> $505), Wide moat held, FCF positive -> outcome = 1!
    await db.addQuote("MSFT", "2026-01-10", 418, 422, 415, 420, 10_000_000);
    await db.addQuote("MSFT", "2026-04-12", 402, 408, 400, 405, 11_000_000);
    await db.addFundamentals(baseFundamentals("MSFT", "2026-01-10", "finnhub", { fcf_margin: 0.30, fcf_positive: 1 }));
    await db.addFundamentals(baseFundamentals("MSFT", "2026-04-12", "finnhub", { fcf_margin: 0.32, fcf_positive: 1 }));
    await db.addFundamentals(baseFundamentals("MSFT", "2026-01-10", "morningstar", { fair_value: 470, economic_moat: "Wide" }));
    await db.addFundamentals(baseFundamentals("MSFT", "2026-04-12", "morningstar", { fair_value: 505, economic_moat: "Wide" }));

    // INTC: stock price bounced ($22 -> $25), BUT fair_value cut >5% ($30 -> $24) and moat downgraded Narrow -> None -> outcome = 0!
    await db.addQuote("INTC", "2026-01-10", 21.5, 22.5, 21.0, 22.0, 30_000_000);
    await db.addQuote("INTC", "2026-04-12", 24.5, 25.5, 24.0, 25.0, 35_000_000);
    await db.addFundamentals(baseFundamentals("INTC", "2026-01-10", "finnhub", { fcf_margin: 0.05, fcf_positive: 1 }));
    await db.addFundamentals(baseFundamentals("INTC", "2026-04-12", "finnhub", { fcf_margin: -0.04, fcf_positive: 0 }));
    await db.addFundamentals(baseFundamentals("INTC", "2026-01-10", "morningstar", { fair_value: 30, economic_moat: "Narrow", uncertainty: "High" }));
    await db.addFundamentals(baseFundamentals("INTC", "2026-04-12", "morningstar", { fair_value: 24, economic_moat: "None", uncertainty: "High" }));

    const msftSig = await db.addSignal("MSFT", "2026-01-10", "BUY", 0.8, "[Buffett] Wide moat compounder", false);
    const intcSig = await db.addSignal("INTC", "2026-01-10", "BUY", 0.9, "[Buffett] Turnaround bet", true);
    // Swing signal should be ignored by fundamental thesis calibration
    await db.addSignal("MSFT", "2026-01-10", "BUY", 0.7, "[Swing] RSI oversold bounce", false);

    const { evaluatedCount, outcomes } = await evaluateMaturedSignals({
      db,
      horizons: [90],
      now: new Date("2026-04-20T16:00:00.000Z"),
    });

    expect(evaluatedCount).toBe(2);
    expect(outcomes).toHaveLength(2);

    const msftOut = outcomes.find((o) => o.signal_id === msftSig)!;
    expect(msftOut.fundamental_thesis_held).toBe(1);
    expect(msftOut.brier_score).toBeCloseTo(0.04, 5); // (0.8 - 1)^2 = 0.04

    const intcOut = outcomes.find((o) => o.signal_id === intcSig)!;
    expect(intcOut.fundamental_thesis_held).toBe(0);
    expect(intcOut.brier_score).toBeCloseTo(0.81, 5); // (0.9 - 0)^2 = 0.81

    // Pure SELL outcome scoring: SELL holds (1) when fundamentals deteriorate, fails (0) when business keeps compounding
    const goodSell = scoreFundamentalSignalOutcome({
      recommendation: "SELL",
      confidence: 0.85,
      entryPrice: 100,
      evalPrice: 80,
      entryMorningstar: baseFundamentals("INTC", "2026-01-10", "morningstar", { fair_value: 90, economic_moat: "Narrow" }) as FundamentalsRow,
      evalMorningstar: baseFundamentals("INTC", "2026-04-12", "morningstar", { fair_value: 75, economic_moat: "None" }) as FundamentalsRow,
    });
    expect(goodSell.fundamentalThesisHeld).toBe(1);
    expect(goodSell.brierScore).toBeCloseTo(0.0225, 5);

    const prematureSell = scoreFundamentalSignalOutcome({
      recommendation: "SELL",
      confidence: 0.8,
      entryPrice: 400,
      evalPrice: 460,
      entryMorningstar: baseFundamentals("MSFT", "2026-01-10", "morningstar", { fair_value: 450, economic_moat: "Wide" }) as FundamentalsRow,
      evalMorningstar: baseFundamentals("MSFT", "2026-04-12", "morningstar", { fair_value: 495, economic_moat: "Wide" }) as FundamentalsRow,
      evalFinnhub: baseFundamentals("MSFT", "2026-04-12", "finnhub", { fcf_positive: 1 }) as FundamentalsRow,
    });
    expect(prematureSell.fundamentalThesisHeld).toBe(0);
    expect(prematureSell.brierScore).toBeCloseTo(0.64, 5);
  });

  it("aggregates Tetlock Brier buckets, enforces the 2-tier sample gate, and serves read-only calibration context", async () => {
    const tickers = ["AAPL", "MSFT", "GOOG", "NVDA"];
    for (const t of tickers) {
      await db.addTicker(t, t, "PUBLIC");
      await db.addFundamentals(
        baseFundamentals(t, "2026-10-01", "morningstar", {
          uncertainty: t === "NVDA" ? "High" : "Medium",
        })
      );
    }

    // Seed 12 matured [Buffett] outcomes across 4 distinct tickers, including 6 overconfident High-confidence calls (0.90 conf, only 1/6 hit -> Brier > 0.22 & gap > 0.15)
    for (let i = 0; i < 12; i++) {
      const ticker = tickers[i % tickers.length];
      const highConfBucket = i < 6;
      const conf = highConfBucket ? 0.9 : 0.75;
      const held = highConfBucket ? (i === 0 ? 1 : 0) : 1;
      const sigId = await db.addSignal(ticker, `2026-01-${String(i + 1).padStart(2, "0")}`, "BUY", conf, "[Buffett] Test", false);
      await db.upsertSignalOutcome({
        signal_id: sigId,
        ticker,
        strategy_prefix: "[Buffett]",
        horizon_days: 90,
        evaluated_at: "2026-05-01T00:00:00.000Z",
        entry_price: 100,
        eval_price: 105,
        entry_fair_value: 110,
        eval_fair_value: held ? 118 : 95,
        entry_moat: "Wide",
        eval_moat: held ? "Wide" : "Narrow",
        entry_fcf_margin: 0.25,
        eval_fcf_margin: held ? 0.26 : 0.1,
        fundamental_thesis_held: held,
        brier_score: Math.pow(conf - held, 2),
        notes: "seeded",
      });
    }

    writeBrainCompany(
      "MSFT",
      "# MSFT\n## Checkpoints\n- [2027-12-31] fcf_margin >= 0.28 | Unsynced brain checkpoint surfaces in read-only context\n"
    );

    const ctx = await loadCalibrationContextFromDb({
      db,
      subject: "MSFT",
      brainRoot,
    });

    expect(ctx.ticker).toBe("MSFT");
    expect(ctx.tickerCheckpoints).toHaveLength(1);
    expect(ctx.tickerOutcomes).toHaveLength(3);

    const buffettSummary = ctx.strategyCalibration["[Buffett]"];
    expect(buffettSummary.scoredOutcomeCount).toBe(12);
    expect(buffettSummary.distinctTickers).toEqual(["AAPL", "GOOG", "MSFT", "NVDA"]);
    expect(buffettSummary.sampleGate.passed).toBe(true);

    const topBucket = buffettSummary.byConfidenceBucket.find((b) => b.bucket === "0.85-1.00")!;
    expect(topBucket.count).toBe(6);
    expect(topBucket.avgConfidence).toBeCloseTo(0.9, 4);
    expect(topBucket.hitRate).toBeCloseTo(1 / 6, 4);
    expect(topBucket.overconfidenceGap!).toBeGreaterThan(0.15);
    expect(topBucket.meanBrierScore!).toBeGreaterThan(0.22);

    // Below 12 outcomes -> sampleGate.passed is false
    const smallSummary = buildCalibrationSummary({
      strategyPrefix: "[Buffett]",
      outcomes: ctx.tickerOutcomes, // only 3 outcomes on 1 ticker
      signalsById: {},
    });
    expect(smallSummary.sampleGate.passed).toBe(false);
    expect(smallSummary.sampleGate.reason).toContain("Insufficient sample size");
  });
});
