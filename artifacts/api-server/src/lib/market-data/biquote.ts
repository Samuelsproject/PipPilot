import type { TradingCandle, TradingTimeframe } from "@workspace/api-zod";
import {
  MarketDataProviderError,
  type ProviderQuoteFreshnessIssue,
} from "./types";
import { MAX_QUOTE_CLOCK_SKEW_MS } from "./freshness";

export const BIQUOTE_BASE_URL = "https://biquote.io/api";

export const BIQUOTE_SUPPORTED_INTERVALS = [
  "1m",
  "5m",
  "15m",
  "30m",
  "1h",
  "4h",
  "1d",
] as const;

export type BiquoteInterval = (typeof BIQUOTE_SUPPORTED_INTERVALS)[number];

export const TRADING_TIMEFRAME_TO_BIQUOTE_INTERVAL: Record<
  TradingTimeframe,
  BiquoteInterval
> = {
  "30M": "30m",
  "1H": "1h",
  "4H": "4h",
  "1D": "1d",
};

export type BiquoteMarketState = "open" | "closed" | "unknown";
export type BiquoteQuoteFreshness = "fresh" | "stale" | "closed";

export interface BiquoteQuote {
  symbol: string;
  exchange: string | null;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  timestamp: number;
  lastQuoteAt: number;
  quoteAgeSeconds: number | null;
  stale: boolean;
  providerReportedStale: boolean;
  freshnessIssues: ProviderQuoteFreshnessIssue[];
  marketState: BiquoteMarketState;
  marketOpen: boolean | null;
  freshness: BiquoteQuoteFreshness;
  isFresh: boolean;
  high: number | null;
  low: number | null;
  dayDiffPercent: number | null;
  direction: "UP" | "DOWN" | "FLAT" | null;
  volumeInterpretation: "none";
}

export interface BiquoteLatestQuotesResult {
  requestedSymbols: string[];
  quotes: Record<string, BiquoteQuote>;
  missingSymbols: string[];
}

export interface BiquoteCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  isOpen: boolean;
  tickVolume: number | null;
  /**
   * Biquote FX/CFD feeds report 0 for volume. Zero is never interpreted as
   * actual traded volume and is normalized to null.
   */
  tradedVolume: number | null;
}

export interface BiquoteCandleSeries {
  symbol: string;
  interval: BiquoteInterval;
  candles: BiquoteCandle[];
  completedCandles: BiquoteCandle[];
  developingCandle: BiquoteCandle | null;
  fetchedAt: number;
}

export interface BiquoteServiceOptions {
  baseUrl?: string;
  fetcher?: typeof fetch;
  clock?: () => number;
  timeoutMs?: number;
  quoteCacheTtlMs?: number;
  candlesCacheTtlMs?: number;
  maxQuoteAgeMs?: number;
  maxClockSkewMs?: number;
  maxCacheEntries?: number;
}

export interface GetQuoteOptions {
  maxQuoteAgeMs?: number;
  bypassCache?: boolean;
}

export interface GetCandlesOptions {
  limit?: number;
  bypassCache?: boolean;
}

interface ParsedBiquoteQuote {
  symbol: string;
  exchange: string | null;
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  timestamp: number;
  lastQuoteAt: number;
  quoteAgeSeconds: number | null;
  providerStale: boolean;
  marketState: BiquoteMarketState;
  marketOpen: boolean | null;
  high: number | null;
  low: number | null;
  dayDiffPercent: number | null;
  direction: "UP" | "DOWN" | "FLAT" | null;
}

interface CacheEntry<T> {
  cachedAt: number;
  value: T;
}

type JsonObject = Record<string, unknown>;
type Fetcher = typeof fetch;

const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_QUOTE_CACHE_TTL_MS = 5_000;
const DEFAULT_CANDLES_CACHE_TTL_MS = 15_000;
const DEFAULT_MAX_QUOTE_AGE_MS = 120_000;
const DEFAULT_MAX_CLOCK_SKEW_MS = MAX_QUOTE_CLOCK_SKEW_MS;
const DEFAULT_MAX_CACHE_ENTRIES = 500;
const DEFAULT_CANDLE_LIMIT = 100;
const MAX_CANDLE_LIMIT = 1_000;
const MAX_BATCH_SYMBOLS = 50;

const SUPPORTED_INTERVAL_SET = new Set<string>(BIQUOTE_SUPPORTED_INTERVALS);

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function finiteNumber(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseTimestampMs(value: unknown): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    const ms = value < 100_000_000_000 ? Math.round(value * 1_000) : Math.round(value);
    return Number.isSafeInteger(ms) && ms > 0 ? ms : null;
  }

  if (typeof value !== "string") return null;
  const raw = value.trim();
  const match = raw.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/,
  );
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const zone = match[7];

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }

  if (zone !== "Z") {
    const offsetHour = Number(zone.slice(1, 3));
    const offsetMinute = Number(zone.slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) return null;
  }

  const parsed = Date.parse(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function safeRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 3_600
    ? parsed
    : null;
}

export function normalizeBiquoteSymbol(symbol: string): string {
  const normalized = symbol.trim().toUpperCase();
  if (
    !normalized ||
    normalized.length > 32 ||
    normalized.includes("..") ||
    !/^[A-Z0-9][A-Z0-9._-]*$/.test(normalized)
  ) {
    throw new MarketDataProviderError(
      "unsupported_symbol",
      "The requested symbol is invalid.",
    );
  }
  return normalized;
}

function tickerKey(symbol: string): string {
  return symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function normalizeMarketState(value: unknown): {
  marketState: BiquoteMarketState;
  marketOpen: boolean | null;
} {
  const raw = stringValue(value)?.toLowerCase();
  if (raw === "open") {
    return { marketState: "open", marketOpen: true };
  }
  if (raw === "closed" || raw === "halted" || raw === "suspended") {
    return { marketState: "closed", marketOpen: false };
  }
  return { marketState: "unknown", marketOpen: null };
}

function normalizeDirection(value: unknown): "UP" | "DOWN" | "FLAT" | null {
  const raw = stringValue(value)?.toUpperCase();
  if (raw === "UP" || raw === "DOWN" || raw === "FLAT") return raw;
  return null;
}

function parseQuotePayload(
  payload: unknown,
  expectedSymbol: string,
): ParsedBiquoteQuote {
  if (!isObject(payload)) {
    throw new MarketDataProviderError(
      "invalid_response",
      "The Biquote quote response is invalid.",
    );
  }

  const returnedSymbol = stringValue(payload.symbol);
  if (!returnedSymbol || tickerKey(returnedSymbol) !== tickerKey(expectedSymbol)) {
    throw new MarketDataProviderError(
      "invalid_response",
      "Biquote returned a quote for a different symbol than requested.",
    );
  }

  const bid = finiteNumber(payload.bid);
  const ask = finiteNumber(payload.ask);
  if (bid == null || ask == null || bid <= 0 || ask <= 0 || ask < bid) {
    throw new MarketDataProviderError(
      "invalid_response",
      "Biquote quote is missing valid bid/ask prices.",
    );
  }

  const rawMid = payload.mid !== undefined && payload.mid !== null
    ? finiteNumber(payload.mid)
    : (bid + ask) / 2;
  if (rawMid == null || rawMid <= 0) {
    throw new MarketDataProviderError(
      "invalid_response",
      "Biquote quote contains an invalid mid price.",
    );
  }

  const midTolerance = Math.max(1e-8, (ask - bid) * 0.01 + ask * 1e-8);
  if (rawMid < bid - midTolerance || rawMid > ask + midTolerance) {
    throw new MarketDataProviderError(
      "invalid_response",
      "Biquote quote mid price is inconsistent with bid/ask.",
    );
  }

  const rawSpread = payload.spread !== undefined && payload.spread !== null
    ? finiteNumber(payload.spread)
    : Number((ask - bid).toFixed(10));
  if (rawSpread == null || rawSpread < 0) {
    throw new MarketDataProviderError(
      "invalid_response",
      "Biquote quote contains a negative or invalid spread.",
    );
  }

  const lastQuoteAt = parseTimestampMs(payload.lastQuoteAt ?? payload.timestamp);
  const timestamp = parseTimestampMs(payload.timestamp ?? payload.lastQuoteAt);
  if (lastQuoteAt == null || timestamp == null) {
    throw new MarketDataProviderError(
      "invalid_response",
      "Biquote quote is missing a valid UTC timestamp.",
      null,
      "invalid_timestamp",
    );
  }

  let quoteAgeSeconds: number | null = null;
  if (payload.quoteAgeSeconds !== undefined && payload.quoteAgeSeconds !== null) {
    const parsedAge = finiteNumber(payload.quoteAgeSeconds);
    if (parsedAge == null || parsedAge < 0) {
      throw new MarketDataProviderError(
        "invalid_response",
        "Biquote quote contains an invalid quote age.",
      );
    }
    quoteAgeSeconds = parsedAge;
  }

  if (payload.stale !== undefined && typeof payload.stale !== "boolean") {
    throw new MarketDataProviderError(
      "invalid_response",
      "Biquote quote contains an invalid stale indicator.",
    );
  }
  const providerStale = payload.stale === true;

  const high = payload.high !== undefined && payload.high !== null
    ? finiteNumber(payload.high)
    : null;
  const low = payload.low !== undefined && payload.low !== null
    ? finiteNumber(payload.low)
    : null;
  if ((high != null && high <= 0) || (low != null && low <= 0)) {
    throw new MarketDataProviderError(
      "invalid_response",
      "Biquote quote contains invalid high/low bounds.",
    );
  }
  if (high != null && low != null && high < low) {
    throw new MarketDataProviderError(
      "invalid_response",
      "Biquote quote high is below low.",
    );
  }

  const dayDiffPercent =
    payload.dayDiffPercent !== undefined && payload.dayDiffPercent !== null
      ? finiteNumber(payload.dayDiffPercent)
      : null;

  const { marketState, marketOpen } = normalizeMarketState(payload.marketState);

  return {
    symbol: returnedSymbol.toUpperCase(),
    exchange: stringValue(payload.exchange),
    bid,
    ask,
    mid: rawMid,
    spread: rawSpread,
    timestamp,
    lastQuoteAt,
    quoteAgeSeconds,
    providerStale,
    marketState,
    marketOpen,
    high,
    low,
    dayDiffPercent,
    direction: normalizeDirection(payload.direction),
  };
}

function evaluateQuoteFreshness(
  parsed: ParsedBiquoteQuote,
  now: number,
  maxQuoteAgeMs: number,
  maxClockSkewMs: number,
): BiquoteQuote {
  const ageMs = now - parsed.lastQuoteAt;
  const ageExceeded = ageMs > maxQuoteAgeMs;
  const futureTimestamp = parsed.lastQuoteAt - now > maxClockSkewMs;
  const providerAgeExceeded =
    parsed.quoteAgeSeconds != null &&
    parsed.quoteAgeSeconds * 1_000 > maxQuoteAgeMs;
  const freshnessIssues: ProviderQuoteFreshnessIssue[] = [];

  if (parsed.providerStale) freshnessIssues.push("provider_reported_stale");
  if (ageExceeded || providerAgeExceeded) freshnessIssues.push("quote_too_old");
  if (futureTimestamp) freshnessIssues.push("invalid_timestamp");
  if (parsed.marketState === "closed" || parsed.marketOpen === false) {
    freshnessIssues.push("market_closed");
  } else if (parsed.marketOpen !== true) {
    freshnessIssues.push("market_status_unknown");
  }

  let freshness: BiquoteQuoteFreshness;
  if (parsed.marketState === "closed" || parsed.marketOpen === false) {
    freshness = "closed";
  } else if (
    parsed.providerStale ||
    parsed.marketOpen !== true ||
    ageExceeded ||
    providerAgeExceeded ||
    futureTimestamp
  ) {
    freshness = "stale";
  } else {
    freshness = "fresh";
  }

  return {
    symbol: parsed.symbol,
    exchange: parsed.exchange,
    bid: parsed.bid,
    ask: parsed.ask,
    mid: parsed.mid,
    spread: parsed.spread,
    timestamp: parsed.timestamp,
    lastQuoteAt: parsed.lastQuoteAt,
    quoteAgeSeconds: parsed.quoteAgeSeconds,
    stale: freshness !== "fresh",
    providerReportedStale: parsed.providerStale,
    freshnessIssues,
    marketState: parsed.marketState,
    marketOpen: parsed.marketOpen,
    freshness,
    isFresh: freshness === "fresh",
    high: parsed.high,
    low: parsed.low,
    dayDiffPercent: parsed.dayDiffPercent,
    direction: parsed.direction,
    volumeInterpretation: "none",
  };
}

function parseOhlcPayload(
  payload: unknown,
  expectedSymbol: string,
  expectedInterval: BiquoteInterval,
  fetchedAt: number,
): BiquoteCandleSeries {
  if (!isObject(payload)) {
    throw new MarketDataProviderError(
      "invalid_response",
      "The Biquote OHLC response is invalid.",
    );
  }

  const returnedSymbol = stringValue(payload.symbol);
  if (!returnedSymbol || tickerKey(returnedSymbol) !== tickerKey(expectedSymbol)) {
    throw new MarketDataProviderError(
      "invalid_response",
      "Biquote returned OHLC bars for a different symbol than requested.",
    );
  }

  const returnedInterval = stringValue(payload.interval)?.toLowerCase();
  if (returnedInterval && returnedInterval !== expectedInterval) {
    throw new MarketDataProviderError(
      "invalid_response",
      "Biquote returned OHLC bars for a different interval than requested.",
    );
  }

  if (!Array.isArray(payload.bars)) {
    throw new MarketDataProviderError(
      "invalid_response",
      "Biquote OHLC response is missing bars.",
    );
  }

  if (payload.bars.length === 0) {
    throw new MarketDataProviderError(
      "unsupported_symbol",
      "No OHLC bars were available for the requested symbol.",
    );
  }

  const candles: BiquoteCandle[] = [];
  for (const rawBar of payload.bars) {
    if (!isObject(rawBar)) {
      throw new MarketDataProviderError(
        "invalid_response",
        "Biquote OHLC response contains a malformed bar.",
      );
    }

    const timestamp = parseTimestampMs(rawBar.openTime);
    const open = finiteNumber(rawBar.open);
    const high = finiteNumber(rawBar.high);
    const low = finiteNumber(rawBar.low);
    const close = finiteNumber(rawBar.close);

    if (typeof rawBar.isOpen !== "boolean") {
      throw new MarketDataProviderError(
        "invalid_response",
        "Biquote OHLC bar is missing a boolean isOpen flag.",
      );
    }

    if (
      timestamp == null ||
      open == null ||
      high == null ||
      low == null ||
      close == null ||
      Math.min(open, high, low, close) <= 0 ||
      high < Math.max(open, close, low) ||
      low > Math.min(open, close, high)
    ) {
      throw new MarketDataProviderError(
        "invalid_response",
        "Biquote OHLC bar contains invalid price bounds.",
      );
    }

    let tickVolume: number | null = null;
    if (rawBar.tickVolume !== undefined && rawBar.tickVolume !== null) {
      const parsedTickVolume = finiteNumber(rawBar.tickVolume);
      if (parsedTickVolume == null || parsedTickVolume < 0) {
        throw new MarketDataProviderError(
          "invalid_response",
          "Biquote OHLC bar contains an invalid tickVolume.",
        );
      }
      tickVolume = parsedTickVolume;
    }

    let tradedVolume: number | null = null;
    if (rawBar.volume !== undefined && rawBar.volume !== null) {
      const parsedVolume = finiteNumber(rawBar.volume);
      if (parsedVolume == null || parsedVolume < 0) {
        throw new MarketDataProviderError(
          "invalid_response",
          "Biquote OHLC bar contains an invalid volume.",
        );
      }
      // Biquote FX/CFD responses contain volume: 0; never interpret 0 as traded volume.
      tradedVolume = parsedVolume > 0 ? parsedVolume : null;
    }

    candles.push({
      timestamp,
      open,
      high,
      low,
      close,
      isOpen: rawBar.isOpen,
      tickVolume,
      tradedVolume,
    });
  }

  candles.sort((left, right) => left.timestamp - right.timestamp);

  let openCount = 0;
  for (let index = 0; index < candles.length; index += 1) {
    if (index > 0 && candles[index].timestamp <= candles[index - 1].timestamp) {
      throw new MarketDataProviderError(
        "invalid_response",
        "Biquote OHLC response contains duplicate candle timestamps.",
      );
    }
    if (candles[index].isOpen) {
      openCount += 1;
      if (index !== candles.length - 1 || openCount > 1) {
        throw new MarketDataProviderError(
          "invalid_response",
          "Biquote OHLC response contains an unexpected developing candle position.",
        );
      }
    }
  }

  const completedCandles = candles.filter((candle) => !candle.isOpen);
  const developingCandle =
    candles.length > 0 && candles[candles.length - 1].isOpen
      ? candles[candles.length - 1]
      : null;

  return {
    symbol: returnedSymbol.toUpperCase(),
    interval: expectedInterval,
    candles,
    completedCandles,
    developingCandle,
    fetchedAt,
  };
}

/**
 * Converts a validated Biquote series into confirmed TradingCandles for
 * market-structure checks, strictly excluding developing (isOpen: true) bars
 * and never forwarding zero FX/CFD volume as traded volume.
 */
export function toConfirmedTradingCandles(
  series: BiquoteCandleSeries,
): TradingCandle[] {
  return series.completedCandles.map((candle) => ({
    timestamp: candle.timestamp,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    ...(candle.tradedVolume != null ? { volume: candle.tradedVolume } : {}),
  }));
}

export class BiquoteMarketDataService {
  private readonly baseUrl: string;
  private readonly fetcher: Fetcher;
  private readonly clock: () => number;
  private readonly timeoutMs: number;
  private readonly quoteCacheTtlMs: number;
  private readonly candlesCacheTtlMs: number;
  private readonly defaultMaxQuoteAgeMs: number;
  private readonly maxClockSkewMs: number;
  private readonly maxCacheEntries: number;

  private readonly quoteCache = new Map<string, CacheEntry<ParsedBiquoteQuote>>();
  private readonly candleCache = new Map<string, CacheEntry<BiquoteCandleSeries>>();
  private readonly inFlightQuotes = new Map<string, Promise<ParsedBiquoteQuote>>();
  private readonly inFlightBatches = new Map<
    string,
    Promise<Record<string, ParsedBiquoteQuote>>
  >();
  private readonly inFlightCandles = new Map<
    string,
    Promise<BiquoteCandleSeries>
  >();

  constructor(options: BiquoteServiceOptions = {}) {
    this.baseUrl = (options.baseUrl ?? BIQUOTE_BASE_URL).replace(/\/+$/, "");
    this.fetcher = options.fetcher ?? fetch;
    this.clock = options.clock ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.quoteCacheTtlMs = options.quoteCacheTtlMs ?? DEFAULT_QUOTE_CACHE_TTL_MS;
    this.candlesCacheTtlMs = options.candlesCacheTtlMs ?? DEFAULT_CANDLES_CACHE_TTL_MS;
    this.defaultMaxQuoteAgeMs = options.maxQuoteAgeMs ?? DEFAULT_MAX_QUOTE_AGE_MS;
    this.maxClockSkewMs = options.maxClockSkewMs ?? DEFAULT_MAX_CLOCK_SKEW_MS;
    this.maxCacheEntries = options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
  }

  clearCache(): void {
    this.quoteCache.clear();
    this.candleCache.clear();
  }

  private pruneCache<T>(cache: Map<string, CacheEntry<T>>, ttlMs: number, now: number): void {
    for (const [key, entry] of cache.entries()) {
      if (now - entry.cachedAt > ttlMs) {
        cache.delete(key);
      }
    }
    while (cache.size > this.maxCacheEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  }

  private getCachedQuote(symbol: string, now: number): ParsedBiquoteQuote | null {
    const entry = this.quoteCache.get(symbol);
    if (!entry) return null;
    if (now - entry.cachedAt > this.quoteCacheTtlMs) {
      this.quoteCache.delete(symbol);
      return null;
    }
    return entry.value;
  }

  private setCachedQuote(symbol: string, value: ParsedBiquoteQuote, now: number): void {
    this.quoteCache.set(symbol, { cachedAt: now, value });
    this.pruneCache(this.quoteCache, this.quoteCacheTtlMs, now);
  }

  private async requestJson(pathWithQuery: string): Promise<unknown> {
    const url = new URL(`${this.baseUrl}${pathWithQuery}`);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetcher(url, {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });

      if (response.status === 429) {
        throw new MarketDataProviderError(
          "rate_limited",
          "The Biquote rate limit was reached.",
          safeRetryAfter(response.headers.get("retry-after")),
        );
      }

      if (response.status === 404) {
        throw new MarketDataProviderError(
          "unsupported_symbol",
          "The requested symbol is unavailable on Biquote.",
        );
      }

      if (!response.ok) {
        throw new MarketDataProviderError(
          "unavailable",
          "The Biquote market-data request failed.",
        );
      }

      try {
        return await response.json();
      } catch {
        throw new MarketDataProviderError(
          "invalid_response",
          "Biquote returned invalid JSON.",
        );
      }
    } catch (error) {
      if (error instanceof MarketDataProviderError) throw error;
      if (controller.signal.aborted) {
        throw new MarketDataProviderError(
          "timeout",
          "The Biquote market-data request timed out.",
        );
      }
      throw new MarketDataProviderError(
        "unavailable",
        "The Biquote market-data service is unavailable.",
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  async getQuote(
    symbol: string,
    options: GetQuoteOptions = {},
  ): Promise<BiquoteQuote> {
    const normalized = normalizeBiquoteSymbol(symbol);
    const now = this.clock();
    const maxQuoteAgeMs = options.maxQuoteAgeMs ?? this.defaultMaxQuoteAgeMs;

    if (!options.bypassCache) {
      const cached = this.getCachedQuote(normalized, now);
      if (cached) {
        return evaluateQuoteFreshness(
          cached,
          now,
          maxQuoteAgeMs,
          this.maxClockSkewMs,
        );
      }
    }

    let requestPromise = this.inFlightQuotes.get(normalized);
    if (!requestPromise) {
      requestPromise = (async () => {
        const payload = await this.requestJson(`/${encodeURIComponent(normalized)}`);
        const parsed = parseQuotePayload(payload, normalized);
        this.setCachedQuote(normalized, parsed, this.clock());
        return parsed;
      })().finally(() => {
        this.inFlightQuotes.delete(normalized);
      });
      this.inFlightQuotes.set(normalized, requestPromise);
    }

    const parsed = await requestPromise;
    return evaluateQuoteFreshness(
      parsed,
      this.clock(),
      maxQuoteAgeMs,
      this.maxClockSkewMs,
    );
  }

  async getLatestQuotes(
    symbols: readonly string[],
    options: GetQuoteOptions = {},
  ): Promise<BiquoteLatestQuotesResult> {
    const normalizedSymbols: string[] = [];
    const seen = new Set<string>();
    for (const rawSymbol of symbols) {
      const normalized = normalizeBiquoteSymbol(rawSymbol);
      if (!seen.has(normalized)) {
        seen.add(normalized);
        normalizedSymbols.push(normalized);
      }
    }

    if (normalizedSymbols.length === 0) {
      return {
        requestedSymbols: [],
        quotes: {},
        missingSymbols: [],
      };
    }

    if (normalizedSymbols.length > MAX_BATCH_SYMBOLS) {
      throw new MarketDataProviderError(
        "invalid_response",
        `At most ${MAX_BATCH_SYMBOLS} symbols may be requested per batch.`,
      );
    }

    const now = this.clock();
    const maxQuoteAgeMs = options.maxQuoteAgeMs ?? this.defaultMaxQuoteAgeMs;
    const resolvedParsed = new Map<string, ParsedBiquoteQuote>();
    const toFetch: string[] = [];

    for (const symbol of normalizedSymbols) {
      const cached = options.bypassCache
        ? null
        : this.getCachedQuote(symbol, now);
      if (cached) {
        resolvedParsed.set(symbol, cached);
      } else {
        toFetch.push(symbol);
      }
    }

    if (toFetch.length > 0) {
      const batchKey = toFetch.join(",");
      let batchPromise = this.inFlightBatches.get(batchKey);
      if (!batchPromise) {
        batchPromise = (async () => {
          const searchParams = new URLSearchParams();
          for (const symbol of toFetch) {
            searchParams.append("symbols", symbol);
          }
          const payload = await this.requestJson(`/latest?${searchParams.toString()}`);
          if (!isObject(payload)) {
            throw new MarketDataProviderError(
              "invalid_response",
              "The Biquote batch quote response is invalid.",
            );
          }

          const fetchedMap: Record<string, ParsedBiquoteQuote> = {};
          const fetchTime = this.clock();
          for (const requestedSymbol of toFetch) {
            const rawEntry = payload[requestedSymbol];
            if (rawEntry === undefined || rawEntry === null) {
              continue;
            }
            const parsed = parseQuotePayload(rawEntry, requestedSymbol);
            fetchedMap[requestedSymbol] = parsed;
            this.setCachedQuote(requestedSymbol, parsed, fetchTime);
          }
          return fetchedMap;
        })().finally(() => {
          this.inFlightBatches.delete(batchKey);
        });
        this.inFlightBatches.set(batchKey, batchPromise);
      }

      const fetched = await batchPromise;
      for (const [symbol, parsed] of Object.entries(fetched)) {
        resolvedParsed.set(symbol, parsed);
      }
    }

    const evaluationTime = this.clock();
    const quotes: Record<string, BiquoteQuote> = {};
    const missingSymbols: string[] = [];

    for (const symbol of normalizedSymbols) {
      const parsed = resolvedParsed.get(symbol);
      if (!parsed) {
        missingSymbols.push(symbol);
        continue;
      }
      quotes[symbol] = evaluateQuoteFreshness(
        parsed,
        evaluationTime,
        maxQuoteAgeMs,
        this.maxClockSkewMs,
      );
    }

    return {
      requestedSymbols: normalizedSymbols,
      quotes,
      missingSymbols,
    };
  }

  async getCandles(
    symbol: string,
    interval: BiquoteInterval,
    options: GetCandlesOptions = {},
  ): Promise<BiquoteCandleSeries> {
    const normalized = normalizeBiquoteSymbol(symbol);
    if (!SUPPORTED_INTERVAL_SET.has(interval)) {
      throw new MarketDataProviderError(
        "invalid_response",
        "The requested Biquote candle interval is unsupported.",
      );
    }

    const limit = options.limit ?? DEFAULT_CANDLE_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CANDLE_LIMIT) {
      throw new MarketDataProviderError(
        "invalid_response",
        "The requested Biquote candle limit is invalid.",
      );
    }

    const now = this.clock();
    const cacheKey = `${normalized}:${interval}:${limit}`;

    if (!options.bypassCache) {
      const entry = this.candleCache.get(cacheKey);
      if (entry) {
        if (now - entry.cachedAt <= this.candlesCacheTtlMs) {
          return entry.value;
        }
        this.candleCache.delete(cacheKey);
      }
    }

    let requestPromise = this.inFlightCandles.get(cacheKey);
    if (!requestPromise) {
      requestPromise = (async () => {
        const searchParams = new URLSearchParams({
          interval,
          limit: String(limit),
        });
        const payload = await this.requestJson(
          `/${encodeURIComponent(normalized)}/ohlc?${searchParams.toString()}`,
        );
        const fetchTime = this.clock();
        const series = parseOhlcPayload(payload, normalized, interval, fetchTime);
        this.candleCache.set(cacheKey, { cachedAt: fetchTime, value: series });
        this.pruneCache(this.candleCache, this.candlesCacheTtlMs, fetchTime);
        return series;
      })().finally(() => {
        this.inFlightCandles.delete(cacheKey);
      });
      this.inFlightCandles.set(cacheKey, requestPromise);
    }

    return requestPromise;
  }

  async getConfirmedCandles(
    symbol: string,
    interval: BiquoteInterval,
    options: GetCandlesOptions = {},
  ): Promise<TradingCandle[]> {
    const series = await this.getCandles(symbol, interval, options);
    return toConfirmedTradingCandles(series);
  }
}

export function createBiquoteMarketDataService(
  options: BiquoteServiceOptions = {},
): BiquoteMarketDataService {
  return new BiquoteMarketDataService(options);
}
