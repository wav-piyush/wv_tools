import type { NextFunction, Request, Response } from "express";
import { config } from "../config/env.js";

const allowedOrigins = new Set(config.corsOrigins);

/**
 * Minimal CORS support so the React app can call this API from a different
 * origin (Vite dev server on :5173, or a separately hosted frontend).
 *
 * - Allowed origins get `Access-Control-Allow-Origin` on every response.
 * - Preflight `OPTIONS` is answered here with 204 before any route (or rate
 *   limiter) sees it, so preflights never consume the rate limit.
 * - Same-origin traffic (Docker image, curl, tests) has no Origin header and
 *   passes through untouched.
 */
export function corsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;

  if (origin !== undefined && allowedOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Max-Age", "86400");
  }

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  next();
}
