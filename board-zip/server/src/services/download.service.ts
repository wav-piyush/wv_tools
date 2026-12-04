import { createWriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { config } from "../config/env.js";
import { errors } from "../errors/app-error.js";
import type { MediaReference } from "../types/download.types.js";
import {
  extensionForContentType,
  isAllowedContentType,
  parseContentType,
} from "../utils/file.util.js";
import { isApprovedMediaHostname } from "../utils/url.util.js";
import { logger } from "../utils/logger.util.js";

type FetchLike = typeof globalThis.fetch;

export interface DownloadBudget {
  used: number;
  limit: number;
}

export interface DownloadOptions {
  index: number;
  budget: DownloadBudget;
  signal?: AbortSignal;
}

export type DownloadOutcome =
  | { ok: true; pinId: string; tempPath: string; bytes: number; contentType: string }
  | { ok: false; pinId: string; code: string };

/** Boundary the controller depends on; lets tests inject a fake downloader. */
export interface MediaDownloader {
  downloadMany(
    refs: readonly MediaReference[],
    destDir: string,
    externalSignal?: AbortSignal,
  ): Promise<DownloadOutcome[]>;
}

const MAX_REDIRECTS = 3;
const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

class FileTooLargeError extends Error {}
class TotalSizeExceededError extends Error {}

/**
 * Downloads media only from hosts approved by the extraction provider.
 * Client-supplied URLs never reach this service — media references come
 * exclusively from the server-side selection registry.
 */
export class DownloadService implements MediaDownloader {
  private readonly fetchImpl: FetchLike;

  constructor(fetchImpl: FetchLike = globalThis.fetch) {
    this.fetchImpl = fetchImpl;
  }

  async download(
    ref: MediaReference,
    destDir: string,
    options: DownloadOptions,
  ): Promise<DownloadOutcome> {
    const attempted = new Set<string>();
    let lastCode = "MEDIA_DOWNLOAD_FAILED";

    for (const url of [ref.mediaUrl, ref.fallbackUrl]) {
      if (!url || attempted.has(url)) continue;
      attempted.add(url);

      const result = await this.downloadOnce(ref, url, destDir, options);
      if (result.ok) return result;
      lastCode = result.code;
      // Systemic failures must abort the whole operation.
      if (result.code === "MAX_TOTAL_SIZE_EXCEEDED") return result;
    }

    logger.warn({ pinId: ref.pinId, code: lastCode }, "media download failed");
    return { ok: false, pinId: ref.pinId, code: lastCode };
  }

  private async downloadOnce(
    ref: MediaReference,
    url: string,
    destDir: string,
    options: DownloadOptions,
  ): Promise<DownloadOutcome> {
    const { pinId } = ref;
    if (options.signal?.aborted) {
      return { ok: false, pinId, code: "CLIENT_DISCONNECTED" };
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { ok: false, pinId, code: "INVALID_MEDIA_HOST" };
    }
    if (parsed.protocol !== "https:" || !isApprovedMediaHostname(parsed.hostname)) {
      logger.warn({ pinId, hostname: parsed.hostname }, "rejected unapproved media host");
      return { ok: false, pinId, code: "INVALID_MEDIA_HOST" };
    }

    if (options.budget.used >= options.budget.limit) {
      throw errors.maxTotalSizeExceeded();
    }

    const fetchResult = await this.fetchMedia(parsed, options.signal);
    if (fetchResult.kind === "timeout") {
      return { ok: false, pinId, code: "DOWNLOAD_TIMEOUT" };
    }
    if (fetchResult.kind === "error") {
      return { ok: false, pinId, code: options.signal?.aborted ? "CLIENT_DISCONNECTED" : "MEDIA_DOWNLOAD_FAILED" };
    }
    const response = fetchResult.response;

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, pinId, code: "MEDIA_DOWNLOAD_FAILED" };
    }

    const contentType = parseContentType(response.headers.get("content-type"));
    const extension = extensionForContentType(contentType);
    if (!extension || !isAllowedContentType(contentType)) {
      await response.body?.cancel().catch(() => undefined);
      logger.warn({ pinId, contentType }, "rejected unsupported media content type");
      return { ok: false, pinId, code: "UNSUPPORTED_MEDIA_TYPE" };
    }

    // Cheap pre-check when the server advertises a size.
    const declaredLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > config.maxFileSizeBytes) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, pinId, code: "FILE_TOO_LARGE" };
    }

    const tempPath = path.join(destDir, `pin-${options.index}-${pinId}.${extension}`);
    const budget = options.budget;
    let received = 0;

    const limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        budget.used += chunk.length;
        if (received > config.maxFileSizeBytes) {
          callback(new FileTooLargeError());
          return;
        }
        if (budget.used > budget.limit) {
          callback(new TotalSizeExceededError());
          return;
        }
        callback(null, chunk);
      },
    });

    const bodyStream = response.body ? Readable.fromWeb(response.body) : null;
    if (!bodyStream) {
      return { ok: false, pinId, code: "MEDIA_DOWNLOAD_FAILED" };
    }

    const writeStream = createWriteStream(tempPath, { flags: "wx" });
    try {
      await pipeline(bodyStream, limiter, writeStream);
    } catch (err) {
      await unlink(tempPath).catch(() => undefined);
      if (err instanceof TotalSizeExceededError) {
        logger.error("total download size budget exceeded");
        throw errors.maxTotalSizeExceeded();
      }
      if (err instanceof FileTooLargeError) {
        return { ok: false, pinId, code: "FILE_TOO_LARGE" };
      }
      if (options.signal?.aborted) {
        // Client disconnected; abort quietly.
        return { ok: false, pinId, code: "CLIENT_DISCONNECTED" };
      }
      const name = err instanceof Error ? err.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        return { ok: false, pinId, code: "DOWNLOAD_TIMEOUT" };
      }
      logger.warn({ err, pinId }, "media stream failed");
      return { ok: false, pinId, code: "MEDIA_DOWNLOAD_FAILED" };
    }

    return { ok: true, pinId, tempPath, bytes: received, contentType: contentType ?? "" };
  }

  /** Fetch with timeout, manual redirects and per-hop host validation. */
  private async fetchMedia(
    url: URL,
    externalSignal?: AbortSignal,
  ): Promise<{ kind: "response"; response: Response } | { kind: "timeout" } | { kind: "error" }> {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const timeoutSignal = AbortSignal.timeout(config.requestTimeoutMs);
      const signal = externalSignal
        ? AbortSignal.any([timeoutSignal, externalSignal])
        : timeoutSignal;

      let response: Response;
      try {
        response = await this.fetchImpl(current.toString(), {
          redirect: "manual",
          signal,
          headers: { "User-Agent": USER_AGENT, Accept: "image/*, video/*, */*" },
        });
      } catch (err) {
        if (externalSignal?.aborted) return { kind: "error" };
        const name = err instanceof Error ? err.name : "";
        if (name === "TimeoutError" || name === "AbortError") return { kind: "timeout" };
        logger.warn({ err, host: current.hostname }, "media request failed");
        return { kind: "error" };
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        await response.body?.cancel().catch(() => undefined);
        if (!location) return { kind: "error" };
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          return { kind: "error" };
        }
        if (next.protocol !== "https:" || !isApprovedMediaHostname(next.hostname)) {
          logger.warn({ host: next.hostname }, "refused media redirect to unapproved host");
          return { kind: "error" };
        }
        current = next;
        continue;
      }
      return { kind: "response", response };
    }
    return { kind: "error" };
  }

  /**
   * Download many media references with bounded concurrency and a shared
   * total-size budget. Per-pin problems become failure outcomes; budget
   * exhaustion aborts the pool and throws a systemic AppError.
   */
  async downloadMany(
    refs: readonly MediaReference[],
    destDir: string,
    externalSignal?: AbortSignal,
  ): Promise<DownloadOutcome[]> {
    const budget: DownloadBudget = { used: 0, limit: config.maxTotalDownloadBytes };
    const outcomes: DownloadOutcome[] = new Array(refs.length);
    const internalAbort = new AbortController();
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, internalAbort.signal])
      : internalAbort.signal;

    let nextIndex = 0;
    let systemicError: unknown = null;

    const worker = async (): Promise<void> => {
      while (systemicError === null && !signal.aborted) {
        const i = nextIndex;
        nextIndex += 1;
        if (i >= refs.length) return;
        const ref = refs[i];
        if (!ref) return;
        try {
          outcomes[i] = await this.download(ref, destDir, { index: i, budget, signal });
        } catch (err) {
          systemicError = err;
          internalAbort.abort();
          return;
        }
      }
    };

    const poolSize = Math.min(config.downloadConcurrency, Math.max(refs.length, 1));
    await Promise.all(Array.from({ length: poolSize }, () => worker()));
    // Fill any slots the aborted pool never reached.
    for (let i = 0; i < outcomes.length; i += 1) {
      if (outcomes[i] === undefined) {
        const ref = refs[i];
        outcomes[i] = { ok: false, pinId: ref?.pinId ?? "unknown", code: "CLIENT_DISCONNECTED" };
      }
    }
    if (systemicError !== null) throw systemicError;
    return outcomes;
  }
}

export const downloadService = new DownloadService();
