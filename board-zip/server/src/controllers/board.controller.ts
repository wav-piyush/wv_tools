import type { Request, Response } from "express";
import { extractBoardSchema } from "../schemas/board.schema.js";
import type { PinterestService } from "../types/pinterest.types.js";
import type { SelectionRegistry } from "../services/selection.registry.js";
import { validateBoardUrl } from "../utils/url.util.js";
import { logger } from "../utils/logger.util.js";

export interface BoardControllerDeps {
  pinterestService: PinterestService;
  registry: SelectionRegistry;
}

export function createBoardController(deps: BoardControllerDeps) {
  return {
    async extract(req: Request, res: Response): Promise<void> {
      const body = extractBoardSchema.parse(req.body);
      const validated = validateBoardUrl(body.boardUrl);

      logger.info(
        { reqId: req.requestId, boardUrl: validated.canonicalUrl },
        "board extraction requested",
      );

      const board = await deps.pinterestService.extractBoard(validated.canonicalUrl);
      const selection = deps.registry.create(board);

      res.status(200).json({
        success: true,
        data: {
          selectionId: selection.id,
          boardUrl: board.boardUrl,
          provider: board.provider,
          ...(board.boardName !== undefined ? { boardName: board.boardName } : {}),
          ...(board.totalPins !== undefined ? { totalPins: board.totalPins } : {}),
          pins: board.pins,
          pagination: board.pagination ?? { hasMore: false },
        },
      });

      logger.info(
        { reqId: req.requestId, pins: board.pins.length, selectionId: selection.id },
        "board extraction completed",
      );
    },
  };
}
