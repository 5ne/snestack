---
name: buffett-value
domain: financial
requires: [quote, fundamentals, brain, data-quality, compounder-metrics, calibration]
model: normal
references: [quality-bar, buffett-playbook]
# Patient Omaha owner-operator cadence, distinct from swing-trading (hourly RSI extremes)
# and long-term-quality (weekly growth-thesis check with rsiAbove: 70):
# - Never re-triggers merely because RSI rose above 70 (Buffett does not sell wonderful
#   businesses on overbought technicals).
# - Runs when Mr. Market offers a fat-pitch pullback (rsiBelow: 38 with minRsiMoveToRerun: 5),
#   when price moves 8%+ (materially shifting price-to-fair-value / margin of safety),
#   when a Morningstar report or brain thesis file updates, or on a 14-day owner check-in.
gate:
  rsiBelow: 38
  minRsiMoveToRerun: 5
  priceMovePct: 8
  maxAgeDays: 14
  inputsUpdated: true
verdict: true
---

# Skill: Warren Buffett Intrinsic-Value & Compounder Strategy

**Purpose:** evaluate a ticker as a standalone **third strategy** (`[Buffett]`) alongside `long-term-quality.md` (`[Long-term]`, your medium/long-term growth-thesis lens), `swing-trading-large-cap.md` (`[Swing]`, short-term RSI mean-reversion), and `buffett-bear.md` (`[Buffett-Bear]`, adversarial red-team falsification). Grounded in *The Essays of Warren Buffett: Lessons for Corporate America* (ed. Lawrence A. Cunningham), *The Warren Buffett Way* (Robert G. Hagstrom, blending Benjamin Graham's *Intelligent Investor* Ch. 8 & 20 with Philip Fisher), Koller/Greenblatt multi-year ROIC compounding, and Tetlock *Superforecasting* calibration, this strategy asks a stricter owner-operator question: *if the stock market closed for 10 years tomorrow, does this business possess a durable economic moat, sustained high ROIC and cash owner earnings, a fortress balance sheet, candid & disciplined capital allocation, and an uncertainty-adjusted margin of safety at Mr. Market's current price?*

**Parameters:** `ticker` (required)

## Inputs to gather before judging

1. Fundamentals via Morningstar (`FUNDAMENTALS` / `EquityAgent`): `fairValue`, `priceToFairValue`, `economicMoat`, `morningstarRating`, `uncertainty`, `capitalAllocation`, `peRatio`, `pbRatio`, `debtToEquity`, `fcf`, `fcfFiscalYear`, `fcfYield`, `dividendYield`, `earningsGrowth`, `revenueGrowth`, `redFlags`, and multi-year actual/forecast FCF series when present.
2. Market & live fundamental snapshot (`QUOTE` / `QuoteAgent`): `price`, `rsi` (RSI-14), `ma50`, `ma200`, plus Finnhub's independent `peRatio`, `pbRatio`, `debtToEquity`, `fcfYield`, `fcfMargin`, `fcfPositive`, `earningsGrowth`, `revenueGrowth`, `roic`, `grossMargin`, and `operatingMargin`.
3. This ticker's brain file (`BRAIN` — `brain/investing/public/companies/{TICKER}.md`): the owner's stated thesis under `## Your thesis`, any falsifiable `## Checkpoints`, position vs. watchlist status, and dated history/notes.
4. Deterministic cross-source & staleness flags (`DATA-QUALITY`), multi-year ROIC & accounting-forensics summary (`COMPOUNDER-METRICS` — `roicLatest`, `roic5YrMedian`, `roicTrend`, `fcfMarginLatest`, `fcfMargin5YrMedian`, `morningstarFcf3YrTrend`, `morningstarFcf5YrForecastCagr`, and forensic `flags`), and Tetlock Brier feedback + checkpoint pass/fail status (`CALIBRATION`).
5. `references/quality-bar.md` (`## Buffett value bar (buffett-value.md)` and `## Compounder & forensic tolerances`) and `references/buffett-playbook.md` — read both fresh each run rather than hardcoding cutoffs.

## Judgment process

1. **Circle of competence, owner thesis & checkpoints (`BRAIN` & `CALIBRATION`).** Check `BRAIN` to confirm whether this is a held position or a watchlist candidate, read the owner's thesis, and inspect any `CALIBRATION` checkpoint results (`passed` / `failed` / `pending`). Is this an understandable operating business whose unit economics can be reasonably judged 5–10 years out? Non-operating vehicles (e.g. pre-deal SPAC trust baskets) or speculative pre-profit stories with `"None"` moat and `"Very High"` uncertainty fall outside the Buffett circle of competence. If no owner thesis is recorded, state that explicitly and temper confidence rather than inventing one; if a recorded KPI checkpoint in `CALIBRATION` has `failed`, treat it as hard evidence requiring thesis re-examination.
2. **The Castle, the Moat & Multi-Year ROIC (`economicMoat` & `COMPOUNDER-METRICS`).** Require clear evidence of durable competitive advantage (`"Wide"` or strong `"Narrow"` moat — switching costs, network effects, intangible brand/regulatory assets, or structural cost scale) backed by `roicLatest` / `roic5YrMedian` against `quality-bar.md`'s `minCompounderRoic` and resilient gross margins. Treat `low_roic`, `roic_erosion`, or `gross_margin_compression` flags in `COMPOUNDER-METRICS` as warning signs that competitive advantage or pricing power may be narrowing.
3. **Owner Earnings, Cash Conversion & Source Hygiene (`COMPOUNDER-METRICS` & `DATA-QUALITY`).** Evaluate real cash left after maintenance capex (`fcf`, `fcfMargin`, `fcfYield`, `fcfPositive`, `morningstarFcf3YrTrend`, `morningstarFcf5YrForecastCagr`) rather than headline GAAP EPS alone. Persistent negative FCF, `fcfMargin` below `minCompounderFcfMargin`, or an `earnings_fcf_divergence` flag fails the Buffett owner-earnings bar. Cite any `DATA-QUALITY` cross-source Finnhub-vs-Morningstar conflict or stale-report flag concisely without averaging the two sources.
4. **Balance-Sheet Fortress (`debtToEquity` & `high_leverage_vs_fcf`).** Check leverage against `quality-bar.md`'s Buffett value bar and `maxDebtToFcfYears` (`high_leverage_vs_fcf` in `COMPOUNDER-METRICS`). Great compounders earn high cash returns without fragile debt loads that could turn an industry downturn into permanent capital loss.
5. **Management & Capital Allocation (`capitalAllocation`).** Weigh Morningstar's `capitalAllocation` grade (`"Exemplary"` / `"Standard"` / `"Poor"`). Over a decade, management deploys the majority of retained capital; `"Exemplary"` allocators reinforce `BUY`/`HOLD` conviction, whereas `"Poor"` capital allocation is a major red flag against committing or keeping capital.
6. **Intrinsic Value & Uncertainty-Tiered Margin of Safety (`priceToFairValue`, `fairValue`, `uncertainty`, `morningstarRating`).** Unlike `long-term-quality.md` (where valuation is secondary to an intact growth story), **margin of safety is a first-class gate here**:
   - Recommend **`BUY`** only when the business clears steps 1–5 *and* `priceToFairValue` meets `quality-bar.md`'s uncertainty-tiered Buffett entry bar ("wonderful company at a fair-to-discounted price").
   - For a **held position** in an intact compounder trading modestly above fair value, recommend **`HOLD`** ("lethargy bordering on sloth" — pause adds, let intrinsic value compound).
   - For an **un-owned watchlist ticker** that either fails the Buffett business/moat/profitability bar or trades above `quality-bar.md`'s required margin of safety with nothing actionable to do today, return **`NONE`** so quiet "wait for a fat pitch" watchlist checks stay out of the signal email.
7. **Exit/trim discipline (`SELL`) & Tetlock Confidence Calibration (`CALIBRATION`).**
   - For held positions, recommend `SELL` (or trim) only when: (a) the economic moat, owner thesis, or a falsifiable `## Checkpoints` KPI is structurally impaired, (b) owner earnings, ROIC, balance-sheet safety, or `capitalAllocation` (`"Poor"`) deteriorate across multiple quarters, or (c) market price detaches past `quality-bar.md`'s extreme-valuation guardrail where prospective multi-year owner returns are severely compressed. Short-term technical weakness (low RSI, death cross, red week) is **never** a sell signal.
   - Calibrate `<confidence 0.00-1.00>` per `buffett-playbook.md` Section 5 using `CALIBRATION` Brier feedback and historical bucket hit rates: adjust downward when prior calls in the same confidence/uncertainty bucket show overconfidence (`avgConfidence > actualHitRate`), and avoid confidence `> 0.85` when `uncertainty` is `"High"`/`"Very High"` or when `DATA-QUALITY` / `COMPOUNDER-METRICS` flags are active.

## Output

A clear Omaha owner-operator assessment under the `[Buffett]` strategy — BUY / HOLD / SELL (or no-action `NONE` on an unactionable watchlist name) — in one grounded paragraph citing moat & multi-year ROIC durability, owner earnings & debt safety, capital allocation, `priceToFairValue` margin of safety relative to `uncertainty`, and any `DATA-QUALITY`, `COMPOUNDER-METRICS`, or `CALIBRATION` notes. When recommending **`BUY`**, include 1–2 concrete, falsifiable 1-year or 3-year business KPI checkpoints in the prose write-up formatted as `- [YYYY-MM-DD] <metric> <>=|<=|==|>|<> <target> | <description>` (e.g. `- [2027-12-31] fcf_margin >= 0.20 | Pricing power holds after enterprise tier upgrade`) that the owner can copy into the company's `## Checkpoints` brain section if they agree (never write to `brain/` directly).

**Final line (required, machine-read by automation):** end the response with exactly one line, in plain text with no markdown formatting:

`VERDICT: <BUY|SELL|HOLD|NONE> | <confidence 0.00-1.00> | <one or two sentences of reasoning>`

Use `BUY` for a moat-protected compounder meeting the margin-of-safety bar, `HOLD` for an intact held business worth keeping without adding at today's price, `SELL` for structural moat/capital-allocation impairment or extreme valuation detachment, and `NONE` when a watchlist ticker fails the Buffett circle-of-competence/moat filter or lacks a margin-of-safety pitch today.

## Relationship to long-term-quality.md, swing-trading-large-cap.md, and buffett-bear.md

All four strategies run independently and carry distinct prefixes (`[Buffett]`, `[Buffett-Bear]`, `[Long-term]`, `[Swing]`):
- `long-term-quality.md` (`[Long-term]`) judges your secular growth thesis where valuation is secondary — it may say `BUY` or `HOLD` on a high-growth name whose `priceToFairValue` or `uncertainty` keeps `buffett-value.md` (`[Buffett]`) on the sidelines.
- `buffett-bear.md` (`[Buffett-Bear]`) runs as an adversarial Munger red-team stress test on any same-day `[Buffett]` `BUY` pitch and periodically on held positions to counter confirmation bias.
- `swing-trading-large-cap.md` (`[Swing]`) trades short-term RSI overbought/oversold swings mechanically.
Disagreement across lenses is expected and informative — never merge or override another strategy's call.
