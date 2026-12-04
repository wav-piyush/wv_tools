import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { config } from "../config/env.js";
import { logger } from "./logger.util.js";

/** Content types the downloader accepts, mapped to safe extensions. */
const CONTENT_TYPE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

export function extensionForContentType(contentType: string | null): string | undefined {
  if (!contentType) return undefined;
  const normalized = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return CONTENT_TYPE_EXTENSIONS[normalized];
}

export function isAllowedContentType(contentType: string | null): boolean {
  return extensionForContentType(contentType) !== undefined;
}

export function parseContentType(contentType: string | null): string | null {
  if (!contentType) return null;
  return contentType.split(";")[0]?.trim().toLowerCase() ?? null;
}

/** Ensure the configured temp root exists. */
export async function ensureTempRoot(): Promise<string> {
  const root = path.resolve(config.tempDir);
  await mkdir(root, { recursive: true });
  return root;
}

/** Create an isolated temp directory for one request. */
export async function createRequestTempDir(requestId: string): Promise<string> {
  const root = await ensureTempRoot();
  const dir = path.join(root, `req-${requestId}`);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** Remove a temp directory; never throws. */
export async function removeTempDir(dir: string): Promise<void> {
  const root = path.resolve(config.tempDir);
  const target = path.resolve(dir);
  // Guard: only ever delete paths inside the configured temp root.
  if (target !== root && !target.startsWith(root + path.sep)) {
    logger.error({ dir }, "refusing to remove a path outside the temp root");
    return;
  }
  try {
    await rm(target, { recursive: true, force: true });
  } catch (err) {
    logger.warn({ err, dir }, "failed to remove temp directory");
  }
}

/** Remove leftover temp dirs from previous crashed runs. */
export async function sweepStaleTempDirs(maxAgeMs: number): Promise<void> {
  try {
    const { readdir, stat } = await import("node:fs/promises");
    const root = path.resolve(config.tempDir);
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    const cutoff = Date.now() - maxAgeMs;
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith("req-")) continue;
      const full = path.join(root, entry.name);
      const info = await stat(full).catch(() => null);
      if (info && info.mtimeMs < cutoff) {
        await removeTempDir(full);
        logger.info({ dir: entry.name }, "stale temp directory removed");
      }
    }
  } catch (err) {
    logger.warn({ err }, "stale temp sweep failed");
  }
}

/**
 * Generate a safe, unique file name for a ZIP entry.
 * Collisions get a numeric suffix rather than overwriting.
 */
export function uniqueFileName(
  desired: string,
  taken: ReadonlySet<string>,
): string {
  if (!taken.has(desired)) return desired;
  const dotIndex = desired.lastIndexOf(".");
  const stem = dotIndex > 0 ? desired.slice(0, dotIndex) : desired;
  const ext = dotIndex > 0 ? desired.slice(dotIndex) : "";
  let counter = 2;
  // Bounded loop: counter suffix will always be unique in practice.
  while (taken.has(`${stem}_${counter}${ext}`)) counter += 1;
  return `${stem}_${counter}${ext}`;
}
