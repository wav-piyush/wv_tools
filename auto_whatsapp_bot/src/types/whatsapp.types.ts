/**
 * Types for the Meta WhatsApp Cloud API webhook payload.
 *
 * These are intentionally loose: Meta may add fields we do not know about,
 * so we only model the parts this application actually reads.
 */

/** A single inbound message sent by a user. */
export interface WebhookMessage {
  from: string;
  id: string;
  timestamp: string;
  type: string;
  text?: { body?: string };
}

/** A message status update (sent / delivered / read / failed). */
export interface WebhookStatus {
  id: string;
  status: "sent" | "delivered" | "read" | "failed" | string;
  timestamp?: string;
  recipient_id?: string;
  errors?: Array<{ code?: number; title?: string; message?: string }>;
}

/** The `value` object inside a `messages` change. */
export interface WebhookChangeValue {
  messaging_product?: string;
  metadata?: {
    phone_number_id?: string;
    display_phone_number?: string;
  };
  contacts?: Array<{
    profile?: { name?: string };
    wa_id?: string;
  }>;
  messages?: WebhookMessage[];
  statuses?: WebhookStatus[];
}

/** One change entry in the webhook payload. */
export interface WebhookChange {
  field?: string;
  value?: WebhookChangeValue;
}

export interface WebhookEntry {
  id?: string;
  changes?: WebhookChange[];
}

/** The full POST /webhook body. */
export interface WebhookPayload {
  object?: string;
  entry?: WebhookEntry[];
}

/**
 * Express Request augmentation: the JSON parser's `verify` callback stores the
 * original raw request bytes here so the HMAC signature check can run against
 * exactly what Meta signed (never against JSON.stringify(req.body)).
 */
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      rawBody?: Buffer;
    }
  }
}
