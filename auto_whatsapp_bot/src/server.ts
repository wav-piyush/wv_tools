import express, { NextFunction, Request, Response } from "express";
import { env } from "./config/env";
import { webhookRouter } from "./routes/webhook.routes";

const app = express();

// Trust the first proxy hop so req.ip / protocol are correct behind Render's proxy.
app.set("trust proxy", 1);

// Parse JSON bodies while preserving the ORIGINAL raw bytes for HMAC signature
// verification (see webhook.routes.ts). Without this verify callback, checking
// JSON.stringify(req.body) would be wrong.
app.use(
  express.json({
    limit: "1mb",
    verify: (req, _res, buf) => {
      // The verify callback types req as http.IncomingMessage, so cast to the
      // Express Request that carries the rawBody augmentation from whatsapp.types.ts.
      (req as unknown as Request).rawBody = buf;
    },
  })
);

// Basic health check — also used by Render for health checks.
app.get("/health", (_req, res) => {
  res.status(200).json({ status: "ok", service: "whatsapp-bot" });
});

// Webhook routes (GET verification + POST events).
app.use(webhookRouter);

// Unknown routes.
app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// Global error handler — keeps the process alive on unexpected errors.
// Body-parser failures (malformed JSON, payload too large) are client errors
// and get a 400/413 instead of a generic 500.
app.use(
  (error: Error & { type?: string; status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    if (error.type === "entity.parse.failed") {
      console.warn("[server] Rejected request: invalid JSON body");
      res.status(400).json({ error: "Invalid JSON body" });
      return;
    }
    if (typeof error.status === "number" && error.status >= 400 && error.status < 500) {
      console.warn(`[server] Rejected request: ${error.message}`);
      res.status(error.status).json({ error: "Bad request" });
      return;
    }
    console.error("[server] Unhandled error:", error.message);
    res.status(500).json({ error: "Internal server error" });
  }
);

const server = app.listen(env.PORT, "0.0.0.0", () => {
  console.log(`[server] WhatsApp bot server listening on http://0.0.0.0:${env.PORT}`);
  console.log(`[server] Health check: http://0.0.0.0:${env.PORT}/health`);
});

// Handle listen errors (e.g. port already in use) with a clear message
// instead of an unhandled 'error' event stack trace.
server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    console.error(`[server] Port ${env.PORT} is already in use. Free the port or set PORT to another value.`);
  } else {
    console.error("[server] Failed to start:", error.message);
  }
  process.exit(1);
});
