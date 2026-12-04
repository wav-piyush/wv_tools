import { ipKeyGenerator } from "express-rate-limit";
import type { Request } from "express";

/**
 * Stable per-client key for rate limiting.
 *
 * On Render the app sits behind Cloudflare + Render's router, so `req.ip`
 * is a proxy address shared by every visitor — keying on it would collapse
 * the limits into a single global bucket (one visitor could starve everyone).
 * Prefer Cloudflare's `CF-Connecting-IP` (written by the edge, cannot be
 * spoofed through Cloudflare), then the left-most `X-Forwarded-For` entry,
 * then `req.ip` for direct/local traffic.
 */
export function clientRateLimitKey(req: Request): string {
  const cf = req.headers["cf-connecting-ip"];
  if (typeof cf === "string" && cf.trim() !== "") {
    return ipKeyGenerator(cf.trim());
  }

  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim() !== "") {
    const first = forwarded.split(",")[0]?.trim();
    if (first !== undefined && first !== "") return ipKeyGenerator(first);
  }

  return ipKeyGenerator(req.ip ?? req.socket.remoteAddress ?? "unknown");
}
