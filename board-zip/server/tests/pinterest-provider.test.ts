import { describe, expect, it, vi } from "vitest";
import {
  createPinterestService,
  FallbackPinterestService,
} from "../src/services/pinterest-provider.js";
import { RssPinterestService } from "../src/services/pinterest.service.js";
import { Api5PinterestService } from "../src/services/pinterest-api5.service.js";
import { errors } from "../src/errors/app-error.js";
import type { ExtractedBoard, PinterestService } from "../src/types/pinterest.types.js";

const BOARD_URL = "https://www.pinterest.com/testuser/test-board";

function board(provider: "rss" | "api5"): ExtractedBoard {
  return {
    boardUrl: BOARD_URL,
    provider,
    pins: [
      {
        id: "1",
        type: "image",
        mediaUrl: `https://i.pinimg.com/originals/aa/1-${provider}.jpg`,
      },
    ],
    pagination: { hasMore: false },
  };
}

function stubService(result: ExtractedBoard): PinterestService {
  return { extractBoard: vi.fn(async () => result) };
}

describe("createPinterestService", () => {
  it("uses the RSS provider when explicitly configured", () => {
    const service = createPinterestService({ provider: "rss", accessToken: "ignored-token" });
    expect(service).toBeInstanceOf(RssPinterestService);
  });

  it("uses RSS in auto mode when no token is configured", () => {
    const service = createPinterestService({ provider: "auto", accessToken: "" });
    expect(service).toBeInstanceOf(RssPinterestService);
  });

  it("uses the strict API provider when explicitly configured with a token", () => {
    const service = createPinterestService({ provider: "api5", accessToken: "tok" });
    expect(service).toBeInstanceOf(Api5PinterestService);
  });

  it("wraps API + RSS fallback in auto mode when a token is configured", () => {
    const service = createPinterestService({ provider: "auto", accessToken: "tok" });
    expect(service).toBeInstanceOf(FallbackPinterestService);
  });

  it("fails fast when api5 is requested without a token", () => {
    expect(() => createPinterestService({ provider: "api5", accessToken: "" })).toThrow(
      /PINTEREST_ACCESS_TOKEN/,
    );
  });
});

describe("FallbackPinterestService", () => {
  const fallback = () => stubService(board("rss"));

  it("returns the primary result when it succeeds", async () => {
    const primary = stubService(board("api5"));
    const service = new FallbackPinterestService(primary, fallback());

    const result = await service.extractBoard(BOARD_URL);

    expect(result.provider).toBe("api5");
  });

  it("degrades to RSS on provider-side errors and reports provider rss", async () => {
    const primary: PinterestService = {
      extractBoard: vi.fn(async () => {
        throw errors.authFailed("Pinterest rejected the configured access token.");
      }),
    };
    const fb = fallback();
    const service = new FallbackPinterestService(primary, fb);

    const result = await service.extractBoard(BOARD_URL);

    expect(result.provider).toBe("rss");
    expect(fb.extractBoard).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["AUTH_FAILED", errors.authFailed()],
    ["BOARD_NOT_FOUND", errors.boardNotFound()],
    ["BOARD_UNAVAILABLE", errors.boardUnavailable()],
    ["EXTRACTION_UNAVAILABLE", errors.extractionUnavailable()],
    ["RATE_LIMITED", errors.rateLimited()],
  ])("falls back after %s", async (_label, error) => {
    const primary: PinterestService = {
      extractBoard: vi.fn(async () => {
        throw error;
      }),
    };
    const result = await new FallbackPinterestService(primary, fallback()).extractBoard(
      BOARD_URL,
    );
    expect(result.provider).toBe("rss");
  });

  it("does not fall back on client errors", async () => {
    const primary: PinterestService = {
      extractBoard: vi.fn(async () => {
        throw errors.unsupportedBoardUrl();
      }),
    };
    const fb = fallback();
    const service = new FallbackPinterestService(primary, fb);

    await expect(service.extractBoard(BOARD_URL)).rejects.toMatchObject({
      code: "UNSUPPORTED_BOARD_URL",
    });
    expect(fb.extractBoard).not.toHaveBeenCalled();
  });

  it("does not fall back when the board is genuinely empty", async () => {
    const primary: PinterestService = {
      extractBoard: vi.fn(async () => {
        throw errors.emptyBoard();
      }),
    };
    const fb = fallback();
    const service = new FallbackPinterestService(primary, fb);

    await expect(service.extractBoard(BOARD_URL)).rejects.toMatchObject({
      code: "EMPTY_BOARD",
    });
    expect(fb.extractBoard).not.toHaveBeenCalled();
  });

  it("surfaces unexpected non-AppError bugs instead of masking them", async () => {
    const primary: PinterestService = {
      extractBoard: vi.fn(async () => {
        throw new TypeError("unexpected bug");
      }),
    };
    const fb = fallback();
    const service = new FallbackPinterestService(primary, fb);

    await expect(service.extractBoard(BOARD_URL)).rejects.toBeInstanceOf(TypeError);
    expect(fb.extractBoard).not.toHaveBeenCalled();
  });
});
