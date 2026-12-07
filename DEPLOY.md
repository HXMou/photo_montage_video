# Deploying Zoom Montage

A static site: plain HTML, CSS and ES modules in `public/`, plus two small
Pages Functions in `functions/api/` that keep anonymous usage counts in D1
(see [Usage metrics](#usage-metrics)). No build step. Everything to do with
photos and video (decoding, grading, encoding) runs in the visitor's browser;
nothing is uploaded.

## Cloudflare Pages settings (Free plan)

Live at **https://photo-montage-video.pages.dev**. Pages project
`photo-montage-video`, connected to `HXMou/photo_montage_video`. Every push
to `main` rebuilds and redeploys it.

| Setting | Value |
|---|---|
| Git repository / production branch | `HXMou/photo_montage_video`, `main` |
| Framework preset | None |
| Root directory | *(default)* |
| Build command | *(blank)* |
| Build output directory | `public` |
| Bindings | D1 database `zoom-montage-metrics` as `DB` (Production) |
| Variables and secrets | `STATS_TOKEN` (secret, Production) |
| Runtime → Fail open / closed | **Fail open** |

Unknown paths return `index.html` (the Pages default
when there's no `404.html`), so files outside `public/` are never served.

Stays inside the Free plan: static assets plus Functions on `/api/*` only
(`public/_routes.json`), and one D1 database. No KV, R2 or `_worker.js`. Each
file is under the 25 MiB limit and the whole site is about 280 KB. Assets are served with `cache-control: public,
max-age=0, must-revalidate`, so visitors pick up new JS and CSS after each
deploy.

## What is published

```
public/
  index.html  guide.html  stats.html  favicon.svg  _routes.json
  css/styles.css
  js/app.js  js/engine.js  js/guide.js  js/metrics.js  js/stats.js
  vendor/mp4-muxer.mjs  vendor/sortable.esm.js  vendor/LICENSES.md
functions/api/
  event.js   POST /api/event  (record one event)
  stats.js   GET  /api/stats  (developer only, needs STATS_TOKEN)
```

`README.md`, `DEPLOY.md`, `schema/` and `Whiteboard.png` stay in the repo root
and are not deployed as files. The only third-party request at runtime is Google Fonts; the
page falls back to system fonts without it.

## Usage metrics

Four anonymous counters, per UTC day and all-time:

| Metric | Counted when | Event id (dedup key) |
|---|---|---|
| `generation` | an export finishes and the video is shown | a new random id per result |
| `download` | the **first** click on Download for that result (including the automatic download when the share sheet fails) | `dl-<result id>`, so repeat clicks and retries of the same result count once; a new export is a new result |
| `share` | the system share sheet is invoked (**Save to Photos** / **Share or save…**), whether or not the user then completes it | a new random id per invocation |
| `copy` | **Copy link** succeeds | a new random id per copy |

### Why D1 + Pages Functions

Evaluated on the Free plan (December 2026):

- **D1 + Pages Functions (chosen):** a primary key on the event id gives exact
  deduplication of retries; totals are permanent; one table read for the stats
  view. Free, and fails safe (queries stop working; no charge) at the limits.
- Workers Analytics Engine: no deduplication, sampled at high volume and limited
  retention, so exact cumulative totals can't be guaranteed.
- Workers KV: 1,000 writes/day on Free and no atomic increment, so concurrent
  counts would be lost.
- Cloudflare Web Analytics: page views and Web Vitals only, no custom events.
- Durable Objects: would work, but is more moving parts than this needs.

### How it works

- `public/js/metrics.js` sends `{"type", "id"}` with `fetch` (`keepalive`,
  no cookies) to `/api/event`. It's never awaited by the UI. At most 3 attempts
  per event (now, ~1 s, ~4 s later), 5 s timeout each, retrying only on network
  errors, 429 and 5xx; then the event is dropped. All errors are swallowed, so
  analytics can't block or break generating, downloading or sharing. It's off
  on `localhost` and non-HTTPS pages.
- `functions/api/event.js` checks the type, the id format (`[A-Za-z0-9-]`,
  16–64 chars), the body size (≤ 512 bytes) and that the `Origin` is the site
  itself, then runs `INSERT OR IGNORE` into `events` with key `<type>:<id>`.
  A trigger (`schema/metrics.sql`) adds 1 to `daily_counts(day, type)` only
  when a row was really inserted, in the same statement. Replies 201 (counted),
  200 (duplicate, already counted), 400/403/413 (rejected), 503 (storage down).
- `functions/api/stats.js` returns the last N days (default 30, max 366) and
  all-time totals from `daily_counts`, only with `Authorization: Bearer
  <STATS_TOKEN>` (compared in constant time). Without the secret it stays closed.
- Stored per event: type, random id, UTC day. Not stored or sent: IP address,
  user agent, cookies, location, file names, photos or video. No advertising or
  third-party trackers.

### One-time setup (Cloudflare dashboard or Wrangler)

1. Create the database: **Storage & Databases → D1 → Create**, name
   `zoom-montage-metrics` (or `npx wrangler d1 create zoom-montage-metrics`).
2. Create the tables: paste `schema/metrics.sql` into the database's
   **Console** and run it (or `npx wrangler d1 execute zoom-montage-metrics
   --remote --file=schema/metrics.sql`). Safe to re-run.
3. Pages project → **Settings → Bindings → Add → D1 database**: variable name
   `DB`, database `zoom-montage-metrics`, environment **Production**. (Leave
   Preview unbound so preview deployments don't add to the counts; their
   events get a 503 and are dropped.)
4. **Settings → Variables and Secrets → Add**, type **Secret**, name
   `STATS_TOKEN`, a random value of at least 16 characters (for example
   `openssl rand -hex 24`). Keep it in your password manager.
5. **Settings → Runtime → Fail open / closed**: choose **Fail open**.
6. Redeploy (push, or **Deployments → Retry deployment**) so the binding and
   secret take effect.

Until steps 1–4 are done the site works normally; `/api/event` answers 503 and
the browser drops the events after 3 tries.

### Viewing the numbers (developer only)

Open **https://photo-montage-video.pages.dev/stats** (not linked anywhere,
`noindex`), paste `STATS_TOKEN`, choose a range, **Load**. It shows daily
generations, downloads, share-sheet invocations and link copies (UTC days), and
cumulative totals. The token is kept only in that tab's memory. From a terminal:

```
curl -H "Authorization: Bearer $STATS_TOKEN" "https://photo-montage-video.pages.dev/api/stats?days=30"
```

or query D1 directly: `SELECT * FROM daily_counts ORDER BY day DESC;`

### Free-plan limits and when charges could happen

| Resource (Workers Free plan) | Limit | Used per event |
|---|---|---|
| Functions requests (shared with all Workers on the account) | 100,000 / day, reset 00:00 UTC | 1 request (up to 3 with retries) |
| D1 rows written | 100,000 / day | 2 (event row + daily count) |
| D1 rows read | 5,000,000 / day | ~1; the stats view reads ≈ days × 4 rows |
| D1 storage | 5 GB per account (500 MB per database) | ~60–100 bytes per event, kept forever |
| Static asset requests | unlimited, free | not affected (`_routes.json` limits Functions to `/api/*`) |

So about **50,000 events a day** fit (the D1 write limit binds first). Past a
limit on the Free plan, nothing is billed: D1 queries fail until midnight UTC
(events are dropped, the site keeps working), and with **Fail open** the site
keeps serving even if the Functions request quota runs out.

Charges are only possible if the account is moved to **Workers Paid**
($5/month minimum, then usage beyond its included amounts), or other paid
products are added. Staying on Free can't produce a bill from this feature.
Cloudflare emails when a daily D1 limit is reached.

### Limitations

- **Counts can be inflated by hand.** Anyone can POST made-up events with
  fresh ids (the `Origin` check stops other websites' pages, not scripts).
  There's no rate limit; adding Cloudflare Rate Limiting or Turnstile would
  be the next step if that matters.
- **Counts can be a little low.** Ad blockers that block `/api/event`,
  offline visitors, and events whose 3 attempts all fail are not counted.
- A "download" is the first Download *click* per result; the browser may still
  cancel or fail the save. Repeat downloads of the same video aren't counted.
- A "share" is an invocation of the share sheet, including ones the user
  closes without sharing.
- A different tab, reload or new export is a new result, so re-exporting the
  same photos counts as another generation.
- Days are UTC, not local time.
- The `events` table grows forever (about 1 GB per ~10 million events). If
  that ever matters: `DELETE FROM events WHERE day < date('now','-30 day');`.
  That doesn't change the totals, which live in `daily_counts`.

## Video pipeline

1. **WebCodecs** `VideoEncoder`, H.264. `isConfigSupported` is tried for High,
   then Main, then Baseline profiles and levels; the first supported config is used.
   Muxed to MP4 by mp4-muxer (`fastStart: 'in-memory'`, moov before mdat).
2. If no H.264 config is supported, **or the encoder errors partway through**,
   export falls back to **MediaRecorder** on `canvas.captureStream()` in real
   time. The format is the first supported of `video/mp4;codecs=avc1`,
   `video/mp4`, `video/webm;codecs=vp9`, `vp8`, `video/webm`.
3. The Blob is tagged with the container the recorder **actually** produced
   (`MediaRecorder.mimeType`), and the download extension comes from that
   type (`extensionFor()`), so `.mp4` and `.webm` always match the bytes.
4. If neither path works, the user sees: "This browser cannot encode video.
   Try a recent Chrome, Edge or Safari."

Resources released: every `VideoFrame` is closed; the encoder is closed on
success, failure and cancel; recorder tracks are stopped; the export canvas
and evicted graded canvases are shrunk to 0×0; the previous video's blob URL
is revoked on re-export and on *Start over*, and `ImageBitmap`s are closed
when photos are removed.

## Pre-deployment verification record (2026-11-30)

Local server `python3 -m http.server 8000 -d public`, desktop Chrome on macOS
14.5 (Darwin 23.5.0). Test photos were generated images (solid colours and
gradients, 900×700 to 4000×3000 JPEG), not real camera photos.

| # | Check | Result |
|---|---|---|
| 1 | All files load from `public/` (HTML, CSS, JS, vendor, favicon); `README.md` is not served (404) | Pass |
| 2 | 5 photos plus 1 corrupt file: 5 loaded, 4000×3000 one downscaled, corrupt file skipped with a message | Pass |
| 3 | Random order shuffles; turning it off restores the manual order | Pass |
| 4 | Position tag placement by click; preview plays the zoom into the tag | Pass |
| 5 | Film filter with the split compare | Pass |
| 6 | Export with WebCodecs, 6:5, film on: `video/mp4`, `.mp4`, 864×720, 5.0 s, 3.9 s to encode | Pass |
| 7 | Clicked **Download**: `~/Downloads/zoom-montage.mp4`, 3.09 MB; boxes `ftyp, moov, mdat`; macOS reports H.264, 5 s, 864 px | Pass |
| 8 | 9:16 (1080×1920), 4:5 (1080×1350), 1:1 (1080×1080): each a valid 5.0 s MP4 | Pass |
| 9 | Simulated encoder crash at frame 41: falls back to MediaRecorder, valid MP4 of 4.95 s | Pass |
| 10 | No WebCodecs and the recorder supports WebM only: Blob `video/webm`, file `zoom-montage.webm` | Pass (see known issue 1) |
| 11 | No encoder at all: clear error message, no result shown | Pass |
| 12 | Cancel during export: progress resets, "Export cancelled.", no result | Pass |
| 13 | *Start over*: result video unloaded, blob URL revoked (fetch fails), link removed | Pass |
| 14 | Narrow layout (iframe at 390, 360 and 320 px): no horizontal overflow, filmstrip scrolls sideways, header wraps cleanly | Pass |
| 15 | Touch handling: `touch-action: none` only on the tag and split layers, so the stage no longer blocks page scrolling | CSS verified; **not tested with real touch** |
| 16 | Console: no errors from the app (only from unrelated browser extensions) | Pass |

### Not verified yet

- Real phones: the owner ran the full flow on one iPhone in Safari (2026-12-01):
  Save to Photos worked and no errors appeared. The model and iOS version
  weren't recorded. Android Chrome, tablets, and stress tests with many
  full-resolution photos are still untested.
- Firefox and desktop Safari.
- Memory limits with many large photos on phones.

### Known issues

1. A WebM file from the fallback recorder has no duration in its header (a
   Chrome MediaRecorder behaviour), so some players show no length or can't
   seek. This only happens in browsers that have neither H.264 WebCodecs nor
   MP4 MediaRecorder.
2. Saving to the phone's photo album. iOS: a plain download goes to the Files
   app, so after export the page shows **Save to Photos**, which opens the share
   sheet (Web Share API with the MP4 file) where "Save Video" adds it to Photos.
   Without file sharing (older iOS) the page explains Files → Share → Save Video.
   Android: **Download** leads, and the file lands in Downloads, which Gallery and
   Google Photos show; *Share or save…* is offered as a second option. Only
   checked in desktop Chrome with simulated iOS/Android and a stubbed share
   sheet; still needs testing on real phones.
3. Chrome can't decode HEIC. Those files are skipped with a message suggesting JPG.

## Post-deployment test plan

Run each part against https://photo-montage-video.pages.dev.

### A. Desktop (Chrome or Edge latest, Safari latest, Firefox latest)
- [ ] Page loads over HTTPS, favicon shows, no console errors from the site
- [ ] Load 5–10 real camera photos (JPG; on Safari also HEIC)
- [ ] Reorder by dragging, Random order on and off, place tags, play a transition
- [ ] Film filter on, split compare, preview playback
- [ ] Export 6:5 and 9:16; check the file name extension matches the format and the file plays in QuickTime or VLC
- [ ] Cancel an export partway; Start over; export again
- [ ] Footer "Buy me a coffee ☕" opens https://buymeacoffee.com/moumou in a new tab; it never covers controls, and the tool works without it
- [ ] After export, "Share it with your friends" shows the production link; **Copy link** shows "Link copied!" and pastes `https://photo-montage-video.pages.dev/`

- [ ] Home: header (Home, How it works, FAQ), landing card (eyebrow, headline, explanation, four badges, **Select your images**), footer (How it works, FAQ, privacy note, coffee link); no Privacy link anywhere
- [ ] Header and footer **How it works** / **FAQ** open `guide.html` at that section (on Pages the URL may show as `/guide`); **← Go back** stays top-left while scrolling and returns home
- [ ] Metrics: export a video, click Download twice, Copy link once; `/stats` shows +1 generation, +1 download, +1 link copy for today (UTC)
- [ ] Metrics off: with the D1 binding removed (or offline), export, download and share still work and the console shows no uncaught errors
- [ ] With photos loaded and a step in progress, footer **FAQ** opens the guide over the editor; **← Go back** (or Esc) returns to the same photos, step, tags and look
- [ ] The header hides once photos are added; the editor still fills one screen on desktop

### B. Mobile emulation (Chrome DevTools device toolbar: iPhone 14, Pixel 7, 320 px width)
- [ ] No horizontal scroll; header, stage, strip and steps stack in order
- [ ] Touch emulation: swiping the strip scrolls it; press and hold then drag reorders
- [ ] Dragging the tag doesn't scroll the page; swiping the stage in other steps does
- [ ] Full export and download

### C. Real devices (record model, OS and browser version for each)
- [ ] iPhone, iOS Safari: pick from Photos (HEIC), place tag by touch, export, tap **Save to Photos** → **Save Video**, and the video appears in Photos and plays
- [ ] iPhone: also tap **Download** → the file is in Files → Downloads
- [ ] Android, Chrome: same flow; tap **Download**, the file is in Downloads and shows in Gallery / Google Photos (on device)
- [ ] Stress: 15+ full-resolution photos at 9:16; note any crash or "out of memory" message
- [ ] Note encode time per device
- [x] iPhone, iOS Safari: **Save to Photos** → **Save Video** puts the video in Photos (reported by the owner, 2026-12-01)
- [ ] iPhone and Android: **Copy link** shows "Link copied!" and the link pastes into Messages

Only list a device or browser as supported after it passes section C.
