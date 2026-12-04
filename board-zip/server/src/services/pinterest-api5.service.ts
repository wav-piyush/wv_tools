import { config } from "../config/env.js";
import { errors } from "../errors/app-error.js";
import type {
  ExtractedBoard,
  PinterestPin,
  PinterestService,
  ValidatedBoardUrl,
} from "../types/pinterest.types.js";
import { isApprovedMediaHostname, validateBoardUrl } from "../utils/url.util.js";
import { logger } from "../utils/logger.util.js";

/**
 * Official Pinterest API v5 extraction provider.
 *
 * Requires a personal access token (boards:read + pins:read). Compared to
 * the RSS feed this provider delivers the complete board: bookmark
 * pagination until exhaustion, the board's real pin_count as `totalPins`,
 * and video pins when the API exposes a downloadable video URL.
 *
 * Documented constraints (also recorded in README.md):
 * - `GET /boards` and `GET /boards/{id}/pins` only return boards owned by
 *   (or shared with) the authorized account. Other users' boards are not
 *   readable through the official API.
 * - Apps registered after 2026-09-14 may receive 403
 *   PINNER_DATA_ACCESS_DENIED for data outside the authorizing account.
 * - `media.video_url` is "limited and not available to all apps"; when it
 *   is null the pin's cover image is returned as an image pin instead.
 * - Board URLs are resolved to numeric IDs by matching the slugified
 *   board name against `GET /boards` (the API has no URL lookup).
 */

const API_BASE = "https://api.pinterest.com/v5";
const BOARD_LIST_PAGE_SIZE = 100;
const PINS_PAGE_SIZE = 100;
/** Safety bounds; the pin cap (MAX_PINS_PER_BOARD) normally stops us first. */
const MAX_BOARD_LIST_PAGES = 25;
const MAX_PIN_PAGES = 200;

const PIN_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const NUMERIC_ID_PATTERN = /^\d+$/;

/** Preference order for the downloadable (full-size) image variant. */
const MEDIA_SIZE_ORDER = [
  "orig",
  "1200x",
  "736x",
  "600x",
  "474x",
  "400x300",
  "236x",
  "150x150",
] as const;
/** Preference order for the small thumbnail variant. */
const THUMB_SIZE_ORDER = ["236x", "150x150", "400x300", "474x", "600x", "orig"] as const;

type FetchLike = typeof globalThis.fetch;

/* --- Loose shapes: the v5 media payload is a discriminated union and the
   documented ImageSize keys are incomplete, so everything is defensive. --- */

interface ImageDetails {
  url?: unknown;
}
type ImageSizeMap = Record<string, ImageDetails | undefined>;

interface MediaItem {
  item_type?: unknown;
  images?: ImageSizeMap;
  video_url?: unknown;
  cover_image_url?: unknown;
}

interface MediaPayload {
  media_type?: unknown;
  images?: ImageSizeMap;
  video_url?: unknown;
  cover_image_url?: unknown;
  items?: MediaItem[];
}

interface ApiPin {
  id?: unknown;
  title?: unknown;
  description?: unknown;
  media?: MediaPayload;
}

interface ApiBoard {
  id?: unknown;
  name?: unknown;
  pin_count?: unknown;
  owner?: { username?: unknown };
}

interface Paged<T> {
  bookmark?: unknown;
  items?: T[];
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/**
 * Reproduce Pinterest's board-slug derivation from a board name so a
 * pasted `/{user}/{slug}` URL can be matched against API results.
 * e.g. "Funny images" -> "funny-images", "Café Münster" -> "cafe-munster".
 */
export function slugifyBoardName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function pickImage(images: ImageSizeMap | undefined, order: readonly string[]): string | undefined {
  if (!images) return undefined;
  for (const key of order) {
    const url = asString(images[key]?.url);
    if (url) return url;
  }
  // Undocumented keys: take the first usable entry.
  for (const value of Object.values(images)) {
    const url = asString(value?.url);
    if (url) return url;
  }
  return undefined;
}

function approvedUrl(raw: unknown): string | undefined {
  const url = asString(raw);
  if (!url) return undefined;
  try {
    return isApprovedMediaHostname(new URL(url).hostname) ? url : undefined;
  } catch {
    return undefined;
  }
}

/** First downloadable (approved-host) video URL in the media payload. */
function pickVideoUrl(media: MediaPayload): string | undefined {
  const direct = approvedUrl(media.video_url);
  if (direct) return direct;
  for (const item of media.items ?? []) {
    if (item.item_type !== undefined && item.item_type !== "video") continue;
    const url = approvedUrl(item.video_url);
    if (url) return url;
  }
  return undefined;
}

/** All image variants reachable from the media payload (main + item images). */
function collectImages(media: MediaPayload): ImageSizeMap {
  const merged: ImageSizeMap = { ...(media.images ?? {}) };
  for (const item of media.items ?? []) {
    if (item.images) Object.assign(merged, item.images);
  }
  return merged;
}

function normalizeApiPin(raw: ApiPin): PinterestPin | undefined {
  const id = asString(raw.id);
  if (!id || !PIN_ID_PATTERN.test(id)) return undefined;
  const media = raw.media;
  if (!media || typeof media !== "object") return undefined;

  const images = collectImages(media);
  const cover = approvedUrl(media.cover_image_url);

  const title = asString(raw.title) ?? (() => {
    const description = asString(raw.description);
    return description ? truncate(description, 200) : undefined;
  })();

  // Prefer the actual video when the API exposes one on an approved host;
  // otherwise fall back to the pin's image (video_url may be null).
  const videoUrl = pickVideoUrl(media);
  if (videoUrl) {
    const pin: PinterestPin = { id, type: "video", mediaUrl: videoUrl };
    const thumb = pickImage(images, THUMB_SIZE_ORDER) ?? cover;
    if (thumb) pin.thumbnailUrl = thumb;
    if (title) pin.title = title;
    return pin;
  }

  const mediaUrl = approvedUrl(pickImage(images, MEDIA_SIZE_ORDER)) ?? cover;
  if (!mediaUrl) return undefined;
  const pin: PinterestPin = { id, type: "image", mediaUrl };
  const thumb = pickImage(images, THUMB_SIZE_ORDER);
  if (thumb && thumb !== mediaUrl) pin.thumbnailUrl = thumb;
  if (title) pin.title = title;
  return pin;
}

export class Api5PinterestService implements PinterestService {
  private readonly token: string;
  private readonly fetchImpl: FetchLike;

  constructor(accessToken: string, fetchImpl: FetchLike = globalThis.fetch) {
    if (accessToken.trim().length === 0) {
      throw new Error("Api5PinterestService requires a non-empty access token.");
    }
    this.token = accessToken;
    this.fetchImpl = fetchImpl;
  }

  async extractBoard(boardUrl: string): Promise<ExtractedBoard> {
    const validated: ValidatedBoardUrl = validateBoardUrl(boardUrl);
    const board = await this.resolveBoard(validated);
    const { pins, truncated } = await this.fetchPins(board.id);

    if (pins.length === 0) {
      throw errors.emptyBoard("The board contains no accessible media.");
    }

    const result: ExtractedBoard = {
      boardUrl: validated.canonicalUrl,
      provider: "api5",
      boardName: board.name,
      pins,
      pagination: { hasMore: truncated },
    };
    if (board.pinCount !== undefined) result.totalPins = board.pinCount;
    return result;
  }

  /* --- HTTP ---------------------------------------------------------- */

  private async request(path: string, query: URLSearchParams): Promise<Response> {
    const qs = query.toString();
    const url = `${API_BASE}${path}${qs.length > 0 ? `?${qs}` : ""}`;
    try {
      // The API is a fixed server-side host; redirects are never followed.
      return await this.fetchImpl(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(config.requestTimeoutMs),
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: "application/json",
        },
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        logger.warn({ path }, "Pinterest API request timed out");
        throw errors.extractionUnavailable("The board extraction timed out.");
      }
      logger.error({ err, path }, "Pinterest API request failed");
      throw errors.extractionUnavailable();
    }
  }

  private async requestJson<T>(path: string, query: URLSearchParams): Promise<T> {
    const response = await this.request(path, query);
    const { status } = response;

    if (status >= 300 && status < 400) {
      logger.error({ path, status }, "unexpected redirect from the Pinterest API");
      throw errors.extractionUnavailable("The Pinterest API returned an unexpected redirect.");
    }
    if (status === 401) {
      logger.warn({ path, status }, "Pinterest API rejected the access token");
      throw errors.authFailed(
        "Pinterest rejected the configured access token. Check PINTEREST_ACCESS_TOKEN.",
      );
    }
    if (status === 403) {
      const detail = await this.readErrorDetail(response);
      if (detail && /PINNER_DATA_ACCESS_DENIED/i.test(detail)) {
        logger.warn({ path, status }, "app lacks pinner data access approval");
        throw errors.authFailed(
          "Pinterest has not approved this app to read that board's data. " +
            "Only boards owned by the authorized account can be extracted without approval.",
        );
      }
      logger.warn({ path, status, detail }, "Pinterest API forbade the request");
      throw errors.authFailed("Pinterest API access was denied. Check the token's scopes.");
    }
    if (status === 404) {
      throw errors.boardNotFound();
    }
    if (status === 429) {
      throw errors.rateLimited("Pinterest is rate-limiting API requests. Try again later.");
    }
    if (status >= 500) {
      logger.error({ path, status }, "Pinterest API server error");
      throw errors.extractionUnavailable();
    }
    if (!response.ok) {
      logger.warn({ path, status }, "Pinterest API rejected the request");
      throw errors.boardUnavailable();
    }

    try {
      return (await response.json()) as T;
    } catch (err) {
      logger.error({ err, path }, "failed to parse Pinterest API response");
      throw errors.extractionUnavailable();
    }
  }

  private async readErrorDetail(response: Response): Promise<string | undefined> {
    try {
      const body = (await response.json()) as { message?: unknown; detail?: unknown };
      return asString(body.message) ?? asString(body.detail);
    } catch {
      return undefined;
    }
  }

  /* --- Board resolution ---------------------------------------------- */

  private async resolveBoard(
    validated: ValidatedBoardUrl,
  ): Promise<{ id: string; name: string; pinCount?: number }> {
    const targetSlug = validated.boardSlug.toLowerCase();
    const targetUser = validated.username.toLowerCase();
    let bookmark: string | undefined;

    for (let page = 0; page < MAX_BOARD_LIST_PAGES; page += 1) {
      const query = new URLSearchParams({ page_size: String(BOARD_LIST_PAGE_SIZE) });
      if (bookmark) query.set("bookmark", bookmark);
      const body = await this.requestJson<Paged<ApiBoard>>("/boards", query);

      for (const candidate of body.items ?? []) {
        const id = asString(candidate.id);
        const name = asString(candidate.name);
        if (!id || !NUMERIC_ID_PATTERN.test(id) || !name) continue;
        if (slugifyBoardName(name) !== targetSlug) continue;
        const owner = asString(candidate.owner?.username);
        if (owner && owner.toLowerCase() !== targetUser) continue;

        const pinCount =
          typeof candidate.pin_count === "number" && Number.isFinite(candidate.pin_count)
            ? candidate.pin_count
            : undefined;
        return { id, name, ...(pinCount !== undefined ? { pinCount } : {}) };
      }

      bookmark = asString(body.bookmark);
      if (!bookmark) break;
    }

    throw errors.boardNotFound(
      "The board was not found among the boards accessible with the configured Pinterest token. " +
        "Only boards owned by (or shared with) the authorized account can be fully extracted.",
    );
  }

  /* --- Pin enumeration ------------------------------------------------ */

  private async fetchPins(
    boardId: string,
  ): Promise<{ pins: PinterestPin[]; truncated: boolean }> {
    const pins: PinterestPin[] = [];
    const seen = new Set<string>();
    let bookmark: string | undefined;
    let truncated = false;
    let firstPage = true;
    let pages = 0;

    while ((firstPage || bookmark) && pages < MAX_PIN_PAGES) {
      firstPage = false;
      pages += 1;
      const query = new URLSearchParams({ page_size: String(PINS_PAGE_SIZE) });
      if (bookmark) query.set("bookmark", bookmark);
      const body = await this.requestJson<Paged<ApiPin>>(
        `/boards/${boardId}/pins`,
        query,
      );

      for (const item of body.items ?? []) {
        if (pins.length >= config.maxPinsPerBoard) {
          truncated = true;
          break;
        }
        const pin = normalizeApiPin(item);
        if (!pin || seen.has(pin.id)) continue;
        seen.add(pin.id);
        pins.push(pin);
      }

      bookmark = asString(body.bookmark);
      if (truncated) break;
    }
    if (bookmark) truncated = true; // stopped by the page guard, not exhaustion

    if (pins.length === 0) {
      throw errors.emptyBoard("The board contains no accessible media.");
    }
    logger.info({ boardId, pins: pins.length, truncated }, "API v5 pin enumeration finished");
    return { pins, truncated };
  }
}
