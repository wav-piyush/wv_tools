import { AppError } from "../errors/app-error.js";
import { config } from "../config/env.js";
import { logger } from "../utils/logger.util.js";
import type { ExtractedBoard, PinterestService } from "../types/pinterest.types.js";
import { RssPinterestService } from "./pinterest.service.js";
import { Api5PinterestService } from "./pinterest-api5.service.js";

/**
 * Provider selection (PINTEREST_PROVIDER):
 * - "rss"  → RSS feed only (~latest 25 pins).
 * - "api5" → official API v5 only; requires PINTEREST_ACCESS_TOKEN and
 *            fails strictly with AUTH_FAILED when it is missing/rejected.
 * - "auto" → API v5 when a token is configured, otherwise RSS. When the
 *            API fails for provider-side reasons (bad token, approval,
 *            upstream trouble) it degrades to the RSS feed so extraction
 *            still succeeds; the response's `provider` field always
 *            reveals which source actually answered.
 */

/** Errors worth degrading to RSS for: provider/access problems, not client bugs. */
const FALLBACK_CODES: ReadonlySet<string> = new Set([
  "AUTH_FAILED",
  "BOARD_NOT_FOUND",
  "BOARD_UNAVAILABLE",
  "EXTRACTION_UNAVAILABLE",
  "RATE_LIMITED",
]);

export class FallbackPinterestService implements PinterestService {
  constructor(
    private readonly primary: PinterestService,
    private readonly fallback: PinterestService,
  ) {}

  async extractBoard(boardUrl: string): Promise<ExtractedBoard> {
    try {
      return await this.primary.extractBoard(boardUrl);
    } catch (err) {
      // Unexpected non-AppError bugs must surface instead of being masked.
      if (!(err instanceof AppError) || !FALLBACK_CODES.has(err.code)) throw err;
      logger.warn(
        { code: err.code, message: err.message },
        "primary extraction provider failed; falling back to RSS",
      );
      return this.fallback.extractBoard(boardUrl);
    }
  }
}

export interface ProviderOptions {
  provider?: "auto" | "api5" | "rss";
  accessToken?: string;
  fetchImpl?: typeof globalThis.fetch;
}

export function createPinterestService(options: ProviderOptions = {}): PinterestService {
  const provider = options.provider ?? config.pinterestProvider;
  const token = options.accessToken ?? config.pinterestAccessToken;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const rss = new RssPinterestService(fetchImpl);
  if (provider === "rss") return rss;

  if (token.length === 0) {
    if (provider === "api5") {
      throw new Error("PINTEREST_PROVIDER=api5 requires PINTEREST_ACCESS_TOKEN to be set.");
    }
    return rss; // auto without a token
  }

  const api5 = new Api5PinterestService(token, fetchImpl);
  if (provider === "api5") return api5; // strict: no silent degradation
  return new FallbackPinterestService(api5, rss); // auto with a token
}

/** Process-default service used by routes when no dependency is injected. */
export const defaultPinterestService: PinterestService = createPinterestService();
