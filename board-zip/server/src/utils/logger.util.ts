import pino from "pino";
import { config } from "../config/env.js";

export const logger = pino({
  level: config.nodeEnv === "test" ? "silent" : config.nodeEnv === "production" ? "info" : "debug",
  base: { service: "batch-board" },
  timestamp: pino.stdTimeFunctions.isoTime,
});
