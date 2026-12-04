import path from "node:path";
import type { Request, Response } from "express";
import { config } from "../config/env.js";
import { errors } from "../errors/app-error.js";
import type { MediaDownloader } from "../services/download.service.js";
import type { SelectionRegistry } from "../services/selection.registry.js";
import type { DownloadAttemptResult, DownloadedFile, ZipManifest } from "../types/download.types.js";
import { downloadSchema } from "../schemas/download.schema.js";
import { createRequestTempDir, extensionForContentType, removeTempDir } from "../utils/file.util.js";
import { streamZip, ZipStreamInterruptedError, type ZipFileEntry } from "../utils/zip.util.js";
import { logger } from "../utils/logger.util.js";

export interface DownloadControllerDeps {
  registry: SelectionRegistry;
  downloadService: MediaDownloader;
}

const ZIP_FILE_NAME = "pinterest-board.zip";

export function createDownloadController(deps: DownloadControllerDeps) {
  return {
    async download(req: Request, res: Response): Promise<void> {
      const body = downloadSchema.parse(req.body);
      const pinIds = [...new Set(body.pinIds)];

      if (pinIds.length > config.maxSelectedPins) {
        throw errors.maxSelectedPinsExceeded(
          `At most ${config.maxSelectedPins} pins may be selected per download.`,
        );
      }

      const lookup = deps.registry.lookup(body.selectionId);
      if (lookup.status === "missing") throw errors.selectionNotFound();
      if (lookup.status === "expired") throw errors.selectionExpired();
      const record = lookup.record;

      const unknownCount = pinIds.filter((id) => !record.pins.has(id)).length;
      if (unknownCount > 0) {
        throw errors.unknownPinIds(
          `${unknownCount} of the requested pins do not belong to this selection.`,
        );
      }

      const refs = pinIds.map((id) => record.pins.get(id)!);

      // Abort in-flight downloads if the client goes away.
      const abort = new AbortController();
      const onClientClose = (): void => {
        if (!res.writableFinished) abort.abort();
      };
      res.on("close", onClientClose);

      const tempDir = await createRequestTempDir(req.requestId);
      try {
        logger.info(
          { reqId: req.requestId, pins: refs.length, selectionId: record.id },
          "download requested",
        );

        const outcomes = await deps.downloadService.downloadMany(refs, tempDir, abort.signal);
        if (abort.signal.aborted) {
          logger.info({ reqId: req.requestId }, "client disconnected during download phase");
          return;
        }

        const files: ZipFileEntry[] = [];
        const failures: ZipManifest["failures"] = [];
        const attempts: DownloadAttemptResult[] = [];
        const counters: Record<string, number> = { image: 0, video: 0 };

        for (const outcome of outcomes) {
          if (!outcome.ok) {
            failures.push({ pinId: outcome.pinId, errorCode: outcome.code });
            attempts.push({ pinId: outcome.pinId, status: "failed", errorCode: outcome.code });
            continue;
          }
          const ref = record.pins.get(outcome.pinId);
          if (!ref) continue;
          counters[ref.type] = (counters[ref.type] ?? 0) + 1;
          const ext = path.extname(outcome.tempPath).slice(1) || extensionForContentType(outcome.contentType) || "bin";
          const fileName = `${ref.type}_${String(counters[ref.type]).padStart(3, "0")}.${ext}`;
          files.push({ tempPath: outcome.tempPath, fileName });
          attempts.push({ pinId: outcome.pinId, status: "downloaded", fileName });
        }

        if (files.length === 0) {
          throw errors.mediaDownloadFailed("None of the selected media files could be downloaded.");
        }

        const manifest: ZipManifest = {
          generatedAt: new Date().toISOString(),
          totalRequested: refs.length,
          downloaded: files.length,
          failed: failures.length,
          failures,
        };

        res.status(200);
        res.setHeader("Content-Type", "application/zip");
        res.setHeader("Content-Disposition", `attachment; filename="${ZIP_FILE_NAME}"`);
        res.setHeader("Cache-Control", "no-store");

        const { completed } = streamZip(res, record.zipFolderName, files, manifest);
        try {
          await completed;
        } catch (err) {
          if (err instanceof ZipStreamInterruptedError) {
            logger.info({ reqId: req.requestId }, "client disconnected during zip streaming");
            res.destroy();
            return;
          }
          logger.error({ err, reqId: req.requestId }, "zip streaming failed");
          res.destroy();
          throw errors.zipGenerationFailed();
        }

        logger.info(
          {
            reqId: req.requestId,
            downloaded: files.length,
            failed: failures.length,
            attempts,
          },
          "download completed",
        );
      } finally {
        res.off("close", onClientClose);
        await removeTempDir(tempDir);
      }
    },
  };
}
