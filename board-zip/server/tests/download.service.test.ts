import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../src/errors/app-error.js";
import { DownloadService } from "../src/services/download.service.js";
import type { MediaReference } from "../src/types/download.types.js";
import { createRequestTempDir, removeTempDir } from "../src/utils/file.util.js";

const createdDirs: string[] = [];

async function makeDestDir(): Promise<string> {
  const dir = await createRequestTempDir(`dl-${randomUUID()}`);
  createdDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(createdDirs.splice(0).map((d) => removeTempDir(d)));
});

function ref(overrides: Partial<MediaReference> = {}): MediaReference {
  return {
    pinId: "pin_1",
    type: "image",
    mediaUrl: "https://i.pinimg.com/originals/aa/bb/cc/pin_1.jpg",
    ...overrides,
  };
}

function bytes(size: number, fill = 0xff): Uint8Array {
  return new Uint8Array(size).fill(fill);
}

function imageResponse(
  body: BodyInit,
  headers: Record<string, string> = {},
): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "image/jpeg", ...headers },
  });
}

function service(fetchMock: typeof globalThis.fetch): DownloadService {
  return new DownloadService(fetchMock);
}

describe("DownloadService.download", () => {
  it("downloads an approved image to disk", async () => {
    const payload = bytes(1024);
    const fetchMock = vi.fn(async () =>
      imageResponse(payload, { "content-length": String(payload.length) }),
    ) as unknown as typeof globalThis.fetch;

    const dest = await makeDestDir();
    const budget = { used: 0, limit: 10 * 1024 * 1024 };
    const outcome = await service(fetchMock).download(ref(), dest, { index: 0, budget });

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.bytes).toBe(1024);
      const { readFile } = await import("node:fs/promises");
      const written = await readFile(outcome.tempPath);
      expect(written.length).toBe(1024);
    }
  });

  it("rejects media URLs on unapproved hosts without fetching", async () => {
    const fetchMock = vi.fn() as unknown as typeof globalThis.fetch;
    const dest = await makeDestDir();
    const budget = { used: 0, limit: 1024 };

    const outcome = await service(fetchMock).download(
      ref({ mediaUrl: "https://evil.example/steal.jpg" }),
      dest,
      { index: 0, budget },
    );

    expect(outcome).toEqual({ ok: false, pinId: "pin_1", code: "INVALID_MEDIA_HOST" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects non-https media URLs", async () => {
    const fetchMock = vi.fn() as unknown as typeof globalThis.fetch;
    const dest = await makeDestDir();

    const outcome = await service(fetchMock).download(
      ref({ mediaUrl: "http://i.pinimg.com/originals/a.jpg" }),
      dest,
      { index: 0, budget: { used: 0, limit: 1024 } },
    );

    expect(outcome).toEqual({ ok: false, pinId: "pin_1", code: "INVALID_MEDIA_HOST" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects unsupported content types", async () => {
    const fetchMock = vi.fn(async () =>
      new Response("<html>not an image</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    ) as unknown as typeof globalThis.fetch;

    const dest = await makeDestDir();
    const outcome = await service(fetchMock).download(ref(), dest, {
      index: 0,
      budget: { used: 0, limit: 1024 * 1024 },
    });

    expect(outcome).toEqual({ ok: false, pinId: "pin_1", code: "UNSUPPORTED_MEDIA_TYPE" });
  });

  it("falls back to the thumbnail when the primary URL fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("gone", { status: 404 }))
      .mockResolvedValueOnce(imageResponse(bytes(512))) as unknown as typeof globalThis.fetch;

    const dest = await makeDestDir();
    const outcome = await service(fetchMock).download(
      ref({ fallbackUrl: "https://i.pinimg.com/236x/aa/bb/cc/pin_1.jpg" }),
      dest,
      { index: 0, budget: { used: 0, limit: 1024 * 1024 } },
    );

    expect(outcome.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetchMock).mock.calls[1]?.[0]).toBe(
      "https://i.pinimg.com/236x/aa/bb/cc/pin_1.jpg",
    );
  });

  it("records MEDIA_DOWNLOAD_FAILED when primary and fallback both fail", async () => {
    const fetchMock = vi.fn(async () => new Response("nope", { status: 404 })) as unknown as
      typeof globalThis.fetch;

    const dest = await makeDestDir();
    const outcome = await service(fetchMock).download(
      ref({ fallbackUrl: "https://i.pinimg.com/236x/aa/bb/cc/pin_1.jpg" }),
      dest,
      { index: 0, budget: { used: 0, limit: 1024 * 1024 } },
    );

    expect(outcome).toEqual({ ok: false, pinId: "pin_1", code: "MEDIA_DOWNLOAD_FAILED" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("maps request timeouts to DOWNLOAD_TIMEOUT", async () => {
    const fetchMock = vi.fn(async () => {
      const err = new Error("timed out");
      err.name = "TimeoutError";
      throw err;
    }) as unknown as typeof globalThis.fetch;

    const dest = await makeDestDir();
    const outcome = await service(fetchMock).download(ref(), dest, {
      index: 0,
      budget: { used: 0, limit: 1024 * 1024 },
    });

    expect(outcome).toEqual({ ok: false, pinId: "pin_1", code: "DOWNLOAD_TIMEOUT" });
  });

  it("rejects files whose declared size exceeds the limit", async () => {
    const fetchMock = vi.fn(async () =>
      imageResponse(bytes(64), { "content-length": String(2 * 1024 * 1024) }),
    ) as unknown as typeof globalThis.fetch;

    const dest = await makeDestDir();
    const outcome = await service(fetchMock).download(ref(), dest, {
      index: 0,
      budget: { used: 0, limit: 10 * 1024 * 1024 },
    });

    expect(outcome).toEqual({ ok: false, pinId: "pin_1", code: "FILE_TOO_LARGE" });
  });

  it("rejects streams that exceed the size limit mid-transfer", async () => {
    const chunk = bytes(64 * 1024);
    const totalChunks = 32; // 2 MiB streamed with no content-length header
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        for (let i = 0; i < totalChunks; i += 1) controller.enqueue(chunk);
        controller.close();
      },
    });
    const fetchMock = vi.fn(async () =>
      new Response(stream, { status: 200, headers: { "content-type": "image/jpeg" } }),
    ) as unknown as typeof globalThis.fetch;

    const dest = await makeDestDir();
    const outcome = await service(fetchMock).download(ref(), dest, {
      index: 0,
      budget: { used: 0, limit: 10 * 1024 * 1024 },
    });

    expect(outcome).toEqual({ ok: false, pinId: "pin_1", code: "FILE_TOO_LARGE" });
    // No partial file may remain.
    const { readdir } = await import("node:fs/promises");
    expect(await readdir(dest)).toHaveLength(0);
  });

  it("refuses redirects to unapproved hosts", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://evil.example/payload.jpg" },
      }),
    ) as unknown as typeof globalThis.fetch;

    const dest = await makeDestDir();
    const outcome = await service(fetchMock).download(ref(), dest, {
      index: 0,
      budget: { used: 0, limit: 1024 * 1024 },
    });

    expect(outcome).toEqual({ ok: false, pinId: "pin_1", code: "MEDIA_DOWNLOAD_FAILED" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("follows redirects to approved media hosts", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 301,
          headers: { location: "https://i.pinimg.com/originals/renamed.jpg" },
        }),
      )
      .mockResolvedValueOnce(imageResponse(bytes(256))) as unknown as typeof globalThis.fetch;

    const dest = await makeDestDir();
    const outcome = await service(fetchMock).download(ref(), dest, {
      index: 0,
      budget: { used: 0, limit: 1024 * 1024 },
    });

    expect(outcome.ok).toBe(true);
    expect(vi.mocked(fetchMock).mock.calls[1]?.[0]).toBe(
      "https://i.pinimg.com/originals/renamed.jpg",
    );
  });
});

describe("DownloadService.downloadMany", () => {
  it("returns one outcome per reference", async () => {
    const fetchMock = vi.fn(async () => imageResponse(bytes(128))) as unknown as
      typeof globalThis.fetch;
    const dest = await makeDestDir();
    const refs = [ref({ pinId: "a" }), ref({ pinId: "b" }), ref({ pinId: "c" })];

    const outcomes = await service(fetchMock).downloadMany(refs, dest);

    expect(outcomes).toHaveLength(3);
    expect(outcomes.every((o) => o.ok)).toBe(true);
    const { readdir } = await import("node:fs/promises");
    expect(await readdir(dest)).toHaveLength(3);
  });

  it("mixes successes and per-pin failures without aborting the batch", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("bad")) return new Response("missing", { status: 404 });
      return imageResponse(bytes(128));
    }) as unknown as typeof globalThis.fetch;

    const dest = await makeDestDir();
    const outcomes = await service(fetchMock).downloadMany(
      [
        ref({ pinId: "good1", mediaUrl: "https://i.pinimg.com/originals/good1.jpg" }),
        ref({ pinId: "bad", mediaUrl: "https://i.pinimg.com/originals/bad.jpg" }),
        ref({ pinId: "good2", mediaUrl: "https://i.pinimg.com/originals/good2.jpg" }),
      ],
      dest,
    );

    expect(outcomes.map((o) => [o.pinId, o.ok])).toEqual([
      ["good1", true],
      ["bad", false],
      ["good2", true],
    ]);
  });

  it("throws MAX_TOTAL_SIZE_EXCEEDED when the shared budget is exhausted", async () => {
    // Env caps: MAX_FILE_SIZE_MB=1, MAX_TOTAL_DOWNLOAD_MB=3 (vitest.config).
    const oneMeg = 1024 * 1024;
    const fetchMock = vi.fn(async () =>
      imageResponse(bytes(oneMeg), { "content-length": String(oneMeg) }),
    ) as unknown as typeof globalThis.fetch;

    const dest = await makeDestDir();
    const refs = Array.from({ length: 4 }, (_, i) =>
      ref({ pinId: `p${i}`, mediaUrl: `https://i.pinimg.com/originals/p${i}.jpg` }),
    );

    await expect(service(fetchMock).downloadMany(refs, dest)).rejects.toMatchObject({
      code: "MAX_TOTAL_SIZE_EXCEEDED",
    });
  });

  it("returns CLIENT_DISCONNECTED outcomes when the signal is already aborted", async () => {
    const fetchMock = vi.fn() as unknown as typeof globalThis.fetch;
    const dest = await makeDestDir();
    const abort = new AbortController();
    abort.abort();

    const outcomes = await service(fetchMock).downloadMany([ref()], dest, abort.signal);

    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toEqual({ ok: false, pinId: "pin_1", code: "CLIENT_DISCONNECTED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("propagates AppError budget failures as systemic errors", async () => {
    const fetchMock = vi.fn(async () => imageResponse(bytes(64))) as unknown as
      typeof globalThis.fetch;
    const dest = await makeDestDir();

    // Budget already exhausted before the batch starts.
    const svc = service(fetchMock);
    await expect(
      svc.downloadMany([ref()], dest).catch(() => undefined),
    ).resolves.toBeDefined();

    const exhausted = { used: 10, limit: 10 };
    const single = ref();
    await expect(
      svc.download(single, dest, { index: 0, budget: exhausted }),
    ).rejects.toBeInstanceOf(AppError);
  });
});
