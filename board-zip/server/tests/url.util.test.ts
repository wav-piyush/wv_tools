import { describe, expect, it } from "vitest";
import { AppError } from "../src/errors/app-error.js";
import { validateBoardUrl } from "../src/utils/url.util.js";

function expectAppError(fn: () => unknown, code: string): AppError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(code);
    return err as AppError;
  }
  throw new Error(`Expected AppError(${code}) but nothing was thrown`);
}

describe("validateBoardUrl", () => {
  it("accepts a canonical board URL", () => {
    const result = validateBoardUrl("https://www.pinterest.com/username/board-name/");
    expect(result.canonicalUrl).toBe("https://www.pinterest.com/username/board-name");
    expect(result.feedUrl).toBe("https://www.pinterest.com/username/board-name.rss");
    expect(result.username).toBe("username");
    expect(result.boardSlug).toBe("board-name");
  });

  it("accepts a board URL without trailing slash", () => {
    const result = validateBoardUrl("https://www.pinterest.com/username/board-name");
    expect(result.canonicalUrl).toBe("https://www.pinterest.com/username/board-name");
  });

  it("accepts scheme-less input and normalizes to https", () => {
    const result = validateBoardUrl("pinterest.com/username/board-name");
    expect(result.canonicalUrl).toBe("https://www.pinterest.com/username/board-name");
  });

  it("accepts http and normalizes to https", () => {
    const result = validateBoardUrl("http://www.pinterest.com/username/board-name");
    expect(result.canonicalUrl).toBe("https://www.pinterest.com/username/board-name");
  });

  it("canonicalizes regional Pinterest hosts to www.pinterest.com", () => {
    const result = validateBoardUrl("https://www.pinterest.co.uk/username/board-name/");
    expect(result.hostname).toBe("www.pinterest.com");
    expect(result.feedUrl).toBe("https://www.pinterest.com/username/board-name.rss");
  });

  it("accepts regional subdomain hosts", () => {
    const result = validateBoardUrl("https://uk.pinterest.com/username/board-name");
    expect(result.hostname).toBe("www.pinterest.com");
  });

  it("strips query strings and fragments", () => {
    const result = validateBoardUrl(
      "https://www.pinterest.com/username/board-name/?utm_source=share&ref=1#section",
    );
    expect(result.feedUrl).toBe("https://www.pinterest.com/username/board-name.rss");
  });

  it("rejects malformed URLs", () => {
    expectAppError(() => validateBoardUrl("not a url at all"), "INVALID_BOARD_URL");
    expectAppError(() => validateBoardUrl(""), "INVALID_BOARD_URL");
    expectAppError(() => validateBoardUrl("   "), "INVALID_BOARD_URL");
    expectAppError(() => validateBoardUrl("https://"), "INVALID_BOARD_URL");
  });

  it("rejects unrelated hostnames", () => {
    expectAppError(
      () => validateBoardUrl("https://evilpinterest.com/username/board-name"),
      "UNSUPPORTED_BOARD_URL",
    );
    expectAppError(
      () => validateBoardUrl("https://www.pinterest.com.evil.com/username/board-name"),
      "UNSUPPORTED_BOARD_URL",
    );
    expectAppError(
      () => validateBoardUrl("https://example.com/username/board-name"),
      "UNSUPPORTED_BOARD_URL",
    );
    expectAppError(
      () => validateBoardUrl("https://notpinterest.com/username/board-name"),
      "UNSUPPORTED_BOARD_URL",
    );
  });

  it("rejects lookalike hosts using userinfo tricks", () => {
    expectAppError(
      () => validateBoardUrl("https://www.pinterest.com@evil.com/username/board-name"),
      "UNSUPPORTED_BOARD_URL",
    );
  });

  it("rejects non-http protocols", () => {
    expectAppError(() => validateBoardUrl("ftp://www.pinterest.com/a/b"), "UNSUPPORTED_BOARD_URL");
    expectAppError(() => validateBoardUrl("file:///etc/passwd"), "UNSUPPORTED_BOARD_URL");
  });

  it("rejects URLs with embedded credentials", () => {
    expectAppError(
      () => validateBoardUrl("https://user:pass@www.pinterest.com/username/board-name"),
      "UNSUPPORTED_BOARD_URL",
    );
  });

  it("rejects URLs with custom ports", () => {
    expectAppError(
      () => validateBoardUrl("https://www.pinterest.com:8443/username/board-name"),
      "UNSUPPORTED_BOARD_URL",
    );
  });

  it("rejects unsupported Pinterest URL types", () => {
    // Pin URL
    expectAppError(
      () => validateBoardUrl("https://www.pinterest.com/pin/123456789012345678/"),
      "UNSUPPORTED_BOARD_URL",
    );
    // Profile-only URL
    expectAppError(
      () => validateBoardUrl("https://www.pinterest.com/username/"),
      "UNSUPPORTED_BOARD_URL",
    );
    // Too many segments
    expectAppError(
      () => validateBoardUrl("https://www.pinterest.com/a/b/c"),
      "UNSUPPORTED_BOARD_URL",
    );
    // Search URL
    expectAppError(
      () => validateBoardUrl("https://www.pinterest.com/search/pins/?q=cats"),
      "UNSUPPORTED_BOARD_URL",
    );
  });

  it("rejects invalid username or board slug characters", () => {
    expectAppError(
      () => validateBoardUrl("https://www.pinterest.com/user%20name/board-name"),
      "UNSUPPORTED_BOARD_URL",
    );
    expectAppError(
      () => validateBoardUrl("https://www.pinterest.com/username/board..name"),
      "UNSUPPORTED_BOARD_URL",
    );
  });

  it("never returns a feed URL on an unapproved host", () => {
    const result = validateBoardUrl("https://de.pinterest.com/some/board");
    expect(new URL(result.feedUrl).hostname).toBe("www.pinterest.com");
  });
});
