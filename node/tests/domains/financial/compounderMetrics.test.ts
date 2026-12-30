import type { FundamentalsRow } from "../../../src/core/db";
import {
  DEFAULT_COMPOUNDER_TOLERANCES,
  parseCompounderTolerances,
  loadCompounderTolerances,
  computeTickerCompounderMetrics,
  loadTickerCompounderMetricsFromDb,
  loadUniverseCompounderMetricsFromDb,
} from "../../../src/domains/financial/compounderMetrics";
import { openTestDb } from "../../helpers/testDb";

function makeRow(
  overrides: Partial<FundamentalsRow> & { source: "finnhub" | "morningstar" }
): FundamentalsRow {
  return {
    ticker: "MSFT",
    as_of_date: "2026-12-30",
    pe_ratio: 28,
    pb_ratio: 10,
    debt_to_equity: 0.4,
    fcf: null,
    fcf_fiscal_year: null,
    fcf_yield: 0.04,
    fcf_margin: 0.30,
    fcf_positive: 1,
    dividend_yield: 0.008,
    earnings_growth: 0.14,
    revenue_growth: 0.12,
    roic: 0.25,
    roe: 0.36,
    gross_margin: 0.69,
    operating_margin: 0.44,
    revenue_growth_5y: 0.14,
    eps_growth_5y: 0.16,
    multi_year_json: null,
    fair_value: null,
    price_to_fair_value: null,
    economic_moat: null,
    morningstar_rating: null,
    uncertainty: null,
    capital_allocation: null,
    red_flags: null,
    fetched_at: "2026-12-30T12:00:00Z",
    ...overrides,
  };
}

describe("compounderMetrics tolerances", () => {
  it("loads all 7 compounder tolerances dynamically from references/quality-bar.md", () => {
    const loaded = loadCompounderTolerances();
    expect(loaded).toEqual(DEFAULT_COMPOUNDER_TOLERANCES);
  });

  it("honors custom overrides parsed from markdown and falls back safely when missing", () => {
    const custom = parseCompounderTolerances(`
      - minCompounderRoic: 0.20
      - maxDebtToFcfYears: 3
      - grossMarginDropWarnPctPoints: 5
      - calibrationMinTotalOutcomes: 20
    `);
    expect(custom.minCompounderRoic).toBe(0.2);
    expect(custom.maxDebtToFcfYears).toBe(3);
    expect(custom.grossMarginDropWarnPctPoints).toBe(5);
    expect(custom.calibrationMinTotalOutcomes).toBe(20);
    expect(custom.minCompounderFcfMargin).toBe(DEFAULT_COMPOUNDER_TOLERANCES.minCompounderFcfMargin);

    expect(loadCompounderTolerances("/nonexistent/quality-bar.md")).toEqual(
      DEFAULT_COMPOUNDER_TOLERANCES
    );
  });
});

describe("computeTickerCompounderMetrics", () => {
  it("computes clean Greenblatt/Koller metrics and Morningstar FCF CAGR for a healthy compounder", () => {
    const finnhub = makeRow({
      source: "finnhub",
      roic: 0.28,
      fcf_yield: 0.045,
      fcf_margin: 0.34,
      gross_margin: 0.70,
      earnings_growth: 0.16,
      debt_to_equity: 0.35,
      multi_year_json: JSON.stringify({
        roic: [
          { period: "2025", value: 0.28 },
          { period: "2024", value: 0.26 },
          { period: "2023", value: 0.24 },
          { period: "2022", value: 0.23 },
          { period: "2021", value: 0.22 },
        ],
        fcfMargin: [
          { period: "2025", value: 0.34 },
          { period: "2024", value: 0.32 },
          { period: "2023", value: 0.31 },
        ],
        grossMargin: [
          { period: "2025", value: 0.70 },
          { period: "2024", value: 0.69 },
          { period: "2023", value: 0.68 },
        ],
      }),
    });
    const morningstar = makeRow({
      source: "morningstar",
      fcf: 7.5e10,
      fcf_fiscal_year: 2025,
      fcf_yield: 0.042,
      multi_year_json: JSON.stringify({
        fcf: [
          { period: "2023", value: 5.5e10 },
          { period: "2024", value: 6.5e10 },
          { period: "2025", value: 7.5e10 },
        ],
        fcfForecast: [
          { period: "2026", value: 8.4e10 },
          { period: "2027", value: 9.4e10 },
          { period: "2028", value: 10.5e10 },
          { period: "2029", value: 11.7e10 },
          { period: "2030", value: 13.0e10 },
        ],
      }),
    });

    const res = computeTickerCompounderMetrics({ ticker: "msft", finnhub, morningstar });

    expect(res.ticker).toBe("MSFT");
    expect(res.ok).toBe(true);
    expect(res.flags).toHaveLength(0);
    expect(res.roicLatest).toBe(0.28);
    expect(res.roic5YrMedian).toBe(0.24);
    expect(res.roicTrend).toBe("expanding");
    expect(res.earningsYield).toBe(0.045);
    expect(res.fcfMarginLatest).toBe(0.34);
    expect(res.fcfMargin5YrMedian).toBe(0.32);
    expect(res.grossMarginLatest).toBe(0.70);
    expect(res.grossMargin5YrMedian).toBe(0.69);
    expect(res.morningstarFcf3YrTrend).toBe("expanding");
    // (13.0 / 7.5)^(1/5) - 1 ≈ 0.1163
    expect(res.morningstarFcf5YrForecastCagr).toBeCloseTo(0.1163, 3);
  });

  it("flags low_roic and roic_erosion when ROIC falls below benchmark and >3pp under 5yr median", () => {
    const finnhub = makeRow({
      source: "finnhub",
      roic: 0.11,
      multi_year_json: JSON.stringify({
        roic: [
          { period: "2025", value: 0.11 },
          { period: "2024", value: 0.16 },
          { period: "2023", value: 0.19 },
          { period: "2022", value: 0.21 },
          { period: "2021", value: 0.20 },
        ],
      }),
    });

    const res = computeTickerCompounderMetrics({ ticker: "INTC", finnhub });

    expect(res.ok).toBe(false);
    expect(res.roicTrend).toBe("eroding");
    expect(res.flags.map((f) => f.kind)).toEqual(
      expect.arrayContaining(["low_roic", "roic_erosion"])
    );
  });

  it("flags gross_margin_compression when latest gross margin drops more than tolerance below median", () => {
    const finnhub = makeRow({
      source: "finnhub",
      gross_margin: 0.54,
      multi_year_json: JSON.stringify({
        grossMargin: [
          { period: "2025", value: 0.54 },
          { period: "2024", value: 0.59 },
          { period: "2023", value: 0.60 },
          { period: "2022", value: 0.61 },
        ],
      }),
    });

    const res = computeTickerCompounderMetrics({ ticker: "ACME", finnhub });
    expect(res.flags.some((f) => f.kind === "gross_margin_compression")).toBe(true);

    // Custom looser tolerance suppresses the warning
    const relaxed = computeTickerCompounderMetrics({
      ticker: "ACME",
      finnhub,
      tolerances: { ...DEFAULT_COMPOUNDER_TOLERANCES, grossMarginDropWarnPctPoints: 8 },
    });
    expect(relaxed.flags.some((f) => f.kind === "gross_margin_compression")).toBe(false);
  });

  it("flags earnings_fcf_divergence for positive GAAP growth with negative FCF or shrinking FCF margin", () => {
    const negFcf = computeTickerCompounderMetrics({
      ticker: "BURN",
      finnhub: makeRow({
        source: "finnhub",
        earnings_growth: 0.18,
        fcf_positive: 0,
        fcf_yield: -0.02,
      }),
    });
    expect(negFcf.flags.some((f) => f.kind === "earnings_fcf_divergence")).toBe(true);

    const marginDiv = computeTickerCompounderMetrics({
      ticker: "ACCR",
      finnhub: makeRow({
        source: "finnhub",
        earnings_growth: 0.22,
        fcf_margin: 0.10,
        multi_year_json: JSON.stringify({
          fcfMargin: [
            { period: "2025", value: 0.10 },
            { period: "2024", value: 0.16 },
            { period: "2023", value: 0.17 },
          ],
        }),
      }),
    });
    expect(marginDiv.flags.some((f) => f.kind === "earnings_fcf_divergence")).toBe(true);
  });

  it("flags high_leverage_vs_fcf when D/E > 1.0 implies payoff > maxDebtToFcfYears or FCF yield <= 0", () => {
    // D/E = 1.5 -> debtShare = 0.6; fcfYield = 0.05 -> impliedPayoffYears = 12.0 > 4
    const leveraged = computeTickerCompounderMetrics({
      ticker: "LEVR",
      finnhub: makeRow({
        source: "finnhub",
        debt_to_equity: 1.5,
        fcf_yield: 0.05,
      }),
    });
    const levFlag = leveraged.flags.find((f) => f.kind === "high_leverage_vs_fcf");
    expect(levFlag).toBeDefined();
    if (levFlag?.kind === "high_leverage_vs_fcf") {
      expect(levFlag.impliedPayoffYears).toBe(12);
    }

    // D/E = 1.2 -> debtShare = 0.545; fcfYield = 0.20 -> impliedPayoffYears = 2.73 <= 4 (passes)
    const strongCash = computeTickerCompounderMetrics({
      ticker: "CASH",
      finnhub: makeRow({
        source: "finnhub",
        debt_to_equity: 1.2,
        fcf_yield: 0.20,
      }),
    });
    expect(strongCash.flags.some((f) => f.kind === "high_leverage_vs_fcf")).toBe(false);

    // D/E = 1.5 with negative FCF yield
    const negYield = computeTickerCompounderMetrics({
      ticker: "DIST",
      finnhub: makeRow({
        source: "finnhub",
        debt_to_equity: 1.5,
        fcf_yield: -0.03,
        fcf_positive: 0,
      }),
    });
    expect(negYield.flags.some((f) => f.kind === "high_leverage_vs_fcf")).toBe(true);
  });

  it("falls back to finnhubHistory and morningstarHistory snapshots when multi_year_json is absent", () => {
    const fhHistory: FundamentalsRow[] = [
      makeRow({ source: "finnhub", as_of_date: "2026-12-30", roic: 0.26, gross_margin: 0.65 }),
      makeRow({ source: "finnhub", as_of_date: "2025-12-30", roic: 0.22, gross_margin: 0.64 }),
      makeRow({ source: "finnhub", as_of_date: "2024-12-30", roic: 0.20, gross_margin: 0.63 }),
    ];
    const msHistory: FundamentalsRow[] = [
      makeRow({ source: "morningstar", as_of_date: "2026-06-01", fcf: 9e9, fcf_fiscal_year: 2025 }),
      makeRow({ source: "morningstar", as_of_date: "2025-06-01", fcf: 7e9, fcf_fiscal_year: 2024 }),
      makeRow({ source: "morningstar", as_of_date: "2024-06-01", fcf: 5e9, fcf_fiscal_year: 2023 }),
    ];

    const res = computeTickerCompounderMetrics({
      ticker: "HIST",
      finnhub: fhHistory[0],
      morningstar: msHistory[0],
      finnhubHistory: fhHistory,
      morningstarHistory: msHistory,
    });

    expect(res.roic5YrMedian).toBe(0.22);
    expect(res.roicTrend).toBe("expanding");
    expect(res.morningstarFcf3YrTrend).toBe("expanding");
  });
});

describe("DB loaders (cache-only, pg-mem)", () => {
  it("loads single-ticker and universe compounder metrics strictly from cached DB rows", async () => {
    const db = await openTestDb();
    try {
      await db.addTicker("MSFT", "Microsoft", "PUBLIC", "Tech");
      await db.addTicker("WEAK", "Weak Co", "PUBLIC", "Industrial");
      await db.addPosition("MSFT", 10, 300, "2025-01-01");
      await db.addWatchlist("WEAK", "Monitoring turnaround");

      await db.addFundamentals({
        ticker: "MSFT",
        as_of_date: "2026-12-30",
        source: "finnhub",
        pe_ratio: 30,
        pb_ratio: 11,
        debt_to_equity: 0.35,
        fcf: null,
        fcf_fiscal_year: null,
        fcf_yield: 0.04,
        fcf_margin: 0.33,
        fcf_positive: 1,
        dividend_yield: 0.008,
        earnings_growth: 0.14,
        revenue_growth: 0.13,
        roic: 0.27,
        roe: 0.38,
        gross_margin: 0.69,
        operating_margin: 0.44,
        revenue_growth_5y: 0.14,
        eps_growth_5y: 0.16,
        multi_year_json: JSON.stringify({
          roic: [
            { period: "2025", value: 0.27 },
            { period: "2024", value: 0.26 },
          ],
        }),
        fair_value: null,
        price_to_fair_value: null,
        economic_moat: null,
        morningstar_rating: null,
        uncertainty: null,
        capital_allocation: null,
        red_flags: null,
      });

      await db.addFundamentals({
        ticker: "WEAK",
        as_of_date: "2026-12-30",
        source: "finnhub",
        pe_ratio: 22,
        pb_ratio: 2,
        debt_to_equity: 2.0,
        fcf: null,
        fcf_fiscal_year: null,
        fcf_yield: 0.03,
        fcf_margin: 0.05,
        fcf_positive: 1,
        dividend_yield: 0,
        earnings_growth: 0.10,
        revenue_growth: 0.05,
        roic: 0.07,
        roe: 0.09,
        gross_margin: 0.25,
        operating_margin: 0.08,
        revenue_growth_5y: 0.04,
        eps_growth_5y: 0.05,
        multi_year_json: null,
        fair_value: null,
        price_to_fair_value: null,
        economic_moat: null,
        morningstar_rating: null,
        uncertainty: null,
        capital_allocation: null,
        red_flags: null,
      });

      const msft = await loadTickerCompounderMetricsFromDb(db, "msft");
      expect(msft.ok).toBe(true);
      expect(msft.roicLatest).toBe(0.27);

      const report = await loadUniverseCompounderMetricsFromDb(db);
      expect(report.total).toBe(2);
      expect(report.clean).toEqual(["MSFT"]);
      expect(report.flagged.map((f) => f.ticker)).toEqual(["WEAK"]);
      expect(report.flagged[0].flags.map((f) => f.kind)).toEqual(
        expect.arrayContaining(["low_roic", "high_leverage_vs_fcf"])
      );
    } finally {
      await db.close();
    }
  });
});
