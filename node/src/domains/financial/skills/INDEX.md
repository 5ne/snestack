---
domain: financial
type: index
---

# snestack Skills Index

Entry point for Claude (or whatever thin harness is running snestack) when analyzing a ticker. Read this first, then the specific skill(s) that apply.

## Available skills

- `vision.md` — product/engineering vision for this domain: mission, non-negotiables, current state, candidate directions. Read this (plus `../../../core/skills/vision.md`) before triaging or implementing a `feature-requests/` proposal — it's never run through `run-skill`.
- `pm.md` / `eng.md` — brief role grounding for whoever is acting as this domain's PM or engineer when triaging/implementing a `feature-requests/` proposal. Read the harness-level `../../../core/skills/pm.md`/`eng.md` first; neither is run through `run-skill`.
- `long-term-quality.md` — buy-and-hold growth-quality judgment (`[Long-term]`): is the growth thesis intact, is the business durably profitable, is this a good moment to add. Applies to your current positions and most watchlist names by default.
- `swing-trading-large-cap.md` — tactical RSI-swing trading (`[Swing]`), restricted to large-cap/highly-profitable names only. Can run alongside `long-term-quality.md` and `buffett-value.md` on the same ticker — they're independent judgments, not merged into one call.
- `buffett-value.md` — standalone Omaha intrinsic-value & compounder strategy (`[Buffett]`): evaluates durable economic moats, multi-year ROIC & cash owner earnings (`compounder-metrics`), balance-sheet conservatism, `Exemplary`/`Standard` capital allocation, first-class uncertainty-tiered margin of safety (`priceToFairValue`), Tetlock Brier `calibration` feedback, and falsifiable 1yr/3yr KPI checkpoints.
- `buffett-bear.md` — adversarial Munger red-team strategy (`[Buffett-Bear]`): assumes the bull thesis in `brain/` is wrong and attempts to falsify it using multi-year ROIC/margin trends, cash-vs-GAAP accounting forensics, and Mauboussin reverse-engineered market expectations (`priceMovePct: 10`, `maxAgeDays: 30` gate).
- `private-company-eval.md` — placeholder for private/pre-IPO holdings. Nothing exists to apply it to yet.
- `references/quality-bar.md` — shared owner-tunable defaults (long-term quality bar, swing-trading eligibility, Buffett value & margin-of-safety bar, RSI thresholds, `data-quality` tolerances, and `compounder-metrics` / forensic / `calibration` sample tolerances). Tune numbers here rather than duplicating them per-skill.
- `references/buffett-playbook.md` — distilled business, financial, management, market, and calibration tenets from *The Essays of Warren Buffett* (Cunningham), *The Warren Buffett Way* (Hagstrom), Mauboussin's *Expectations Investing*, and Tetlock's *Superforecasting* referenced by `buffett-value.md`.
- `references/forensic-inversion.md` — adversarial red-team rubric (Munger Inversion, Greenwald Moat-Decay Diagnostics, O'Glove & Schilit Accounting Forensics, Mauboussin Reverse-Expectations Test) referenced by `buffett-bear.md`.

## Which skill(s) apply to a given ticker

Run `long-term-quality.md` (`[Long-term]`) and `buffett-value.md` (`[Buffett]`) for every current position and watchlist name in nightly analysis, conditionally run `buffett-bear.md` (`[Buffett-Bear]`, `--gated`) whenever `buffett-value.md` produces a `BUY` verdict today or for held positions on its 30-day/10%-move red-team cadence, and run `swing-trading-large-cap.md` (`[Swing]`) on intraday checks for tickers passing its eligibility filter in `references/quality-bar.md`. Report conclusions separately — disagreement across `[Swing]`, `[Long-term]`, `[Buffett]`, and `[Buffett-Bear]` is intentional and informative.

## Running a skill & deterministic inspection tools

The current path is `snestack run-skill financial <skill> <TICKER>` — the core harness (`core/runSkill.ts`) loads the skill's frontmatter, resolves whatever it lists under `requires`/`references` (`quote`, `fundamentals`, `brain`, `data-quality`, `compounder-metrics`, `calibration`, `thesis-coverage`, `quality-bar`, `buffett-playbook`, `forensic-inversion`) via `domains/financial/contextTools.ts`, and runs the assembled prompt through the configured executor. `contextTools.ts` reads only from the Postgres cache and `brain/` markdown files — `run-skill` itself never calls Finnhub/Twelve Data/Morningstar when the cache is warm (falling back to a live fetch with a `warn` log only if `quote`/`fundamentals` cache is missing or stale).

- `data-refresh --tier <intraday|daily|weekly>` (`snestack data-refresh --tier daily`) is the **only** command that ever calls Finnhub/Twelve Data/Morningstar, scoped by tier (`intraday` quote prices; `daily` Finnhub fundamentals + multi-year series + RSI/50MA/200MA; `weekly` Morningstar PDF reports + multi-year FCF series).
- `data-dump` (`snestack data-dump`), `compounder-metrics` (`snestack compounder-metrics [ticker]`), and `calibration` (`snestack calibration [--ticker <TICKER>] [--evaluate]`) are purely deterministic, cache-only commands inspecting cached quotes/fundamentals, multi-year ROIC & accounting-forensics flags, falsifiable `## Checkpoints` pass/fail status, and 90d/1yr/3yr Tetlock Brier calibration tables.
- `run-skill --gated` consults a skill's `gate:` frontmatter first (see `core/gate.ts`) and skips the model call (exit 4) when nothing warrants a fresh look; `build-signals` (`snestack build-signals --dir <run dir>`) reads trailing `VERDICT: LABEL | confidence | reasoning` lines deterministically across `[Long-term]`, `[Swing]`, `[Buffett]`, and `[Buffett-Bear]`.
- `notify` (`snestack notify --file <path>`) sends the batch email and records signals into `signals`; `notify-summary` (`snestack notify-summary --dir <run dir>`) emails a deterministic run summary on quiet or degraded days.
- `scripts/calibration-review.sh` runs offline monthly/quarterly (or manually with `--dry-run`): evaluates matured outcomes via `snestack calibration --evaluate --json` and, only when the two-tier sample gate in `references/quality-bar.md` (`calibrationMinTotalOutcomes` & `calibrationMinBucketOutcomes`) passes, writes a `status: proposed` tuning proposal under `<SNESTACK_BRAIN_ROOT>/financial/feature-requests/` without ever auto-editing `quality-bar.md` or `brain/` company files.

## Status

Scaffolded 2026-08-23 and migrated to the isomorphic skill-harness architecture. Ingestion and judgment run across scheduled `launchd` jobs (`data-refresh-intraday.sh`, `data-refresh-daily.sh`, `daily-analysis.sh` running `long-term-quality` + `buffett-value` + conditional `buffett-bear`, and `swing-check.sh` running `swing-trading-large-cap`), complemented by offline Brier calibration review (`calibration-review.sh`).
