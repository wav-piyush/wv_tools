import dotenv from "dotenv";
import { z } from "zod";

// Load .env as early as possible (this module is imported first by server.ts).
dotenv.config();

/**
 * Zod schema for all environment variables.
 *
 * - Credentials are required and must be non-empty strings.
 * - WHATSAPP_BUSINESS_ACCOUNT_ID is optional (not needed for the initial version).
 * - PORT defaults to 3000 when not provided.
 */

/**
 * Required non-empty string variable with a clear error message when it is
 * missing from the environment or left empty in .env.
 */
const requiredString = (name: string) =>
  z.string({ error: `${name} is required` }).min(1, `${name} is required`);

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),

  WHATSAPP_VERIFY_TOKEN: requiredString("WHATSAPP_VERIFY_TOKEN"),

  WHATSAPP_ACCESS_TOKEN: requiredString("WHATSAPP_ACCESS_TOKEN"),

  WHATSAPP_PHONE_NUMBER_ID: requiredString("WHATSAPP_PHONE_NUMBER_ID"),

  // Empty string in .env counts as "not set" (the variable is optional).
  WHATSAPP_BUSINESS_ACCOUNT_ID: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().min(1).optional()
  ),

  WHATSAPP_API_VERSION: requiredString("WHATSAPP_API_VERSION").transform((value) =>
    value.trim().replace(/^\/+|\/+$/g, "")
  ),

  META_APP_SECRET: requiredString("META_APP_SECRET"),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Validates process.env against the schema.
 * On failure, prints every problem in one clear message and exits the process.
 */
function loadEnv(): Env {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    console.error("❌ Invalid environment configuration:");
    for (const issue of result.error.issues) {
      console.error(`   - ${issue.path.join(".")}: ${issue.message}`);
    }
    console.error("\nCopy .env.example to .env and fill in the required values.");
    process.exit(1);
  }

  return result.data;
}

export const env: Env = loadEnv();
