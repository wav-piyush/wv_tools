import type { NextFunction, Request, Response } from "express";

/**
 * Minimal security headers for every response (API JSON and the served UI).
 * Hand-rolled to avoid an extra dependency.
 */
export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  // Prevent MIME-type sniffing of responses.
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Prevent the API/UI from being embedded in frames (clickjacking).
  res.setHeader("X-Frame-Options", "DENY");
  // Never leak the referrer to Pinterest or anyone else.
  res.setHeader("Referrer-Policy", "no-referrer");
  // Block powerful browser features the app never uses.
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  next();
}
