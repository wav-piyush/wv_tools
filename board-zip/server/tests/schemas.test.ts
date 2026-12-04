import { describe, expect, it } from "vitest";
import { downloadSchema } from "../src/schemas/download.schema.js";
import { extractBoardSchema } from "../src/schemas/board.schema.js";

describe("extractBoardSchema", () => {
  it("accepts a valid body", () => {
    const result = extractBoardSchema.safeParse({
      boardUrl: "https://www.pinterest.com/user/board/",
    });
    expect(result.success).toBe(true);
  });

  it("rejects a missing boardUrl", () => {
    expect(extractBoardSchema.safeParse({}).success).toBe(false);
  });

  it("rejects a non-string boardUrl", () => {
    expect(extractBoardSchema.safeParse({ boardUrl: 42 }).success).toBe(false);
  });

  it("rejects an empty boardUrl", () => {
    expect(extractBoardSchema.safeParse({ boardUrl: "" }).success).toBe(false);
  });

  it("rejects unknown extra fields", () => {
    expect(
      extractBoardSchema.safeParse({ boardUrl: "https://x/", extra: true }).success,
    ).toBe(false);
  });
});

describe("downloadSchema", () => {
  const validId = "3f1a2b4c-5d6e-4f70-8192-a3b4c5d6e7f8";

  it("accepts a valid body", () => {
    const result = downloadSchema.safeParse({
      selectionId: validId,
      pinIds: ["pin_1", "pin_2"],
    });
    expect(result.success).toBe(true);
  });

  it("rejects a malformed selectionId", () => {
    expect(
      downloadSchema.safeParse({ selectionId: "not-a-uuid", pinIds: ["a"] }).success,
    ).toBe(false);
  });

  it("rejects an empty pinIds array", () => {
    expect(downloadSchema.safeParse({ selectionId: validId, pinIds: [] }).success).toBe(false);
  });

  it("rejects non-string pin ids", () => {
    expect(
      downloadSchema.safeParse({ selectionId: validId, pinIds: [1, 2] }).success,
    ).toBe(false);
  });

  it("rejects unknown extra fields", () => {
    expect(
      downloadSchema.safeParse({
        selectionId: validId,
        pinIds: ["a"],
        mediaUrls: ["https://evil.com/x.jpg"],
      }).success,
    ).toBe(false);
  });
});
