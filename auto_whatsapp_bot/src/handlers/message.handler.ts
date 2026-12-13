import { sendTextMessage } from "../services/whatsapp.service";
import type { WebhookMessage } from "../types/whatsapp.types";

/**
 * Simple rule-based reply logic. No AI/LLM involved.
 *
 * Matching is case-insensitive and whitespace-trimmed.
 */
function generateReply(text: string): string {
  const normalized = text.trim().toLowerCase();

  if (normalized.length === 0) {
    return "Sorry, I didn't understand that. Type 'help' for assistance.";
  }

  if (["hi", "hello", "hey"].includes(normalized)) {
    return "Hey! How can I help you?";
  }

  if (normalized === "help") {
    return "Here are the available commands.";
  }

  if (normalized === "about") {
    return "I am a WhatsApp bot built using Node.js.";
  }

  if (normalized === "time") {
    return `Current server time: ${new Date().toLocaleString("en-GB", { timeZone: "UTC" })} UTC`;
  }

  return "Sorry, I didn't understand that. Type 'help' for assistance.";
}

/**
 * Duplicate suppression.
 *
 * We keep a bounded set of already-processed message IDs so the same webhook
 * event (Meta may retry) never triggers two replies. This is in-memory only;
 * when a queue is introduced later, this check can move along with it.
 */
const MAX_PROCESSED_IDS = 5_000;
const processedMessageIds = new Set<string>();

function isDuplicate(messageId: string): boolean {
  if (processedMessageIds.has(messageId)) {
    return true;
  }

  processedMessageIds.add(messageId);

  // Simple FIFO eviction so the set cannot grow forever.
  if (processedMessageIds.size > MAX_PROCESSED_IDS) {
    const oldest = processedMessageIds.values().next().value;
    if (oldest !== undefined) {
      processedMessageIds.delete(oldest);
    }
  }

  return false;
}

/**
 * Business entry point for one inbound user message.
 *
 * - Skips duplicates (logged).
 * - Skips non-text message types (logged, ignored for now).
 * - Generates a reply and passes the sender number + reply to the WhatsApp service.
 *
 * Errors from the WhatsApp service are re-thrown so the caller can log them
 * without crashing the process.
 */
export async function processIncomingMessage(message: WebhookMessage): Promise<void> {
  const sender = message.from;
  const messageId = message.id;

  if (isDuplicate(messageId)) {
    console.log(`[handler] Duplicate message ignored: ${messageId}`);
    return;
  }

  if (message.type !== "text") {
    console.log(`[handler] Unsupported message type "${message.type}" from ${sender} - ignored`);
    return;
  }

  const text = message.text?.body;
  if (typeof text !== "string") {
    console.log(`[handler] Text message without body from ${sender} - ignored`);
    return;
  }

  console.log(`[handler] Message from ${sender}: "${text}"`);

  const reply = generateReply(text);

  await sendTextMessage(sender, reply);

  console.log(`[handler] Replied to ${sender}`);
}
