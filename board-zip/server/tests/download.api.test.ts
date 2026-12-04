import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { createApp } from "../src/app.js";
import { config } from "../src/config/env.js";
import { errors } from "../src/errors/app-error.js";
import { SelectionRegistry } from "../src/services/selection.registry.js";
import type { MediaDownloader, DownloadOutcome } from "../src/services/download.service.js";
import type { PinterestService, ExtractedBoard } from "../src/types/pinterest.types.js";
import unzipper from "unzipper";

const BOARD_URL = "https://www.pinterest.com/testuser/test-board";

function sampleBoard(): ExtractedBoard {
  return {
    boardUrl: BOARD_URL,
    provider: "rss",
    boardName: "Funny Images",
    pins: [
      {
        id: "pin_123",
        type: "image",
        mediaUrl: "https://i.pinimg.com/originals/aa/bb/cc/pin_123.jpg",
        thumbnailUrl: "https://i.pinimg.com/236x/aa/bb/cc/pin_123.jpg",
        title: "First",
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

const fakePinterest: PinterestService = { extractBoard: async () => sampleBoard() };

interface Capture {
  destDir?: string;
}

type PinScript = (
  destDir: string,
  pinId: string,
) => DownloadOutcome | Promise<DownloadOutcome>;

function scriptedDownloader(
  script: Record<string, PinScript>,
  capture: Capture = {},
): MediaDownloader {
  return {
    async downloadMany(refs, destDir) {
      capture.destDir = destDir;
      const outcomes: DownloadOutcome[] = [];
      for (const ref of refs) {
        const fn = script[ref.pinId];
        if (!fn) {
          outcomes.push({ ok: false, pinId: ref.pinId, code: "MEDIA_DOWNLOAD_FAILED" });
          continue;
        }
        outcomes.push(await fn(destDir, ref.pinId));
      }
      return outcomes;
    },
  };
}

function okScript(content: string): PinScript {
  return async (destDir, pinId) => {
    const tempPath = path.join(destDir, `${pinId}.jpg`);
    await writeFile(tempPath, content);
    return { ok: true, pinId, tempPath, bytes: content.length, contentType: "image/jpeg" };
  };
}

interface Harness {
  app: Express;
  registry: SelectionRegistry;
  capture: Capture;
}

function harness(downloader: MediaDownloader, capture: Capture = {}): Harness {
  const registry = new SelectionRegistry();
  const app = createApp({
    pinterestService: fakePinterest,
    registry,
    downloadService: downloader,
  });
  return { app, registry, capture };
}

async function extractSelection(app: Express): Promise<string> {
  const res = await request(app).post("/api/board/extract").send({ boardUrl: BOARD_URL });
  expect(res.status).toBe(200);
  return res.body.data.selectionId as string;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("POST /api/board/download", () => {
  it("streams a ZIP with media files, folder and manifest", async () => {
    const capture: Capture = {};
    const { app } = harness(
      scriptedDownloader({ pin_123: okScript("FIRST"), pin_456: okScript("SECOND") }, capture),
      capture,
    );
    const selectionId = await extractSelection(app);

    const res = await request(app)
      .post("/api/board/download")
      .responseType("buffer")
      .send({ selectionId, pinIds: ["pin_123", "pin_456"] });

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("application/zip");
    expect(res.headers["content-disposition"]).toBe('attachment; filename="pinterest-board.zip"');

    const directory = await unzipper.Open.buffer(res.body as Buffer);
    const names = directory.files.map((f) => f.path).sort();
    expect(names).toEqual([
      "Funny_Images/image_001.jpg",
      "Funny_Images/image_002.jpg",
      "manifest.json",
    ]);

    const first = directory.files.find((f) => f.path === "Funny_Images/image_001.jpg");
    expect((await first!.buffer()).toString("utf8")).toBe("FIRST");

    const manifestEntry = directory.files.find((f) => f.path === "manifest.json");
    const manifest = JSON.parse((await manifestEntry!.buffer()).toString("utf8"));
    expect(manifest).toMatchObject({ totalRequested: 2, downloaded: 2, failed: 0, failures: [] });

    // Temp directory for the request must be gone after completion
    // (cleanup finishes asynchronously right after the stream ends).
    expect(capture.destDir).toBeTruthy();
    await vi.waitFor(() => {
      expect(existsSync(capture.destDir!)).toBe(false);
    });
  });

  it("returns a ZIP with a failure manifest when some downloads fail", async () => {
    const capture: Capture = {};
    const { app } = harness(
      scriptedDownloader(
        {
          pin_123: okScript("FIRST"),
          pin_456: () => ({ ok: false, pinId: "pin_456", code: "DOWNLOAD_TIMEOUT" }),
        },
        capture,
      ),
      capture,
    );
    const selectionId = await extractSelection(app);

    const res = await request(app)
      .post("/api/board/download")
      .responseType("buffer")
      .send({ selectionId, pinIds: ["pin_123", "pin_456"] });

    expect(res.status).toBe(200);
    const directory = await unzipper.Open.buffer(res.body as Buffer);
    const names = directory.files.map((f) => f.path);
    expect(names).toContain("Funny_Images/image_001.jpg");
    expect(names).not.toContain("Funny_Images/image_002.jpg");

    const manifestEntry = directory.files.find((f) => f.path === "manifest.json");
    const manifest = JSON.parse((await manifestEntry!.buffer()).toString("utf8"));
    expect(manifest).toMatchObject({
      totalRequested: 2,
      downloaded: 1,
      failed: 1,
      failures: [{ pinId: "pin_456", errorCode: "DOWNLOAD_TIMEOUT" }],
    });
    await vi.waitFor(() => {
      expect(existsSync(capture.destDir!)).toBe(false);
    });
  });

  it("returns MEDIA_DOWNLOAD_FAILED when every download fails", async () => {
    const capture: Capture = {};
    const { app } = harness(
      scriptedDownloader(
        {
          pin_123: () => ({ ok: false, pinId: "pin_123", code: "MEDIA_DOWNLOAD_FAILED" }),
          pin_456: () => ({ ok: false, pinId: "pin_456", code: "UNSUPPORTED_MEDIA_TYPE" }),
        },
        capture,
      ),
      capture,
    );
    const selectionId = await extractSelection(app);

    const res = await request(app)
      .post("/api/board/download")
      .send({ selectionId, pinIds: ["pin_123", "pin_456"] });

    expect(res.status).toBe(502);
    expect(res.body).toEqual({
      success: false,
      error: { code: "MEDIA_DOWNLOAD_FAILED", message: expect.any(String) },
    });
    expect(existsSync(capture.destDir!)).toBe(false);
  });

  it("maps systemic size-budget failures to 413", async () => {
    const capture: Capture = {};
    const downloader: MediaDownloader = {
      async downloadMany(_refs, destDir) {
        capture.destDir = destDir;
        throw errors.maxTotalSizeExceeded();
      },
    };
    const { app } = harness(downloader, capture);
    const selectionId = await extractSelection(app);

    const res = await request(app)
      .post("/api/board/download")
      .send({ selectionId, pinIds: ["pin_123"] });

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe("MAX_TOTAL_SIZE_EXCEEDED");
    expect(existsSync(capture.destDir!)).toBe(false);
  });

  it("rejects a malformed selectionId", async () => {
    const { app } = harness(scriptedDownloader({}));
    const res = await request(app)
      .post("/api/board/download")
      .send({ selectionId: "not-a-uuid", pinIds: ["pin_123"] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
  });

  it("rejects an unknown selection with SELECTION_NOT_FOUND", async () => {
    const { app } = harness(scriptedDownloader({}));
    const res = await request(app)
      .post("/api/board/download")
      .send({ selectionId: randomUUID(), pinIds: ["pin_123"] });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("SELECTION_NOT_FOUND");
  });

  it("rejects an expired selection with SELECTION_EXPIRED", async () => {
    const { app } = harness(scriptedDownloader({}));
    const selectionId = await extractSelection(app);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + config.selectionTtlMs + 60_000);

    const res = await request(app)
      .post("/api/board/download")
      .send({ selectionId, pinIds: ["pin_123"] });

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe("SELECTION_EXPIRED");
  });

  it("rejects pin ids that are not part of the selection", async () => {
    const { app } = harness(scriptedDownloader({}));
    const selectionId = await extractSelection(app);

    const res = await request(app)
      .post("/api/board/download")
      .send({ selectionId, pinIds: ["pin_123", "pin_999"] });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("UNKNOWN_PIN_IDS");
  });

  it("rejects an empty pinIds array", async () => {
    const { app } = harness(scriptedDownloader({}));
    const selectionId = await extractSelection(app);

    const res = await request(app)
      .post("/api/board/download")
      .send({ selectionId, pinIds: [] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
  });

  it("rejects selections exceeding the maximum pin count", async () => {
    const { app } = harness(scriptedDownloader({}));
    const selectionId = await extractSelection(app);

    const tooMany = Array.from(
      { length: config.maxSelectedPins + 1 },
      (_, i) => `p${i}`,
    );
    const res = await request(app)
      .post("/api/board/download")
      .send({ selectionId, pinIds: tooMany });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("MAX_SELECTED_PINS_EXCEEDED");
  });

  it("rejects client-supplied media URLs in the body", async () => {
    const { app } = harness(scriptedDownloader({}));
    const selectionId = await extractSelection(app);

    const res = await request(app)
      .post("/api/board/download")
      .send({
        selectionId,
        pinIds: ["pin_123"],
        mediaUrls: ["https://evil.example/steal.jpg"],
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_REQUEST");
  });

  it("deduplicates repeated pin ids before downloading", async () => {
    const calls: string[] = [];
    const capture: Capture = {};
    const { app } = harness(
      {
        async downloadMany(refs, destDir) {
          capture.destDir = destDir;
          const outcomes: DownloadOutcome[] = [];
          for (const ref of refs) {
            calls.push(ref.pinId);
            outcomes.push(await okScript("DATA")(destDir, ref.pinId));
          }
          return outcomes;
        },
      },
      capture,
    );
    const selectionId = await extractSelection(app);

    const res = await request(app)
      .post("/api/board/download")
      .send({ selectionId, pinIds: ["pin_123", "pin_123", "pin_123"] });

    expect(res.status).toBe(200);
    expect(calls).toEqual(["pin_123"]);
  });

  it("cleans up temp files when the client disconnects during download", async () => {
    const capture: Capture = {};
    const downloader: MediaDownloader = {
      async downloadMany(refs, destDir, signal) {
        capture.destDir = destDir;
        await new Promise<void>((resolve) => {
          if (signal?.aborted) {
            resolve();
            return;
          }
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return refs.map((ref) => ({
          ok: false as const,
          pinId: ref.pinId,
          code: "CLIENT_DISCONNECTED",
        }));
      },
    };
    const registry = new SelectionRegistry();
    const app = createApp({
      pinterestService: fakePinterest,
      registry,
      downloadService: downloader,
    });
    const selectionId = await extractSelection(app);

    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    try {
      const req = http.request({
        host: "127.0.0.1",
        port,
        path: "/api/board/download",
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      req.on("error", () => undefined);
      req.end(JSON.stringify({ selectionId, pinIds: ["pin_123", "pin_456"] }));

      // Wait until the download phase has started (temp dir created).
      await vi.waitFor(() => {
        expect(capture.destDir).toBeTruthy();
        expect(existsSync(capture.destDir!)).toBe(true);
      });

      // Simulate the client walking away mid-request.
      req.destroy();

      await vi.waitFor(() => {
        expect(existsSync(capture.destDir!)).toBe(false);
      });
    } finally {
      server.close();
      server.closeAllConnections?.();
    }
  });
});
