export interface PinterestPin {
  id: string;
  type: "image" | "video";
  mediaUrl: string;
  thumbnailUrl?: string;
  title?: string;
}

/** Which extraction source produced a result. Always shown to the client. */
export type ExtractionProvider = "rss" | "api5";

export interface ExtractedBoard {
  boardUrl: string;
  /** The source that answered: "rss" (~25 pins) or "api5" (full board). */
  provider: ExtractionProvider;
  boardName?: string;
  /** Only set when the provider genuinely reports a total. Omitted otherwise. */
  totalPins?: number;
  pins: PinterestPin[];
  pagination?: {
    hasMore: boolean;
    nextCursor?: string;
  };
}

export interface ValidatedBoardUrl {
  /** Canonical board URL (no trailing slash). */
  canonicalUrl: string;
  username: string;
  boardSlug: string;
  /** Server-constructed RSS feed URL for this board. */
  feedUrl: string;
  /** Hostname the URL validated against (from the allowlist). */
  hostname: string;
}

/**
 * Extraction provider boundary. Two verified sources exist:
 * - `RssPinterestService`: unauthenticated RSS feed (~latest 25 pins).
 * - `Api5PinterestService`: official API v5 with a token (full board,
 *   own/shared boards only, real pagination, videos, total pin count).
 * Providers are selected in `pinterest-provider.ts`; routes, controllers,
 * and the download pipeline never change when the provider does.
 */
export interface PinterestService {
  extractBoard(boardUrl: string): Promise<ExtractedBoard>;
}
