import { describe, expect, it, vi } from "vitest";
import {
  Api5PinterestService,
  slugifyBoardName,
} from "../src/services/pinterest-api5.service.js";
import { config } from "../src/config/env.js";
import { AppError } from "../src/errors/app-error.js";

const BOARD_URL = "https://www.pinterest.com/testuser/funny-images";
const TOKEN = "test-token-abc123";
const BOARD_ID = "876794689894703678";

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

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type Router = (url: URL) => Response | undefined;

interface RoutingFetch {
  fetchMock: typeof globalThis.fetch;
  calls: URL[];
  inits: (RequestInit | undefined)[];
}

function routingFetch(router: Router): RoutingFetch {
  const calls: URL[] = [];
  const inits: (RequestInit | undefined)[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    inits.push(init);
    const response = router(url);
    if (!response) throw new Error(`unexpected request: ${url.toString()}`);
    return response;
  }) as unknown as typeof globalThis.fetch;
  return { fetchMock, calls, inits };
}

function apiBoard(
  id: string,
  name: string,
  opts: { owner?: string; pinCount?: number } = {},
): Record<string, unknown> {
  return {
    id,
    name,
    pin_count: opts.pinCount ?? 42,
    owner: { username: opts.owner ?? "testuser" },
  };
}

interface PinOpts {
  images?: Record<string, { url: string }>;
  video?: string | null;
  cover?: string;
  title?: string;
  description?: string;
}

function apiPin(id: string, opts: PinOpts = {}): Record<string, unknown> {
  const images =
    opts.images ??
    {
      orig: { url: `https://i.pinimg.com/originals/aa/${id}.jpg` },
      "236x": { url: `https://i.pinimg.com/236x/aa/${id}.jpg` },
    };
  const media: Record<string, unknown> = { images };
  if (opts.video !== undefined) {
    media.media_type = "video";
    media.video_url = opts.video;
  } else {
    media.media_type = "image";
  }
  if (opts.cover) media.cover_image_url = opts.cover;
  const pin: Record<string, unknown> = { id, media };
  if (opts.title !== undefined) pin.title = opts.title;
  if (opts.description !== undefined) pin.description = opts.description;
  return pin;
}

function service(fetchMock: typeof globalThis.fetch): Api5PinterestService {
  return new Api5PinterestService(TOKEN, fetchMock);
}

/** Boards list returns the target board; pins endpoint returns no pages. */
function singlePageRouter(
  board: Record<string, unknown>,
  pins: Record<string, unknown>[],
): Router {
  return (url) => {
    if (url.pathname === "/v5/boards") {
      return jsonResponse({ items: [board], bookmark: null });
    }
    if (url.pathname === `/v5/boards/${BOARD_ID}/pins`) {
      return jsonResponse({ items: pins, bookmark: null });
    }
    return undefined;
  };
}

describe("slugifyBoardName", () => {
  it("derives the URL slug from a board name", () => {
    expect(slugifyBoardName("Funny images")).toBe("funny-images");
    expect(slugifyBoardName("Café Münster!")).toBe("cafe-munster");
    expect(slugifyBoardName("  Multiple   Spaces  ")).toBe("multiple-spaces");
    expect(slugifyBoardName("kids & cats")).toBe("kids-cats");
  });
});

describe("Api5PinterestService.extractBoard", () => {
  it("resolves the board by slugified name and extracts all pins", async () => {
    const { fetchMock, calls, inits } = routingFetch(
      singlePageRouter(apiBoard(BOARD_ID, "Funny images", { pinCount: 3 }), [
        apiPin("111", { title: "First" }),
        apiPin("222", { description: "Second description" }),
        apiPin("333"),
      ]),
    );

    const board = await service(fetchMock).extractBoard(BOARD_URL);

    expect(board.provider).toBe("api5");
    expect(board.boardUrl).toBe(BOARD_URL);
    expect(board.boardName).toBe("Funny images");
    expect(board.totalPins).toBe(3);
    expect(board.pagination).toEqual({ hasMore: false });
    expect(board.pins.map((p) => p.id)).toEqual(["111", "222", "333"]);
    expect(board.pins[0]).toEqual({
      id: "111",
      type: "image",
      mediaUrl: "https://i.pinimg.com/originals/aa/111.jpg",
      thumbnailUrl: "https://i.pinimg.com/236x/aa/111.jpg",
      title: "First",
    });
    // description is used when no title exists
    expect(board.pins[1]?.title).toBe("Second description");

    // The token travels in the Authorization header of every API call.
    for (const init of inits) {
      expect(init?.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
      expect(init?.redirect).toBe("manual");
    }
    expect(calls[0]?.pathname).toBe("/v5/boards");
    expect(calls[1]?.pathname).toBe(`/v5/boards/${BOARD_ID}/pins`);
  });

  it("finds the board on a later page of the boards list", async () => {
    const { fetchMock, calls } = routingFetch((url) => {
      if (url.pathname === "/v5/boards") {
        if (!url.searchParams.get("bookmark")) {
          return jsonResponse({ items: [apiBoard("111", "Other board")], bookmark: "PAGE2" });
        }
        return jsonResponse({ items: [apiBoard(BOARD_ID, "Funny images")], bookmark: null });
      }
      if (url.pathname === `/v5/boards/${BOARD_ID}/pins`) {
        return jsonResponse({ items: [apiPin("1")], bookmark: null });
      }
      return undefined;
    });

    const board = await service(fetchMock).extractBoard(BOARD_URL);

    expect(board.pins).toHaveLength(1);
    expect(calls.filter((c) => c.pathname === "/v5/boards")).toHaveLength(2);
    expect(calls[1]?.searchParams.get("bookmark")).toBe("PAGE2");
  });

  it("follows pin pagination bookmarks across pages and dedupes", async () => {
    const { fetchMock } = routingFetch((url) => {
      if (url.pathname === "/v5/boards") {
        return jsonResponse({ items: [apiBoard(BOARD_ID, "Funny images")], bookmark: null });
      }
      if (url.pathname === `/v5/boards/${BOARD_ID}/pins`) {
        if (!url.searchParams.get("bookmark")) {
          return jsonResponse({ items: [apiPin("1"), apiPin("2")], bookmark: "NEXT" });
        }
        return jsonResponse({ items: [apiPin("2"), apiPin("3")], bookmark: null });
      }
      return undefined;
    });

    const board = await service(fetchMock).extractBoard(BOARD_URL);

    expect(board.pins.map((p) => p.id)).toEqual(["1", "2", "3"]);
    expect(board.pagination).toEqual({ hasMore: false });
  });

  it("reports hasMore when our pin cap truncates the board", async () => {
    const total = config.maxPinsPerBoard + 1;
    const pins = Array.from({ length: total }, (_, i) => apiPin(`pin_${i}`));
    const { fetchMock } = routingFetch(
      singlePageRouter(apiBoard(BOARD_ID, "Funny images", { pinCount: total }), pins),
    );

    const board = await service(fetchMock).extractBoard(BOARD_URL);

    expect(board.pins).toHaveLength(config.maxPinsPerBoard);
    expect(board.pagination).toEqual({ hasMore: true });
    // The real board total is still reported, even beyond our cap.
    expect(board.totalPins).toBe(total);
  });

  it("maps video pins to video media on approved hosts", async () => {
    const { fetchMock } = routingFetch(
      singlePageRouter(apiBoard(BOARD_ID, "Funny images"), [
        apiPin("vid1", {
          video: "https://i.pinimg.com/videos/mc/720p/abc/vid1.mp4",
          cover: "https://i.pinimg.com/originals/cover/vid1.jpg",
        }),
      ]),
    );

    const board = await service(fetchMock).extractBoard(BOARD_URL);

    expect(board.pins[0]).toEqual({
      id: "vid1",
      type: "video",
      mediaUrl: "https://i.pinimg.com/videos/mc/720p/abc/vid1.mp4",
      thumbnailUrl: "https://i.pinimg.com/236x/aa/vid1.jpg",
    });
  });

  it("falls back to the cover image when video_url is null", async () => {
    const { fetchMock } = routingFetch(
      singlePageRouter(apiBoard(BOARD_ID, "Funny images"), [
        apiPin("vid2", { video: null, cover: "https://i.pinimg.com/originals/cover/vid2.jpg" }),
      ]),
    );

    const board = await service(fetchMock).extractBoard(BOARD_URL);

    expect(board.pins[0]?.type).toBe("image");
    expect(board.pins[0]?.mediaUrl).toBe("https://i.pinimg.com/originals/aa/vid2.jpg");
  });

  it("refuses video URLs on unapproved hosts and uses the image instead", async () => {
    const { fetchMock } = routingFetch(
      singlePageRouter(apiBoard(BOARD_ID, "Funny images"), [
        apiPin("vid3", { video: "https://evil.example/vid3.mp4" }),
      ]),
    );

    const board = await service(fetchMock).extractBoard(BOARD_URL);

    expect(board.pins[0]?.type).toBe("image");
    expect(board.pins[0]?.mediaUrl).toBe("https://i.pinimg.com/originals/aa/vid3.jpg");
  });

  it("uses the largest available image variant when orig is missing", async () => {
    const { fetchMock } = routingFetch(
      singlePageRouter(apiBoard(BOARD_ID, "Funny images"), [
        apiPin("1", {
          images: { "600x": { url: "https://i.pinimg.com/600x/aa/1.jpg" } },
        }),
      ]),
    );

    const board = await service(fetchMock).extractBoard(BOARD_URL);

    expect(board.pins[0]?.mediaUrl).toBe("https://i.pinimg.com/600x/aa/1.jpg");
  });

  it("throws EMPTY_BOARD when the board has no pins", async () => {
    const { fetchMock } = routingFetch(
      singlePageRouter(apiBoard(BOARD_ID, "Funny images"), []),
    );
    await expectAppError(service(fetchMock).extractBoard(BOARD_URL), "EMPTY_BOARD");
  });

  it("throws BOARD_NOT_FOUND when no owned board matches the URL", async () => {
    const { fetchMock } = routingFetch((url) => {
      if (url.pathname === "/v5/boards") {
        return jsonResponse({ items: [apiBoard("111", "Totally different")], bookmark: null });
      }
      return undefined;
    });

    const err = await expectAppError(service(fetchMock).extractBoard(BOARD_URL), "BOARD_NOT_FOUND");
    expect(err.message).toContain("authorized account");
  });

  it("skips slug matches owned by a different user", async () => {
    const { fetchMock } = routingFetch((url) => {
      if (url.pathname === "/v5/boards") {
        return jsonResponse({
          items: [apiBoard(BOARD_ID, "Funny images", { owner: "someoneelse" })],
          bookmark: null,
        });
      }
      return undefined;
    });

    await expectAppError(service(fetchMock).extractBoard(BOARD_URL), "BOARD_NOT_FOUND");
  });

  it("rejects invalid board URLs without calling the API", async () => {
    const { fetchMock } = routingFetch(() => undefined);
    await expectAppError(service(fetchMock).extractBoard("https://evil.example/a/b"), "UNSUPPORTED_BOARD_URL");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps 401 to AUTH_FAILED without leaking the token", async () => {
    const { fetchMock } = routingFetch(() => jsonResponse({ message: "Unauthorized" }, 401));
    const err = await expectAppError(service(fetchMock).extractBoard(BOARD_URL), "AUTH_FAILED");
    expect(err.message).not.toContain(TOKEN);
  });

  it("maps 403 PINNER_DATA_ACCESS_DENIED to a clear AUTH_FAILED", async () => {
    const { fetchMock } = routingFetch(() =>
      jsonResponse(
        { code: 403, message: "PINNER_DATA_ACCESS_DENIED", detail: "internal detail" },
        403,
      ),
    );
    const err = await expectAppError(service(fetchMock).extractBoard(BOARD_URL), "AUTH_FAILED");
    expect(err.message).toContain("approved");
    expect(err.message).not.toContain("internal detail");
    expect(err.message).not.toContain(TOKEN);
  });

  it("maps upstream status codes to the documented error codes", async () => {
    const cases: Array<[number, string]> = [
      [404, "BOARD_NOT_FOUND"],
      [429, "RATE_LIMITED"],
      [500, "EXTRACTION_UNAVAILABLE"],
      [302, "EXTRACTION_UNAVAILABLE"],
      [400, "BOARD_UNAVAILABLE"],
    ];
    for (const [status, code] of cases) {
      const { fetchMock } = routingFetch(() =>
        status === 302
          ? new Response(null, { status: 302, headers: { location: "https://evil.example" } })
          : jsonResponse({ message: "x" }, status),
      );
      await expectAppError(service(fetchMock).extractBoard(BOARD_URL), code);
    }
  });

  it("maps timeouts to EXTRACTION_UNAVAILABLE", async () => {
    const fetchMock = vi.fn(async () => {
      const err = new Error("The operation timed out");
      err.name = "TimeoutError";
      throw err;
    }) as unknown as typeof globalThis.fetch;

    await expectAppError(service(fetchMock).extractBoard(BOARD_URL), "EXTRACTION_UNAVAILABLE");
  });

  it("maps malformed JSON to EXTRACTION_UNAVAILABLE", async () => {
    const { fetchMock } = routingFetch((url) => {
      if (url.pathname === "/v5/boards") {
        return new Response("<html>not json</html>", {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return undefined;
    });

    await expectAppError(service(fetchMock).extractBoard(BOARD_URL), "EXTRACTION_UNAVAILABLE");
  });
});
