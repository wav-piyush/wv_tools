import axios from "axios";
import { env } from "../config/env";

/** Timeout for outgoing WhatsApp Cloud API requests. */
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * Sends a plain text message through the official WhatsApp Cloud API.
 *
 * POST https://graph.facebook.com/{API_VERSION}/{PHONE_NUMBER_ID}/messages
 *
 * Throws an Error on network failure, timeout, or a non-2xx response so the
 * caller can log it. Never logs the access token or the Authorization header
 * (axios errors carry a `config` object containing them, so we only ever log
 * the response status and Meta's error body).
 */
export async function sendTextMessage(recipient: string, message: string): Promise<void> {
  const url = `https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`;

  const body = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: recipient,
    type: "text",
    text: {
      preview_url: false,
      body: message,
    },
  };

  try {
    await axios.post(url, body, {
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
        "Content-Type": "application/json",
      },
      timeout: REQUEST_TIMEOUT_MS,
    });

    console.log(`[whatsapp] Message sent to ${recipient}`);
  } catch (error) {
    if (axios.isAxiosError(error)) {
      if (error.code === "ECONNABORTED") {
        console.error(`[whatsapp] Request to WhatsApp API timed out after ${REQUEST_TIMEOUT_MS}ms`);
        throw new Error("WhatsApp API request timed out");
      }

      if (error.response) {
        // Log status + Meta's error body only. Never error.config: it holds
        // the Authorization header and access token.
        console.error(
          `[whatsapp] API error ${error.response.status} ${error.response.statusText} ->`,
          JSON.stringify(error.response.data)
        );
        throw new Error(`WhatsApp API request failed with status ${error.response.status}`);
      }

      console.error(`[whatsapp] Network error reaching WhatsApp API: ${error.message}`);
      throw new Error(`WhatsApp API request failed: ${error.message}`);
    }

    throw error;
  }
}
