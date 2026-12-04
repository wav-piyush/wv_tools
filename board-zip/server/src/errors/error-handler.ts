import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { AppError, errors } from "./app-error.js";
import { logger } from "../utils/logger.util.js";

interface ErrorBody {
  success: false;
  error: { code: string; message: string };
}

interface BodyParserError extends Error {
  status?: number;
  statusCode?: number;
  type?: string;
}

function isBodyParserError(err: unknown): err is BodyParserError {
  if (!(err instanceof Error)) return false;
  const candidate = err as BodyParserError;
  const status = candidate.status ?? candidate.statusCode;
  return typeof status === "number" && typeof candidate.type === "string" && candidate.type.startsWith("entity.");
}

function toErrorBody(error: AppError): ErrorBody {
  return {
    success: false,
    error: {
      code: error.code,
      message: error.expose ? error.message : "An unexpected error occurred.",
    },
  };
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    // Response already streaming (e.g. ZIP in progress): nothing sensible to send.
    next(err);
    return;
  }

  let appError: AppError;
  if (err instanceof AppError) {
    appError = err;
  } else if (err instanceof ZodError) {
    appError = errors.invalidRequest("The request body failed validation.");
  } else if (isBodyParserError(err)) {
    const status = err.status ?? err.statusCode ?? 400;
    appError =
      status === 413
        ? new AppError("INVALID_REQUEST", "The request body is too large.", 413)
        : errors.invalidRequest("The request body could not be parsed as JSON.");
  } else {
    appError = errors.internal();
  }

  if (appError.httpStatus >= 500) {
    logger.error(
      { err, reqId: req.requestId, code: appError.code },
      "request failed",
    );
  } else {
    logger.warn(
      { reqId: req.requestId, code: appError.code, message: appError.message },
      "request rejected",
    );
  }

  res.status(appError.httpStatus).json(toErrorBody(appError));
}

export function notFoundHandler(req: Request, res: Response): void {
  const error = errors.notFound();
  res.status(error.httpStatus).json(toErrorBody(error));
}
