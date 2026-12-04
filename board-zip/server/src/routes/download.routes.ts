import { Router } from "express";
import { createDownloadController } from "../controllers/download.controller.js";
import { downloadService as defaultDownloadService } from "../services/download.service.js";
import { selectionRegistry as defaultRegistry } from "../services/selection.registry.js";
import type { AppDeps } from "../app.js";

export function createDownloadRoutes(deps: AppDeps = {}): Router {
  const router = Router();
  const controller = createDownloadController({
    registry: deps.registry ?? defaultRegistry,
    downloadService: deps.downloadService ?? defaultDownloadService,
  });

  router.post("/download", (req, res, next) => {
    controller.download(req, res).catch(next);
  });

  return router;
}
