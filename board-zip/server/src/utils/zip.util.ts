import { createReadStream } from "node:fs";
import { ZipArchive, type Archiver } from "archiver";
import type { ZipManifest } from "../types/download.types.js";
import { uniqueFileName } from "./file.util.js";
import { logger } from "./logger.util.js";

export interface ZipFileEntry {
  tempPath: string;
  /** File name inside the ZIP folder (without folder prefix). */
  fileName: string;
}

export class ZipStreamInterruptedError extends Error {
  constructor() {
    super("ZIP stream interrupted");
    this.name = "ZipStreamInterruptedError";
  }
}

export interface ZipStreamHandle {
  archive: Archiver;
  /** Resolves when the archive has been fully written; rejects on failure or client disconnect. */
  completed: Promise<void>;
}

/**
 * Stream a ZIP archive to a writable destination (the HTTP response).
 * Files are read from disk incrementally — the archive is never buffered
 * in memory. The manifest (including any per-pin failures) is written as
 * `manifest.json` at the archive root.
 */
export function streamZip(
  destination: NodeJS.WritableStream & { destroyed?: boolean },
  folderName: string,
  files: readonly ZipFileEntry[],
  manifest: ZipManifest,
): ZipStreamHandle {
  const archive = new ZipArchive({ zlib: { level: 6 } });
  const taken = new Set<string>();

  const completed = new Promise<void>((resolve, reject) => {
    let settled = false;
    const settle = (err?: Error): void => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve();
    };

    archive.on("error", (err) => {
      logger.error({ err }, "zip archive error");
      settle(err);
    });
    archive.on("warning", (err) => {
      logger.warn({ err }, "zip archive warning");
    });

    destination.on("close", () => {
      // Client disconnected (or response closed) before we finished.
      if (!settled) {
        archive.destroy();
        settle(new ZipStreamInterruptedError());
      }
    });

    archive.pipe(destination);

    for (const file of files) {
      const safeName = uniqueFileName(file.fileName, taken);
      taken.add(safeName);
      const entryStream = createReadStream(file.tempPath);
      // Archiver does not forward errors from caller-provided streams;
      // route them to the archive's error channel ourselves.
      entryStream.on("error", (err) => {
        logger.error({ err, entry: safeName }, "failed reading zip entry");
        archive.emit("error", err);
      });
      archive.append(entryStream, { name: `${folderName}/${safeName}` });
    }

    archive.append(Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"), {
      name: "manifest.json",
    });

    archive.finalize().catch((err: unknown) => {
      settle(err instanceof Error ? err : new Error("failed to finalize archive"));
    });

    destination.on("finish", () => settle());
    destination.on("end", () => settle());
  });

  return { archive, completed };
}
