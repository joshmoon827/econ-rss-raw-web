# Current Status and Code Overview

## 1) Current status

Project root: `econ-rss-raw-web`

Current goal:

- Collect 7-country economy RSS feeds
- Show raw list on web page without CSS

Implemented endpoints:

- `GET /api/health`
- `GET /api/news`
- `GET /news`

Runtime:

- Node.js (built-in `http` server)
- No framework (Express/Fastify not used)

Latest verified behavior:

- **US Reuters Business (Arc endpoint)**: failed (`HTTP 404`)
- **UK Financial Times**: success
- **DE DW Business**: success
- **CN SCMP China**: success
- **JP Nikkei Asia**: success
- **IN Livemint Markets**: success
- **KR Korea Herald Business**: success

Latest result snapshot:

- Success: `6`
- Failed: `1` (US Reuters only)

## 2) What changed from the previous version

Source updates (v2):

- US: Reuters Arc business feed
- UK: FT Global Economy (kept)
- DE: DW Business
- CN: SCMP official RSS (replacing Caixin via RSSHub)
- JP: Nikkei Asia (kept)
- IN: Livemint Markets (replacing Economic Times)
- KR: Korea Herald Business (replacing KED Global)

Core technical updates:

- Added browser-like request headers (`User-Agent`, `Accept-Language`, `Referer`, cache controls)
- Added retry with exponential backoff + jitter for transient failures (`429`, `503`, timeout, aborted, fetch failed)
- Reworked collection to `Promise.allSettled` so one source failure never breaks the whole response
- Extended parser to tolerate namespace/prefix variants and mixed RSS patterns

## 3) Current code structure (`server.mjs`)

Main sections:

1. **Config/constants**
  - `HOST`, `PORT`, `REQUEST_TIMEOUT_MS`
  - retry settings (`MAX_RETRIES`, `RETRY_BASE_DELAY_MS`)
  - `SOURCES` (v2 source list)
2. **Utility helpers**
  - CORS headers
  - XML entity decode
  - HTML strip/escape
3. **Feed parsing**
  - Block extraction for namespaced `item`/`entry`
  - Fallback extraction for `rdf:li` resources
  - Flexible tag extraction (`title`, `dc:title`, `content:encoded`, `dc:date`, etc.)
  - Link dedupe
4. **Fetch pipeline**
  - `fetchTextWithTimeout()`
  - `fetchWithRetry()`
  - `collectSource()`
  - `collectEconomyNews()` with `Promise.allSettled`
5. **Rendering**
  - Plain HTML (no CSS)
  - Grouped by country/media
  - Explicit source status (`OK` or `Failed`)
6. **Routes**
  - `/api/health`, `/api/news`, `/news`, fallback 404

## 4) Known limitations

- Reuters Arc URL currently returns `404` in this environment
- Parser is still regex-based (lightweight but not fully schema-safe)
- No persistence (fetch on every request)
- No cache layer yet
- No scheduler yet

## 5) Recommended next step

1. Add US fallback source for when Reuters fails
2. Add in-memory cache with short TTL (for example 5 minutes)
3. Add periodic scheduler (cron) to prefetch snapshots
4. Optionally migrate parser to XML library (`fast-xml-parser`) for long-term robustness