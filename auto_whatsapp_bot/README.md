# WhatsApp Bot — Cloud API Webhook Server

A simple, single-server WhatsApp bot backend built with the official **Meta WhatsApp Cloud API**.

It handles webhook verification, receives incoming WhatsApp messages, runs simple rule-based logic, and replies through the WhatsApp Cloud API. One Express application, deployable as a **single Render Web Service**.

## Features

- ✅ GET webhook verification (Meta handshake)
- ✅ POST webhook receiver with `X-Hub-Signature-256` HMAC signature verification
- ✅ Incoming text messages with rule-based replies
- ✅ Message status updates (sent / delivered / read / failed) logged safely
- ✅ Duplicate message suppression via message IDs
- ✅ Unsupported message types ignored gracefully (no crashes)
- ✅ Environment validation at startup with clear error messages
- ✅ Health check endpoint for Render
- ✅ No databases, queues, or extra services required

## How the Webhook Works

```text
User sends WhatsApp message
          |
          v
       Meta API
          |
          v
   POST /webhook
          |
          v
   Verify X-Hub-Signature-256 signature
          |
          v
   Parse webhook payload
          |
          v
   Extract sender, message ID, type, text
          |
          v
   Message Handler (dedupe + rule-based reply)
          |
          v
   WhatsApp Service (axios to Graph API)
          |
          v
   WhatsApp Cloud API
          |
          v
   User receives reply
```

The server responds `200 OK` to Meta **immediately** after validating the payload, then processes the message asynchronously. Meta is never kept waiting.

### GET vs POST

| | `GET /webhook` | `POST /webhook` |
|---|---|---|
| Purpose | Meta webhook **verification handshake** | Receives **actual events** |
| Auth | `hub.verify_token` must equal `WHATSAPP_VERIFY_TOKEN` | `X-Hub-Signature-256` HMAC signature required |
| Payload | Query parameters only | JSON body (messages, statuses) |
| Success | Returns `hub.challenge` as plain text | Returns `200 OK` |
| Failure | `403` | `401` (missing) / `403` (invalid) |

> The **verify token** (`WHATSAPP_VERIFY_TOKEN`) is a shared secret you invent for the handshake. The **access token** (`WHATSAPP_ACCESS_TOKEN`) is Meta's API credential for sending messages. They are completely separate.

## Prerequisites

- **Node.js 18+**
- **npm**
- A **Meta Developer** account with a WhatsApp app: https://developers.facebook.com
- **ngrok** or **Cloudflare Tunnel** for local testing (optional)

## Local Installation

```bash
git clone <your-repo-url>
cd whatsapp-bot
npm install
```

## Environment Variables

Copy the example file and fill in your values:

```bash
cp .env.example .env
```

```env
PORT=3000

WHATSAPP_VERIFY_TOKEN=          # Any secret string YOU invent (used in the Meta handshake)

WHATSAPP_ACCESS_TOKEN=          # Meta Graph API access token

WHATSAPP_PHONE_NUMBER_ID=       # Your WhatsApp phone number ID

WHATSAPP_BUSINESS_ACCOUNT_ID=   # Optional — not required for the initial version

WHATSAPP_API_VERSION=v21.0      # Graph API version, e.g. v21.0

META_APP_SECRET=                # Meta App Secret (used to verify webhook signatures)
```

| Variable | Required | Description |
|---|---|---|
| `PORT` | No (default `3000`) | Port the server listens on |
| `WHATSAPP_VERIFY_TOKEN` | **Yes** | Secret string you create; must match what you enter in the Meta dashboard |
| `WHATSAPP_ACCESS_TOKEN` | **Yes** | Graph API token used to call the WhatsApp API |
| `WHATSAPP_PHONE_NUMBER_ID` | **Yes** | Identifies the WhatsApp business phone number |
| `WHATSAPP_BUSINESS_ACCOUNT_ID` | No | Reserved for future use |
| `WHATSAPP_API_VERSION` | **Yes** | Graph API version used in the API URL |
| `META_APP_SECRET` | **Yes** | App secret used to verify `X-Hub-Signature-256` |

The app validates these on startup and exits with a clear error listing anything missing or empty. **Never commit `.env`** — it is already in `.gitignore`.

### Where to find the values (Meta Dashboard)

1. Go to https://developers.facebook.com → **My Apps** → your app.
2. **WhatsApp → API Setup**: copy the **Phone number ID** and generate/copy a **temporary access token** (for production use a permanent System User token).
3. **Settings → Basic**: copy the **App Secret**.
4. For a permanent token: **Business Settings → System Users → Generate token** with `whatsapp_business_messaging` and `whatsapp_business_management` permissions.

## Running Locally

Development (auto-reload on changes):

```bash
npm run dev
```

Production build:

```bash
npm run build
npm start
```

Verify it is running:

```bash
curl http://localhost:3000/health
# {"status":"ok","service":"whatsapp-bot"}
```

## Exposing Localhost to the Internet

Meta must reach your webhook over HTTPS, so tunnel your local server.

**ngrok:**

```bash
ngrok http 3000
```

Copy the forwarded URL, e.g. `https://abc123.ngrok-free.app`.

**Cloudflare Tunnel:**

```bash
cloudflared tunnel --url http://localhost:3000
```

Your webhook URL becomes:

```text
https://YOUR-TUNNEL-URL/webhook
```

## Configuring the Webhook in Meta Developer Dashboard

1. Open your app at https://developers.facebook.com.
2. Go to **WhatsApp → Configuration → Webhook**.
3. Click **Set up a webhook** (or edit the existing one):
   - **Callback URL**: `https://YOUR-RENDER-SERVICE.onrender.com/webhook` (or your ngrok/tunnel URL)
   - **Verify token**: a secret string — it must **exactly equal** the value of `WHATSAPP_VERIFY_TOKEN` in your `.env`
4. Meta sends a `GET /webhook?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...` request. Your server echoes the challenge back and Meta confirms.
5. Under **Webhook fields**, subscribe to the **`messages`** field and mark it **active**. This delivers incoming messages and status updates to your server.
6. (Optional) Add your callback URL under **App settings → Webhooks** for the app-level subscription as well.

> If verification fails with `403`, your `WHATSAPP_VERIFY_TOKEN` does not match what you typed in the dashboard. Fix one side so both are identical.

## Deploying on Render

1. Push the project to a GitHub repository.
2. On [Render](https://render.com) → **New → Web Service** → connect the repo.
3. Configure:

   | Setting | Value |
   |---|---|
   | Name | `whatsapp-bot` (or your choice) |
   | Runtime | `Node` |
   | Build Command | `npm install && npm run build` |
   | Start Command | `npm start` |

4. Add these environment variables (Render → **Environment**):

   | Key | Value |
   |---|---|
   | `WHATSAPP_VERIFY_TOKEN` | Your chosen verify token |
   | `WHATSAPP_ACCESS_TOKEN` | Meta access token |
   | `WHATSAPP_PHONE_NUMBER_ID` | Phone number ID |
   | `WHATSAPP_BUSINESS_ACCOUNT_ID` | *(optional)* |
   | `WHATSAPP_API_VERSION` | `v21.0` |
   | `META_APP_SECRET` | Meta app secret |

   `PORT` is provided automatically by Render and read from `process.env.PORT` — no need to set it.
5. Deploy. Your endpoints will be:

   ```text
   https://YOUR-RENDER-SERVICE.onrender.com/health
   https://YOUR-RENDER-SERVICE.onrender.com/webhook
   ```
6. Point the Meta webhook callback URL at `https://YOUR-RENDER-SERVICE.onrender.com/webhook`.

> Render's free tier spins down idle services; the first request after idle may take ~30s. Use a paid instance for reliable webhook delivery.

## Testing the Bot

1. Start the server locally (or deploy to Render).
2. Expose it with ngrok / Cloudflare Tunnel and configure the webhook in the Meta dashboard.
3. Add your test WhatsApp number to the app's **Allowed recipients** (WhatsApp → API Setup → To).
4. Send a WhatsApp message to your WhatsApp business number:

   | You send | Bot replies |
   |---|---|
   | `hi` / `hello` / `hey` | `Hey! How can I help you?` |
   | `help` | `Here are the available commands.` |
   | `about` | `I am a WhatsApp bot built using Node.js.` |
   | `time` | Current server time (UTC) |
   | anything else | `Sorry, I didn't understand that. Type 'help' for assistance.` |

Matching is case-insensitive and trims whitespace (`HELLO`, `  Hi  ` all work).

### Testing the verification endpoint manually

```bash
curl "http://localhost:3000/webhook?hub.mode=subscribe&hub.verify_token=YOUR_TOKEN&hub.challenge=12345"
# 12345   (HTTP 200)
```

### Testing signature rejection manually

Send a POST without a signature — it must be rejected:

```bash
curl -i -X POST http://localhost:3000/webhook \
  -H "Content-Type: application/json" \
  -d '{"object":"whatsapp_business_account","entry":[]}'
# HTTP/1.1 401 Missing signature
```

## Project Structure

```text
whatsapp-bot/
│
├── src/
│   ├── config/
│   │   └── env.ts                  # Loads and validates environment variables (Zod)
│   ├── routes/
│   │   └── webhook.routes.ts       # GET/POST /webhook + signature verification middleware
│   ├── controllers/
│   │   └── webhook.controller.ts   # Verification handshake + webhook event processing
│   ├── services/
│   │   └── whatsapp.service.ts     # All WhatsApp Cloud API communication (axios)
│   ├── handlers/
│   │   └── message.handler.ts      # Business logic: dedupe + rule-based replies
│   ├── types/
│   │   └── whatsapp.types.ts       # Webhook payload types + rawBody augmentation
│   └── server.ts                   # Express app setup, middleware, health check, listener
│
├── .env.example
├── .gitignore
├── package.json
├── tsconfig.json
└── README.md
```

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Run with auto-reload (tsx watch) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run the production build (`node dist/server.js`) |

## Notes & Limitations (initial version)

- Processes **text messages only**; other types are logged and ignored.
- Duplicate suppression and reply state are **in-memory** — fine for a single instance, and designed so processing can later move to a queue.
- No database, no Redis, no workers — one process handles everything.
