import { Router } from "express";
import { createBoardController } from "../controllers/board.controller.js";
import { defaultPinterestService } from "../services/pinterest-provider.js";
import { selectionRegistry as defaultRegistry } from "../services/selection.registry.js";
import type { AppDeps } from "../app.js";

export function createBoardRoutes(deps: AppDeps = {}): Router {
  const router = Router();
  const controller = createBoardController({
    pinterestService: deps.pinterestService ?? defaultPinterestService,
    registry: deps.registry ?? defaultRegistry,
  });

  router.post("/extract", (req, res, next) => {
    controller.extract(req, res).catch(next);
  });

  return router;
}
