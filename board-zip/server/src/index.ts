import { createApp } from "./app.js";
import { config } from "./config/env.js";
import { logger } from "./utils/logger.util.js";
import { sweepStaleTempDirs } from "./utils/file.util.js";

const STALE_TEMP_MAX_AGE_MS = 60 * 60 * 1000; // 1 hour

const app = createApp();

// Remove temp dirs left behind by a previous crash before serving traffic.
await sweepStaleTempDirs(STALE_TEMP_MAX_AGE_MS);

const server = app.listen(config.port, () => {
  logger.info({ port: config.port, env: config.nodeEnv }, "server listening");
});

function shutdown(signal: string): void {
  logger.info({ signal }, "shutting down");
  server.close(() => {
    logger.info("server closed");
    process.exit(0);
  });
  // Force-exit if connections refuse to drain.
  setTimeout(() => {
    logger.warn("forced shutdown after timeout");
    process.exit(1);
  }, 10_000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
