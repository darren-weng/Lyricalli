# API efficiency plan

This program cuts redundant upstream API calls and browser transfer overhead in Lyricalli without changing core typing gameplay.
It helps end users load pages faster with fewer upstream rate-limit failures, and gives maintainers one benchmark script to guard regressions.
The plan enforces one rule. Every API-call reduction lands as its own PR with before-and-after benchmark output from `scripts/bench-api-efficiency.ts`.
PRs in order are `ttl-24h`, `portrait-cache-and-direct-url`, `lrclib-reuse-and-canonical-cache`, `suggest-2-entity-and-client-norm`, and `static-fonts-and-http-caching`.
`ttl-24h`, `portrait-cache-and-direct-url`, and `lrclib-reuse-and-canonical-cache` have no UI changes.
`suggest-2-entity-and-client-norm` and `static-fonts-and-http-caching` are review-gated.

## How to read this

One box is one unit of work. Every box names the evidence that checks it. A nested box is a sub-step of the box above it. Check a box only when its evidence exists, such as a file, a log line, a screenshot, a test run, or a SHA. The body is a how-to. The appendices explain and record.

The program runs `pstack/skills/poteto-mode/playbooks/autopilot-full.md`. Each owner squash-merges its own non-gated PR after a clean verdict. `suggest-2-entity-and-client-norm` and `static-fonts-and-http-caching` stop at merge-ready for operator review.

Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

## Program checklist

### Arm the program

- [ ] State the protocol and this plan to the operator, then stop. Start execution only on the operator's explicit go.
- [ ] On the operator's go, arm a `/goal` with this exact text. "Execute `docs/api-efficiency-plan.md` in order (`ttl-24h`, `portrait-cache-and-direct-url`, `lrclib-reuse-and-canonical-cache`, `suggest-2-entity-and-client-norm`, `static-fonts-and-http-caching`). Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Owners merge non-gated PRs after a clean verdict. Stop `suggest-2-entity-and-client-norm` and `static-fonts-and-http-caching` at merge-ready for operator review. Done means all five PRs pass their checks and `benchmarks/baseline.json` deltas match the plan."
- [ ] Read these from trunk at program start. Re-read them at every tick.
  - [ ] `git show origin/main:pstack/skills/poteto-mode/playbooks/autopilot-full.md`
  - [ ] `git show origin/main:pstack/skills/swarm/SKILL.md`
  - [ ] `git show origin/main:pstack/skills/poteto-mode/playbooks/opening-a-pr.md`
  - [ ] `git show origin/main:docs/api-efficiency-plan.md`
- [ ] Arm the 30-minute audit tick using a real terminal `/loop` or cloud wake chain. Never leave the cadence to memory.
- [ ] Use this tick prompt, verbatim. "Re-read the execution playbook from trunk and the armed /goal. Audit the operation against both and fix drift in this tick. Probe every active lane and judge progress by side effects only. Stand down a stuck lane and dispatch its replacement now. Then post a status message to the operator in chat, whether or not anything changed, with the queue table of PR, owner, state, and head SHA, the verdicts since the last tick, what merged, open operator gates, and blockers."
- [ ] On the operator's hold or stand-down, send every owner a zero-writes order at once.

### Spawn owners

- [ ] Spawn one owner per PR with the full lifecycle named in `autopilot-full.md`.
- [ ] Follow this dependency graph. Start dependent work only after its parent merges.
  - [ ] `ttl-24h`, `portrait-cache-and-direct-url`, `lrclib-reuse-and-canonical-cache`, `suggest-2-entity-and-client-norm`, and `static-fonts-and-http-caching` are independent, and can run sequentially or on non-overlapping files.
  - [ ] Run `ttl-24h` before `suggest-2-entity-and-client-norm` because both edit `backend/src/api/suggest.ts`.
  - [ ] Run `static-fonts-and-http-caching` after `portrait-cache-and-direct-url` if both touch `backend/src/app.ts`.
- [ ] Hold the file boundaries. Each PR edits only the files listed under its **Files.** block.
- [ ] Hold the review gate. `suggest-2-entity-and-client-norm` and `static-fonts-and-http-caching` change visible behavior or font loading. They wait for the operator's review in chat with screenshots and a video before merge.

### PR mechanics, for every PR

- [ ] Confirm `gh auth status` once. GitHub CLI (`gh`) is the forge for every PR operation.
- [ ] Open the PR ready, never draft, with `gh pr create --base main`.
- [ ] Run `npm run typecheck`, `npm run build`, and `npm test` before the PR-facing push. Push with hooks on.
- [ ] Strip code slop before each commit and run `/no-comments` before review.
- [ ] Triage every automated-review and security-reviewer comment per `references/review-triage.md`.
- [ ] Rebase onto current trunk before babysit and again before the merge-ready report.

### Verdict and merge, for every PR

- [ ] At the merge-ready head SHA, run the swarm per `pstack/skills/swarm/SKILL.md`. One gates lane, the ten live lanes from **Verify, live.**, the perf lane from **Verify, perf.**, and one audit lane that reads the diff and receipts.
- [ ] Treat a head as clean only when every lane is `PASS`. Send findings back to the owner. A new head gets a fresh swarm and a fresh verdict.
- [ ] Squash-merge only after a clean verdict and an unchanged patch-id after rebase.

### Boot recipe, for every live lane

Lyricalli has no project-local verification skill yet. Each live lane drives the compiled server at `dist/app.js` using Obscura MCP or `obscura` CLI (see Appendix C).

- [ ] Run `git fetch origin <head-branch> && git checkout <head SHA>`.
- [ ] Run `npm run build` and start `node dist/app.js` with `LYRICALLI_CACHE_DIR` set to a fresh temp directory.
- [ ] Wait until `GET http://127.0.0.1:3000/search` returns HTTP 200.
- [ ] Drive requests and page screenshots with Obscura (`OBSCURA_SHOT_W=1280`, `OBSCURA_SHOT_H=800`).
- [ ] Save every screenshot to `/tmp/swarm-<pr-id>/worker-<n>/<slug>.png` and return the paths with the report.

## Raise immutable metadata cache TTLs to 24 hours (`ttl-24h`)

**Depends on.** None.

**Files.**

- [ ] Edit `backend/src/api/album.ts`.
- [ ] Edit `backend/src/api/artist.ts`.
- [ ] Edit `backend/src/api/suggest.ts`.
- [ ] Edit `backend/src/routes/suggest.ts`.
- [ ] Edit `backend/src/routes/test/suggest.test.ts`.

**Build.**

- [ ] Raise `ALBUM_CACHE_TTL_MS` in `backend/src/api/album.ts` from `60 * 60 * 1000` to `24 * 60 * 60 * 1000`.
- [ ] Raise `ARTIST_CACHE_TTL_MS` in `backend/src/api/artist.ts` from `60 * 60 * 1000` to `24 * 60 * 60 * 1000`.
- [ ] Raise `SUGGEST_CACHE_TTL_MS` in `backend/src/api/suggest.ts` from `60 * 60 * 1000` to `24 * 60 * 60 * 1000`.
- [ ] Raise non-degraded `Cache-Control` in `backend/src/routes/suggest.ts` from `private, max-age=300` to `private, max-age=3600`.

**You see.**

- [ ] Repeat visits to cached albums, artists, and suggest queries inside 24 hours trigger zero upstream requests.
- [ ] `GET /api/suggest?q=Laufey` returns header `Cache-Control: private, max-age=3600` when `degraded` is false.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Update the `Cache-Control` header assertion in `backend/src/routes/test/suggest.test.ts` and add a 13-hour reuse check for album, artist, and suggest caches. Run `npm test`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `grok-4.6-fast-xhigh` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Load `/search`, `/album/1487253329`, and `/artist/979458609` at trunk and head. Save `regression-search.png`. Pass when all three routes return HTTP 200 with identical rendered sections.
- [ ] Lane 2. Request `/api/suggest?q=Laufey` twice and inspect headers. Save `suggest-headers.png`. Pass when status is 200 and `Cache-Control` is `private, max-age=3600`.
- [ ] Lane 3. Request a degraded suggest response during simulated failure. Save `suggest-degraded.png`. Pass when `Cache-Control` stays `no-store`.
- [ ] Lane 4. Load an album page and reload it. Save `album-reload.png`. Pass when track rows render and the second load makes zero upstream lookups.
- [ ] Lane 5. Load an artist page and reload it. Save `artist-reload.png`. Pass when album cards render and the second load skips iTunes lookup.
- [ ] Lane 6. Load `/search` after restart with seeded temp cache. Save `search-warm.png`. Pass when charts render from disk cache with zero upstream calls.
- [ ] Lane 7. Confirm invalid album ID `/album/abc` still returns HTTP 400. Save `album-400.png`. Pass when error copy renders with status 400.
- [ ] Lane 8. Confirm invalid artist ID `/artist/abc` still returns HTTP 400. Save `artist-400.png`. Pass when error copy renders with status 400.
- [ ] Lane 9. Confirm CSP and security headers remain present on `/api/suggest` and `/album/1487253329`. Save `headers-check.png`. Pass when `Content-Security-Policy` is set.
- [ ] Lane 10. Confirm `HEAD /api/suggest?q=Laufey` returns empty body and `max-age=3600`. Save `suggest-head.png`. Pass when byte length is 0 and status is 200.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. `ttl_churn_every_2h_for_24h` total calls and HTTP calls.
- [ ] Probe. Run `npx tsx scripts/bench-api-efficiency.ts --compare benchmarks/baseline.json` at trunk and head.
- [ ] Baseline. Trunk `ttl_churn_every_2h_for_24h` is `62` HTTP calls (`benchmarks/baseline.json`).
- [ ] Rule. Fail if head `ttl_churn_every_2h_for_24h` exceeds `7` HTTP calls.

**Review gate.** None. `ttl-24h` is not review-gated.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Automated review triage done.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] Owner squash-merges `ttl-24h`.

## Fix artist portrait redirects, negative caching, and single-flight dedupe (`portrait-cache-and-direct-url`)

**Depends on.** None.

**Files.**

- [ ] Edit `backend/src/api/artist-portrait.ts`.
- [ ] Edit `backend/src/api/artist.ts`.
- [ ] Edit `backend/src/app.ts`.
- [ ] Edit `backend/src/api/test/artist-portrait.test.ts`.
- [ ] Edit `backend/src/api/test/artist.test.ts`.

**Build.**

- [ ] Distinguish HTTP-200 missing portrait `{ kind: "none" }` from network or 5xx errors in `backend/src/api/artist-portrait.ts`.
- [ ] Cache verified `{ kind: "none" }` portraits in `defaultPortraitCache` with 24-hour TTL and never cache transient errors.
- [ ] Add an in-flight `Map` in `backend/src/api/artist-portrait.ts` so concurrent requests for the same artist ID share one HTTP fetch.
- [ ] Extract `artistLinkUrl` from the iTunes lookup payload in `parseArtistDiscography` or a sibling helper in `backend/src/api/artist.ts`, sanitize it with `sanitizeAppleArtistDirectUrl`, and pass it to `fetchArtistPortrait` when portrait cache misses.
- [ ] Update `hasCachedArtist` in `backend/src/api/artist.ts` (or guard portrait misses in `backend/src/app.ts`) so uncached portrait misses still pass through `catalogMissLimiter` and `upstreamMissGate`.

**You see.**

- [ ] Cold artist lookup issues zero `music.apple.com` HTTP 301 redirects when iTunes returns `artistLinkUrl`.
- [ ] Revisiting an artist without a photo triggers zero upstream portrait fetches for 24 hours.
- [ ] Five concurrent requests for the same cold artist trigger one iTunes lookup and one Apple HTML request.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Add tests in `backend/src/api/test/artist-portrait.test.ts` for negative caching of `{ kind: "none" }`, non-caching of thrown/500 errors, and single-flight concurrent deduplication. Add a test in `backend/src/api/test/artist.test.ts` asserting `artistLinkUrl` skips bare artist URLs. Run `npm test`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `grok-4.6-fast-xhigh` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Open `/artist/979458609` at trunk and head. Save `artist-olivia.png`. Pass when hero image, name, and album grid match trunk.
- [ ] Lane 2. Open an artist with a valid photo and verify zero 301 hops in upstream probe log. Save `artist-direct-url.png`. Pass when photo renders and `apple_artist_301` is 0.
- [ ] Lane 3. Open an artist without a portrait twice. Save `artist-no-photo.png`. Pass when album-cover fallback renders and the second load performs zero upstream fetches.
- [ ] Lane 4. Fire five concurrent GET requests to `/artist/979458609` on a cold cache. Save `artist-concurrent.png`. Pass when all five return 200 and only one portrait fetch runs.
- [ ] Lane 5. Open `/search`, then click a Top Artist card. Save `search-to-artist.png`. Pass when portrait reuses `defaultPortraitCache` with zero Apple HTML requests.
- [ ] Lane 6. Refresh browse cache after 13 hours with cached no-photo artists. Save `browse-13h.png`. Pass when no-photo artists are not re-fetched.
- [ ] Lane 7. Simulate Apple HTML HTTP 500 on first visit, then HTTP 200 on second visit. Save `artist-error-retry.png`. Pass when 500 is not cached and second visit fetches the photo.
- [ ] Lane 8. Verify artist page renders initials when both portrait and album covers are missing. Save `artist-initials.png`. Pass when initials fallback is visible without `is-hidden`.
- [ ] Lane 9. Verify rate limit returns 429 for repeated uncached artist misses when portrait is missing. Save `artist-429.png`. Pass when status 429 triggers after limit.
- [ ] Lane 10. Verify unsafe non-Apple `artistLinkUrl` is rejected by `sanitizeAppleArtistDirectUrl`. Save `artist-unsafe-url.png`. Pass when fallback URL handling stays on `music.apple.com`.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. Call counts for `artist_cold_with_photo`, `artist_no_photo_3_visits`, `artist_cold_5_concurrent`, and `browse_refresh_after_13h`.
- [ ] Probe. Run `npx tsx scripts/bench-api-efficiency.ts --compare benchmarks/baseline.json` at trunk and head.
- [ ] Baseline. Trunk counts are `3`, `7`, `11`, and `5` HTTP calls respectively.
- [ ] Rule. Fail if head exceeds `2` on `artist_cold_with_photo`, `2` on `artist_no_photo_3_visits`, `2` on `artist_cold_5_concurrent`, or `3` on `browse_refresh_after_13h`.

**Review gate.** None. `portrait-cache-and-direct-url` is not review-gated.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Automated review triage done.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] Owner squash-merges `portrait-cache-and-direct-url`.

## Reuse LRCLIB browse probe payloads and canonical track cache keys (`lrclib-reuse-and-canonical-cache`)

**Depends on.** None.

**Files.**

- [ ] Edit `backend/src/api/lrclib.ts`.
- [ ] Edit `backend/src/api/vocal-filter.ts`.
- [ ] Edit `backend/src/api/test/lrclib.test.ts`.
- [ ] Edit `backend/src/api/test/vocal-filter.test.ts`.

**Build.**

- [ ] Add a bounded TTL cache in `backend/src/api/lrclib.ts` (`lrclibPayloadCache`, 24-hour TTL, max 100 entries) keyed by normalized `artist::title` to store parsed `LrclibPayload` objects fetched during `probeSongVocalViaGet`.
- [ ] Keep `vocal-verdicts.json` compact with its 7-day TTL unchanged.
- [ ] In `getLyrics`, check `lrclibPayloadCache` after `getMusicData` returns and reuse the cached payload when it has synced lyrics, a non-placeholder `albumName` (not `"-"`), and duration within 2 seconds of `musicData[3]`.
- [ ] Store completed `SongData` under both the normalized input key and a canonical alias key `canonical:${artist}::${title}::${Math.round(duration)}` in `backend/src/api/lrclib.ts`.
- [ ] Reuse cached `SongData` via the canonical alias after `getMusicData` returns so reordered or short queries skip duplicate LRCLIB calls.

**You see.**

- [ ] Playing a Top Song after cold `browseCatalog(25)` triggers zero duplicate `lrclib.net/api/get` requests when the probe payload matches duration.
- [ ] Playing `"Olivia Rodrigo Purple"` after `"Purple Olivia Rodrigo"` skips the second LRCLIB request.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Add unit tests in `backend/src/api/test/lrclib.test.ts` verifying probe payload reuse, fallback when duration differs by more than 2 seconds or `albumName` is `"-"`, and canonical key reuse on reordered queries. Run `npm test`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `grok-4.6-fast-xhigh` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Run cold browse and open one Top Song via `POST /play` at trunk and head. Save `play-top-song.png`. Pass when lyrics lines and YouTube iframe render identically.
- [ ] Lane 2. Play five Top Songs after cold browse with mocked upstream counting. Save `play-5-top.png`. Pass when `lrclib_get` stays at 25 total calls.
- [ ] Lane 3. Play a song whose probe payload had `duration` off by 5 seconds. Save `play-duration-mismatch.png`. Pass when `getLyrics` falls back to full `/api/get`.
- [ ] Lane 4. Play a song whose probe payload had `albumName: "-"`. Save `play-album-dash.png`. Pass when `getLyrics` fetches the full `/api/get` submission.
- [ ] Lane 5. Play a song with `"Purple Olivia Rodrigo"`, then `"Olivia Rodrigo Purple"`. Save `play-reordered.png`. Pass when LRCLIB is called once.
- [ ] Lane 6. Play an unsynced song and verify fallback rendering. Save `play-unsynced.png`. Pass when `.is-unsynced` class is applied.
- [ ] Lane 7. Play a Japanese track and verify romaji transliteration still runs. Save `play-japanese.png`. Pass when romaji lines render without kanji errors.
- [ ] Lane 8. Restart server with disk cache intact and replay a Top Song. Save `play-warm-restart.png`. Pass when zero upstream calls run.
- [ ] Lane 9. Verify `vocal-verdicts.json` size stays compact (no lyrics bodies written inside it). Save `vocal-cache-check.png`. Pass when entries hold only `{ kind }`.
- [ ] Lane 10. Verify HTTP 429 from LRCLIB during `probeSongVocalViaGet` still trips the breaker and caches nothing. Save `lrclib-429.png`. Pass when breaker halts further probes.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. `lrclib_get` call counts in `browse_cold_plus_play_5_top_songs` and `play_key_fragmentation_4_queries`.
- [ ] Probe. Run `npx tsx scripts/bench-api-efficiency.ts --compare benchmarks/baseline.json` at trunk and head.
- [ ] Baseline. Trunk has `30` `lrclib_get` calls (`63` total) in `browse_cold_plus_play_5_top_songs` and `3` `lrclib_get` calls (`6` total) in `play_key_fragmentation_4_queries`.
- [ ] Rule. Fail if `browse_cold_plus_play_5_top_songs` exceeds `25` `lrclib_get` calls (`58` total) or `play_key_fragmentation_4_queries` exceeds `1` `lrclib_get` call (`4` total).

**Review gate.** None. `lrclib-reuse-and-canonical-cache` is not review-gated.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Automated review triage done.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] Owner squash-merges `lrclib-reuse-and-canonical-cache`.

## Drop the redundant musicArtist suggest call and normalize client URLs (`suggest-2-entity-and-client-norm`)

**Depends on.** `ttl-24h`.

**Files.**

- [ ] Edit `backend/src/api/suggest.ts`.
- [ ] Edit `frontend/src/script/search-header.js`.
- [ ] Edit `backend/src/api/test/suggest.test.ts`.

**Build.**

- [ ] Remove the `entity=musicArtist` request from `backend/src/api/suggest.ts` because `suggest.ts` already drops any artist missing from `album` and `song` responses.
- [ ] Derive up to three unique artists from `album` and `song` buckets in `backend/src/api/suggest.ts`, skipping `"Various Artists"`, weighting by bucket rank and occurrence count, and keeping `matchTier <= 1` matches.
- [ ] Lowercase the query parameter in `frontend/src/script/search-header.js` (`/api/suggest?q=${encodeURIComponent(queryKey)}`) so browser HTTP cache hits across page navigations regardless of capitalization.
- [ ] Raise `MIN_SUGGEST_QUERY_LENGTH` in `backend/src/api/suggest.ts` and `MIN_QUERY_LENGTH` in `frontend/src/script/search-header.js` from `2` to `3` so two-letter queries skip upstream calls.

**You see.**

- [ ] Every uncached `/api/suggest` lookup triggers two iTunes Search requests instead of three.
- [ ] Typing `"Laufey"` on `/` and `"laufey"` on `/album/:id` reuses the same browser HTTP cache entry.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Update `backend/src/api/test/suggest.test.ts` to assert two-letter queries return empty with zero calls, two entity requests (`album:8`, `song:10`), derived artist ranking, `"Various Artists"` filtering, and `matchTier <= 1` filtering. Run `npm test`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `grok-4.6-fast-xhigh` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Type `"taylor swift"` in the header search box at trunk and head. Save `suggest-taylor.png`. Pass when `"Taylor Swift"` appears first under Artists with albums and songs below.
- [ ] Lane 2. Type `"laufey"` and check dropdown groups. Save `suggest-laufey.png`. Pass when `"Laufey"` is the top artist with no unrelated `tier 2` artists.
- [ ] Lane 3. Type `"blinding lights"` and check dropdown groups. Save `suggest-blinding.png`. Pass when the song appears and Artists stays empty.
- [ ] Lane 4. Type `"olivia"` and check Artists ordering. Save `suggest-olivia.png`. Pass when `"Olivia Rodrigo"` and `"Olivia Dean"` appear.
- [ ] Lane 5. Type `"sabrina"` and check Artists ordering. Save `suggest-sabrina.png`. Pass when `"Sabrina Carpenter"` and `"Sabrina Claudio"` appear.
- [ ] Lane 6. Type `"the weeknd"` and verify solo artist leads. Save `suggest-weeknd.png`. Pass when `"The Weeknd"` appears first.
- [ ] Lane 7. Type `"Laufey"` on `/search`, navigate to `/album/1487253329`, and type `"laufey"`. Save `suggest-case-cache.png`. Pass when the request URL is lowercase `q=laufey` on both pages.
- [ ] Lane 8. Simulate HTTP 429 on `album` bucket. Save `suggest-429.png`. Pass when `degraded` is true, cooldown activates, and response is not cached.
- [ ] Lane 9. Verify keyboard navigation (`ArrowDown`, `Enter`, `Escape`) still works on derived rows. Save `suggest-kbd.png`. Pass when selection highlights and submits.
- [ ] Lane 10. Confirm XSS strings in mocked artist or track titles render safely via `textContent`. Save `suggest-xss.png`. Pass when no script executes.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. `suggest_typing_session_2_searches` HTTP calls and `ttl_churn_every_2h_for_24h` HTTP calls.
- [ ] Probe. Run `npx tsx scripts/bench-api-efficiency.ts --compare benchmarks/baseline.json` at trunk and head.
- [ ] Baseline. Trunk `suggest_typing_session_2_searches` is `27` HTTP calls and `ttl_churn_every_2h_for_24h` is `62` HTTP calls (`7` after `ttl-24h`).
- [ ] Rule. Fail if head `suggest_typing_session_2_searches` exceeds `14` HTTP calls or if `ttl_churn_every_2h_for_24h` exceeds `5` HTTP calls once combined with `portrait-cache-and-direct-url`.

**Review gate.** The operator reviews before merge.

- [ ] Copy lane 1, lane 2, lane 3, and lane 4 screenshots into `docs/media/suggest-2-entity-review-*.png`.
- [ ] Record a 30 to 60 second video typing `"taylor swift"`, `"laufey"`, and `"blinding lights"` in the header search box. Save it as `docs/media/suggest-2-entity-review.mp4`.
- [ ] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's click.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Automated review triage done.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] Stop at merge-ready until the operator approves, then squash-merge.

## Remove duplicate CSS font import and add ETag and compression (`static-fonts-and-http-caching`)

**Depends on.** `portrait-cache-and-direct-url`.

**Files.**

- [ ] Edit `frontend/src/style/play.css`.
- [ ] Edit `backend/src/app.ts`.
- [ ] Edit `backend/src/test/app.test.ts`.

**Build.**

- [ ] Remove the duplicate `@import url("https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap");` line from `frontend/src/style/play.css` because `frontend/src/style/search-header.css` already loads it on every page.
- [ ] Add weak `ETag` (derived from file size and mtime) and `If-None-Match` handling returning `304 Not Modified` in `tryServeStatic` in `backend/src/app.ts`.
- [ ] Add optional `gzip` or `br` response compression for HTML, CSS, JS, and JSON responses larger than 1 KB when the request `Accept-Encoding` header permits it, setting `Vary: Accept-Encoding`.
- [ ] Add `Cache-Control: private, max-age=60` on `/` and `/search` responses.

**You see.**

- [ ] `scripts/bench-api-efficiency.ts` reports `0 duplicate(s)` for CSS `@import` fonts.
- [ ] `/search`, `/style/play.css`, and `/script/search-header.js` return compressed bodies with `Content-Encoding`, and repeat static requests with `If-None-Match` return HTTP 304.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Add tests in `backend/src/test/app.test.ts` verifying `ETag` + `304 Not Modified` on static assets, `Vary: Accept-Encoding` + compressed body on `/search`, and `Cache-Control` on `/search`. Run `npm test`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `grok-4.6-fast-xhigh` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Render `/search` and `/play` at trunk and head. Save `static-regression.png`. Pass when layout and fonts match trunk.
- [ ] Lane 2. Render `/play` and confirm `Plus Jakarta Sans` and `Roboto Mono` load cleanly. Save `play-fonts.png`. Pass when computed fonts match trunk.
- [ ] Lane 3. Request `/style/play.css` with `Accept-Encoding: br, gzip`. Save `css-compressed.png`. Pass when `content-encoding` is `br` or `gzip` and size drops.
- [ ] Lane 4. Re-request `/style/play.css` with `If-None-Match` matching the returned ETag. Save `css-304.png`. Pass when status is 304 and body is empty.
- [ ] Lane 5. Request `/search` with `Accept-Encoding: identity`. Save `search-identity.png`. Pass when response is uncompressed UTF-8 HTML.
- [ ] Lane 6. Request `/search` and inspect `Cache-Control`. Save `search-cache-control.png`. Pass when header is `private, max-age=60`.
- [ ] Lane 7. Verify binary `/assets/lyricalli-logo.png` is not gzip-recompressed. Save `png-uncompressed.png`. Pass when `content-encoding` is absent.
- [ ] Lane 8. Verify `/api/suggest?q=Laufey` still returns valid JSON with `Content-Security-Policy`. Save `suggest-compressed.png`. Pass when JSON parses cleanly.
- [ ] Lane 9. Verify `HEAD /style/play.css` returns headers and empty body. Save `css-head.png`. Pass when status is 200 and body length is 0.
- [ ] Lane 10. Verify `/html/play.ejs` still returns HTTP 404. Save `static-404.png`. Pass when allowlist blocks template files.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. Duplicate CSS font `@import` count and compressed byte size of `/search`.
- [ ] Probe. Run `npx tsx scripts/bench-api-efficiency.ts --json` at trunk and head.
- [ ] Baseline. Trunk has `1` duplicate CSS `@import` and `/search` is `91451` uncompressed bytes with `encoding=none` and `etag=none`.
- [ ] Rule. Fail if `duplicateCssFontImports.length` is non-zero, if `/search` exceeds `25000` bytes with `br` or `gzip`, or if static `etag` is `none`.

**Review gate.** The operator reviews before merge.

- [ ] Copy lane 1 and lane 2 screenshots into `docs/media/static-fonts-review-*.png`.
- [ ] Record a 30 to 60 second video navigating from `/search` to `/play` and reloading `/play` with cached assets. Save it as `docs/media/static-fonts-review.mp4`.
- [ ] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's click.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Automated review triage done.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] Stop at merge-ready until the operator approves, then squash-merge.

## Close the program

- [ ] Every box above is checked with its evidence.
- [ ] Reply to the operator with the final benchmark diff against `benchmarks/baseline.json`, merged PR links, and open follow-ups.

## Appendix A. Prototype evidence

All probes ran read-only on 2026-12-30 using Node `v26.15.1` and `scripts/bench-api-efficiency.ts` against commit `845c5b1`.

1. **Combined iTunes Search query (`entity=musicArtist,album,song`) was disproven.** Across five live queries (`laufey`, `taylor swift`, `lauf`, `dr`, `blinding lights`), `combo24` returned 0 artists on `lauf`, 0 albums on `dr`, 1.6x more bytes (`40727` vs `24819` on `laufey`), and 3x slower latency (`469 ms` vs `159 ms` parallel).
2. **Deriving artists from `album` and `song` responses (`suggest-2-entity`) was validated on eight live queries.** Filtering by `matchTier <= 1` matched the top artist on `taylor swift`, `laufey`, `olivia`, `sabrina`, `the weeknd`, and `blinding lights`. Tradeoff remains unproven on fuzzy typo queries such as `lauf` returning `LAUV`.
3. **iTunes album genre lookup cannot be removed safely.** Live comparison across 50 chart albums showed `classDiffs: 2` (`Rain Sounds For Sleep` and `Brown Noise` appeared as `"Music"` in RSS but `"New Age"` in iTunes lookup). Skipping the 1 lookup call would trigger 2 heavier LRCLIB searches.
4. **iTunes artist lookup includes `artistLinkUrl` and bare artist URLs still 301.** Live lookup for `979458609` returned `"https://music.apple.com/us/artist/olivia-rodrigo/979458609?uo=4"`. Bare `https://music.apple.com/us/artist/979458609` returned HTTP `301` (`477 ms` manual; `834 ms` followed vs `14 ms` warm direct).
5. **LRCLIB short `/api/get` matches full `/api/get` often, not always.** Out of 5 cached songs, 3 returned the exact same ID and synced lyrics, 1 returned identical synced lyrics under a different ID, and `choosin' texas` returned 41 synced lines (`albumName: "-"`, `duration: 231`) vs 44 synced lines (`albumName: "Dandelion"`, `duration: 232`). Guarding reuse with `albumName !== "-"` and `Math.abs(dur - ytDur) <= 2` avoids bare submissions.
6. **Python `ytmusicapi` cold import costs ~660 ms locally.** Three sandbox runs measured `[676.9, 666.7, 635.5]` ms (median `666.7 ms`) before any network call.

## Appendix B. Alternatives rejected

1. **Expecting another 10x reduction on cold browse latency or cold browse API calls.** The 2026-12-25 hillclimb (`decisions.tsv` rows 1 to 16) already cut cold browse from `17398.2 ms` to `~1.8 s` (`~9 to 10x`), warm ready from `18194.6 ms` to `~75 to 90 ms`, and warm session calls from `64` to `4`. The remaining cold chart floor is ~28 to 53 first-time upstream requests. A 10x+ call reduction now only applies to repeat traffic across a 24-hour window (`ttl_churn_every_2h_for_24h` goes `62 -> 5`, `12.4x`).
2. **Combining iTunes Search into one multi-entity request.** Rejected due to dropped artists/albums, 1.6x to 3.5x larger responses, and slower wall-clock latency (Appendix A item 1).
3. **Removing `fetchAlbumPrimaryGenres` on browse.** Rejected because 2 sleep-noise albums lose their `"New Age"` block label and trigger 2 heavy LRCLIB `/api/search` calls instead of 1 small lookup call (Appendix A item 3).
4. **Replacing `ytmusic.py` spawn with a persistent Python worker in this plan.** Deferred out of scope because it cuts latency (~650 ms per miss) and CPU rather than upstream API call count. Add as a separate PR if cold `POST /play` latency becomes a priority.

## Appendix C. Risks

1. **No project-local verification skill exists.** The operator opted to skip `/create-verification-skill` for this run. Every live lane uses Obscura MCP or `obscura` CLI directly against `dist/app.js`.
2. **24-hour TTL staleness (`ttl-24h`).** Newly added album tracks or artist releases take up to 24 hours to appear for already-cached IDs. Acceptable for a typing game catalog.
3. **Negative portrait caching (`portrait-cache-and-direct-url`).** If an artist gains a photo on Apple Music right after a verified HTTP-200 miss, it stays hidden for up to 24 hours. Transient 5xx and timeout errors are excluded from caching.
4. **Fuzzy suggest artist recall (`suggest-2-entity-and-client-norm`).** Filtering derived artists to `matchTier <= 1` can hide fuzzy matches such as `"lauf"` -> `"LAUV"`. Operator checks this in the review gate.
5. **LRCLIB submission drift (`lrclib-reuse-and-canonical-cache`).** Slightly different valid LRCLIB IDs may share the same song title and duration within 2 seconds. Guarding `albumName !== "-"` minimizes mismatches.

## Appendix D. Links and reading list

- Benchmark lever script at `scripts/bench-api-efficiency.ts`.
- Frozen baseline snapshot at `benchmarks/baseline.json`.
- Prior hillclimb and security audit log at `decisions.tsv`.
- Read `pstack/skills/how/SKILL.md` before editing `lrclib-reuse-and-canonical-cache` or `portrait-cache-and-direct-url`.
- Read `pstack/skills/interrogate/SKILL.md` before finalizing `suggest-2-entity-and-client-norm`.
- Log execution decisions per `pstack/skills/show-me-your-work/SKILL.md` in `decisions.tsv`.
