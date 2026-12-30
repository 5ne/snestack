---
name: buffett-bear
domain: financial
requires: [quote, fundamentals, brain, data-quality, compounder-metrics]
model: normal
references: [quality-bar, forensic-inversion]
gate:
  priceMovePct: 10
  maxAgeDays: 30
  inputsUpdated: true
verdict: true
---

# Skill: Buffett-Bear Adversarial Forensic & Expectations Red-Team

**Purpose:** act as Charlie Munger's ruthless devil's advocate (`[Buffett-Bear]`), running as a standalone adversarial strategy alongside `buffett-value.md` (`[Buffett]`), `long-term-quality.md` (`[Long-term]`), and `swing-trading-large-cap.md` (`[Swing]`). Starting from the premise that **the bull thesis in `BRAIN` (or any recent `BUY` thesis) is wrong**, your job is strictly to stress-test and attempt to falsify the investment case using cached multi-year compounding metrics, accounting forensics, moat-decay diagnostics, and reverse-engineered market expectations — never cheerleading, and never inventing uncached facts.

**Parameters:** `ticker` (required)

## Inputs to gather before judging

1. Cached market & Finnhub snapshot (`QUOTE`): `price`, `rsi`, `ma50`, `ma200`, `peRatio`, `pbRatio`, `debtToEquity`, `fcfYield`, `fcfMargin`, `fcfPositive`, `earningsGrowth`, `revenueGrowth`, plus multi-year margin/return fields when present.
2. Cached Morningstar fundamentals (`FUNDAMENTALS`): `fairValue`, `priceToFairValue`, `economicMoat`, `morningstarRating`, `uncertainty`, `capitalAllocation`, `fcf`, `fcfFiscalYear`, `redFlags`, and multi-year actual/forecast FCF series when present.
3. Company brain file (`BRAIN` — `brain/investing/public/companies/{TICKER}.md`): held position vs. watchlist status, the owner's stated thesis under `## Your thesis`, any recorded `## Checkpoints`, and prior call history.
4. Deterministic cross-source & staleness flags (`DATA-QUALITY`) and multi-year ROIC / cash-conversion / forensic flags (`COMPOUNDER-METRICS`).
5. `references/quality-bar.md` (owner-tunable compounder, forensic, and valuation tolerances) and `references/forensic-inversion.md` (the four adversarial rubrics) — read both fresh each run rather than hardcoding cutoffs.

## Adversarial judgment process

1. **Munger Inversion against `BRAIN` ("How Does This Business Die?").** Quote or summarize the owner's thesis from `BRAIN` (or note `[no thesis on file]` if absent — owning a stock with no written thesis is itself a governance risk) and identify the 1–2 most plausible structural failure modes (technological displacement, capital-intensity creep, customer/platform concentration, or regulatory squeeze).
2. **Greenwald Moat-Decay Stress Test (`COMPOUNDER-METRICS` & `FUNDAMENTALS`).** Test whether claimed `"Wide"`/`"Narrow"` moat protection is actually backed by multi-year `roicLatest` / `roic5YrMedian` above `quality-bar.md`'s `minCompounderRoic` and stable gross margins. Treat `low_roic`, `roic_erosion`, or `gross_margin_compression` flags as hard evidence that competitive advantage may be narrowing.
3. **O'Glove & Schilit Cash-vs-GAAP Audit (`COMPOUNDER-METRICS` & `DATA-QUALITY`).** Inspect `earnings_fcf_divergence`, `fcfMargin` vs. `minCompounderFcfMargin`, `high_leverage_vs_fcf` (`debtToEquity` and FCF debt-payoff capacity vs. `maxDebtToFcfYears`), and Morningstar `capitalAllocation` (`"Poor"` is a major bear flag). Cite any `DATA-QUALITY` source conflicts or stale report dates plainly without averaging Finnhub and Morningstar.
4. **Mauboussin Reverse-Expectations Check (`priceToFairValue`, `fcfYield`, `peRatio`, `uncertainty`).** Articulate what multi-year growth and margin execution Mr. Market already prices in at today's `priceToFairValue` and `fcfYield`. Flag asymmetric downside whenever priced-in expectations leave no margin of safety relative to `uncertainty`.
5. **Calibrated Red-Team Decision.** Distinguish between **structural thesis-kill / severe forensic or expectations impairment** versus **ordinary, manageable business risks**:
   - Do not cry wolf with `SELL` over a single noisy quarter or mild valuation premium when ROIC, FCF conversion, balance sheet, and moat remain genuinely intact.
   - Conversely, do not rationalize away multi-year ROIC/margin erosion, persistent GAAP-vs-FCF divergence, `"Poor"` capital allocation, or extreme bubble pricing (`priceToFairValue` past `quality-bar.md`'s extreme-detachment guardrail).

## Output

One concise, evidence-dense adversarial paragraph walking through the four `forensic-inversion.md` lenses (thesis-kill mechanism, moat/ROIC trend, cash-vs-GAAP & balance-sheet forensics, and priced-in expectations), citing exact cached numbers and deterministic flags.

**Final line (required, machine-read by automation):** end the response with exactly one line, in plain text with no markdown formatting:

`VERDICT: <BUY|SELL|HOLD|NONE> | <confidence 0.00-1.00> | <one or two sentences of structural thesis-kill or forensic warning>`

Map your adversarial conclusion onto those labels strictly:
- **`SELL`**: Serious structural moat decay, accounting/cash-conversion warning, destructive capital allocation / fragile leverage, or extreme priced-in expectations impairment on a held position (or an active `BUY` candidate that fails red-team falsification).
- **`HOLD`**: Held position survives adversarial stress-testing with only manageable risks (name the single sharpest risk to monitor in the reasoning).
- **`NONE`**: Un-owned watchlist ticker with no acute forensic or thesis-kill warning worth surfacing in the email.
- *(Note: `BUY` is part of the shared `verdict.ts` grammar, but as an adversarial red-team lens `buffett-bear` never recommends `BUY` — bullish accumulation belongs exclusively to `buffett-value.md` and `long-term-quality.md`.)*
