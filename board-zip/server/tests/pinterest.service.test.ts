import { describe, expect, it, vi } from "vitest";
import { RssPinterestService } from "../src/services/pinterest.service.js";
import { AppError } from "../src/errors/app-error.js";
import { buildFeedXml, xmlResponse } from "./helpers/rss.fixture.js";

const BOARD_URL = "https://www.pinterest.com/testuser/test-board";

async function expectAppError(promise: Promise<unknown>, code: string): Promise<AppError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(code);
    return err as AppError;
  }
  throw new Error(`Expected AppError(${code}) but resolved instead`);
}

function serviceWith(fetchMock: typeof globalThis.fetch): RssPinterestService {
  return new RssPinterestService(fetchMock);
}

describe("RssPinterestService.extractBoard", () => {
  it("extracts and normalizes pins from a valid feed", async () => {
    const fetchMock = vi.fn(async () =>
      xmlResponse(
        buildFeedXml([
          { id: "111", title: "First" },
          { id: "222", title: "Second", size: "564x" },
        ]),
      ),
    ) as unknown as typeof globalThis.fetch;

    const service = serviceWith(fetchMock);
    const board = await service.extractBoard(BOARD_URL);

    expect(board.boardUrl).toBe("https://www.pinterest.com/testuser/test-board");
    expect(board.boardName).toBe("Test Board");
    expect(board.pins).toHaveLength(2);
    expect(board.pagination).toEqual({ hasMore: false });
    // totalPins must not be invented: the feed does not report it.
    expect(board.totalPins).toBeUndefined();

    const [first, second] = board.pins;
    expect(first).toEqual({
      id: "111",
      type: "image",
      mediaUrl: "https://i.pinimg.com/originals/aa/bb/cc/111.jpg",
      thumbnailUrl: "https://i.pinimg.com/236x/aa/bb/cc/111.jpg",
      title: "First",
    });
    expect(second?.mediaUrl).toBe("https://i.pinimg.com/originals/aa/bb/cc/222.jpg");
  });

  it("requests the server-constructed feed URL", async () => {
    const fetchMock = vi.fn(async () => xmlResponse(buildFeedXml([{ id: "1" }]))) as unknown as
      typeof globalThis.fetch;

    await serviceWith(fetchMock).extractBoard("http://uk.pinterest.com/user/board/");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetchMock).mock.calls[0]?.[0]).toBe(
      "https://www.pinterest.com/user/board.rss",
    );
  });

  it("maps 404 to BOARD_NOT_FOUND", async () => {
    const fetchMock = vi.fn(async () =>
      xmlResponse("nope", { status: 404, headers: { "content-type": "text/html" } }),
    ) as unknown as typeof globalThis.fetch;
    await expectAppError(serviceWith(fetchMock).extractBoard(BOARD_URL), "BOARD_NOT_FOUND");
  });

  it("maps 403 to BOARD_UNAVAILABLE", async () => {
    const fetchMock = vi.fn(async () =>
      xmlResponse("denied", { status: 403, headers: { "content-type": "text/html" } }),
    ) as unknown as typeof globalThis.fetch;
    await expectAppError(serviceWith(fetchMock).extractBoard(BOARD_URL), "BOARD_UNAVAILABLE");
  });

  it("maps 429 to RATE_LIMITED", async () => {
    const fetchMock = vi.fn(async () =>
      xmlResponse("slow down", { status: 429, headers: { "content-type": "text/html" } }),
    ) as unknown as typeof globalThis.fetch;
    await expectAppError(serviceWith(fetchMock).extractBoard(BOARD_URL), "RATE_LIMITED");
  });

  it("maps upstream 5xx to EXTRACTION_UNAVAILABLE", async () => {
    const fetchMock = vi.fn(async () =>
      xmlResponse("boom", { status: 503, headers: { "content-type": "text/html" } }),
    ) as unknown as typeof globalThis.fetch;
    await expectAppError(serviceWith(fetchMock).extractBoard(BOARD_URL), "EXTRACTION_UNAVAILABLE");
  });

  it("maps network failure to EXTRACTION_UNAVAILABLE", async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof globalThis.fetch;
    await expectAppError(serviceWith(fetchMock).extractBoard(BOARD_URL), "EXTRACTION_UNAVAILABLE");
  });

  it("maps request timeout to EXTRACTION_UNAVAILABLE", async () => {
    const fetchMock = vi.fn(async () => {
      const err = new Error("The operation was aborted due to timeout");
      err.name = "TimeoutError";
      throw err;
    }) as unknown as typeof globalThis.fetch;
    await expectAppError(serviceWith(fetchMock).extractBoard(BOARD_URL), "EXTRACTION_UNAVAILABLE");
  });

  it("maps a non-XML response to EXTRACTION_UNAVAILABLE", async () => {
    const fetchMock = vi.fn(async () =>
      xmlResponse("<html>login</html>", { headers: { "content-type": "text/html" } }),
    ) as unknown as typeof globalThis.fetch;
    await expectAppError(serviceWith(fetchMock).extractBoard(BOARD_URL), "EXTRACTION_UNAVAILABLE");
  });

  it("returns EMPTY_BOARD for a feed with no items", async () => {
    const fetchMock = vi.fn(async () =>
      xmlResponse(buildFeedXml([])),
    ) as unknown as typeof globalThis.fetch;
    await expectAppError(serviceWith(fetchMock).extractBoard(BOARD_URL), "EMPTY_BOARD");
  });

  it("returns EMPTY_BOARD when no item has downloadable media", async () => {
    const fetchMock = vi.fn(async () =>
      xmlResponse(buildFeedXml([{ id: "1", noImage: true }])),
    ) as unknown as typeof globalThis.fetch;
    await expectAppError(serviceWith(fetchMock).extractBoard(BOARD_URL), "EMPTY_BOARD");
  });

  it("skips pins whose media host is not approved", async () => {
    const fetchMock = vi.fn(async () =>
      xmlResponse(
        buildFeedXml([
          { id: "1", imageHost: "evil-cdn.example" },
          { id: "2" },
        ]),
      ),
    ) as unknown as typeof globalThis.fetch;

    const board = await serviceWith(fetchMock).extractBoard(BOARD_URL);
    expect(board.pins).toHaveLength(1);
    expect(board.pins[0]?.id).toBe("2");
  });

  it("deduplicates repeated pin ids", async () => {
    const fetchMock = vi.fn(async () =>
      xmlResponse(buildFeedXml([{ id: "1" }, { id: "1" }, { id: "2" }])),
    ) as unknown as typeof globalThis.fetch;

    const board = await serviceWith(fetchMock).extractBoard(BOARD_URL);
    expect(board.pins.map((p) => p.id)).toEqual(["1", "2"]);
  });

  it("follows a redirect to an approved Pinterest host", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        xmlResponse("", {
          status: 308,
          headers: { location: "https://uk.pinterest.com/user/board.rss" },
        }),
      )
      .mockResolvedValueOnce(xmlResponse(buildFeedXml([{ id: "1" }]))) as unknown as
      typeof globalThis.fetch;

    const board = await serviceWith(fetchMock).extractBoard(BOARD_URL);
    expect(board.pins).toHaveLength(1);
    expect(vi.mocked(fetchMock).mock.calls[1]?.[0]).toBe(
      "https://uk.pinterest.com/user/board.rss",
    );
  });

  it("refuses redirects to unapproved hosts", async () => {
    const fetchMock = vi.fn(async () =>
      xmlResponse("", {
        status: 302,
        headers: { location: "https://evil.example/steal" },
      }),
    ) as unknown as typeof globalThis.fetch;
    await expectAppError(serviceWith(fetchMock).extractBoard(BOARD_URL), "BOARD_UNAVAILABLE");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects redirects that downgrade to non-https", async () => {
    const fetchMock = vi.fn(async () =>
      xmlResponse("", {
        status: 302,
        headers: { location: "http://www.pinterest.com/user/board.rss" },
      }),
    ) as unknown as typeof globalThis.fetch;
    await expectAppError(serviceWith(fetchMock).extractBoard(BOARD_URL), "BOARD_UNAVAILABLE");
  });
});
