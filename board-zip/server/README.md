# batch-board — Pinterest Public Board Bulk Downloader.

A lightweight Node.js + TypeScript backend that accepts a public Pinterest board
URL, extracts the board's Pins, lets the client select media, and streams the
selected files back as a ZIP archive.

No Pinterest cookies. No database. Works **without any credentials** (latest
~25 Pins via the public RSS feed), or **with an optional Pinterest API token**
for complete board extraction (see [Authentication](#5-authentication-optional-full-board-extraction)).

---

## 1. Feasibility findings (Phase 1) — read this first

Before any extraction code was written, each candidate source was investigated
and empirically tested (December 2026). Public accessibility does **not** imply
that automated extraction is permitted, and Pinterest's
[Terms of Service](https://www.pinterest.com/en/terms-of-service) and
[Developer Guidelines](https://policy.pinterest.com/en/developer-guidelines)
expressly prohibit scraping or automated data extraction except as Pinterest
permits.

| Candidate source | Verified result | Usable for this project? |
|---|---|---|
| **Pinterest API v5** (with token) | Official, documented, complete: bookmark pagination, real `pin_count`, video media. **Restriction:** `GET /boards` and `GET /boards/{id}/pins` only return boards **owned by (or shared with) the authorized account**; other users' boards need "pinner data access" approval (403 `PINNER_DATA_ACCESS_DENIED` since 14 Sep 2026, granted via a Pinterest account manager). No endpoint accepts a board URL — `board_id` must be numeric. | ✅ **Used when `PINTEREST_ACCESS_TOKEN` is set** — full extraction of your own boards. |
| **oEmbed** (`pinterest.com/oembed.json`) | Works without credentials, but a **board** response is only an `<iframe>` embed and a **Pin** response contains just title/author/236px thumbnail. | ❌ Cannot enumerate a board's Pins or yield downloadable media. |
| **Board RSS feed** (`pinterest.com/{user}/{board}.rss`) | Works unauthenticated: returns the latest ~25 items with Pin links, titles, and `i.pinimg.com` image URLs. No pagination (`?page=2` identical), no videos, no totals. | ✅ **Default unauthenticated source** — with hard limits below. |
| **Third-party downloader APIs** | Exist, but are paid, credential-gated, and their authorization/reliability is unverifiable. | ❌ Excluded (no unnecessary external APIs). |
| **Board HTML page / internal `resource/` endpoints** | The server-rendered page embeds `pin_count` but only the same ~25 Pins; full enumeration requires Pinterest's undocumented cursor endpoints. | ❌ Scraping / undocumented endpoints / ToS violation — excluded. |

### Two extraction modes

| | No token (default) | With `PINTEREST_ACCESS_TOKEN` |
|---|---|---|
| Provider | RSS feed | Pinterest API v5 |
| `provider` in response | `"rss"` | `"api5"` |
| Board coverage | Latest ~25 Pins | **Complete board** (paginated until exhaustion, capped by `MAX_PINS_PER_BOARD`) |
| `totalPins` | omitted (feed doesn't report it) | real `pin_count` from the API |
| Videos | never | when the API exposes `video_url` (see limitations) |
| Works for | any public board | only boards **owned by / shared with** the token's account |
| On provider failure | error response | in `auto` mode: degrades to RSS (response shows `provider:"rss"`); in explicit `api5` mode: fails with `AUTH_FAILED` |

### What the RSS source does not provide (documented limitations)

- **No pagination** — `?page=2` returns identical content; there is no way to
  enumerate beyond the latest ~25 items
- **No video URLs** — feeds contain images only
- **No total Pin count** — `totalPins` is omitted from RSS responses rather
  than guessed
- **No guarantee** — the feed is undocumented and unpromised; Pinterest may
  refuse, rate-limit, or remove it without notice (datacenter IPs are
  sometimes blocked)
- **Thumbnails only** — media URLs are derived to `originals`; the download
  service falls back to the 236px thumbnail if that fails

If Pinterest withdraws the feed **and** no token is configured,
`POST /api/board/extract` fails cleanly with `EXTRACTION_UNAVAILABLE` — no
scraping, private-API, or anti-bot workaround will be substituted. Both
providers sit behind the `PinterestService` interface
(`src/services/pinterest-provider.ts`), so sources can change without
touching routes, controllers, or the download pipeline.

---

## 2. Installation

Requires **Node.js ≥ 20**.

```bash
cd batch_board
npm install
cp .env.example .env
```

## 3. Configuration (`.env`)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `5000` | HTTP port |
| `NODE_ENV` | `development` | `development` \| `test` \| `production` |
| `TEMP_DIR` | `./temp` | Scratch space for media files (auto-cleaned) |
| `MAX_PINS_PER_BOARD` | `200` | Upper bound on extracted pins per request |
| `MAX_SELECTED_PINS` | `100` | Max pin IDs per download request |
| `MAX_FILE_SIZE_MB` | `50` | Per-file size limit |
| `MAX_TOTAL_DOWNLOAD_MB` | `500` | Total bytes per ZIP operation |
| `DOWNLOAD_CONCURRENCY` | `3` | Parallel media downloads |
| `REQUEST_TIMEOUT_MS` | `15000` | Timeout for each upstream request |
| `SELECTION_TTL_MS` | `900000` | Lifetime of a download selection (15 min) |
| `PINTEREST_PROVIDER` | `auto` | `auto` \| `api5` \| `rss` — see [modes](#two-extraction-modes) |
| `PINTEREST_ACCESS_TOKEN` | *(empty)* | Optional API v5 token; enables full-board extraction |
| `CORS_ORIGIN` | localhost + Vercel URLs | Comma-separated browser origins allowed to call the API cross-origin |

All variables are validated with Zod at startup; invalid configuration aborts
boot with a descriptive log line. `PINTEREST_PROVIDER=api5` without a token
also aborts boot (fail fast, clear message). The token is never logged,
returned, or written anywhere except `.env`.

## 4. Commands

```bash
npm run dev         # develop with hot reload (tsx watch)
npm run build       # compile to dist/
npm start           # run compiled build
npm run typecheck   # tsc --noEmit
npm test            # vitest run (124 tests, no network required)
```

## 5. Authentication (optional, full-board extraction)

Without a token everything works as-is via the RSS feed (~latest 25 Pins).
To extract **complete boards** (own/shared boards only — see limitations):

1. Go to <https://developers.pinterest.com/> and create an app
   (a personal/developer app is enough; no approval needed for your own data).
2. Generate an access token with the scopes **`boards:read`** and
   **`pins:read`**.
3. Put it in `.env`:

   ```dotenv
   PINTEREST_ACCESS_TOKEN=your_token_here
   PINTEREST_PROVIDER=auto
   ```

4. Restart the server. Extract responses will now show `"provider": "api5"`,
   `totalPins`, and every Pin of the board (up to `MAX_PINS_PER_BOARD`).

Notes:

- **Known Pinterest issue:** if every API call returns HTTP 401
  `{"code":3,"message":"Your application consumer type is not supported, please contact support."}`,
  your app's **Trial access is still pending or denied** — the token is fine,
  the app itself hasn't been activated yet (a documented Pinterest approval
  backlog since mid-2026). To resolve: complete *all* app Details fields
  (name, website, privacy policy URL, purpose) at
  <https://developers.pinterest.com/>, check the app's access status on the
  Configure tab, then file a support ticket via the Pinterest Business
  Community (moderators send a personalized ticket link — never post your
  App ID or token publicly). While pending, this backend simply keeps using
  RSS mode; no code changes are needed after approval.
- Apps registered **before 14 Sep 2026** are unaffected by the pinner-data
  approval rule; newer apps read their authorizing account's own boards
  without approval, but other users' boards return 403
  `PINNER_DATA_ACCESS_DENIED` (approval goes through a Pinterest account
  manager — this backend cannot bypass it, and does not try).
- In `auto` mode, any API-side failure (bad token, upstream trouble) logs a
  warning and degrades to the RSS feed — the response's `provider` field
  always tells you which source answered. Set `PINTEREST_PROVIDER=api5` for
  strict behavior (failures surface as `AUTH_FAILED` instead).
- Tokens are secrets: keep `.env` out of version control (it is gitignored).

## 6. API

Base URL: `http://localhost:5000`

Every response uses the envelope `{ "success": true, "data": ... }` or
`{ "success": false, "error": { "code", "message" } }`. Internal stack traces,
secrets, and upstream response details are never returned.

### `GET /api/health`

```json
{ "success": true, "data": { "status": "ok" } }
```

### `POST /api/board/extract`

Validate the URL, fetch the board feed, normalize Pins, and issue a
**selection ID** binding the media to this extraction (media URLs are never
accepted from clients afterwards).

Request:

```json
{ "boardUrl": "https://www.pinterest.com/username/board-name/" }
```

Accepted URL forms: `http/https`, with or without `www`, with or without
trailing slash, scheme-less (`pinterest.com/user/board`), and verified
regional Pinterest hosts (`.co.uk`, `.de`, `.fr`, … and `xx.pinterest.com`) —
all canonicalized to `www.pinterest.com`. Only two-segment board paths are
accepted; Pin, profile, search, and other URLs are rejected.

Success (`200`):

```json
{
  "success": true,
  "data": {
    "selectionId": "3f1a2b4c-5d6e-4f70-8192-a3b4c5d6e7f8",
    "boardUrl": "https://www.pinterest.com/username/board-name",
    "provider": "api5",
    "boardName": "Funny Images",
    "totalPins": 73,
    "pins": [
      {
        "id": "pin_123",
        "type": "image",
        "mediaUrl": "https://i.pinimg.com/originals/aa/bb/cc/pin_123.jpg",
        "thumbnailUrl": "https://i.pinimg.com/236x/aa/bb/cc/pin_123.jpg",
        "title": "Example image"
      }
    ],
    "pagination": { "hasMore": false }
  }
}
```

Notes:

- **`provider`** is always present: `"api5"` (full board) or `"rss"`
  (~latest 25 Pins) — never assume completeness without checking it.
- **`totalPins`** appears only in `api5` mode (the real `pin_count`); the RSS
  feed does not report a total, so the field is omitted rather than guessed.
- **`type`** is `"image"` for RSS results; `api5` results can be `"video"`
  (mp4 on `i.pinimg.com`) when the API exposes `video_url`.
- **`pagination.hasMore`** is `true` only when our own cap
  (`MAX_PINS_PER_BOARD`) truncated a larger board; `false` means the provider
  gave everything *it* has (for RSS: its ~25-item window, not the whole board).
- **`selectionId`** is required by the download step.

Rate limit: 30 requests/minute/IP → `429 RATE_LIMITED`.

### `POST /api/board/download`

Request:

```json
{
  "selectionId": "3f1a2b4c-5d6e-4f70-8192-a3b4c5d6e7f8",
  "pinIds": ["pin_123", "pin_456", "pin_789"]
}
```

Success (`200`):

```
Content-Type: application/zip
Content-Disposition: attachment; filename="pinterest-board.zip"
```

ZIP layout:

```
Funny_Images/
  image_001.jpg
  image_002.png
  video_001.mp4      (api5 mode, when the API exposes video_url)
manifest.json        (archive root)
```

`manifest.json` describes partial failures (spec-preferred behavior — the ZIP
still ships when some downloads fail):

```json
{
  "generatedAt": "2026-12-04T10:22:02.733Z",
  "totalRequested": 3,
  "downloaded": 2,
  "failed": 1,
  "failures": [ { "pinId": "pin_456", "errorCode": "DOWNLOAD_TIMEOUT" } ]
}
```

If **every** download fails, the request fails with `502 MEDIA_DOWNLOAD_FAILED`
instead of an empty archive. Pin IDs are deduplicated; unknown IDs, expired or
unknown selections, and oversized selections are rejected before anything is
fetched. Rate limit: 10 requests/minute/IP.

### Error codes

| Code | HTTP | Meaning |
|---|---|---|
| `INVALID_REQUEST` | 400/413 | Body failed validation / too large / not JSON |
| `INVALID_BOARD_URL` | 400 | Malformed Pinterest URL |
| `UNSUPPORTED_BOARD_URL` | 400 | Wrong host, non-board path, credentials, port |
| `BOARD_NOT_FOUND` | 404 | Feed reported not found / gone |
| `BOARD_UNAVAILABLE` | 502 | Inaccessible board, refused redirect, upstream rejected us |
| `EMPTY_BOARD` | 404 | No accessible media (private or empty board) |
| `EXTRACTION_UNAVAILABLE` | 503 | Provider timeout, network failure, non-XML, parse failure |
| `AUTH_FAILED` | 502 | API token missing/rejected, missing scope, or pinner-data approval required (explicit `api5` mode only) |
| `RATE_LIMITED` | 429 | Our rate limit (or the source's) |
| `SELECTION_NOT_FOUND` | 404 | Unknown selection ID |
| `SELECTION_EXPIRED` | 410 | Selection older than `SELECTION_TTL_MS` |
| `UNKNOWN_PIN_IDS` | 400 | Pin IDs outside the selection |
| `MAX_SELECTED_PINS_EXCEEDED` | 400 | More than `MAX_SELECTED_PINS` IDs |
| `MEDIA_DOWNLOAD_FAILED` | 502 | All media downloads failed |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | Content-Type not in allowlist (recorded per-pin otherwise) |
| `FILE_TOO_LARGE` | 413 | Over `MAX_FILE_SIZE_MB` (per-pin otherwise) |
| `MAX_TOTAL_SIZE_EXCEEDED` | 413 | Over `MAX_TOTAL_DOWNLOAD_MB` for the batch |
| `DOWNLOAD_TIMEOUT` | 504 | Media request timeout (per-pin otherwise) |
| `INVALID_MEDIA_HOST` | 400 | Media URL outside the provider-approved host allowlist |
| `ZIP_GENERATION_FAILED` | 500 | Archive could not be produced |
| `NOT_FOUND` | 404 | Unknown route |
| `INTERNAL_ERROR` | 500 | Unexpected failure (generic message only) |

## 7. Security & resource protections

- **SSRF:** user input is never fetched as a URL. The board feed URL is
  constructed server-side from validated path components; the API v5 base
  (`api.pinterest.com`) is a fixed server-side constant whose redirects are
  never followed (`redirect: "manual"`), and the only user-derived values
  that reach API requests are a slug *compared against* API results (never
  placed in a URL) and the numeric board ID returned by the API itself
  (`^\d+$`-validated). Media URLs come only from the server-side selection
  registry and must match an exact hostname allowlist (`i.pinimg.com`);
  every RSS redirect destination is re-validated (https + allowlist) on
  each hop.
- **Token handling:** `PINTEREST_ACCESS_TOKEN` is read from `.env` only,
  sent solely in the `Authorization` header to `api.pinterest.com`, and is
  never logged or included in any response or error message.
- **URL validation:** exact hostname allowlist (no suffix matching), http→https
  normalization, no credentials/ports, reserved-path rejection (`/pin/`,
  `/search/`, …).
- **Input:** strict Zod schemas (unknown fields rejected), 16 KB JSON body cap.
- **Limits:** per-file and per-batch byte budgets enforced while streaming,
  bounded concurrency, request timeouts, bounded in-memory selection registry
  (50 entries, oldest evicted, 15-minute TTL).
- **Files:** content-type-derived extensions only (never client- or
  URL-derived names), sanitized unique ZIP entry names, temp dirs isolated per
  request and deleted on success, failure, or client disconnect; startup sweep
  removes dirs older than 1 hour from prior crashes; deletions are confined to
  the configured temp root.
- **No memory buffering:** media streams disk-to-disk; the ZIP streams from
  disk to the socket.

## 8. Known limitations

1. **Mode-dependent board coverage:**
   - **RSS mode (no token):** only the latest ~25 Pins are visible; older
     Pins cannot be enumerated. `pagination.hasMore: false` means "the feed
     gave everything *it* has", **not** "the board is fully covered".
   - **API v5 mode (token):** complete enumeration via bookmark pagination,
     capped at `MAX_PINS_PER_BOARD` (default 200; raise it in `.env` for
     bigger boards — up to 10000). `hasMore: true` means our cap truncated.
2. **Own boards only (api5):** the official API returns only boards owned by
   (or shared with) the authorized account. Other users' public boards are
   not readable — this is an API policy, not a bug; the backend then shows
   `provider:"rss"` (auto mode) or `AUTH_FAILED`/`BOARD_NOT_FOUND` (strict).
   No permitted path to full enumeration of arbitrary boards exists.
3. **Videos (api5 only):** video Pins are returned as `type:"video"` when
   the API exposes `video_url` — but that field is documented as "limited
   and not available to all apps", and HLS URLs (`video_url_hls`) are not
   downloadable files. When unavailable, the pin's cover image is returned
   as an image pin instead. RSS mode never yields videos.
4. **Board URL → ID resolution (api5):** the API has no URL lookup, so the
   pasted URL is matched by slugifying the board name against `GET /boards`.
   If a board was renamed without its slug changing, the match can fail
   (falls back to RSS in auto mode).
5. **Unpromised RSS source:** the `.rss` feed is undocumented; Pinterest may
   block it (especially from datacenter IPs) or change it without notice.
6. **Full-resolution derivation (RSS mode)** (`/236x/` → `/originals/`) is
   undocumented CDN behavior; on failure the thumbnail is used instead
   (recorded in the manifest only if that also fails). API mode uses the
   official image URLs instead.
7. **Selection registry is in-memory:** lost on restart and invalid across
   multiple backend instances (deployments need stickiness, or a shared store
   would have to replace it — deliberately not added for V1).
8. **Rate limits are per-process** (in-memory, per IP); Pinterest API v5 has
   its own per-app/per-day limits, surfaced as `RATE_LIMITED`.
9. **Copyright:** bulk-downloading Pin media may implicate the rights of
   content owners; users are responsible for lawful use.

## 9. Implemented vs. not implemented

| Implemented | Not implemented (by design) |
|---|---|
| Dual-mode extraction behind `PinterestService`: RSS (~25 pins, no auth) + official API v5 (full board, own boards, token) | Browser scraping, internal Pinterest endpoints, anti-bot bypass |
| Provider selection with RSS fallback + visible `provider` field | OAuth web login flow (static token in `.env` instead) |
| Full-board enumeration with bookmark pagination, real `totalPins`, video pins (api5) | Other users' public boards via API (blocked by Pinterest ownership rules) |
| URL validation + SSRF guards (fixed API host, redirects never followed, numeric-ID validation) | Database / Redis / job queue |
| Selection registry (server-issued IDs) | Frontend |
| Media download (images + video, size/time/type limits, fallback) | Full enumeration beyond `MAX_PINS_PER_BOARD` (deliberate resource cap) |
| ZIP streaming + failure manifest + cleanup | |
| Centralized error handling, rate limits, graceful shutdown | |

## 10. Tests

```bash
npm test        # 124 tests, 9 files — all external network mocked
```

Coverage includes: URL validation (valid/invalid/hosts/SSRF tricks), request
schemas, RSS provider failure mapping (404/403/429/5xx/timeout/non-XML/empty),
redirect handling (approved and refused), API v5 provider (slug resolution
across paginated board lists, bookmark pagination, dedupe, cap truncation,
`totalPins`, video/cover-image mapping, unapproved media hosts, 401/403
`PINNER_DATA_ACCESS_DENIED`/404/429/5xx/3xx/timeout/malformed-JSON mapping,
token never leaked in errors), provider selection (auto/rss/api5/fail-fast)
and fallback rules (degrade on provider errors, never on client errors or
bugs), media host rejection, content-type and size limits (declared and
streamed), fallback downloads, budget exhaustion, duplicate ZIP names,
manifest contents, selection expiry, unknown-pin rejection, temp cleanup on
success/failure/client-disconnect, and error-shape contract checks.

Live smoke tests (manual): RSS mode end-to-end (24–25 pins extracted, JPEGs
zipped with an empty-failure manifest, zero temp residue) plus error paths,
rate/limit responses, and fail-fast startup for `api5` without a token.

## 11. Project structure

```
batch_board/
├── src/
│   ├── index.ts                 # startup, stale-temp sweep, graceful shutdown
│   ├── app.ts                   # express, rate limits, routes, error handlers
│   ├── routes/                  # board.routes.ts, download.routes.ts
│   ├── controllers/             # board.controller.ts, download.controller.ts
│   ├── services/
│   │   ├── pinterest.service.ts       # RSS provider (unauthenticated, ~25 pins)
│   │   ├── pinterest-api5.service.ts  # official API v5 provider (full board)
│   │   ├── pinterest-provider.ts      # provider selection + RSS fallback
│   │   ├── download.service.ts        # bounded, validated media downloads
│   │   └── selection.registry.ts      # in-memory selection IDs (no DB)
│   ├── utils/                   # zip, url, file, logger, request-id helpers
│   ├── schemas/                 # Zod request schemas
│   ├── types/                   # normalized Pinterest / download types
│   ├── config/env.ts            # Zod-validated environment
│   └── errors/                  # AppError + centralized error handler
├── tests/                       # vitest suites (network fully mocked)
├── temp/                        # runtime scratch (auto-cleaned)
├── .env.example
└── README.md
```
