import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { openTestDb, shareDb } from "../../helpers/testDb";
import { Db } from "../../../src/core/db";
import { resetConfig } from "../../../src/core/config";

const mockRunPrompt = jest.fn();
jest.mock("../../../src/core/executor", () => ({
  runPrompt: (...args: unknown[]) => mockRunPrompt(...args),
}));

import { domainApi } from "../../../src/domains/financial/api";
import { defaultQualityBarPath } from "../../../src/domains/financial/dataQuality";

function findRoute(method: string, pattern: string) {
  const route = domainApi.routes.find((r) => r.method === method && r.pattern === pattern);
  if (!route) throw new Error(`Route not found: ${method} ${pattern}`);
  return route;
}

function makeReq(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  reqPath: string,
  opts: { params?: Record<string, string>; query?: Record<string, string>; body?: unknown } = {}
) {
  return {
    method,
    path: reqPath,
    headers: {},
    params: opts.params ?? {},
    query: opts.query ?? {},
    body: opts.body ?? {},
  };
}

describe("financial calibration & compounder-metrics API routes", () => {
  let brainRoot: string;
  let shared: Db;
  let releaseShared: () => Promise<void>;

  beforeEach(async () => {
    jest.clearAllMocks();
    brainRoot = fs.mkdtempSync(path.join(os.tmpdir(), "snestack-cal-api-"));
    process.env.SNESTACK_BRAIN_ROOT = brainRoot;
    process.env.SNESTACK_DATABASE_URL = "postgres://unused-in-tests";
    process.env.SNESTACK_CLAUDE_API_KEY = "sk-ant-test-key";
    resetConfig();
    shared = await openTestDb();
    releaseShared = shareDb(shared);
  });

  afterEach(async () => {
    await releaseShared();
    fs.rmSync(brainRoot, { recursive: true, force: true });
    delete process.env.SNESTACK_BRAIN_ROOT;
    delete process.env.SNESTACK_DATABASE_URL;
    delete process.env.SNESTACK_CLAUDE_API_KEY;
    resetConfig();
  });

  it("serves GET /api/domains/financial/compounder-metrics for single ticker and universe", async () => {
    await shared.addTicker("MSFT", "Microsoft", "PUBLIC");
    await shared.addPosition("MSFT", 10, 350, "2026-01-01");
    await shared.addFundamentals({
      ticker: "MSFT",
      as_of_date: "2026-12-30",
      source: "finnhub",
      pe_ratio: 30,
      pb_ratio: 10,
      debt_to_equity: 0.3,
      fcf: null,
      fcf_fiscal_year: null,
      fcf_yield: 0.04,
      fcf_margin: 0.33,
      fcf_positive: 1,
      dividend_yield: 0.008,
      earnings_growth: 0.14,
      revenue_growth: 0.12,
      roic: 0.27,
      roe: 0.38,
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
    });

    const route = findRoute("GET", "/api/domains/financial/compounder-metrics");
    const single = await route.handler(
      makeReq("GET", "/api/domains/financial/compounder-metrics", { query: { ticker: "msft" } })
    );
    expect(single).toMatchObject({ ticker: "MSFT", ok: true, roicLatest: 0.27 });

    const universe = await route.handler(
      makeReq("GET", "/api/domains/financial/compounder-metrics")
    );
    expect(universe).toMatchObject({ total: 1, clean: ["MSFT"], flagged: [] });
  });

  it("skips proposal generation with 0 model calls when sample gate is not met", async () => {
    const proposeRoute = findRoute("POST", "/api/domains/financial/calibration/propose");
    const res = await proposeRoute.handler(
      makeReq("POST", "/api/domains/financial/calibration/propose")
    );
    expect(res).toMatchObject({
      proposed: false,
      filePath: null,
      sampleGate: expect.objectContaining({ passed: false }),
    });
    expect(mockRunPrompt).not.toHaveBeenCalled();
  });

  it("generates a status: proposed feature request via writeVerified when the two-tier sample gate passes", async () => {
    const qualityBarBefore = fs.readFileSync(defaultQualityBarPath(), "utf8");
    const tickers = ["AAPL", "MSFT", "GOOG", "NVDA"];
    for (const t of tickers) {
      await shared.addTicker(t, t, "PUBLIC");
      await shared.addPosition(t, 10, 100, "2024-01-01");
      await shared.addFundamentals({
        ticker: t,
        as_of_date: "2026-12-01",
        source: "morningstar",
        pe_ratio: 25,
        pb_ratio: 8,
        debt_to_equity: 0.4,
        fcf: 1e10,
        fcf_fiscal_year: 2025,
        fcf_yield: 0.04,
        fcf_margin: null,
        fcf_positive: null,
        dividend_yield: 0.01,
        earnings_growth: 0.1,
        revenue_growth: 0.1,
        fair_value: 150,
        price_to_fair_value: 0.9,
        economic_moat: "Wide",
        morningstar_rating: 4,
        uncertainty: "High",
        capital_allocation: "Exemplary",
        red_flags: "[]",
      });
    }

    // Seed 12 miscalibrated [Buffett] outcomes across 4 distinct tickers (confidence 0.90, mostly failed -> Brier >> 0.22)
    let sigIdx = 0;
    for (const t of tickers) {
      for (let k = 0; k < 3; k++) {
        sigIdx++;
        const signalId = await shared.addSignal(
          t,
          `2025-0${k + 1}-01T00:00:00Z`,
          "BUY",
          0.9,
          `[Buffett] Sample call #${sigIdx}`,
          false
        );
        const held = k === 0 ? 1 : 0; // 33% hit rate vs 90% avg confidence -> Brier ~0.54
        await shared.upsertSignalOutcome({
          signal_id: signalId,
          ticker: t,
          strategy_prefix: "[Buffett]",
          horizon_days: 90,
          evaluated_at: "2026-12-30T00:00:00Z",
          entry_price: 100,
          eval_price: 95,
          entry_fair_value: 150,
          eval_fair_value: held ? 155 : 120,
          entry_moat: "Wide",
          eval_moat: "Wide",
          entry_fcf_margin: 0.25,
          eval_fcf_margin: 0.22,
          fundamental_thesis_held: held,
          brier_score: Math.pow(0.9 - held, 2),
          notes: held ? "fair_value +3.3%" : "fair_value cut -20.0%",
        });
      }
    }

    mockRunPrompt.mockResolvedValue({
      output: "# Calibration Proposal\n\nBased on signal_id 1..12, cap High uncertainty confidence at 0.75.",
    });

    const proposeRoute = findRoute("POST", "/api/domains/financial/calibration/propose");
    const res = (await proposeRoute.handler(
      makeReq("POST", "/api/domains/financial/calibration/propose", { body: { dryRun: false } })
    )) as {
      proposed: boolean;
      filePath: string;
      sampleGate: { passed: boolean };
    };

    expect(res.proposed).toBe(true);
    expect(res.sampleGate.passed).toBe(true);
    expect(mockRunPrompt).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(res.filePath)).toBe(true);

    const written = fs.readFileSync(res.filePath, "utf8");
    expect(written).toContain("domain: financial");
    expect(written).toContain("status: proposed");
    expect(written).toContain("source: calibration-review");
    expect(written).toContain("signal_id 1..12");

    // Hard safety line: references/quality-bar.md must NEVER be modified directly
    expect(fs.readFileSync(defaultQualityBarPath(), "utf8")).toBe(qualityBarBefore);
  });
});
