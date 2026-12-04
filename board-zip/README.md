# board-zip

A simple web app to paste a public Pinterest board URL, preview its pins, pick the ones you want, and download them together as a `.zip` file.

Site link: https://board-zipp.vercel.app/

## How it works

The project has two parts:

- **`frontend/`** — React + Vite web UI (runs on `http://localhost:5173` in dev mode and proxies `/api` requests to the backend).
- **`server/`** — Node.js + Express + TypeScript API (runs on `http://localhost:5000`).
  - **No credentials needed by default:** fetches the latest ~25 images from the board's public RSS feed.
  - **Optional API token:** set `PINTEREST_ACCESS_TOKEN` in `server/.env` to extract full boards (own/shared boards) via Pinterest API v5.

For full API and configuration details, see [server/README.md](server/README.md).

---

## Option 1: Start Manually

**Prerequisites:** [Node.js](https://nodejs.org/) **v20 or newer** and `npm`.

### 1. Start the backend

```bash
cd server
npm install
cp .env.example .env
npm run dev
```

The API server will start on `http://localhost:5000` (check `http://localhost:5000/api/health`).

> **Optional:** Edit `server/.env` if you want to change `PORT`, limits, or add `PINTEREST_ACCESS_TOKEN`.

### 2. Start the frontend

Open a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` in your browser.

### Other useful commands

In `server/`:
- `npm run build` — compile TypeScript to `server/dist/`
- `npm start` — run the compiled backend (`node dist/index.js`)
- `npm test` — run backend tests (`vitest run`)

In `frontend/`:
- `npm run build` — build static files to `frontend/dist/`
- `npm run preview` — preview the built frontend

---

## Option 2: Start with Docker

The root `dockerfile` builds **frontend and backend into a single image** (multi-stage): the React UI is compiled with Vite, the TypeScript API with `tsc`, and Express serves both the built UI and `/api/*` on one port.

### Build

```bash
docker build -t board-zip .
```

### Run

```bash
# No credentials — RSS mode (latest ~25 pins):
docker run --rm -p 5000:5000 board-zip

# With Pinterest API access (full boards, once your app is approved):
docker run --rm -p 5000:5000 --env-file server/.env board-zip
```

Open `http://localhost:5000`.

Notes:

- The image never contains `server/.env` — it is excluded by `.dockerignore`, so pass secrets at run time with `-e NAME=value` or `--env-file server/.env`.
- Any config var works the same way, e.g. `-e MAX_SELECTED_PINS=500` (see [server/README.md](server/README.md)).
- The container defines a `HEALTHCHECK` against `/api/health`.
