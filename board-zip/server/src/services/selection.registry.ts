import { randomUUID } from "node:crypto";
import { config } from "../config/env.js";
import type { ExtractedBoard } from "../types/pinterest.types.js";
import type { MediaReference, SelectionRecord } from "../types/download.types.js";
import { logger } from "../utils/logger.util.js";

const SWEEP_INTERVAL_MS = 60_000;

function sanitizeFolderName(name: string | undefined): string {
  const base = (name ?? "pinterest_board")
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "_")
    .replace(/^[_.]+|[_.]+$/g, "")
    .slice(0, 50);
  return base.length > 0 ? base : "pinterest_board";
}

export type SelectionLookup =
  | { status: "ok"; record: SelectionRecord }
  | { status: "expired" }
  | { status: "missing" };

/**
 * Lightweight in-memory registry binding a server-issued selection ID to
 * media references from a successful extraction. Clients can only ever
 * reference pins by ID within their own selection; media URLs are never
 * accepted from the client.
 *
 * Known limitations (documented in README.md):
 * - State is process-local: with multiple backend instances a selection
 *   is only valid on the instance that issued it (requires stickiness).
 * - State is lost on restart.
 * - Bounded by maxSelections with oldest-first eviction; entries expire
 *   after selectionTtlMs.
 */
export class SelectionRegistry {
  private readonly selections = new Map<string, SelectionRecord>();

  constructor() {
    const timer = setInterval(() => this.sweepExpired(), SWEEP_INTERVAL_MS);
    timer.unref();
  }

  create(board: ExtractedBoard): SelectionRecord {
    const now = Date.now();
    const pins = new Map<string, MediaReference>();
    for (const pin of board.pins) {
      const ref: MediaReference = {
        pinId: pin.id,
        type: pin.type,
        mediaUrl: pin.mediaUrl,
        title: pin.title,
      };
      if (pin.thumbnailUrl) ref.fallbackUrl = pin.thumbnailUrl;
      pins.set(pin.id, ref);
    }

    const record: SelectionRecord = {
      id: randomUUID(),
      boardName: board.boardName,
      zipFolderName: sanitizeFolderName(board.boardName),
      pins,
      createdAt: now,
      expiresAt: now + config.selectionTtlMs,
    };

    this.evictIfNeeded();
    this.selections.set(record.id, record);
    logger.debug({ selectionId: record.id, pins: pins.size }, "selection created");
    return record;
  }

  /** Full lookup distinguishing expired selections from unknown ones. */
  lookup(id: string): SelectionLookup {
    const record = this.selections.get(id);
    if (!record) return { status: "missing" };
    if (Date.now() >= record.expiresAt) {
      this.selections.delete(id);
      return { status: "expired" };
    }
    return { status: "ok", record };
  }

  /** Returns the record only if it exists and has not expired. */
  get(id: string): SelectionRecord | null {
    const result = this.lookup(id);
    return result.status === "ok" ? result.record : null;
  }

  delete(id: string): void {
    this.selections.delete(id);
  }

  get size(): number {
    return this.selections.size;
  }

  sweepExpired(): number {
    const now = Date.now();
    let removed = 0;
    for (const [id, record] of this.selections) {
      if (now >= record.expiresAt) {
        this.selections.delete(id);
        removed += 1;
      }
    }
    if (removed > 0) logger.debug({ removed }, "expired selections swept");
    return removed;
  }

  private evictIfNeeded(): void {
    while (this.selections.size >= config.maxSelections) {
      let oldestId: string | null = null;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [id, record] of this.selections) {
        if (record.createdAt < oldestAt) {
          oldestAt = record.createdAt;
          oldestId = id;
        }
      }
      if (oldestId === null) break;
      this.selections.delete(oldestId);
      logger.debug({ selectionId: oldestId }, "selection evicted (capacity)");
    }
  }
}

export const selectionRegistry = new SelectionRegistry();
