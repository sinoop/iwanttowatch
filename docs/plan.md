# iWantToWatch — Web App implementation plan

**Goal:** a self-hosted, open-source service that learns your taste from Jellyfin, IMDb/Letterboxd, and Trakt, then suggests unwatched movies you can actually play tonight — on your Jellyfin server or on the streaming subscriptions you have. Web App first; the backend API is designed so the Android and iOS apps reuse it unchanged.

This file is the plan's source of truth: update it in the same commit as the work it describes. Sections 1–8 record the original design; where the code took a different path, the milestones in section 9 say so.

## Pipeline

Suggestions are ranked by your own ratings, and only unwatched films you can play reach the feed. Dashed boxes are optional inputs, skipped when not configured.

```mermaid
flowchart LR
    ingest["Ingest<br/><small>Jellyfin, IMDb / Letterboxd CSV, in-app ratings</small>"]
    match["Match IDs<br/><small>to TMDb IDs</small>"]
    cands["Candidates<br/><small>TMDb Discover, recommendations, library</small>"]
    score["Taste score<br/><small>your ratings</small>"]
    filter["Filter<br/><small>seen, hidden, unavailable</small>"]
    feed["Feed<br/><small>match %, badges, reasons</small>"]
    dropped["Dropped<br/><small>never shown</small>"]
    feedback["Feedback<br/><small>rate, thumbs, dismiss, snooze</small>"]
    together["Watch together<br/><small>each person scored, least misery</small>"]
    llm["AI review<br/><small>predicted ratings, up to 5 films</small>"]
    imdb["IMDb ratings<br/><small>daily dataset</small>"]

    ingest --> match --> cands --> score --> filter --> feed
    score -.->|top 40| llm
    llm -.->|a quarter of each match| score
    imdb -.->|quality prior| score
    filter -->|excluded| dropped
    feed -->|you react| feedback
    feedback -->|rescored in ~15 s| score
    score --> together

    classDef optional stroke-dasharray: 4 4
    class llm,imdb optional
```

- **Ingest:** Jellyfin webhooks plus a 30-minute reconcile poll record plays, favourites, and the library with no manual logging. IMDb and Letterboxd CSV imports add historical ratings, and in-app ratings add a reaction, up to three tags for what you liked or didn't, and an optional note.
- **Match IDs:** every source resolves to one TMDb movie ID. Jellyfin carries provider IDs, IMDb rows map through TMDb `/find`, and Letterboxd rows match on title and year, with a review queue for ambiguous rows.
- **Candidates:** unwatched Jellyfin films, TMDb Discover per subscribed service and region, TMDb recommendations of your top-rated films, and per-language discovery so Malayalam or Korean films aren't crowded out. Films the LLM added at the last build stay among them.
- **Taste score:** a per-user model predicts where each film would land among your own ratings: nearest neighbours blended with a ridge model on cast, crew, keywords, language, and decade, plus a quality prior from IMDb (or TMDb) votes judged within each language. An optional birth year lowers films from before it. With an LLM configured, it then reviews the top 40 (playable ones first) without seeing their match: it predicts the rating you'd give each, from your taste summary and what you said about films, and may add up to 5 films of its own, which are matched to TMDb and scored the same way. Its predicted rating goes on the same reaction scale as your own ratings (3/10 at "didn't like", 8/10 at "liked", 9.5/10 at "loved", and ratings between them in between) and makes up a quarter of the match, a weight checked against held-out ratings with `iwanttowatch eval-llm`. Match % is that predicted percentile.
- **Filter:** drops anything watched or rated in any source, dismissed or snoozed, and anything not on the platforms picked with the chips: by default, anything neither on your Jellyfin server nor on a service you subscribe to (or a free one) in your region.
- **Feed:** re-ranked for variety and shown as cards with match %, where to watch, IMDb rating, genre and mood tags, and a reason such as "Like Kumbalangi Nights, which you rated highly" or the AI's own reason.
- **Feedback:** ratings and thumbs become training labels; dismissing or snoozing hides a film. The feed is rescored about 15 seconds after you stop.
- **Watch together:** the same model scores each film for everyone watching; the group order penalises films anyone is likely to dislike.

## 1. Key decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Backend | Python 3.12, FastAPI, SQLAlchemy 2 + Alembic | Best ecosystem for the recommender (numpy, scikit-learn, ONNX embeddings); FastAPI emits OpenAPI, which the web and mobile clients are generated from |
| Database | SQLite (WAL mode) + `sqlite-vec` for embeddings, on a `/data` volume | Zero extra container, tiny idle footprint, easy backups. SQLAlchemy keeps PostgreSQL possible later, but v1 ships SQLite only |
| Background jobs | APScheduler inside the API process | No Redis/Celery/worker container; jobs are small and per-household |
| Embeddings | `fastembed` (ONNX Runtime, no PyTorch) with a multilingual model such as `paraphrase-multilingual-MiniLM-L12-v2` | Runs on CPU on a NAS; multilingual so Malayalam/Tamil/Hindi overviews embed as well as English. Loaded only while a job runs, then released |
| LLM | Optional, behind one `LlmProvider` interface with two backends: **Ollama** (local sidecar, compose profile) or **Google Gemini** (API key). Never required | Used only for explanations, mood tags, and natural-language requests; the core engine works without either. Ollama keeps everything on your server; Gemini needs no local RAM/GPU but sends data to Google, so it is opt-in |
| Frontend | React + TypeScript + Vite, TanStack Query, Tailwind; built to static files served by FastAPI | One container, one port. A PWA manifest makes it installable on phones before native apps exist |
| API client | `openapi-typescript` generated client in `packages/api-client` | Shared later by the mobile apps |
| Canonical movie ID | TMDb movie ID | Jellyfin and Trakt carry it; IMDb IDs map to it through TMDb `/find` |
| Container base | `python:3.12-slim` (Debian), multi-arch amd64 + arm64 | Alpine (musl) lacks prebuilt wheels for numpy/onnxruntime, which makes builds slow and images larger. Debian slim satisfies the requirement |
| Auth | Sign in with Jellyfin credentials (server-side `AuthenticateByName`), plus a local admin account | Household users map 1:1 to Jellyfin users with no extra passwords |

**Target footprint:** under 150 MB RAM and near-zero CPU at idle without Ollama; image under 400 MB including the embedding model.

## 2. Repository layout

```text
iwanttowatch/
  server/                    FastAPI app (package: iwanttowatch, src layout)
    src/iwanttowatch/
      api/                   REST routes under /api/v1
      db.py                  models (split into a package as it grows)
      migrations/            Alembic, applied on startup
      connectors/            jellyfin/, tmdb/, trakt/, watchmode/, imports/ (imdb, letterboxd)
      catalog/               title metadata, ID matching, caching
      recommender/           features, embeddings, models, candidates, ranking, eval
      jobs/                  scheduler + job definitions
    tests/                   pytest; recorded HTTP fixtures (respx)
  web/                       React app
  packages/api-client/       generated TypeScript client
  Dockerfile, docker-compose.yml   at the root, so `docker compose up` works from a clone
  docs/                      this plan, plus setup guides (Jellyfin webhook, TMDb key, imports)
```

The code ended up flatter: one module per concern under `src/iwanttowatch/` (see `AGENTS.md`).

## 3. Data model (SQLite)

| Table | Purpose / key columns |
| --- | --- |
| `users` | id, display\_name, jellyfin\_user\_id, region (e.g. `IN`), preferred\_languages, is\_admin |
| `titles` | tmdb\_id (PK), imdb\_id, title, original\_title, original\_language, spoken\_languages, origin\_countries, year, runtime, genres, keywords, top cast, directors/writers, overview (+ translated overviews), vote stats, popularity, poster\_path, fetched\_at |
| `title_embeddings` | `sqlite-vec` virtual table: tmdb\_id → vector, model\_version |
| `ratings` | user\_id, tmdb\_id, source (`imdb`, `letterboxd`, `trakt`, `app`, `jellyfin`), raw\_value, value\_10 (normalised 0–10), rated\_at. One effective rating per user/title: latest explicit wins |
| `watch_events` | user\_id, tmdb\_id, source, watched\_at, completion\_pct |
| `library_items` | jellyfin\_item\_id, tmdb\_id, library\_id, visible\_to (users), added\_at, removed\_at |
| `availability` | tmdb\_id, region, provider\_id, monetization (`flatrate`, `free`, `ads`, `rent`, `buy`), fetched\_at |
| `providers` / `user_subscriptions` | provider catalogue per region (from TMDb) and each user's active subscriptions |
| `feedback` | user\_id, tmdb\_id, kind (`up`, `down`, `dismiss`, `snooze`, `seen`), created\_at |
| `scores` | user\_id, tmdb\_id, score, match\_pct, reasons (JSON), model\_version, computed\_at — the precomputed feed |
| `import_jobs` / `import_rows` | uploaded CSVs, per-row match status, review queue for ambiguous rows |
| `api_cache` | key (method + normalised URL), body (compressed), etag, fetched\_at, expires\_at |
| `sync_state` / `job_runs` | per-connector cursors, last success/error, durations — shown on a Status page |

## 4. Connectors

### Jellyfin (primary, zero manual logging)

- **Setup:** admin enters server URL and an API key (Dashboard → API Keys). Each person links their Jellyfin user by signing in to Jellyfin once in Settings, or gets an account by signing in to iWantToWatch with Jellyfin credentials.
- **Initial sync:** per user, page through `/Items` with `IncludeItemTypes=Movie`, `Recursive=true`, `Fields=ProviderIds,...` to get the library that user can see plus `UserData` (Played, PlayCount, LastPlayedDate, IsFavorite, PlayedPercentage).
- **Live updates:** the official Webhook plugin with a Generic destination and "Send All Properties" posting to `/api/v1/webhooks/jellyfin?token=…`. A webhook only names the user and item; that item is then re-read from Jellyfin. Item Added/Deleted trigger a full sync.
- **Reconcile poll:** a full library read every 30 minutes and on startup (a few requests per user even for thousands of films), so no incremental cursor is needed. Webhooks are an accelerator; the poll alone guarantees correctness if a webhook is missed.
- **Signals produced:** watched → exclude + weak positive; favourite → strong positive; abandoned under 20% → weak negative; in library → "On Jellyfin" availability.

### TMDb (metadata, candidates, availability)

- Each self-hoster supplies their own free TMDb API key in the setup wizard. Show the required TMDb attribution.
- Details fetched with `append_to_response=credits,keywords,translations,alternative_titles,external_ids` in one call per title.
- **Availability:** `/movie/{id}/watch/providers` per region (data is from JustWatch; **JustWatch attribution is mandatory** or TMDb may revoke the key). Store only `flatrate`/`free`/`ads` for the strict filter; `rent`/`buy` shown as secondary info.
- **Provider list:** load `/watch/providers/movie?watch_region=XX` and let users pick their services. Do not hard-code IDs (e.g. Netflix 8, Prime Video 119, JioHotstar 2336 today), and group "channel" variants (e.g. Prime Video Channels) under their parent.

### Imports: IMDb, Letterboxd, and Netflix

- **IMDb `ratings.csv`:** parse `Const` (tt-ID), `Your Rating`, `Date Rated`; map via TMDb `/find/{imdb_id}?external_source=imdb_id`. Expect \~100% matches. Column names have changed over time, so parse headers by name, tolerate extra columns, and keep a fixture per known variant.
- **Letterboxd export ZIP:** `ratings.csv` (0.5–5 stars → ×2), `watched.csv`, `diary.csv`, `likes/films.csv`. Rows have Name + Year only, so match with TMDb search on title + year (±1), scoring against original and alternative titles; low-confidence rows go to a review queue in the UI.
- **Netflix `NetflixViewingHistory.csv`** (Viewing activity → Download all, one profile): only Title and the last date watched, in the account's locale (12/31/24, 31/12/24, 31.12.24); day-first vs month-first is whichever keeps the file newest first. Episodes ("Dark: Season 1: Secrets", or three or more colon parts) collapse to one skipped row per series; two-part titles TMDb finds no film for but knows as a show ("Our Planet: Jungles") are skipped too. Films match by title, released no later than the year watched, and count as watched with no rating.
- Re-importing is idempotent (upsert on user + title + source).
- **Automated IMDb sync:** IMDb has no public API, so scraping is out of scope. Users who run IMDB-Trakt-Syncer get IMDb data in automatically via the Trakt connector.

### IMDb ratings (optional, public opinion)

- IMDb's non-commercial datasets include `title.ratings.tsv.gz`: every title's weighted rating and vote count, refreshed daily, free for personal and non-commercial use. No API key.
- On the films iWantToWatch knew about on 2026-11-06, IMDb had 52× more votes than TMDb (median 7,912 vs 151), and 158× more for Malayalam films (6,652 vs 42). TMDb's few votes let a few hundred fans rate a film 8.8 that IMDb rates 6.7.
- An admin turns it on in Settings, which notes IMDb's non-commercial terms. Feed builds download the file at most once every 20 hours and copy the rating and vote count of films in the catalogue; turning it off removes them. The UI credits IMDb while it's on.

### Trakt (optional)

- OAuth device-code flow; each self-hoster registers their own Trakt app (Standard API tier is free).
- Pull `/sync/history/movies`, `/sync/ratings/movies`, `/sync/watched/movies`; use `/sync/last_activities` to skip unchanged data. Respect rate limits (authenticated GET: 500 per 5 min) and `Retry-After`.
- **Caveat:** since July 2026, free Trakt accounts can connect only one Community App. Users already using Trakt with another app (e.g. a Jellyfin Trakt plugin) would need VIP, so iWantToWatch also accepts a **Trakt data export** file as a one-time import. Jellyfin stays the primary live source.

### LLM providers (optional): Ollama or Gemini

- **One interface, two backends.** Recommender code calls `LlmProvider.generate(prompt, json_schema)` and never knows which backend answers. Settings sets up Ollama (base URL + model) and Gemini (API key + model), each checked with a test prompt, and puts the ones in use in an order the admin chooses: the first is always asked first, and the next answers when it fails, such as at Gemini's free daily limit or with Ollama switched off. Each attempt is in the LLM log.
- **Gemini:** calls the Gemini REST API with the user's own key from Google AI Studio and requests structured JSON output. The model name is configurable rather than hard-coded, since Google renames models often. Its free tier has rate limits, so calls go through the same rate limiter, backoff, and circuit breaker as other connectors.
- **Privacy:** prompts contain only title metadata and an aggregated taste summary (e.g. top genres, languages, people), never usernames, Jellyfin URLs, or raw watch history. The Settings page states that Gemini sends this data to Google.
- **Cost control:** results are cached in the DB per title and prompt version, so mood tags and explanations are generated once, not on every page view.
- **Embeddings stay local** (`fastembed`) for both choices. Switching to Gemini embeddings would mean re-embedding the whole catalogue in a different vector space, so it is not part of v1.

### Other availability sources (adapters, off by default)

- **Watchmode:** optional adapter behind the same `AvailabilityProvider` interface for users who want a second source; quota-limited free tier, so only refresh titles shown in the feed.
- **JustWatch direct:** no official public API; not shipped. The adapter interface lets the community add one at their own risk.

## 5. Resilience and caching

- One shared HTTP client per connector with: `api_cache` lookups (TTL per endpoint: title details 30 days, credits/keywords 30 days, watch providers 3 days, discover pages 24 h), conditional requests with ETag where supported, a per-host token bucket and concurrency cap, exponential backoff honouring `Retry-After` on 429/5xx, and a circuit breaker that pauses a failing connector.
- On failure the UI serves the last good data and marks it stale; the Status page shows each connector's last success and error.
- Before a title with stale availability (older than its TTL) appears in the feed, it is rechecked in the background; if the check fails it keeps its last known badge with a "checked N days ago" note.
- Posters are lazily cached to `/data/posters` (w342 size, capped disk usage).
- Nightly SQLite online backup to `/data/backups` (keep 7).

## 6. Recommendation engine

### Labels: turning signals into taste

- Normalise every explicit rating to 0–10, then convert to the user's own **percentile** (Criticker-style), so a generous rater and a harsh rater are comparable and "match %" means "predicted to land in your top X%".
- Implicit signals become low-weight pseudo-labels: favourite ≈ 85th percentile, thumbs-up ≈ 80th, completed but unrated ≈ 60th, thumbs-down ≈ 20th, abandoned ≈ 30th. Explicit ratings always override.

### Features per title

- **Multilingual text embedding** of title, original title, overview, tagline, genres, and keywords.
- **Structured sparse features:** genres, TMDb keywords, directors, writers, top-billed cast, composer, original language, origin country, decade, runtime bucket.
- **Weak priors:** Bayesian-averaged vote and log popularity — normalised **within each original language**, so a well-loved Malayalam film with 300 votes is not treated as obscure next to a Hollywood film with 30,000. The vote is IMDb's when IMDb ratings are on, otherwise TMDb's.

### Candidate generation (nightly + on demand)

Union, de-duplicated, minus already-excluded titles, capped at a few thousand per user:

1. Unwatched movies in the user's Jellyfin libraries.
2. TMDb Discover per subscribed provider (`with_watch_providers`, `watch_region`, `with_watch_monetization_types=flatrate`), across the user's languages, sorted by vote average with a per-language vote-count floor. Each search reads pages until it has 40 films the user hasn't seen (up to 10 pages), so a language whose best films they've mostly watched is searched deeper (2026-11-08: on a real feed whose main language the user had mostly watched, playable films in that language went from 5 to 25).
3. TMDb recommendations/similar for the user's top-rated \~50 titles.
4. Per-language discovery for every language that appears in the user's ratings or settings, so regional cinema is always represented.
5. When an LLM is configured: films it suggests from the user's taste summary, including what they liked or disliked about films in their own words.

### Scoring model (v1, per user, CPU-only)

- **Neighbour score:** for each candidate, the similarity-weighted average percentile of the user's k (≈20) most similar rated films in embedding space. Explainable: "because you rated *Kumbalangi Nights* 9 and *Maheshinte Prathikaaram* 8".
- **Feature score:** a ridge regression on the sparse features trained on the user's labels; learns things like "likes Fahadh Faasil and Dileesh Pothan, dislikes slasher horror".
- **Blend:** weights chosen per user by cross-validation; with few ratings (under \~30) the blend leans on language/genre preferences and quality priors (cold start).
- **Match %:** predicted percentile, calibrated on held-out ratings.
- **Retraining:** full rescoring nightly; after feedback, a debounced (\~30 s) background rescore of that user. Both models train in well under a second for thousands of ratings.

### Filtering, ranking, explanations

- **Hard exclusions:** watched or rated in any source, dismissed, or snoozed (until the snooze ends).
- **"Available only" toggle (default on):** keep a title only if it is in a Jellyfin library visible to the user **or** has a `flatrate`/`free`/`ads` offer on one of the user's subscriptions in their region.
- **Diversity:** MMR re-ranking on embeddings, so the top 20 is not ten near-identical films; optional language mix control.
- **Mood tags:** a curated mapping from TMDb keywords to a small mood vocabulary (feel-good, dark, slow-burn, mind-bending, family, thrilling…); the configured LLM (Ollama or Gemini) can refine tags when enabled.
- **Evaluation:** `iwanttowatch eval` holds out 20% of a user's ratings and reports Spearman correlation and NDCG@20 against a popularity baseline, so contributors can compare models objectively.

### Later model upgrades (not v1)

- Household collaborative filtering once several users have ratings.
- Optional user-downloaded MovieLens data for item-item CF (its licence forbids redistributing it, so it cannot ship in the image).
- LLM re-ranking of the top 100 with the configured LLM (Ollama or Gemini), for natural-language requests like "something light and Malayalam tonight".

## 7. Web App

| Screen | Contents |
| --- | --- |
| Setup wizard (first run) | TMDb key, Jellyfin URL + API key, default region, admin account; tests each connection |
| Discovery feed | Cards: poster, title + original title, year, language, **match %**, availability badges (On Jellyfin, On Netflix, On Prime Video, On JioHotstar), genre and mood tags, one-line reason. Actions: 👍 👎 rate (1–10) · dismiss · seen it. Filters: available-only toggle, providers, languages, genres, runtime, decade |
| Title detail | Overview, cast/crew, where to watch (with JustWatch attribution), "Play on Jellyfin" deep link, why it was suggested |
| My taste | Rating history by source, imports, review queue for unmatched rows, top genres/languages/people learned |
| Settings | Region, subscriptions, languages, connectors (Jellyfin, Trakt, Watchmode), LLM provider (None / Ollama / Gemini), data export |
| Status | Connector health, last sync, job history, cache stats |

**API (REST, `/api/v1`):** `auth/*`, `me`, `settings`, `imports` (upload, status, review), `ratings`, `feed` (paginated, filter params), `titles/{tmdb_id}`, `feedback`, `connectors/*`, `webhooks/jellyfin`, `status`. The feed reads from the precomputed `scores` table, so it stays fast on slow hardware.

## 8. Deployment

- One image, `iwanttowatch`, built in two stages: Node builds `web/`, then a `python:3.12-slim` runtime with the static files and the embedding model baked in. Runs a single uvicorn worker as a non-root user, with a `/healthz` healthcheck.
- `docker-compose.yml`: the `iwanttowatch` service with a `./data:/data` volume and port 8080; an `ollama` service behind a `llm` profile.
- Configuration: a few env vars (`IWANTTOWATCH_SECRET_KEY`, `IWANTTOWATCH_BASE_URL`); everything else via the setup wizard, stored in the DB with secrets encrypted by the secret key.
- Publish multi-arch images (amd64, arm64) on each tagged release.

## 9. Milestones

Completed milestones (Phases 0–5d, 5f, 5g, 7, and completed Phase 6/Mobile v1 items) are recorded in `CHANGELOG.md` and git history. Only remaining and newly planned items are tracked below.

### Phase 5e — Radarr integration

- [x] **Phase 3 — Background auto-downloader:** Autonomous downloader for top recommendations scoring above a configurable match threshold (default $\ge 85\%$) that are not available on any streaming platform or Jellyfin, safeguarded by remaining HDD free space checks on Radarr root folders (`min_free_space_gb`), weekly download caps, minimum vote floors, and physical/digital release availability filters (`radar.py`, `api/radar.py`, `feed.py`, `AcquisitionRadarSettings.tsx`) (2026-11-18).

### Phase 6 — Optional integrations and polish (remaining)

- [ ] Trakt (device flow, history/ratings pull, export-file import)
- [ ] Watchmode adapter
- [ ] Critic scores (Rotten Tomatoes, Metacritic) through OMDb with a free key; thin coverage of Indian films
- [ ] Google sign-in, optional, for admins who set up their own OAuth client (Netflix offers no sign-in for other apps)
- [ ] Optional / skipped — TMDb or IMDb IDs in LLM prompts: evaluated 2026-11-08 and left out. LLMs identify films from natural-language metadata (`Title / Original Title (Year, language, director)`) rather than arbitrary numeric TMDb IDs or `tt` IMDb IDs, which add token overhead and hallucinated IDs; candidate prompts (`review_films`, `films_for_request`, `tag_moods`) already map short 1..N indices back to `tmdb_id` in Python, and free-form LLM additions resolve through `find_by_title(tmdb, title, year)`
- [ ] UI translations, docs

### Phase 8 — Roadmap & New Ideas (2026-11-13)

#### Batch 1 — Quick Wins (High Impact, Low Effort)

- [x] **Popularity sort in Actor/Director "All filmography" (#8):** Sort `PersonCredit` filmography by `popularity` / `vote_count` descending by default instead of newest-first (so iconic films appear at the top rather than unreleased projects or obscure cameos), with an optional sort toggle (`Popular` / `Newest` / `Top Rated`) (2026-11-13).
- [x] **Year-range filter (#3):** Extend the existing `decade` filter on Discover and My Taste (`api/feed.py`, `api/library.py`, `Discover.tsx`, `Taste.tsx`) to support arbitrary `year_min` and `year_max` bounds alongside quick decade presets (2026-11-13).
- [x] **HTTPS & Tailscale support (#4, #5):** Document and provide compose/proxy examples for Tailscale (host or sidecar, zero app changes) and `tailscale serve` / Caddy reverse proxy for automatic HTTPS certificates, and verify CORS / `X-Forwarded-Proto` / mobile HTTPS MagicDNS compatibility (2026-11-13).
- [x] **Inline Ask AI search dropdown & card Watched action:** Replace feed-takeover Ask AI with natural-language catalog search in the unified header dropdown (resolving AI picks against TMDb for movies and people with brief contextual explanations), make Discover search bar full width, move feed Refresh button next to filter toolbar, and add Watched button alongside Liked/Disliked/Loved on poster cards (2026-11-13).

#### Batch 2 — Core UX & Mobile

- [x] **Actor + Director dual-role handling in filmography (#7):** Surface combined role badges (e.g. `Director · as <Character>`) in `PersonDialog.tsx` when someone both directed and acted in a film, and add role filter tabs (`All`, `Directed`, `Acted`) (2026-11-13).
- [x] **Mobile app offline caching (#9):** Persist cached feed and shortlist data in `AsyncStorage` (`mobile/src/utils/queryPersistence.ts`) so cached data remains browsable offline, with a non-blocking error banner (`OfflineBanner`) when the server is unreachable (2026-11-13).
- [x] **Declutter: include low-interest movies (#1):** Expand `declutter.py` beyond `disliked` and strict `low_match` (`< 0.35`) by adding a `low_interest` category for unwatched low-match (`< 0.50`), snoozed items, and mediocre non-favorite ratings (`4.0 < rating <= 6.0`) (2026-11-13).

#### Batch 3 — AI Prompts & Taste Engine Upgrade

- [x] **Optimize "How it suits you" & "Conflicting opinions" (#12):** (2026-11-13)
  - **Real Story & Remake chips:** Parse `Real story` and `Remake` out of the plain bullet list into dedicated interactive UI chips (`ThemeFeatureChips` in `TitleDialog.tsx`) with expandable details, shown only when positive.
  - **Remake penalty in personal match:** Apply `REMAKE_PENALTY` in `recommender.py` when a candidate shares a normalized title with a watched film from another year, unless the user has rated remakes highly.
  - **Cross-reference common audience criticisms:** Instruct `WHY_SYSTEM` in `taste.py` to compare common viewer complaints against the user's specific turn-offs and divergent taste.
  - **Rewrite `CLASH_SYSTEM` ("Conflicting opinions"):** Stop parroting the user's tags/notes; pass other divergent films in `explain_clash()` to surface cross-film taste patterns.
  - **Weight conflicting opinions in recommendations:** Surface `"Where they break from the crowd:"` in `taste_summary()` and boost divergent explicit label weights (`DIVERGENT_WEIGHT_BOOST`) in `recommender.py`.
  - **"Against the grain" score & taste archetype label:** Add `against_the_grain_profile()` and `GET /api/v1/me/against-the-grain` returning divergence percentage, taste archetype, and summary banner in `Taste.tsx`.

#### Batch 4 — Ecosystem & Integrations

- [x] **Additional LLM providers — OpenAI-compatible & Claude (#11):** Add a generic OpenAI-compatible provider (`base_url`, `api_key`, `model`) to `llm.py`—unlocking OpenAI, Groq (free tier), OpenRouter (`:free` models), Mistral (free tier), and local LM Studio/vLLM—plus optional Anthropic Claude support.
- [x] **Match % & IMDb rating on every film entry, incl. All Filmography (#10):** Batch-enrich `PersonCredit` (and any film list) from local `Title` (`imdb_rating`) and `Recommendation` (`score`) tables, with TMDb `vote_average` fallback and optional background enrichment for uncached popular credits.
- [x] **Home Assistant integration (#6):** Add an authenticated JSON endpoint (e.g. `/api/v1/integrations/home-assistant`) exposing top-rated recommendations and shortlisted movies (with match %, IMDb rating, poster URL, and availability) for Home Assistant `rest` sensors and dashboard cards.
- [x] **Sync shortlist to Jellyfin & streaming watchlists (#2):** Add optional 1-way sync of shortlisted films in the Jellyfin library to a dedicated Jellyfin Playlist (e.g. `"iWantToWatch Shortlist"`). Streaming services (Netflix, Disney+, Prime Video) have no public watchlist write APIs, so continue deep-linking to their title pages.

#### Batch 5 — Discover Enhancements & Streaming Lifecycle (2026-11-14)

- [x] **In Theatres as Discover Filter:** Move theatrical release browsing out of Settings Acquisition Radar into a first-class Discover Filter (`watchOn === 'theatrical'`, quick filter toggle chip on Discover toolbar, `theatrical` parameter in `api/feed.py` returning scored theatrical candidates with full genre, sort, and language filtering) (2026-11-14).
- [x] **Recently Added to Streaming shelf:** Add `GET /api/v1/streaming/recently-added` discovering digital/streaming releases in the user's region in the past 7 days scored against their taste profile, and render a dedicated horizontal shelf (`RecentlyAddedShelf`) on Discover (2026-11-14).
- [x] **"Against the grain" Model-Improving Playground:** Replace static prose in `CLASH_SYSTEM` / `explain_clash()` with 2–3 structured yes/no hypotheses (`tag`, `feature`, `outlier`) stored on `OpinionClash.hypotheses`, add `POST /api/v1/titles/{tmdb_id}/clash/{hypothesis_id}` to sync `RatingTag`s and model signals, wire outlier dampening (`OUTLIER_DAMPEN_WEIGHT`), tag-to-feature signals, and feature adjustments into `recommender.py`, and render the interactive Yes/No playground (`ClashPlayground.tsx`) in `Taste.tsx` and `TitleDialog.tsx` (2026-11-15).
- [x] **In-app Server Logs viewer in Settings:** Attach a thread-safe in-memory ring buffer (`RingBufferLogHandler`) to `iwanttowatch` and `uvicorn` loggers (`main.py`), expose admin-only `GET /api/v1/settings/logs` and `DELETE /api/v1/settings/logs` with severity and search filtering (`api/settings.py`), and render a live-filterable **Server logs** panel under **Settings → System** (`SystemSettings.tsx`) (2026-11-17).
- [x] **Ollama Web Search tool-calling (SearXNG & Ollama Web Search API):** Add a `web_search` tool-calling loop to `OllamaProvider.generate()` in `llm.py` for tool-capable models such as `gemma4`, supporting both a self-hosted SearXNG instance (`ollama_searxng_url`) and Ollama's Web Search API (`ollama_web_search_api_key`, with automatic fallback when both are set), plus admin configuration in `api/settings.py` and `AiSettings.tsx` (2026-11-17).
- [x] **Highlighted "Popular films" section & IMDb/TMDb blended ranking in PersonDialog:** Upgrade `get_person()` popularity sorting (`api/people.py`) to blend cumulative audience votes (scaling IMDb votes when enabled + enriching top uncached candidates via `external_ids` + `imdb.lookup_ratings()`) with TMDb `vote_count` and `popularity` while ranking unreleased/zero-vote titles below voted films, expose `popularity_score` on `PersonCredit`, and highlight the **Popular films** section in amber under **All filmography** (`PersonDialog.tsx`) with inline `Popular` highlights when sorted by `Newest` or `Top rated` (2026-11-18).
- [x] **Filmography search bar in PersonDialog:** Add instant client-side search in `PersonDialog.tsx` filtering a person's filmography by title, original title, character/role, or release year across both **Available to watch** and **All filmography**, with match count, clear button, and quick cross-tab fallback when matches exist in full filmography (2026-11-18).
- [x] **Delayed popular match % scoring in PersonDialog:** Add `POST /api/v1/people/{person_id}/matches` (`api/people.py`) backed by batched `score_candidate_films()` / `cached_single_scores()` in `feed.py` (ensuring uncached TMDb metadata + IMDb ratings if enabled and populating `_SINGLE_SCORE_CACHE`), and trigger a delayed follow-up request from `PersonDialog.tsx` after the modal loads to compute match percentages for the person's first 5 popular films missing scores (2026-11-18).
- [x] **Debounced search-as-you-type across TMDb search boxes:** Add `useDebouncedSearch` (`api.ts`) and switch `HeaderSearch` (in Search mode), `FilmSearch` (`Search.tsx`), `AddFilm` (`Vote.tsx`), and `ReviewRow` (`Review.tsx`) to debounced `useQuery` searches with automatic cancellation and caching while keeping **Ask AI** manual on submit (2026-11-18).
- [x] **Movie popup tabs, unified AI analysis & person portraits:** Reorganize `TitleDialog.tsx` into segmented tabs (**Details**, **Family Watchability**, **Where to Watch**) driven by a single unified **Analyze with AI** / **Re-analyze with AI** control that populates both fit/themes and structured `family_watchability` (1–10 score, recommended age, summary, and Sex & Nudity, Violence & Gore, Profanity, Substances, and Scary/Intense levels), and show TMDb portrait thumbnails (`PersonRef.profile_path`, with lazy backfill in `catalog.py`) for **Directed by** and **Starring** (`children.py`, `taste.py`, `api/feed.py`) (2026-12-04).
- [x] **Auto-analyze movies on open & settings toggle:** Add an admin-controlled `ai_auto_analyze` toggle under **Settings → AI & LLM → AI Writing** (`PUT /api/v1/settings/llm/auto-analyze`, `ServerSettings.ai_auto_analyze`) and automatically run the unified AI analysis once on movie popup open (`TitleDialog.tsx`) when enabled and not previously analyzed (2026-12-06).
- [x] **Mark films for Declutter:** Any adult household member marks films on the server for deletion from the movie popup (**Delete later**) or the trash button on **My Taste** cards, and finds them again with My Taste's **Marked for deletion** filter (`marked` on `GET /api/v1/ratings`). Marks are per user (`DeclutterMark`, `POST /api/v1/library/declutter/mark`, `GET .../marked`); admins review them in Declutter's **Marked for Deletion** category, which shows who marked each film, and **Select marked** removes them together. Only admins can list Declutter candidates, and the people who marked a film don't protect it with their own ratings, favorites, or shortlists. An admin's **Unmark** or **Keep** clears everyone's marks, a new mark lifts the whitelist, and deleting a film clears its marks (2026-12-21).
- [x] **Movie popup side tabs:** `TitleDialog.tsx` moves its section tabs into a rail down the left side (a scrolling row on phones) with the **Analyze with AI** button under them, splits rating **Tags** and **Cast & Crew** into their own tabs, shows the director next to the IMDb rating, and sizes the popup to the screen (90% wide, 88% tall, capped at 76×56rem) so only the tab panel can scroll (2026-12-21).
- [x] **Focused tag picker:** each film suggests six tags per side (`tags.py`: the two that fit any film, then the best genre and keyword fits), with the rest behind **More tags**, grouped into Story & writing, Characters & acting, Craft, and How it felt (`TagOption.category`). The tag card (`RateDialog.tsx`, mirrored in `packages/native`) shows only the side that matches the rating, with the other behind **Anything that didn’t work?** / **Anything you liked?**; the movie popup drops its Rent / Buy button (2026-12-21).
- [x] **Tag rows, film-fit hints, and person popup navigation:** the tag card shows **What worked** and **What didn’t work** as two rows (the side matching the rating first), and suggestions picked from the film's genres and keywords (`TagOption.fits`) get a dashed sky border with a legend, on web and in `packages/native`. The person popup (`PersonDialog.tsx`) takes the movie popup's screen-based size, with its film list filling the rest; opened from a film it shows **← Back to <film>**, and Back from a film opened there reopens the person (`TitleDialog.tsx` history) (2026-12-21).
- [x] **Unified two-sided Action Dock tag chips:** every rating aspect in `tags.py` (`ASPECTS` / `aspects_for`, exposed as `TitleReaction.tag_aspects`) now pairs a positive and negative tag — adding two-sided counterparts for previously one-sided tags while keeping all existing tag IDs backwards-compatible — and `SentimentTagsCard` (`web/src/RateDialog.tsx` and `packages/native/src/RateDialog.tsx`) renders a single unified list of Action Dock chips (`[ icon Label | ✓ ✕ ]`) with live good/bad counters and removable summary pills (2026-12-23).
- [x] **Movie Series tab in movie popup:** store TMDb `belongs_to_collection` (`collection_id`, `collection_name`) on `Title` with lazy backfill in `catalog.py`, expose `TitleDetail.collection`, `GET /api/v1/titles/{tmdb_id}/series`, and `GET /api/v1/integrations/home-assistant/titles/{tmdb_id}/series` (cached 7 days, sorted chronologically, enriched with watch/reaction status, match %, IMDb rating, shortlist, and Jellyfin/streaming availability, and filtered by child age certificates), and add the **Movie Series** tab and header chip across web (`web/src/TitleDialog.tsx`), mobile/TV (`packages/native/src/TitleDialog.tsx`), and Home Assistant (`ha-iwanttowatch`) (2026-12-23).

#### Batch 6 — Code review fixes (2026-12-16)

- [x] **No network calls under the SQLite write lock:** Jellyfin sync fetches missing film details before it starts writing, and the IMDb ratings index is built by the feed worker after it commits; requests only read an index that already exists.
- [x] **Backups survive a failed compaction:** `BackupWorker` backs up before compacting and logs and carries on after any error instead of stopping for good.
- [x] **Own key for Home Assistant:** **Settings → Integrations → Home Assistant** creates, replaces, or turns off a key (`POST`/`DELETE /api/v1/settings/home-assistant`) that only the Home Assistant endpoints accept; the MCP key no longer works there, and a child session acts as the child.
- [x] **Auto-downloader is admin-only and more careful:** only admins see, change, or run it; it skips films already in Radarr but unmonitored, and treats unknown free space as too little when a floor is set.
- [x] **Person dialog asks for match scores once:** `PersonDialog.tsx` no longer re-requests scores for films the server can't score.
- [x] **Clash answers keep their tags:** answering a tag question in the model playground updates the rating's tags in the tag editor, so the next tag change no longer removes the answered tag.
- [x] **Docs:** child profiles switch without a PIN, and the age limit is a Discover filter.

#### Batch 7 — Code review follow-ups (2026-12-16)

The "Fix next" findings from the v0.1.95 review. They change results, waste work, or break releases, but don't lose data.

- [x] **AI predictions on the label scale:** `ai_labels` in `feed.py` puts the LLM's /10 on the reaction scale the user's own ratings use, instead of a percentile of their numeric ratings, which put a generous rater's expected 8/10 near 0.54 against their own "liked" at 0.70; `eval-llm` judges both models on that scale too (2026-12-16).
- [x] **Recheck `AI_WEIGHT` on real ratings:** nine `eval-llm` samples on a real user's ratings put the AI alone well below the recommender (Spearman 0.28 against 0.44), and a 25% share ranked best (0.45) with the lowest error, so `AI_WEIGHT` drops from 0.5 to 0.25 (2026-12-16).
- [x] **One release per version in CI:** added `concurrency: { group: publish-release, cancel-in-progress: false }` and pre-build git tagging in `.github/workflows/ci.yml` (2026-12-29).
- [ ] **Sign release APKs with a real key:** the mobile and TV APKs are signed with the public React Native debug key, so anyone can build an "update" that installs over a user's copy. Sign with a keystore from repository secrets; users reinstall once.
- [x] **Attach APKs to the right release:** removed the unrelated-latest fallback in `tv-apk.yml` and added commit-matching release tag discovery to `mobile-apk.yml` (2026-12-29).
- [x] **Compaction keeps guests' films:** compaction in `server/src/backups.ts` preserves all titles referenced in `guests.labels` and active vote ballots (2026-12-29).
- [x] **No model refit per request:** `packages/engine/src/services/feed.ts` caches per-user fitted models (`FittedModel`) until labels change (2026-12-28).
- [x] **VACUUM off the request path:** `POST /api/v1/settings/compaction/run` compacts immediately and defers VACUUM to the quiet-hour background worker in `server/src/backups.ts` (2026-12-29).
- [ ] **No themes notes from hover on child profiles:** hovering search results prefetches `GET /titles/{id}`, which writes an LLM themes note per film for a child. Skip the prefetch for children.
- [ ] **Auto-analyze stays quiet:** auto-analyze on open also runs on child profiles, and after a provider failure it retries on every open and shows an error nobody asked for. Skip it for children and back off after a failure.
- [x] **Mobile app works while the server is down:** persisted `me` and `setup` alongside `feed` and `shortlist` in `mobile/src/utils/queryPersistence.ts`, threw on non-401 HTTP errors (such as 502/503 restarts) instead of returning `null` in `packages/native/src/App.tsx`, and rendered a non-blocking offline/reconnecting banner with Retry in `Shell.tsx` so the cached feed stays browsable while the server restarts or is unreachable (2026-12-30).
- [ ] **Real Home Assistant minimum (ha-iwanttowatch):** `hacs.json` claims Home Assistant 2024.1 but the integration uses APIs from 2024.12. Set the real minimum.

#### Batch 8 — Film details (2026-12-21)

- [x] **Remakes and originals:** a film with remakes or an original gets a **Remake & Original** tab, opened from a chip under the match and IMDb badges ("Remake of Manichitrathazhu", "Remade 4×"). The tab lists the original and the remakes in any language ("Remade 4 times, in 4 other languages"), each opening that film. TMDb doesn't link remakes, so `remakes.py` asks Wikidata for "based on" (P144) links in both directions by TMDb ID, leaving out parodies, pornographic spoofs, and short films, and caches the answer for 30 days in `api_cache`; `GET /api/v1/titles/{tmdb_id}/remakes` loads them after the dialog opens and applies child profiles' certificate limits (2026-12-21).
- [x] **AI fallback for remakes:** when Wikidata lists neither an original nor remakes and an LLM is set up, `ai_related_ids` in `remakes.py` asks it (purpose `remakes`, film details only), matches each title on TMDb with `find_by_title`, and keeps a film only when its year fits (originals earlier, remakes later) and TMDb links the two: a shared writer or director, a "remake" keyword on the remake, or a shared title. This drops real but unrelated films a model names, such as Majnu for Premam. Answers are cached for 30 days, and the tab and chip mark them as suggested by AI (`RelatedFilms.suggested_by_ai`). (2026-12-21).
- [x] **Remakes on phone and TV:** `packages/native/src/Remakes.tsx` holds the shared chip and Remake & Original section (`useRelatedFilms`, `RelatedFilmsChip`, `RelatedFilmsSection`), which the phone and TV movie popups render. Neither popup has tabs, so the section sits at the end of the scrolling details and the chip under the match badge scrolls to it. Opening a remake or original swaps the popup to that film, and Back (the header button or the remote's Back) returns through them (2026-12-21).
- [x] **What People Say tab (spoiler-free audience reception):** Add a **What People Say** tab in `TitleDialog.tsx` (web and `packages/native`) with a consensus pill (`Acclaimed`, `Positive`, `Mixed`, `Divisive`, `Negative`, `Early`), spoiler-free summary, **What People Loved**, **Common Criticisms**, and **Best for** sections. Backed by `reception.py`, `Title.audience_reception`, and `POST /api/v1/titles/{tmdb_id}/reception` (purpose `reception`), grounding the LLM prompt in cached TMDb `/movie/{id}/reviews` when available and returning an honest `insufficient` state when a film has too little real reception yet; wired into both on-demand generation and the unified **Analyze with AI** / **Re-analyze with AI** flow (2026-12-21).
- [x] **Unified filmography & gold popular frame in PersonDialog:** Remove the **Available to watch / All filmography** segmented tab toggle in `PersonDialog.tsx` (web and `packages/native`) so full filmography is shown by default with a toolbar count + `N available` pill, an **Available first** sort option, and an emerald `▶ Watch` poster badge on available films. Replace the `★` popular star icon with a metallic gold gradient poster frame and legend swatch (2026-12-21).

### After the Web App: mobile and multi-device roadmap

Detailed analysis and trade-offs are documented in [`docs/multi-device-architecture.md`](multi-device-architecture.md).

- [x] **Phase 2a — Android TV 10-Foot Client (`tv/`):** Dedicated Expo Android TV / Google TV client (`tv/`) with Leanback launcher config, responsive 7-column 10-foot poster grid (`960×540dp`), D-pad navigation, Discover, Shortlist, Watch Together, quick feedback, and native Android `PackageManager` intent launching (`TvAppLauncherModule`) for Jellyfin (`StartupActivity` `ItemId`) and streaming apps (Netflix, Prime Video, Disney+/JioHotstar, Hulu, Apple TV+, YouTube, etc.) without web browser fallbacks (2026-12-05).
- [x] **Web parity for mobile and TV (`packages/native/`):** One shared React Native package ports every web screen (Discover, film and person popups, search and Ask AI, Watch together with guest votes, My taste with outlier review, all Settings sections, setup, sign-in, invite and vote pages) with the web's Tailwind theme (twrnc). `mobile/` and `tv/` render it through `NativeApp`; the phone adds streaming deep links and its offline cache, and the TV launches native Jellyfin and streaming apps and drives everything with the D-pad. File uploads use the document picker, and downloads open the share sheet (2026-12-21).
- [x] **Android-style sidebar navigation:** the top header and its page tabs give way to one vertical sidebar (`web/src/Sidebar.tsx`, mirrored in `packages/native/src/Sidebar.tsx`) with the logo, the pages, and the profile switcher and Sign out at the foot. My taste (now `/taste`, `/taste/grain`, `/taste/people`) and Settings open their submenus in the same list behind a back arrow, Settings groups its sections under Personal and Server admin with its search box on top, and sections with subpages drill one level deeper. Wide screens and TV show it as a rail that collapses to a ☰ button (remembered per device); phones open it as a drawer that closes when a page is picked, and Android Back closes it. The server version sits under the iWantToWatch name at the top of the sidebar, linking to the releases page (2026-12-21).
- [ ] **Phase 2b — Apple TV (tvOS) & Casting:** tvOS build target and mobile Cast/AirPlay receiver integration.
- [ ] **Phase 3 — Desktop Standalone App (Windows / macOS):** Packaged local Node runtime + SQLite database allowing zero-Docker local operation or connection to a remote server.
- [x] **Phase 4 — Standalone Mobile Engine (Local-First):** Powered by the unified TypeScript engine below (`packages/core` + `packages/engine`), running directly on `expo-sqlite` + `expo-secure-store` with one-step export/migration to a self-hosted Docker instance (2026-12-30).

### Phase 9 — TypeScript Unification & Standalone Mode (2026-12-28)

Unify the backend onto TypeScript (`Hono` + `@hono/zod-openapi` + `Zod` + `Drizzle ORM` on `better-sqlite3` / `expo-sqlite` + `Vitest`) so one engine powers both the self-hosted Node Docker server and in-process **Local mode** on mobile (`openapi-fetch` → `localHono.fetch(req)`), retiring Python after full parity cutover.

- [x] **Milestone 1 — `packages/core` (Pure Domain Logic & Fetch API Clients):** Scaffold `@iwanttowatch/core` with strict TypeScript, Vitest, and `oxlint`; port `tags`, `moods`, `certificates`, `matching`, `importers` (IMDb, Letterboxd CSV/ZIP via `fflate`, Netflix), `together`, `recommender` (pure `Float32Array`/`Float64Array` TF-IDF, quality prior, neighbours, primal/dual weighted ridge solver, Python-compatible MT19937 5-fold CV, calibration, diversity, cached `FittedModel`, `scoreRated`, `evaluate`), `taste` math & prompt parsers, and `fetch`-based clients (`tmdb`, `wikidata`, `llm`, `jellyfin`, `radarr`); verified against Python golden parity fixtures within `1e-5`/`1e-6` (2026-12-28).
- [x] **Milestone 2 — `packages/engine` (Drizzle Schema, Shared Services & Core Hono Routes):** Clean v1 Drizzle SQLite schema (32 tables matching `models.py`, portable `better-sqlite3`/`expo-sqlite` DDL & `EngineDb` adapter), shared core services (`catalog`, `availability`, `llm`, `children`, `remakes`, `reception`, `taste`, `imports`, `feed` with per-user cached `FittedModel`, `together`), Hono + `@hono/zod-openapi` routes for all core endpoints + OpenAPI 3.1 generation, and end-to-end Vitest integration tests (2026-12-28).
- [x] **Milestone 3 — `server-ts/` Core Shell, Auth & Personal DB Migration:** Node 26 server (`@hono/node-server`, `better-sqlite3`, `@node-rs/argon2`) mounting `packages/engine`, CLI (`serve`, `openapi`, `eval`, `eval-llm`, `migrate-legacy-db`), static SPA serving, sessions, ring-buffer logs, `auth`/`invites`/`vote`/`adminSettings`, and read-only legacy DB migration + top-50 recommendation parity verified against Python (2026-12-28).
- [x] **Milestone 4 — Server Connectors & Background Workers:** Port `imdb` (daily TSV.gz dataset + SQLite lookup index), `jellyfinWorker` + webhooks + in-progress + rating prompts + shortlist playlist, `feedWorker`, `importWorker`, `backupWorker` (online backup, `Guest.labels`/ballot compaction protection, quiet-hour VACUUM), `radarrService` + `radar` (Acquisition Radar, Theatrical Tracking, auto-downloader guardrails), `declutter`, and `updates` (GitHub release checker) (2026-12-29).
- [x] **Milestone 5 — Ecosystem Integrations (`ha-iwanttowatch` & MCP):** Port all 19 `/api/v1/integrations/home-assistant/*` routes (session, child profile, and `home_assistant_key_sha256` bearer auth), the read-only `/mcp` Streamable HTTP endpoint (7 debugging tools, `mcp_key_sha256`), and admin key management (`POST/DELETE /api/v1/settings/home-assistant` & `/settings/mcp`), aligned with `sinoop/ha-iwanttowatch` (2026-12-29).
- [x] **Milestone 6 — Cutover, Visual Parity Check, Docker & Python Retirement:** Aligned all OpenAPI 3.1 component schemas (`getOpenAPI31Document`) across `web`, `mobile`, `tv`, and `packages/native` with zero frontend changes, verified pixel-identical Playwright parity against Python across Discover, TitleDialog, Watch Together, My Taste, Against the Grain, and Settings, cut over `server-ts/` → `server/`, retired Python, updated `pnpm gen:api`, `Dockerfile` (multi-arch Node 26 slim), CI (with Batch 7 concurrency + APK release fixes), and docs (2026-12-29).
- [x] **Milestone 7 — Standalone Local Mode in `mobile/` & TV Connection Options:** Added pure-TS `createLocalEngineApp` + `GET /api/v1/onboarding/picks` + Hermes-safe multipart parsing in `packages/engine`, wired `expo-sqlite` + `expo-secure-store` + `localHono.fetch(req)` into `mobile/src/localEngine.ts` and `packages/native`, added "Use on this device (no server)" Connect flow, 3-step passwordless onboarding + cold-start quick-rate (15 starter films), capability-gated Settings/UI, "Export & Move to Server" migration, and offline-cache/502 resilience; verified Metro Android/web bundles and Playwright mobile/TV visual baselines. TV stays connected to the Docker server (phone LAN bridge rejected due to mobile OS background-socket suspension; Cast handoff deferred to Phase 2b) (2026-12-30).
- [x] **Milestone 8 — Standalone-Only Enhancements:** Added single-device offline **Pass & Play** Watch Together voting (`tallyPassAndPlay` in `packages/core/src/together.ts`, `PassAndPlay.tsx`), on-device authenticated **Encrypted Cloud / File Backups** (`PBKDF2-HMAC-SHA256` + `XChaCha20-Poly1305` in `packages/core/src/backupCrypto.ts`, wired into both mobile and web Settings with automatic decrypt-on-restore), **Streaming Availability Alerts** (`diffShortlistAvailability` + `expo-notifications` in `mobile/src/alerts.ts` + Settings toggle), an **Android "Tonight's Picks" Home-Screen Widget** (`mobile/plugins/withAndroidWidget.js` + `mobile/src/widgetData.ts`), and an optional **On-Device AI bridge** (`OnDeviceProvider` + `GET /api/v1/settings/llm/on-device/status` + `mobile/src/onDeviceLlm.ts` + `AiSettings.tsx`) (2026-12-31).

### Phase 10 — Web Series, Documentaries & Sonarr (2027-01-01)

Extend the unified TypeScript engine, web app, mobile/TV (`packages/native/`), and Home Assistant integration (`ha-iwanttowatch`) to support scripted web series / miniseries (whole-series tracking), documentaries / docuseries, and Sonarr alongside Radarr.

- [x] **Phase 1 — Composite `(media_type, tmdb_id)` schema & migration foundation:** Added `MediaType` (`'movie' | 'tv'`) and TV metadata fields (`tvdb_id`, `last_air_date`, `in_production`, `tv_type`, `episode_run_time`, `number_of_seasons`, `number_of_episodes`, `networks`, `creators`) to `packages/core/src/types.ts`, migrated `titles` and all 16 title-referencing tables in `packages/engine/src/db/schema.ts` and `ddl.ts` to composite `(media_type, tmdb_id)` keys with an automatic atomic in-place SQLite upgrade (`upgradeSchemaToMediaType`, supporting both `better-sqlite3` and `expo-sqlite`), updated composite `onConflictDoUpdate` targets, backup export/restore, and OpenAPI schemas (`FeedItem`, `TitleDetail`, `HomeAssistantMovie`), and verified movie/TV coexistence and in-place upgrades in `packages/engine/tests/mediaType.test.ts` (2027-01-01).
- [x] **Phase 2 — Web Series & Documentaries discovery, scoring & UI:** Added TMDb `/tv` catalog, watch providers, unified movie+TV search, and `combined_credits` person filmography (filtering to scripted web series & miniseries), TV genre mapping and separate `media_type:language` quality prior normalization in `packages/core`, TV child certificates (`TV_CERTIFICATE_ALIASES`), series-aware AI context lines, scoped feeds (`series`, `documentaries`, `standup`, `concerts`, `all`) and `?media_type` isolation across title detail, reaction, shortlist, feedback, and AI routes, Discover's two-dropdown toolbar (Type + Filters) and color-coded poster tile type badges across web and `packages/native/` (mobile & TV), plus `packages/engine/tests/webSeries.test.ts` (2027-01-01).
- [x] **Phase 3 — Whole-series Jellyfin sync & CSV imports:** Added `JellyfinClient.series()` in `packages/core/src/clients/jellyfin.ts`, extended `server/src/jellyfinWorker.ts` to sync Jellyfin `Series` items (whole-series watched/favorite state, TVDB/IMDb/TMDb matching) alongside movies with `media_type` isolation, updated `POST /api/v1/webhooks/jellyfin` to handle `Series` and `Episode` events (mapping `Episode` → parent `SeriesId`), added `importMediaType()` in `packages/core/src/importers.ts` and TV resolution in `packages/engine/src/services/imports.ts` for IMDb `tvSeries`/`tvMiniSeries` and aggregated Netflix series rows, with tests in `packages/engine/tests/webSeries.test.ts` and `server/tests/seriesSync.test.ts` (2027-01-01).
- [x] **Phase 4 — Sonarr integration, Home Assistant alignment & docs:** Added `SonarrClient` (`packages/core/src/clients/sonarr.ts`, keyed by `tvdbId`), `server/src/sonarrService.ts` (settings persistence, language root folder routing, status lookup, queueing, and shortlist auto-sync), `/api/v1/settings/sonarr` (`PUT`/`DELETE`/`GET options`) and `/api/v1/titles/{tmdb_id}/sonarr` (`GET`/`POST`), `SonarrSettings` UI and `TitleDialog` Sonarr download/status controls across web and `packages/native/` (mobile & TV), `item_type` badges in Home Assistant integration (`server/src/routes/integrations.ts` & `sinoop/ha-iwanttowatch`), `server/tests/sonarr.test.ts`, and updated `README.md` (2027-01-01).

## 10. Risks

| Risk | Mitigation |
| --- | --- |
| TMDb/JustWatch availability gaps or lag for Indian services | Show "checked N days ago"; optional Watchmode adapter; user can mark "not actually on Netflix" which hides that badge |
| Letterboxd title matching for regional films (English vs. transliterated titles) | Match on original + alternative titles; review queue; remember manual fixes |
| Trakt Community App limit for free accounts | Trakt optional; export-file import; Jellyfin is the live source |
| Few ratings → weak recommendations | Cold-start onboarding: rate 20 quick picks across the user's languages before the first feed |
| Embedding model RAM spikes on small NAS | Load only during jobs, batch size limits, configurable smaller model |
| API terms (TMDb non-commercial, JustWatch attribution, IMDb datasets non-commercial) | Each user brings their own key; IMDb ratings are off until an admin turns them on; attribution built into the UI |
| Gemini cost, quota, and privacy | Optional and off by default; minimal prompts with no personal identifiers; DB caching of results; Ollama or no LLM remain full alternatives |
| LLM suggests films that don't exist or don't fit | Its at most 5 additions must match a TMDb film, are scored by the recommender like any other, and are dropped if seen or unavailable; its predicted ratings make up at most a quarter of a match |
| Gemini's free tier allows about 20 requests a day per model | One review per feed build; feeds rebuild once a day; failures keep the last review |
| Radarr auto-download storage exhaustion | Strict weekly download budget, minimum vote floor, released-only filter, and manual/shortlist confirmation before autonomous triggers |

## 11. Open questions

Decided: **AGPL-3.0-or-later plus a trademark policy** on the iWantToWatch name and logo (renamed from CineMatch on 2026-11-06). LLM: Ollama or Gemini, both optional. Public hosting: mirrored to [GitHub](https://github.com/sinoop/iwanttowatch). Assumed: household multi-user, default region India (both changeable).

1. **Trakt in v1** or deferred to Phase 6 as planned?
2. **Contributor agreement:** contributions are currently inbound=outbound AGPL. Selling commercial licences yourself later would need a CLA from contributors.
