import {
  deriveFcf,
  parseFinnhubMetricResponse,
} from "../../../../src/domains/financial/providers/finnhubQuoteProvider";

describe("deriveFcf", () => {
  it("derives yield and sign from price-to-FCF when raw FCF is absent (free tier)", () => {
    const r = deriveFcf({ pfcfShareTTM: 35.56 }, { annual: { fcfMargin: [{ period: "2025-09-27", v: 0.2373 }] } });
    expect(r.fcfYield).toBeCloseTo(1 / 35.56, 6);
    expect(r.fcfPositive).toBe(true);
    expect(r.fcfMargin).toBe(0.2373);
  });

  it("falls back to the annual P/FCF when TTM is missing", () => {
    expect(deriveFcf({ pfcfShareAnnual: 8.8673 }).fcfYield).toBeCloseTo(1 / 8.8673, 6);
  });

  it("prefers raw FCF / market cap when Finnhub supplies it", () => {
    const r = deriveFcf({ freeCashFlowTTM: 100, marketCapitalization: 2000, pfcfShareTTM: 5 });
    expect(r.fcfYield).toBeCloseTo(0.05, 6);
  });

  it("keeps the sign for negative FCF", () => {
    const r = deriveFcf({ pfcfShareTTM: -40 });
    expect(r.fcfYield).toBeLessThan(0);
    expect(r.fcfPositive).toBe(false);
  });

  it("returns nulls rather than guessing when nothing usable is present", () => {
    expect(deriveFcf({})).toEqual({ fcfYield: null, fcfPositive: null, fcfMargin: null });
    expect(deriveFcf({ pfcfShareTTM: 0 }).fcfYield).toBeNull();
  });
});

describe("parseFinnhubMetricResponse", () => {
  it("returns null when metric payload is missing", () => {
    expect(parseFinnhubMetricResponse({})).toBeNull();
  });

  it("normalizes percentage-point TTM metrics to fractions and extracts 5-year growth", () => {
    const res = parseFinnhubMetricResponse({
      metric: {
        peTTM: 28.5,
        pbQuarterly: 12.4,
        "totalDebt/totalEquityQuarterly": 0.85,
        pfcfShareTTM: 25,
        currentDividendYieldTTM: 0.75,
        epsGrowthTTMYoy: 18.2,
        epsGrowth5Y: 14.6,
        revenueGrowthTTMYoy: 11.4,
        revenueGrowth5Y: 12.8,
        roicTTM: 24.5,
        roeTTM: 38.2,
        grossMarginTTM: 68.4,
        operatingMarginTTM: 34.1,
      },
    });
    expect(res).not.toBeNull();
    expect(res!.roic).toBeCloseTo(0.245, 6);
    expect(res!.roe).toBeCloseTo(0.382, 6);
    expect(res!.grossMargin).toBeCloseTo(0.684, 6);
    expect(res!.operatingMargin).toBeCloseTo(0.341, 6);
    expect(res!.revenueGrowth5Y).toBeCloseTo(0.128, 6);
    expect(res!.epsGrowth5Y).toBeCloseTo(0.146, 6);
    expect(res!.series).toBeNull();
  });

  it("falls back to annual metrics when TTM values are absent", () => {
    const res = parseFinnhubMetricResponse({
      metric: {
        roicAnnual: 19.5,
        roeAnnual: 27.0,
        grossMarginAnnual: 55.2,
        operatingMarginAnnual: 22.8,
      },
    });
    expect(res!.roic).toBeCloseTo(0.195, 6);
    expect(res!.roe).toBeCloseTo(0.27, 6);
    expect(res!.grossMargin).toBeCloseTo(0.552, 6);
    expect(res!.operatingMargin).toBeCloseTo(0.228, 6);
  });

  it("extracts up to the 5 most recent annual series points sorted newest-first", () => {
    const res = parseFinnhubMetricResponse({
      metric: { peTTM: 20 },
      series: {
        annual: {
          roic: [
            { period: "2020-12-31", v: 0.16 },
            { period: "2025-12-31", v: 0.25 },
            { period: "2023-12-31", v: 0.22 },
            { period: "2021-12-31", v: 0.18 },
            { period: "2024-12-31", v: 0.24 },
            { period: "2022-12-31", v: 0.20 },
            { period: "2019-12-31", v: 0.14 },
          ],
          roe: [
            { period: "2025-12-31", v: 1.52 }, // fraction > 1.0 (e.g. heavy buybacks) stays fraction
            { period: "2024-12-31", v: 1.41 },
          ],
          fcfMargin: [
            { period: "2025-12-31", v: 0.2373 },
            { period: "2024-12-31", v: 0.219 },
          ],
          grossMargin: [
            { period: "2025-12-31", v: 0.68 },
            { period: "2024-12-31", v: 0.67 },
          ],
          operatingMargin: [
            { period: "2025-12-31", v: 0.35 },
            { period: "2024-12-31", v: 0.33 },
          ],
        },
      },
    });

    expect(res!.series).toEqual({
      roic: [
        { period: "2025-12-31", value: 0.25 },
        { period: "2024-12-31", value: 0.24 },
        { period: "2023-12-31", value: 0.22 },
        { period: "2022-12-31", value: 0.20 },
        { period: "2021-12-31", value: 0.18 },
      ],
      roe: [
        { period: "2025-12-31", value: 1.52 },
        { period: "2024-12-31", value: 1.41 },
      ],
      fcfMargin: [
        { period: "2025-12-31", value: 0.2373 },
        { period: "2024-12-31", value: 0.219 },
      ],
      grossMargin: [
        { period: "2025-12-31", value: 0.68 },
        { period: "2024-12-31", value: 0.67 },
      ],
      operatingMargin: [
        { period: "2025-12-31", value: 0.35 },
        { period: "2024-12-31", value: 0.33 },
      ],
    });
  });

  it("defensively normalizes percentage-point series values when |v| > 2 and skips invalid entries", () => {
    const res = parseFinnhubMetricResponse({
      metric: {},
      series: {
        annual: {
          roic: [
            { period: "2025-12-31", v: 24.5 },
            { period: "2024-12-31", v: -15.2 },
            { period: "", v: 0.2 },
            { period: "2023-12-31", v: Number.NaN },
          ],
        },
      },
    });
    expect(res!.series?.roic).toEqual([
      { period: "2025-12-31", value: 0.245 },
      { period: "2024-12-31", value: -0.152 },
    ]);
  });
});
