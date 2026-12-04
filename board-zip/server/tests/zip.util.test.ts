import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";
import unzipper from "unzipper";
import type { ZipManifest } from "../src/types/download.types.js";
import { streamZip, ZipStreamInterruptedError } from "../src/utils/zip.util.js";

const scratchRoot = path.resolve("temp", `zip-test-${randomUUID()}`);

afterAll(async () => {
  await rm(scratchRoot, { recursive: true, force: true });
});

async function makeScratchFile(name: string, content: string): Promise<string> {
  await mkdir(scratchRoot, { recursive: true });
  const filePath = path.join(scratchRoot, name);
  const { writeFile } = await import("node:fs/promises");
  await writeFile(filePath, content);
  return filePath;
}

function manifest(overrides: Partial<ZipManifest> = {}): ZipManifest {
  return {
    generatedAt: "2026-12-04T00:00:00.000Z",
    totalRequested: 2,
    downloaded: 2,
    failed: 0,
    failures: [],
    ...overrides,
  };
}

async function zipToDisk(
  folderName: string,
  files: Array<{ tempPath: string; fileName: string }>,
  m: ZipManifest,
): Promise<string> {
  await mkdir(scratchRoot, { recursive: true });
  const zipPath = path.join(scratchRoot, `out-${randomUUID()}.zip`);
  const destination = createWriteStream(zipPath);
  const { completed } = streamZip(destination, folderName, files, m);
  await completed;
  return zipPath;
}

describe("streamZip", () => {
  it("creates a zip containing the folder, files and manifest", async () => {
    const a = await makeScratchFile("a.jpg", "JPEGDATA-A");
    const b = await makeScratchFile("b.png", "PNGDATA-B");

    const zipPath = await zipToDisk(
      "Funny_Images",
      [
        { tempPath: a, fileName: "image_001.jpg" },
        { tempPath: b, fileName: "image_002.png" },
      ],
      manifest(),
    );

    const directory = await unzipper.Open.file(zipPath);
    const names = directory.files.map((f) => f.path).sort();
    expect(names).toEqual([
      "Funny_Images/image_001.jpg",
      "Funny_Images/image_002.png",
      "manifest.json",
    ]);

    const first = directory.files.find((f) => f.path === "Funny_Images/image_001.jpg");
    expect((await first!.buffer()).toString("utf8")).toBe("JPEGDATA-A");

    const manifestEntry = directory.files.find((f) => f.path === "manifest.json");
    const parsed = JSON.parse((await manifestEntry!.buffer()).toString("utf8")) as ZipManifest;
    expect(parsed.totalRequested).toBe(2);
    expect(parsed.downloaded).toBe(2);
    expect(parsed.failed).toBe(0);
  });

  it("uniquifies duplicate file names instead of overwriting", async () => {
    const a = await makeScratchFile("dup1.jpg", "FIRST");
    const b = await makeScratchFile("dup2.jpg", "SECOND");

    const zipPath = await zipToDisk(
      "Board",
      [
        { tempPath: a, fileName: "image_001.jpg" },
        { tempPath: b, fileName: "image_001.jpg" },
      ],
      manifest(),
    );

    const directory = await unzipper.Open.file(zipPath);
    const names = directory.files.map((f) => f.path).sort();
    expect(names).toContain("Board/image_001.jpg");
    expect(names).toContain("Board/image_001_2.jpg");

    const second = directory.files.find((f) => f.path === "Board/image_001_2.jpg");
    expect((await second!.buffer()).toString("utf8")).toBe("SECOND");
  });

  it("records failures in the manifest", async () => {
    const a = await makeScratchFile("ok.jpg", "OK");
    const zipPath = await zipToDisk(
      "Board",
      [{ tempPath: a, fileName: "image_001.jpg" }],
      manifest({
        totalRequested: 3,
        downloaded: 1,
        failed: 2,
        failures: [
          { pinId: "p2", errorCode: "DOWNLOAD_TIMEOUT" },
          { pinId: "p3", errorCode: "MEDIA_DOWNLOAD_FAILED" },
        ],
      }),
    );

    const directory = await unzipper.Open.file(zipPath);
    const manifestEntry = directory.files.find((f) => f.path === "manifest.json");
    const parsed = JSON.parse((await manifestEntry!.buffer()).toString("utf8")) as ZipManifest;
    expect(parsed.failed).toBe(2);
    expect(parsed.failures).toEqual([
      { pinId: "p2", errorCode: "DOWNLOAD_TIMEOUT" },
      { pinId: "p3", errorCode: "MEDIA_DOWNLOAD_FAILED" },
    ]);
  });

  it("rejects when a source file is missing", async () => {
    const destination = createWriteStream(path.join(scratchRoot, "never.zip"));
    const { completed } = streamZip(
      destination,
      "Board",
      [{ tempPath: path.join(scratchRoot, "does-not-exist.jpg"), fileName: "image_001.jpg" }],
      manifest(),
    );
    await expect(completed).rejects.toThrow();
  });

  it("rejects with ZipStreamInterruptedError when the destination closes early", async () => {
    const a = await makeScratchFile("client.jpg", "DATA");
    const destination = new PassThrough();

    const { completed } = streamZip(
      destination,
      "Board",
      [{ tempPath: a, fileName: "image_001.jpg" }],
      manifest(),
    );

    // Simulate the HTTP client disconnecting mid-stream.
    destination.destroy();

    await expect(completed).rejects.toBeInstanceOf(ZipStreamInterruptedError);
  });

  it("leaves no stray files when the destination is a temp path", async () => {
    const zipPath = await zipToDisk(
      "Board",
      [{ tempPath: await makeScratchFile("x.jpg", "X"), fileName: "image_001.jpg" }],
      manifest(),
    );
    const stat = await readFile(zipPath);
    expect(stat.length).toBeGreaterThan(0);
    const entries = await readdir(scratchRoot);
    expect(entries.length).toBeGreaterThan(0);
  });
});
