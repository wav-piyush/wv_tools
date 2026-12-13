import { NextFunction, Request, Response, Router } from "express";
import crypto from "crypto";
import { env } from "../config/env";
import { handleWebhook, verifyWebhook } from "../controllers/webhook.controller";

/**
 * Verifies Meta's webhook signature: X-Hub-Signature-256 = "sha256=<hex>".
 *
 * The HMAC is computed over the ORIGINAL raw request body (req.rawBody),
 * which Express stored via the JSON parser's `verify` callback in server.ts.
 * We never re-serialize req.body for this check.
 */
function verifySignature(req: Request, res: Response, next: NextFunction): void {
  const signature = req.header("x-hub-signature-256");

  if (!signature) {
    console.warn("[webhook] Rejected request: missing X-Hub-Signature-256 header");
    res.status(401).json({ error: "Missing signature" });
    return;
  }

  if (!req.rawBody) {
    console.warn("[webhook] Rejected request: raw body unavailable for signature check");
    res.status(401).json({ error: "Raw body unavailable" });
    return;
  }

  const [algorithm, signatureHash] = signature.split("=");

  if (algorithm !== "sha256" || !signatureHash) {
    console.warn("[webhook] Rejected request: unsupported signature algorithm");
    res.status(401).json({ error: "Invalid signature format" });
    return;
  }

  const expected = crypto
    .createHmac("sha256", env.META_APP_SECRET)
    .update(req.rawBody)
    .digest("hex");

  const expectedBuffer = Buffer.from(expected, "utf8");
  const receivedBuffer = Buffer.from(signatureHash, "utf8");

  const isValid =
    expectedBuffer.length === receivedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, receivedBuffer);

  if (!isValid) {
    console.warn("[webhook] Rejected request: invalid signature");
    res.status(403).json({ error: "Invalid signature" });
    return;
  }

  next();
}

export const webhookRouter: Router = Router();

// GET is Meta's verification handshake — no signature required.
webhookRouter.get("/webhook", verifyWebhook);

// POST carries real events — signature required.
webhookRouter.post("/webhook", verifySignature, handleWebhook);
