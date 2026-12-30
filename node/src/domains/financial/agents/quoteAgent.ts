import { ThrottledAPIAgent, retryAsync } from "./base";
import { QuoteServiceError } from "../../../core/errors";
import type { QuoteData } from "../../../core/models";
import type { Db } from "../../../core/db";
import { getConfig } from "../../../core/config";
import { FinnhubQuoteProvider } from "../providers/finnhubQuoteProvider";
import { TwelveDataQuoteProvider } from "../providers/twelveDataQuoteProvider";
import { HybridQuoteProvider } from "../providers/hybridQuoteProvider";
import type { QuoteProvider, LiveFundamentals } from "../providers/types";

/**
 * Finnhub covers quote + fundamentals fine; its free tier blocks historical
 * candles (needed for RSI/MA). If a Twelve Data key is configured, pair it in
 * for just that piece. Otherwise fall back to Finnhub alone (historical
 * closes resolve null, same as before — no regression either way).
 */
function buildDefaultQuoteProvider(finnhubApiKey: string): QuoteProvider {
  const finnhub = new FinnhubQuoteProvider(finnhubApiKey);
  const twelveDataApiKey = getConfig().getTwelveDataApiKey();
  if (!twelveDataApiKey) return finnhub;
  return new HybridQuoteProvider(finnhub, new TwelveDataQuoteProvider(twelveDataApiKey));
}

export class QuoteAgent extends ThrottledAPIAgent<QuoteData> {
  private readonly provider: QuoteProvider;
  private readonly db?: Db;

  constructor(apiKey: string, db?: Db, provider?: QuoteProvider) {
    super("QuoteAgent", 60, 0.7);
    this.provider = provider ?? buildDefaultQuoteProvider(apiKey);
    this.db = db;
  }

  async analyze(ticker: string, opts: { skipFundamentals?: boolean } = {}): Promise<QuoteData | null> {
    await this.checkRateLimit();

    return retryAsync(
      async () => {
        this.logger.debug(`Fetching quote for ${ticker}`);

        const quote = await this.provider.getQuote(ticker);
        if (!quote) {
          this.logger.warn(`No quote data for ${ticker}`);
          return null;
        }

        // Reuse today's already-computed RSI/MA if a Db is available and has
        // it — Twelve Data's free tier is rate-limited (8/min), so a caller
        // that already ran data-dump today (or a prior run-skill call today)
        // shouldn't pay for another historical-closes fetch just to get the
        // same numbers back.
        const today = new Date().toISOString().split("T")[0];
        const cached = await this.db?.getLatestQuote(ticker);
        const useCachedTechnicals = cached?.date === today && cached.rsi != null;

        let rsi: number | null;
        let ma50: number | null;
        let ma200: number | null;
        let fundamentals: LiveFundamentals | null;

        if (useCachedTechnicals && cached) {
          this.logger.debug(`Reusing today's cached RSI/MA for ${ticker}`);
          rsi = cached.rsi;
          ma50 = cached.ma_50;
          ma200 = cached.ma_200;
          fundamentals = opts.skipFundamentals ? null : await this.provider.getFundamentals(ticker);
        } else if (opts.skipFundamentals) {
          const closes = await this.provider.getHistoricalCloses(ticker, 250);
          rsi = closes ? QuoteAgent.calculateRsi(closes) : null;
          ma50 = closes ? QuoteAgent.calculateMovingAverage(closes, 50) : null;
          ma200 = closes ? QuoteAgent.calculateMovingAverage(closes, 200) : null;
          fundamentals = null;
        } else {
          const [closes, freshFundamentals] = await Promise.all([
            this.provider.getHistoricalCloses(ticker, 250),
            this.provider.getFundamentals(ticker),
          ]);
          rsi = closes ? QuoteAgent.calculateRsi(closes) : null;
          ma50 = closes ? QuoteAgent.calculateMovingAverage(closes, 50) : null;
          ma200 = closes ? QuoteAgent.calculateMovingAverage(closes, 200) : null;
          fundamentals = freshFundamentals;
        }

        const result: QuoteData = {
          ticker,
          price: quote.price,
          open: quote.open,
          high: quote.high,
          low: quote.low,
          volume: quote.volume,
          peRatio: fundamentals?.peRatio ?? null,
          pbRatio: fundamentals?.pbRatio ?? null,
          debtToEquity: fundamentals?.debtToEquity ?? null,
          fcfYield: fundamentals?.fcfYield ?? null,
          fcfMargin: fundamentals?.fcfMargin ?? null,
          fcfPositive: fundamentals?.fcfPositive ?? null,
          dividendYield: fundamentals?.dividendYield ?? null,
          earningsGrowth: fundamentals?.earningsGrowth ?? null,
          revenueGrowth: fundamentals?.revenueGrowth ?? null,
          roic: fundamentals?.roic ?? null,
          roe: fundamentals?.roe ?? null,
          grossMargin: fundamentals?.grossMargin ?? null,
          operatingMargin: fundamentals?.operatingMargin ?? null,
          revenueGrowth5Y: fundamentals?.revenueGrowth5Y ?? null,
          epsGrowth5Y: fundamentals?.epsGrowth5Y ?? null,
          multiYearJson: fundamentals?.series ? JSON.stringify(fundamentals.series) : null,
          rsi,
          ma50,
          ma200,
          timestamp: new Date(),
        };

        // Always persist the fresh live price, even on a same-day cache hit for RSI/MA (the
        // point of the intraday tier is to keep the price current across repeated same-day
        // calls — only the technicals recompute above is worth skipping). rsi/ma50/ma200 here
        // are either freshly computed or the reused cached values, so this re-write is a no-op
        // for those fields on a cache hit, not a regression.
        if (this.db && quote.open && quote.high && quote.low && quote.price) {
          await this.db.addQuote(
            ticker,
            today,
            quote.open,
            quote.high,
            quote.low,
            quote.price,
            quote.volume ?? 0,
            rsi,
            ma50,
            ma200,
            new Date().toISOString()
          );
        }

        // Persist the live Finnhub fundamentals snapshot regardless of the
        // technicals cache branch above — getFundamentals() is always called
        // fresh (see the comment on `fundamentals` above), so there's always
        // something new to persist here even on a cache-hit day.
        if (this.db && fundamentals) {
          await this.db.addFundamentals({
            ticker,
            as_of_date: today,
            source: "finnhub",
            pe_ratio: fundamentals.peRatio,
            pb_ratio: fundamentals.pbRatio,
            debt_to_equity: fundamentals.debtToEquity,
            fcf: null,
            fcf_fiscal_year: null,
            fcf_yield: fundamentals.fcfYield,
            fcf_margin: fundamentals.fcfMargin,
            fcf_positive: fundamentals.fcfPositive == null ? null : fundamentals.fcfPositive ? 1 : 0,
            dividend_yield: fundamentals.dividendYield,
            earnings_growth: fundamentals.earningsGrowth,
            revenue_growth: fundamentals.revenueGrowth,
            roic: fundamentals.roic ?? null,
            roe: fundamentals.roe ?? null,
            gross_margin: fundamentals.grossMargin ?? null,
            operating_margin: fundamentals.operatingMargin ?? null,
            revenue_growth_5y: fundamentals.revenueGrowth5Y ?? null,
            eps_growth_5y: fundamentals.epsGrowth5Y ?? null,
            multi_year_json: fundamentals.series ? JSON.stringify(fundamentals.series) : null,
            fair_value: null,
            price_to_fair_value: null,
            economic_moat: null,
            morningstar_rating: null,
            uncertainty: null,
            capital_allocation: null,
            red_flags: null,
          });
        }

        this.logger.info(
          `Quote: ${ticker} @ $${result.price.toFixed(2)}` +
            (result.peRatio != null ? ` (P/E ${result.peRatio.toFixed(1)})` : "")
        );
        return result;
      },
      { maxAttempts: 3 }
    ).catch((e) => {
      throw new QuoteServiceError(`Quote fetch failed for ${ticker}: ${e}`);
    });
  }

  /** Calculate RSI-14 from an array of closing prices (oldest first). */
  static calculateRsi(prices: number[], period = 14): number | null {
    if (prices.length < period + 1) return null;
    const recent = prices.slice(-(period + 1));
    let gains = 0;
    let losses = 0;
    for (let i = 1; i < recent.length; i++) {
      const change = recent[i] - recent[i - 1];
      if (change > 0) gains += change;
      else losses += -change;
    }
    const avgGain = gains / period;
    const avgLoss = losses / period;
    if (avgLoss === 0) return avgGain > 0 ? 100 : 50;
    const rs = avgGain / avgLoss;
    return Math.round((100 - 100 / (1 + rs)) * 100) / 100;
  }

  /** Calculate simple moving average. */
  static calculateMovingAverage(prices: number[], period: number): number | null {
    if (prices.length < period) return null;
    const slice = prices.slice(-period);
    const avg = slice.reduce((a, b) => a + b, 0) / period;
    return Math.round(avg * 100) / 100;
  }

  async batchAnalyze(
    tickers: string[],
    opts: { skipFundamentals?: boolean } = {}
  ): Promise<Record<string, QuoteData | null>> {
    const results = await Promise.all(tickers.map((t) => this.safeAnalyze(t, opts)));
    return Object.fromEntries(tickers.map((t, i) => [t, results[i]]));
  }
}
