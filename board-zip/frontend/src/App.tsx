import { useState } from 'react'
import './App.css'

// Backend API origin — hardcoded on purpose (no .env).
// Use '' instead to route through the Vite dev proxy to a local backend
// on http://localhost:5000.
const API_BASE = 'https://wv-tools.onrender.com'

/* ---------- API types (mirror the backend contract) ---------- */

interface Pin {
  id: string
  type: 'image' | 'video'
  mediaUrl: string
  thumbnailUrl?: string
  title?: string
}

interface ExtractData {
  selectionId: string
  boardUrl: string
  provider: 'rss' | 'api5'
  boardName?: string
  totalPins?: number
  pins: Pin[]
  pagination?: { hasMore: boolean }
}

/* ---------- API helpers ---------- */

async function extractBoard(boardUrl: string): Promise<ExtractData> {
  const res = await fetch(`${API_BASE}/api/board/extract`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ boardUrl }),
  })
  const body = (await res.json().catch(() => null)) as {
    success?: boolean
    error?: { message?: string }
    data?: ExtractData
  } | null
  if (!body?.success || !body.data) {
    throw new Error(body?.error?.message ?? `Extraction failed (HTTP ${res.status}).`)
  }
  return body.data
}

async function downloadZip(selectionId: string, pinIds: string[]): Promise<void> {
  const res = await fetch(`${API_BASE}/api/board/download`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ selectionId, pinIds }),
  })
  if (!res.ok) {
    let message = `Download failed (HTTP ${res.status}).`
    try {
      const body = (await res.json()) as { error?: { message?: string } }
      if (body.error?.message) message = body.error.message
    } catch {
      /* non-JSON error body — keep the generic message */
    }
    throw new Error(message)
  }
  const blob = await res.blob()
  const disposition = res.headers.get('Content-Disposition') ?? ''
  const match = disposition.match(/filename="?([^";]+)"?/)
  const filename = match?.[1] ?? 'pinterest-board.zip'
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/* ---------- App ---------- */

type Status = 'idle' | 'loading' | 'ready'

export default function App() {
  const [boardUrl, setBoardUrl] = useState('')
  const [status, setStatus] = useState<Status>('idle')
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<ExtractData | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  async function handleLoad(): Promise<void> {
    const value = boardUrl.trim()
    if (!value) {
      setError('Paste a board link first.')
      return
    }
    setStatus('loading')
    setError(null)
    setDownloadError(null)
    setNotice(null)
    try {
      const extracted = await extractBoard(value)
      setData(extracted)
      setSelected(new Set(extracted.pins.map((p) => p.id)))
      setStatus('ready')
    } catch (err) {
      setData(null)
      setStatus('idle')
      setError(err instanceof Error ? err.message : 'Something went wrong.')
    }
  }

  async function handleDownload(): Promise<void> {
    if (!data || selected.size === 0) return
    setDownloading(true)
    setDownloadError(null)
    setNotice(null)
    try {
      await downloadZip(data.selectionId, [...selected])
      const n = selected.size
      setNotice(`Downloaded ${n} file${n === 1 ? '' : 's'}.`)
    } catch (err) {
      setDownloadError(
        err instanceof Error ? err.message : 'Download failed.',
      )
    } finally {
      setDownloading(false)
    }
  }

  function toggle(id: string): void {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const allSelected = data !== null && selected.size === data.pins.length

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          Board<span>ZIP</span>
        </div>
      </header>

      <main className="container">
        <section className="hero">
          <h1>Pinterest Board Downloader</h1>
          <p>Paste a public board link to see its pins and download them as a ZIP.</p>
          <form
            className="url-form"
            onSubmit={(e) => {
              e.preventDefault()
              void handleLoad()
            }}
          >
            <input
              type="text"
              value={boardUrl}
              onChange={(e) => setBoardUrl(e.target.value)}
              placeholder="https://www.pinterest.com/username/board-name/"
              disabled={status === 'loading'}
              aria-label="Board URL"
            />
            <button className="primary" type="submit" disabled={status === 'loading'}>
              {status === 'loading' ? 'Loading…' : 'Load board'}
            </button>
          </form>
          {error && <div className="error-box">{error}</div>}
        </section>

        {status === 'ready' && data && (
          <section className="board">
            <div className="board-head">
              <div>
                <h2>{data.boardName ?? 'Your board'}</h2>
                <div className="meta">
                  <span
                    className={`pill ${data.provider === 'api5' ? 'pill-api5' : 'pill-rss'}`}
                  >
                    {data.provider === 'api5' ? 'Full board' : 'Latest ~25 pins'}
                  </span>
                  <span>
                    {data.pins.length} pin{data.pins.length === 1 ? '' : 's'} shown
                  </span>
                  {data.totalPins !== undefined && <span>· {data.totalPins} on board</span>}
                  {data.pagination?.hasMore && <span>· capped by limit</span>}
                </div>
              </div>
              <button className="ghost" onClick={() => void handleLoad()}>
                Refresh
              </button>
            </div>

            <div className="actions">
              <span className="count">
                {selected.size} of {data.pins.length} selected
              </span>
              <div className="actions-right">
                <button
                  className="ghost"
                  onClick={() =>
                    setSelected(allSelected ? new Set() : new Set(data.pins.map((p) => p.id)))
                  }
                >
                  {allSelected ? 'Clear all' : 'Select all'}
                </button>
                <button
                  className="primary"
                  onClick={() => void handleDownload()}
                  disabled={selected.size === 0 || downloading}
                >
                  {downloading ? 'Preparing ZIP…' : `Download ZIP (${selected.size})`}
                </button>
              </div>
            </div>

            {downloadError && (
              <div className="error-box">
                {downloadError} If the selection expired, press <strong>Refresh</strong> and try
                again.
              </div>
            )}
            {notice && <div className="notice-box">{notice}</div>}

            <div className="grid">
              {data.pins.map((pin) => (
                <button
                  key={pin.id}
                  type="button"
                  className={`pin${selected.has(pin.id) ? ' selected' : ''}`}
                  onClick={() => toggle(pin.id)}
                  aria-pressed={selected.has(pin.id)}
                  title={pin.title ?? pin.id}
                >
                  {pin.thumbnailUrl ? (
                    <img src={pin.thumbnailUrl} alt={pin.title ?? 'Pin'} loading="lazy" />
                  ) : (
                    <div className="ph">no preview</div>
                  )}
                  {pin.type === 'video' && <span className="badge">video</span>}
                  <span className="check" aria-hidden="true">
                    ✓
                  </span>
                  {pin.title && <span className="pin-title">{pin.title}</span>}
                </button>
              ))}
            </div>
          </section>
        )}
      </main>

      <footer className="footer">
        <p className="footer-note">Public boards only · selections expire after 15 minutes</p>
        <p className="footer-credit">
          Built with <span className="footer-heart">♥</span> by{' '}
          <span className="footer-name">wvpyush</span>
        </p>
        <div className="footer-social">
          <a
            href="https://github.com/wav-piyush"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="GitHub profile of wav-piyush"
            className="social-link"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
              <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.27-.01-1-.02-1.96-3.2.7-3.87-1.54-3.87-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.04-.72.08-.7.08-.7 1.15.08 1.76 1.19 1.76 1.19 1.03 1.76 2.7 1.25 3.35.96.1-.74.4-1.25.73-1.54-2.55-.29-5.23-1.28-5.23-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.38-5.25 5.67.41.36.78 1.06.78 2.14 0 1.55-.01 2.8-.01 3.18 0 .31.21.68.8.56A10.52 10.52 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
            </svg>
          </a>
          <a
            href="https://x.com/wav_piyush"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="X (Twitter) profile of wav_piyush"
            className="social-link"
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true">
              <path d="M18.9 1.15h3.68l-8.04 9.19L24 22.85h-7.41l-5.8-7.58-6.64 7.58H.47l8.6-9.83L0 1.15h7.59l5.24 6.93 6.07-6.93Zm-1.3 19.5h2.04L6.48 3.24H4.29L17.6 20.65Z" />
            </svg>
          </a>
          <a
            href="https://www.linkedin.com/in/wvpyush/"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="LinkedIn profile of wvpyush"
            className="social-link"
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true">
              <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
            </svg>
          </a>
        </div>
      </footer>
    </div>
  )
}
