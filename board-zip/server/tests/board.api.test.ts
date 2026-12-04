import { describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { createApp } from "../src/app.js";
import { errors } from "../src/errors/app-error.js";
import { SelectionRegistry } from "../src/services/selection.registry.js";
import type { ExtractedBoard, PinterestService } from "../src/types/pinterest.types.js";

const VALID_URL = "https://www.pinterest.com/testuser/test-board";

function sampleBoard(): ExtractedBoard {
  return {
    boardUrl: "https://www.pinterest.com/testuser/test-board",
    provider: "rss",
    boardName: "Funny Images",
    pins: [
      {
        id: "pin_123",
        type: "image",
        mediaUrl: "https://i.pinimg.com/originals/aa/bb/cc/pin_123.jpg",
        thumbnailUrl: "https://i.pinimg.com/236x/aa/bb/cc/pin_123.jpg",
        title: "Example image",
      },
      {
        id: "pin_456",
        type: "image",
        mediaUrl: "https://i.pinimg.com/originals/dd/ee/ff/pin_456.jpg",
        thumbnailUrl: "https://i.pinimg.com/236x/dd/ee/ff/pin_456.jpg",
      },
    ],
    pagination: { hasMore: false },
  };
}

function appWithService(service: PinterestService): { app: Express; registry: SelectionRegistry } {
  const registry = new SelectionRegistry();
  const app = createApp({ pinterestService: service, registry });
  return { app, registry };
}

describe("POST /api/board/extract", () => {
  it("returns normalized pins and a selection id", async () => {
    const service: PinterestService = { extractBoard: async () => sampleBoard() };
    const { app } = appWithService(service);

    const res = await request(app).post("/api/board/extract").send({ boardUrl: VALID_URL });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.boardUrl).toBe("https://www.pinterest.com/testuser/test-board");
    expect(res.body.data.boardName).toBe("Funny Images");
    expect(res.body.data.selectionId).toEqual(expect.any(String));
    expect(res.body.data.pins).toHaveLength(2);
    expect(res.body.data.pins[0]).toEqual({
      id: "pin_123",
      type: "image",
      mediaUrl: "https://i.pinimg.com/originals/aa/bb/cc/pin_123.jpg",
      thumbnailUrl: "https://i.pinimg.com/236x/aa/bb/cc/pin_123.jpg",
      title: "Example image",
    });
    expect(res.body.data.pagination).toEqual({ hasMore: false });
    // The feed does not report a total; the field must be absent, not invented.
    expect(res.body.data).not.toHaveProperty("totalPins");
    // The response must always reveal which source answered.
    expect(res.body.data.provider).toBe("rss");
  });

  it("creates a registry entry bound to the extracted pins", async () => {
    const service: PinterestService = { extractBoard: async () => sampleBoard() };
    const { app, registry } = appWithService(service);

    const res = await request(app).post("/api/board/extract").send({ boardUrl: VALID_URL });
    const selectionId = res.body.data.selectionId as string;

    const record = registry.get(selectionId);
    expect(record).not.toBeNull();
    expect([...record!.pins.keys()].sort()).toEqual(["pin_123", "pin_456"]);
    expect(record!.pins.get("pin_123")?.mediaUrl).toBe(
      "https://i.pinimg.com/originals/aa/bb/cc/pin_123.jpg",
    );
  });

  it("rejects a missing boardUrl with INVALID_REQUEST", async () => {
    const service: PinterestService = { extractBoard: async () => sampleBoard() };
    const { app } = appWithService(service);

    const res = await request(app).post("/api/board/extract").send({});
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      success: false,
      error: { code: "INVALID_REQUEST", message: expect.any(String) },
    });
  });

  it("rejects a non-string boardUrl", async () => {
    const service: PinterestService = { extractBoard: async () => sampleBoard() };
    const { app } = appWithService(service);

    const res = await request(app).post("/api/board/extract").send({ boardUrl: 123 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
  });

  it("rejects unknown body fields", async () => {
    const service: PinterestService = { extractBoard: async () => sampleBoard() };
    const { app } = appWithService(service);

    const res = await request(app)
      .post("/api/board/extract")
      .send({ boardUrl: VALID_URL, mediaUrl: "https://evil.example/x.jpg" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
  });

  it("rejects malformed JSON bodies", async () => {
    const service: PinterestService = { extractBoard: async () => sampleBoard() };
    const { app } = appWithService(service);

    const res = await request(app)
      .post("/api/board/extract")
      .set("Content-Type", "application/json")
      .send("{ not json");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
  });

  it("rejects invalid Pinterest URLs with INVALID_BOARD_URL", async () => {
    const service: PinterestService = { extractBoard: async () => sampleBoard() };
    const { app } = appWithService(service);

    const res = await request(app).post("/api/board/extract").send({ boardUrl: "not a url at all" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_BOARD_URL");
  });

  it("rejects host-like strings that are not Pinterest with UNSUPPORTED_BOARD_URL", async () => {
    const service: PinterestService = { extractBoard: async () => sampleBoard() };
    const { app } = appWithService(service);

    const res = await request(app).post("/api/board/extract").send({ boardUrl: "not-a-url" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("UNSUPPORTED_BOARD_URL");
  });

  it("rejects non-Pinterest hostnames with UNSUPPORTED_BOARD_URL", async () => {
    const service: PinterestService = { extractBoard: async () => sampleBoard() };
    const { app } = appWithService(service);

    const res = await request(app)
      .post("/api/board/extract")
      .send({ boardUrl: "https://evil.example/user/board" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("UNSUPPORTED_BOARD_URL");
  });

  it("maps provider unavailability to 503 EXTRACTION_UNAVAILABLE", async () => {
    const service: PinterestService = {
      extractBoard: async () => {
        throw errors.extractionUnavailable();
      },
    };
    const { app } = appWithService(service);

    const res = await request(app).post("/api/board/extract").send({ boardUrl: VALID_URL });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("EXTRACTION_UNAVAILABLE");
  });

  it("maps an empty board to 404 EMPTY_BOARD", async () => {
    const service: PinterestService = {
      extractBoard: async () => {
        throw errors.emptyBoard();
      },
    };
    const { app } = appWithService(service);

    const res = await request(app).post("/api/board/extract").send({ boardUrl: VALID_URL });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("EMPTY_BOARD");
  });

  it("maps an inaccessible board to 404 BOARD_NOT_FOUND", async () => {
    const service: PinterestService = {
      extractBoard: async () => {
        throw errors.boardNotFound();
      },
    };
    const { app } = appWithService(service);

    const res = await request(app).post("/api/board/extract").send({ boardUrl: VALID_URL });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("BOARD_NOT_FOUND");
  });

  it("hides internal errors without leaking stack traces", async () => {
    const service: PinterestService = {
      extractBoard: async () => {
        throw new Error("secret upstream token abc123");
      },
    };
    const { app } = appWithService(service);

    const res = await request(app).post("/api/board/extract").send({ boardUrl: VALID_URL });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      success: false,
      error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred." },
    });
    expect(JSON.stringify(res.body)).not.toContain("abc123");
    expect(res.body).not.toHaveProperty("stack");
  });

  it("returns NOT_FOUND for unknown routes", async () => {
    const service: PinterestService = { extractBoard: async () => sampleBoard() };
    const { app } = appWithService(service);

    const res = await request(app).get("/api/does-not-exist");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });
});
