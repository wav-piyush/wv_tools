import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    restoreMocks: true,
    clearMocks: true,
    env: {
      NODE_ENV: "test",
      TEMP_DIR: "./temp",
      // Small limits keep size-bound tests fast and deterministic.
      MAX_FILE_SIZE_MB: "1",
      MAX_TOTAL_DOWNLOAD_MB: "3",
    },
  },
});
