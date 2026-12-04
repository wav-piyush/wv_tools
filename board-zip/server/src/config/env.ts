import { config as loadDotenv } from "dotenv";
import { z } from "zod";

loadDotenv();

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  TEMP_DIR: z.string().min(1).default("./temp"),
  MAX_PINS_PER_BOARD: z.coerce.number().int().min(1).max(10000).default(200),
  MAX_SELECTED_PINS: z.coerce.number().int().min(1).max(5000).default(100),
  MAX_FILE_SIZE_MB: z.coerce.number().min(1).max(1024).default(50),
  MAX_TOTAL_DOWNLOAD_MB: z.coerce.number().min(1).max(5000).default(500),
  DOWNLOAD_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(3),
  REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(15000),
  SELECTION_TTL_MS: z.coerce.number().int().min(10000).max(86400000).default(900000),
  /**
   * Optional Pinterest API v5 access token. When set (and provider is
   * "auto"), full-board extraction is used; without it the RSS feed
   * (~latest 25 pins) is the only source. Never logged or returned.
   */
  PINTEREST_ACCESS_TOKEN: z.string().trim().default(""),
  /** Extraction mode: auto picks api5 when a token is configured, else rss. */
  PINTEREST_PROVIDER: z.enum(["auto", "api5", "rss"]).default("auto"),
  /**
   * Comma-separated browser origins allowed to call the API cross-origin
   * (CORS). Needed when the React dev server (or a separately hosted
   * frontend) runs on a different origin than this API.
   */
  CORS_ORIGIN: z
    .string()
    .default(
      "http://localhost:5173,http://127.0.0.1:5173,https://board-zip.vercel.app,https://board-zipp.vercel.app",
    ),
});

export type Env = z.infer<typeof envSchema>;

function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return result.data;
}

const env = parseEnv(process.env);

export const config = {
  port: env.PORT,
  nodeEnv: env.NODE_ENV,
  isProduction: env.NODE_ENV === "production",
  tempDir: env.TEMP_DIR,
  maxPinsPerBoard: env.MAX_PINS_PER_BOARD,
  maxSelectedPins: env.MAX_SELECTED_PINS,
  maxFileSizeBytes: env.MAX_FILE_SIZE_MB * 1024 * 1024,
  maxTotalDownloadBytes: env.MAX_TOTAL_DOWNLOAD_MB * 1024 * 1024,
  downloadConcurrency: env.DOWNLOAD_CONCURRENCY,
  requestTimeoutMs: env.REQUEST_TIMEOUT_MS,
  selectionTtlMs: env.SELECTION_TTL_MS,
  pinterestAccessToken: env.PINTEREST_ACCESS_TOKEN,
  pinterestProvider: env.PINTEREST_PROVIDER,
  /** Allowed browser origins for cross-origin (CORS) requests. */
  corsOrigins: env.CORS_ORIGIN.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  /** Upper bound on concurrent in-memory selections. */
  maxSelections: 50,
} as const;
