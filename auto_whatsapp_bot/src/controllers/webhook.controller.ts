import { Request, Response } from "express";
import { z } from "zod";
import { env } from "../config/env";
import { processIncomingMessage } from "../handlers/message.handler";
import type { WebhookMessage, WebhookPayload, WebhookStatus } from "../types/whatsapp.types";

/**
 * Permissive structural validation of the webhook envelope.
 *
 * We only care that the shape is what we expect; individual messages/statuses
 * are sanitized separately so missing fields never crash processing.
 */
const webhookPayloadSchema = z.object({
  object: z.string().optional(),
  entry: z
    .array(
      z.object({
        id: z.string().optional(),
        changes: z
          .array(
            z.object({
              field: z.string().optional(),
              value: z
                .looseObject({
                  messages: z.array(z.unknown()).optional(),
                  statuses: z.array(z.unknown()).optional(),
                })
                .optional(),
            })
          )
          .optional(),
      })
    )
    .optional(),
});

/** Returns a safe message object, or null when required fields are missing. */
function toWebhookMessage(raw: unknown): WebhookMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as Record<string, unknown>;

  if (typeof candidate.from !== "string" || candidate.from.length === 0) return null;
  if (typeof candidate.id !== "string" || candidate.id.length === 0) return null;

  return {
    from: candidate.from,
    id: candidate.id,
    timestamp: typeof candidate.timestamp === "string" ? candidate.timestamp : "",
    type: typeof candidate.type === "string" ? candidate.type : "unknown",
    text:
      typeof candidate.text === "object" && candidate.text !== null
        ? (candidate.text as WebhookMessage["text"])
        : undefined,
  };
}

/** Returns a safe status object, or null when required fields are missing. */
function toWebhookStatus(raw: unknown): WebhookStatus | null {
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as Record<string, unknown>;

  if (typeof candidate.id !== "string" || candidate.id.length === 0) return null;
  if (typeof candidate.status !== "string" || candidate.status.length === 0) return null;

  return {
    id: candidate.id,
    status: candidate.status,
    timestamp: typeof candidate.timestamp === "string" ? candidate.timestamp : undefined,
    recipient_id: typeof candidate.recipient_id === "string" ? candidate.recipient_id : undefined,
    errors: Array.isArray(candidate.errors)
      ? (candidate.errors as WebhookStatus["errors"])
      : undefined,
  };
}

/**
 * GET /webhook — Meta webhook verification handshake.
 *
 * Meta sends hub.mode, hub.verify_token and hub.challenge. We echo the
 * challenge back as plain text when both checks pass, otherwise 403.
 * (This is the verify token, completely separate from the API access token.)
 */
export function verifyWebhook(req: Request, res: Response): void {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === env.WHATSAPP_VERIFY_TOKEN && typeof challenge === "string") {
    console.log("[webhook] Verification succeeded");
    res.status(200).type("text/plain").send(challenge);
    return;
  }

  console.warn(
    `[webhook] Verification failed (mode=${String(mode)}, token_match=${
      token === env.WHATSAPP_VERIFY_TOKEN
    })`
  );
  res.status(403).type("text/plain").send("Verification failed");
}

/**
 * POST /webhook — receives actual events from Meta.
 *
 * The signature has already been verified by middleware in webhook.routes.ts.
 * We extract messages/statuses, reply 200 immediately, then process the
 * messages asynchronously so Meta is never kept waiting.
 */
export function handleWebhook(req: Request, res: Response): void {
  const parsed = webhookPayloadSchema.safeParse(req.body);

  if (!parsed.success) {
    console.warn("[webhook] Ignoring malformed payload:", parsed.error.issues[0]?.message);
    res.status(200).send("OK");
    return;
  }

  const payload = parsed.data as WebhookPayload;

  const messages: WebhookMessage[] = [];
  const statuses: WebhookStatus[] = [];

  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      // Only the "messages" field carries messages/statuses for this bot.
      if (change.field !== "messages" || !change.value) continue;

      for (const raw of change.value.messages ?? []) {
        const message = toWebhookMessage(raw);
        if (message) messages.push(message);
        else console.warn("[webhook] Skipping message with missing required fields");
      }

      for (const raw of change.value.statuses ?? []) {
        const status = toWebhookStatus(raw);
        if (status) statuses.push(status);
      }
    }
  }

  // Status updates (sent/delivered/read/failed) are never treated as incoming
  // user messages — they are only logged.
  for (const status of statuses) {
    console.log(`[webhook] Status update: ${status.status} for message ${status.id}`);
    if (status.errors?.length) {
      console.warn("[webhook] Status errors:", JSON.stringify(status.errors));
    }
  }

  for (const message of messages) {
    console.log(
      `[webhook] Incoming message: from=${message.from} id=${message.id} type=${message.type}`
    );
  }

  // Acknowledge Meta right away; processing continues below without blocking.
  res.status(200).send("OK");

  if (messages.length === 0) return;

  // Detached async processing. This is the single place that triggers replies,
  // so it can later be replaced by enqueueing to a queue/worker.
  void (async () => {
    for (const message of messages) {
      try {
        await processIncomingMessage(message);
      } catch (error) {
        console.error(
          `[webhook] Failed to process message ${message.id}:`,
          error instanceof Error ? error.message : error
        );
      }
    }
  })();
}
