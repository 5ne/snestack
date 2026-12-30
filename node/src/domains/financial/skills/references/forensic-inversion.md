---
name: forensic-inversion
domain: financial
type: reference
---

# Adversarial Forensic & Expectations-Inversion Rubric

Referenced by `buffett-bear.md` (`[Buffett-Bear]`) to counter confirmation bias through structured falsification. Grounded in Charlie Munger's inversion principle (*Poor Charlie's Almanack*), Bruce Greenwald's *Competition Demystified*, Thornton O'Glove's *Quality of Earnings* & Howard Schilit's *Financial Shenanigans*, and Michael Mauboussin's *Expectations Investing*.

All numeric tolerances live in `references/quality-bar.md` under `## Compounder & forensic tolerances (draft — tune these)` and `## Data-quality tolerances (draft — tune these)` — read `quality-bar` fresh each run rather than hardcoding cutoffs.

---

## 1. Munger Inversion ("How Does This Business Die?")

Invert the owner's bull thesis in `BRAIN`: instead of asking why the company will keep winning, ask *what concrete, plausible mechanisms could permanently impair its earning power over the next 3–5 years*:

- **Technological obsolescence or paradigm shift:** Is AI, open-source commoditization, or a new distribution layer bypassing the company's historic toll booth or reducing customer willingness to pay?
- **Customer, supplier, or platform concentration:** Does revenue or distribution depend on a handful of hyperscalers, gatekeepers, or enterprise renewals that hold bargaining leverage?
- **Regulatory or antitrust squeeze:** Are take-rates, default placement agreements, or pricing structures exposed to regulatory remedies that would structurally compress margins?
- **Capital-intensity creep:** Is a formerly asset-light cash generator being forced into an escalating capex arms race just to defend its existing market share (shrinking true owner earnings even if revenue holds)?

## 2. Greenwald Moat-Decay Diagnostics

In *Competition Demystified*, Greenwald notes that genuine barriers to entry (captive customer switching costs, proprietary demand/network economies, or localized/global cost scale) **must** show up in sustained excess returns on invested capital and resilient margins:

- **ROIC vs. Moat Claim (`COMPOUNDER-METRICS` — `roicLatest`, `roic5YrMedian`, `roicTrend`):** If Morningstar rates `economicMoat` as `"Wide"` or `"Narrow"` yet ROIC sits below `quality-bar`'s `minCompounderRoic` (`low_roic`) or is trending downward past `roic_erosion`, challenge whether incremental invested capital is earning commodity returns.
- **Pricing-Power Stress Test (`gross_margin_compression`):** Check whether annual gross margin has slipped below its multi-year median past `quality-bar`'s `grossMarginDropWarnPctPoints`. Falling gross margins alongside rising R&D/S&M or heavy promotional discounting signal eroding pricing power before headline revenue slows.

## 3. O'Glove & Schilit Accounting Forensics

Grounded in O'Glove (*Quality of Earnings*) and Schilit (*Financial Shenanigans*), treat any widening gap between reported GAAP profits and distributable free cash flow as an early-warning flare:

- **GAAP Earnings vs. Cash Conversion (`earnings_fcf_divergence`):** Flag cases where `earningsGrowth` outpaces FCF or `fcfMargin` trajectory beyond `quality-bar`'s `earningsVsFcfDivergencePctPoints`, or where GAAP earnings grow while `fcfPositive` is false or `fcfMargin` sits below `minCompounderFcfMargin`. Common culprits: aggressive revenue recognition, working-capital bloat (receivables/inventory growing faster than sales), heavy stock-based compensation dilution, or capitalized operating costs.
- **Leverage & Capital-Allocation Fragility (`high_leverage_vs_fcf`, `debtToEquity`, `capitalAllocation`):** Flag balance sheets where debt payoff exceeds `quality-bar`'s `maxDebtToFcfYears` of trailing cash flow, or where `"Poor"` `capitalAllocation` reflects serial overpriced M&A / buybacks at peak multiples masking organic stagnation.
- **Cross-Source Discrepancy Hygiene (`DATA-QUALITY`):** Cite pre-computed `DATA-QUALITY` conflict or staleness flags directly — never average Finnhub and Morningstar figures to hide an uncomfortable number.

## 4. Mauboussin Reverse-Expectations Test

In *Expectations Investing*, Mauboussin reverses standard valuation: start with Mr. Market's current `price` (`priceToFairValue`, `peRatio`, `pbRatio`, `fcfYield`) alongside Morningstar's `fairValue` and multi-year `fcfForecast`, and ask *what operational perfection is already baked into the stock*:

- **Implied Growth & Margin Hurdle:** State in plain terms what 5-year revenue/FCF compounding rate and margin durability the current `priceToFairValue` and `fcfYield` require just to deliver a fair owner return.
- **Asymmetric Downside Check:** When `priceToFairValue` trades at a steep premium (especially paired with `"High"` or `"Very High"` `uncertainty` or any forensic flag from Rubrics 2–3), even minor execution hiccups cause severe multiple compression — a classic Munger "heads I break even, tails I lose big" setup.
