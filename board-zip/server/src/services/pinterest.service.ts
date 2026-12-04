import { XMLParser } from "fast-xml-parser";
import { config } from "../config/env.js";
import { errors } from "../errors/app-error.js";
import type {
  ExtractedBoard,
  PinterestPin,
  PinterestService,
  ValidatedBoardUrl,
} from "../types/pinterest.types.js";
import { isApprovedBoardHostname, isApprovedMediaHostname, validateBoardUrl } from "../utils/url.util.js";
import { logger } from "../utils/logger.util.js";

/**
 * RSS-based extraction provider.
 *
 * Verified source (2026-12): the undocumented board feed
 * `https://www.pinterest.com/{user}/{board}.rss`, fetched unauthenticated.
 *
 * Documented limitations of this source (also recorded in README.md):
 * - Returns only the latest ~25 items; no pagination mechanism exists.
 * - Images only: no video media URLs are present in the feed.
 * - No total pin count is reported.
 * - The feed is undocumented and unpromised by Pinterest; it may be
 *   refused, rate-limited, or removed without notice.
 * - Feed items carry 236px thumbnails; full-resolution media is derived
 *   via the i.pinimg.com `/originals/` path (also undocumented CDN
 *   behavior). The download service falls back to the thumbnail on failure.
 */

type FetchLike = typeof globalThis.fetch;

const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const MAX_REDIRECTS = 3;
const PIN_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const PIN_IMG_PATTERN = /src=["'](https:\/\/i\.pinimg\.com\/[^"']+)["']/i;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
});

interface RssItem {
  title?: unknown;
  link?: unknown;
  description?: unknown;
  guid?: unknown;
}

interface RssChannel {
  title?: unknown;
  item?: RssItem | RssItem[];
}

interface RssDocument {
  rss?: { channel?: RssChannel };
}

function textOf(value: unknown): string | undefined {
  if (typeof value === "string") return value.length > 0 ? value : undefined;
  if (value && typeof value === "object" && "#text" in value) {
    const text = (value as { "#text"?: unknown })["#text"];
    if (typeof text === "string" && text.length > 0) return text;
  }
  return undefined;
}

function pinIdFromLink(link: string): string | undefined {
  try {
    const url = new URL(link);
    if (!isApprovedBoardHostname(url.hostname)) return undefined;
    const segments = url.pathname.split("/").filter((s) => s.length > 0);
    const last = segments[segments.length - 1];
    if (last === undefined) return undefined;
    return PIN_ID_PATTERN.test(last) ? last : undefined;
  } catch {
    return undefined;
  }
}

/** Derive the full-resolution variant of a feed thumbnail URL. */
function deriveFullResolution(thumbnailUrl: string): string {
  if (!/\/\d+x\//.test(thumbnailUrl)) return thumbnailUrl;
  return thumbnailUrl.replace(/\/\d+x\//, "/originals/");
}

function normalizeItem(item: RssItem): PinterestPin | undefined {
  const link = textOf(item.link) ?? textOf(item.guid);
  if (!link) return undefined;
  const id = pinIdFromLink(link);
  if (!id) return undefined;

  const description = textOf(item.description) ?? "";
  const match = description.match(PIN_IMG_PATTERN);
  if (!match?.[1]) return undefined;

  const thumbnailUrl = match[1];
  let hostname: string;
  try {
    hostname = new URL(thumbnailUrl).hostname;
  } catch {
    return undefined;
  }
  if (!isApprovedMediaHostname(hostname)) {
    logger.warn({ pinId: id, hostname }, "skipping pin with unapproved media host");
    return undefined;
  }

  const pin: PinterestPin = {
    id,
    type: "image",
    mediaUrl: deriveFullResolution(thumbnailUrl),
    thumbnailUrl,
  };
  const title = textOf(item.title);
  if (title) pin.title = title;
  return pin;
}

export class RssPinterestService implements PinterestService {
  private readonly fetchImpl: FetchLike;

  constructor(fetchImpl: FetchLike = globalThis.fetch) {
    this.fetchImpl = fetchImpl;
  }

  async extractBoard(boardUrl: string): Promise<ExtractedBoard> {
    const validated: ValidatedBoardUrl = validateBoardUrl(boardUrl);
    const body = await this.fetchFeed(validated);
    return this.parseFeed(body, validated);
  }

  private async fetchFeed(validated: ValidatedBoardUrl): Promise<string> {
    let currentUrl = validated.feedUrl;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      let response: Response;
      try {
        response = await this.fetchImpl(currentUrl, {
          redirect: "manual",
          signal: AbortSignal.timeout(config.requestTimeoutMs),
          headers: {
            "User-Agent": USER_AGENT,
            Accept: "application/rss+xml, application/xml, text/xml, */*",
          },
        });
      } catch (err) {
        const name = err instanceof Error ? err.name : "";
        if (name === "TimeoutError" || name === "AbortError") {
          logger.warn({ feedUrl: currentUrl }, "extraction request timed out");
          throw errors.extractionUnavailable("The board extraction timed out.");
        }
        logger.error({ err, feedUrl: currentUrl }, "extraction request failed");
        throw errors.extractionUnavailable();
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) throw errors.boardUnavailable();
        let next: URL;
        try {
          next = new URL(location, currentUrl);
        } catch {
          throw errors.boardUnavailable();
        }
        if (next.protocol !== "https:" || !isApprovedBoardHostname(next.hostname)) {
          logger.warn({ host: next.hostname }, "refusing redirect to unapproved host");
          throw errors.boardUnavailable("The board request was redirected to an unapproved host.");
        }
        currentUrl = next.toString();
        continue;
      }

      if (response.status === 404 || response.status === 410) {
        throw errors.boardNotFound();
      }
      if (response.status === 403) {
        throw errors.boardUnavailable(
          "The requested board could not be accessed. It may be private or restricted.",
        );
      }
      if (response.status === 429) {
        throw errors.rateLimited("The board source is rate-limiting requests. Try again later.");
      }
      if (response.status >= 500) {
        logger.error({ status: response.status }, "board source server error");
        throw errors.extractionUnavailable();
      }
      if (!response.ok) {
        logger.warn({ status: response.status }, "board source rejected the request");
        throw errors.boardUnavailable();
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (!/xml|rss/i.test(contentType)) {
        logger.error({ contentType }, "board source returned a non-XML response");
        throw errors.extractionUnavailable();
      }

      try {
        return await response.text();
      } catch (err) {
        logger.error({ err }, "failed reading board source body");
        throw errors.extractionUnavailable();
      }
    }

    throw errors.boardUnavailable("The board request exceeded the redirect limit.");
  }

  private parseFeed(xml: string, validated: ValidatedBoardUrl): ExtractedBoard {
    let doc: RssDocument;
    try {
      doc = parser.parse(xml) as RssDocument;
    } catch (err) {
      logger.error({ err }, "failed to parse board feed");
      throw errors.extractionUnavailable();
    }

    const channel = doc.rss?.channel;
    if (!channel) {
      logger.error("board feed has no channel element");
      throw errors.extractionUnavailable();
    }

    const rawItems = channel.item === undefined ? [] : Array.isArray(channel.item) ? channel.item : [channel.item];
    if (rawItems.length === 0) {
      throw errors.emptyBoard();
    }

    const seen = new Set<string>();
    const pins: PinterestPin[] = [];
    let skipped = 0;
    for (const item of rawItems) {
      if (pins.length >= config.maxPinsPerBoard) break;
      const pin = normalizeItem(item);
      if (!pin) {
        skipped += 1;
        continue;
      }
      if (seen.has(pin.id)) continue;
      seen.add(pin.id);
      pins.push(pin);
    }

    if (pins.length === 0) {
      logger.warn({ rawItems: rawItems.length, skipped }, "board feed contained no downloadable media");
      throw errors.emptyBoard("The board contains no accessible media.");
    }

    // The feed is capped at ~25 items; if we hit our own cap we cannot
    // claim completeness.
    const truncated = pins.length >= config.maxPinsPerBoard && rawItems.length > pins.length;

    const board: ExtractedBoard = {
      boardUrl: validated.canonicalUrl,
      provider: "rss",
      pins,
      pagination: { hasMore: truncated },
    };
    const boardName = textOf(channel.title);
    if (boardName) board.boardName = boardName;
    return board;
  }
}
