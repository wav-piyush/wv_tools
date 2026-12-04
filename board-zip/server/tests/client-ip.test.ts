import { describe, expect, it } from "vitest";
import type { Request } from "express";
import { clientRateLimitKey } from "../src/utils/client-ip.util.js";

function fakeReq(headers: Record<string, string>, ip?: string): Request {
  return {
    headers,
    ip,
    socket: { remoteAddress: "10.0.0.1" },
  } as unknown as Request;
}

describe("clientRateLimitKey", () => {
  it("prefers CF-Connecting-IP (edge-set, unspoofable through Cloudflare)", () => {
    const key = clientRateLimitKey(
      fakeReq({
        "cf-connecting-ip": "203.0.113.7",
        "x-forwarded-for": "9.9.9.9, 203.0.113.7",
      }),
    );
    expect(key).toContain("203.0.113.7");
  });

  it("falls back to the left-most X-Forwarded-For entry", () => {
    const key = clientRateLimitKey(
      fakeReq({ "x-forwarded-for": "198.51.100.3, 10.0.0.9" }),
    );
    expect(key).toContain("198.51.100.3");
  });

  it("falls back to req.ip when no proxy headers exist (local dev)", () => {
    const key = clientRateLimitKey(fakeReq({}, "127.0.0.1"));
    expect(key).toContain("127.0.0.1");
  });

  it("gives different keys to different clients", () => {
    const a = clientRateLimitKey(fakeReq({ "cf-connecting-ip": "1.1.1.1" }));
    const b = clientRateLimitKey(fakeReq({ "cf-connecting-ip": "2.2.2.2" }));
    expect(a).not.toBe(b);
  });

  it("ignores blank proxy header values", () => {
    const key = clientRateLimitKey(
      fakeReq({ "cf-connecting-ip": "   ", "x-forwarded-for": "" }, "127.0.0.1"),
    );
    expect(key).toContain("127.0.0.1");
  });
});
