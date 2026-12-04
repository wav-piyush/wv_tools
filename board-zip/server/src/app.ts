import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type Express } from "express";
import { rateLimit } from "express-rate-limit";
import { errorHandler, notFoundHandler } from "./errors/error-handler.js";
import { requestIdMiddleware } from "./utils/request-id.util.js";
import { corsMiddleware } from "./utils/cors.util.js";
import { securityHeaders } from "./utils/security-headers.util.js";
import { clientRateLimitKey } from "./utils/client-ip.util.js";
import { createBoardRoutes } from "./routes/board.routes.js";
import { createDownloadRoutes } from "./routes/download.routes.js";
import { config } from "./config/env.js";
import type { PinterestService } from "./types/pinterest.types.js";
import type { SelectionRegistry } from "./services/selection.registry.js";
import type { MediaDownloader } from "./services/download.service.js";

export interface AppDeps {
  pinterestService?: PinterestService;
  registry?: SelectionRegistry;
  downloadService?: MediaDownloader;
}

/** Rate limits are per-IP and process-local (documented in README). */
const extractLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: clientRateLimitKey,
  handler: (_req, res) => {
    res.status(429).json({
      success: false,
      error: { code: "RATE_LIMITED", message: "Too many requests. Please try again later." },
    });
  },
});

const downloadLimiter = rateLimit({
  windowMs: 60_000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: clientRateLimitKey,
  handler: (_req, res) => {
    res.status(429).json({
      success: false,
      error: { code: "RATE_LIMITED", message: "Too many requests. Please try again later." },
    });
  },
});

export function createApp(deps: AppDeps = {}): Express {
  const app = express();

  // Behind Cloudflare + Render's router; needed so req.ip / req.protocol
  // reflect the client (X-Forwarded-*) instead of the proxy's address.
  app.set("trust proxy", 1);

  app.disable("x-powered-by");
  app.use(requestIdMiddleware);
  app.use(securityHeaders);
  app.use(corsMiddleware);
  app.use(express.json({ limit: "16kb" }));

  app.get("/api/health", (_req, res) => {
    res.status(200).json({ success: true, data: { status: "ok" } });
  });

  app.use("/api/board", extractLimiter, createBoardRoutes(deps));
  app.use("/api/board", downloadLimiter, createDownloadRoutes(deps));

  serveFrontendIfBuilt(app);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

/**
 * In production the same Express process also serves the built React app,
 * so a single container exposes the UI and the API on one port. Skipped
 * outside production and when the frontend build is absent (local dev,
 * tests, backend-only deploys) — API behaviour is unchanged either way.
 */
function serveFrontendIfBuilt(app: Express): void {
  if (!config.isProduction) return;

  // Works both from src/ (tsx) and dist/ (compiled) — same depth either way.
  const frontendDist = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../frontend/dist",
  );
  const indexHtml = path.join(frontendDist, "index.html");
  if (!fs.existsSync(indexHtml)) return;

  app.use(express.static(frontendDist));

  // SPA fallback for client routes; unknown /api paths keep returning JSON 404.
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api")) return next();
    res.sendFile(indexHtml);
  });
}
