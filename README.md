# rosint0x

Reddit user and thread intelligence tool (forked from [zuxu4n/Rosint](https://github.com/zuxu4n/Rosint), deployed on Vercel at [rosint0x.vercel.app](https://rosint0x.vercel.app)). Search archived Reddit user histories, inspect individual posts/comments/threads in a Reddit-style dark UI, and download clean PNG screenshots directly in your browser. Archive coverage varies; rosint0x does not bypass Reddit access controls.

## Features

### User Search
- **Dual-archive parallel search:** Queries [Arctic Shift](https://github.com/ArthurHeitmann/arctic_shift) and [PullPush](https://pullpush.io) directly in the browser, merging and deduplicating results by ID. Arctic Shift results render first while slower PullPush results merge in when ready.
- **Request resilience:** Exponential backoff with jitter and `AbortController` cancellation of obsolete requests, plus per-archive retry status and partial-archive indicators when PullPush is unavailable.
- **Filters & sorting:** Posts and comments tabs, date range, subreddit, keyword, deleted-only, and post NSFW filters, plus client-side Newest / Oldest / Top sorting.
- **Shareable URLs:** Search filters, tab, and sort order are synced to URL query parameters (`?u=`, `tab`, `from`, `to`, `sub`, `nsfw`, `deleted`, `q`, `sort`).
- **Export loaded results:** Export currently loaded posts or comments to **JSON** or **CSV** with timestamps, source attribution, and Reddit URLs (zero extra API calls).
- **Pagination fix:** Fixed upstream's `Previous` button bug so navigating back from page 3+ returns the correct page.

### Post, Comment & Thread View
- **Paste any link into the search bar:** Supports Reddit post URLs (`/r/<sub>/comments/<id>/...`), comment permalinks, `redd.it/<id>` short links, and `/r/<sub>/s/<code>` mobile share links *(resolved via `/api/resolve-link`)*.
- **Reddit-style dark UI (`#0B1416`):** Displays archived Snoo avatars (`profile_img` with colored silhouette fallback), **`OP`** badges, relative timestamps, aligned vertical/curved thread connectors, and recursive **Top (Best)** comment sorting.
- **Media & links:** Renders post images, galleries, `<video>` players (including Reddit inline `CMAF_*.mp4` / `DASH_*.mp4` videos), Giphy GIFs (`![gif](giphy|...)`), inline comment images, and clickable links.
- **Bundled PNG screenshots:** Select the post and/or specific replies and click **Screenshot selected** to download a clean 2x-resolution PNG. Uses a strictly allowlisted `/api/proxy-media` endpoint to inline photos, GIFs, Snoo avatars, and video frames/posters without CORS blanking.
- **Mobile responsive:** Adapts avatar sizes, indentation depth, and gallery columns for narrow screens.

### Privacy & Restrictions
- Preserves SHA-256 static opt-out hashes (`BLOCKED_HASHES`) and decoy empty-state behavior so restricted accounts never trigger archive requests.
- Upstream Google Analytics removed; `@vercel/analytics` loads dynamically in production only (won't break local dev or ad-blocked browsers).
- Dynamic remote `removal.rosint.dev` checks are skipped unless `VITE_REMOVAL_SERVICE_ORIGIN` is explicitly configured.

## Local Development

Requires **Node.js 24+**.

```bash
git clone https://github.com/shishir0x/Rosint0x.git
cd Rosint0x
npm ci
npm run dev -- --open
```

On Windows, you can also double-click `start-rosint.bat` to launch the dev server and open `http://localhost:5173` automatically.

Both `/api/resolve-link` and `/api/proxy-media` run automatically via Vite's dev middleware during `npm run dev`.

## Deploying to Vercel

1. Import **`shishir0x/Rosint0x`** at [vercel.com/new](https://vercel.com/new).
2. Confirm auto-detected settings:
   - **Framework Preset:** `Vite`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
   - **Node.js Version:** `24.x`
3. No environment variables or API keys are required for search.
4. `api/resolve-link.js` and `api/proxy-media.js` deploy automatically as Vercel Serverless Functions.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Vite dev server (with local API middlewares) |
| `npm test` | Run Node unit tests (`tests/*.test.mjs`) |
| `npm run lint` | Run ESLint checks |
| `npm run build` | Build production frontend to `dist/` |
| `npm run preview` | Preview built production assets |
| `npm run deploy:check` | Dry-run bundle check for upstream Cloudflare Worker config |

## Limitations

- **Archive lag & edit snapshots:** Arctic Shift and PullPush lag behind live Reddit (often hours to a few days) and capture snapshots at crawl time—later edits or very recent posts may be missing.
- **Mobile share links (`/s/…`) on Vercel:** Reddit blocks `/s/` redirects from cloud datacenter IPs (such as Vercel), so `/s/` links resolve reliably on localhost/home networks, while full `/comments/…` and `redd.it/…` URLs work everywhere.
- **Inline Reddit videos:** Direct `CMAF_*.mp4` / `DASH_*.mp4` streams are video-only; Reddit serves audio on a separate track.
- **Opt-out restrictions:** `BLOCKED_HASHES` affects rosint0x searches only; source deletion belongs to archive operators.

## Credits

- Original project: [zuxu4n/Rosint](https://github.com/zuxu4n/Rosint)
- Archives: [Arctic Shift](https://github.com/ArthurHeitmann/arctic_shift) & [PullPush](https://pullpush.io)
- Logo inspired by [searchcord.io](https://searchcord.io)

For source removal from the underlying archives, contact [PullPush](https://removals.pullpush.io/) or [Arctic Shift](https://docs.google.com/forms/d/e/1FAIpQLSfzkmE8Bg6K_xii7aRm66ljzvo2tR59lTsdJ99acW4WX786Vw/viewform?usp=sf_link).
