import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

const ALLOWED_ORIGIN = "http://localhost:5173";
const app = createApp();

describe("CORS", () => {
  it("answers preflight OPTIONS with CORS headers for an allowed origin", async () => {
    const res = await request(app)
      .options("/api/board/extract")
      .set("Origin", ALLOWED_ORIGIN)
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "content-type");

    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);
    expect(res.headers["access-control-allow-methods"]).toContain("POST");
    expect(res.headers["access-control-allow-headers"]).toContain("Content-Type");
    expect(res.headers.vary).toContain("Origin");
  });

  it("sets Access-Control-Allow-Origin on actual responses", async () => {
    const res = await request(app).get("/api/health").set("Origin", ALLOWED_ORIGIN);

    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);
    expect(res.headers.vary).toContain("Origin");
  });

  it("omits CORS headers for a disallowed origin", async () => {
    const res = await request(app)
      .get("/api/health")
      .set("Origin", "https://evil.example");

    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("omits CORS headers when no Origin is sent (same-origin, curl, tests)", async () => {
    const res = await request(app).get("/api/health");

    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it.each(["https://board-zip.vercel.app", "https://board-zipp.vercel.app"])(
    "allows the deployed Vercel frontend origin %s",
    async (origin) => {
      const res = await request(app)
        .options("/api/board/extract")
        .set("Origin", origin)
        .set("Access-Control-Request-Method", "POST")
        .set("Access-Control-Request-Headers", "content-type");

      expect(res.status).toBe(204);
      expect(res.headers["access-control-allow-origin"]).toBe(origin);
    },
  );

  it("still returns JSON 404 for unknown API routes after CORS handling", async () => {
    const res = await request(app)
      .get("/api/does-not-exist")
      .set("Origin", ALLOWED_ORIGIN);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
    expect(res.headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);
  });
});
