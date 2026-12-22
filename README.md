# iWantToWatch

Self-hosted movie recommender that learns your taste from your own history — Jellyfin, IMDb, Letterboxd, and Netflix — and only suggests films you haven't seen and can actually watch tonight, on your Jellyfin server or your streaming subscriptions.

> **Status:** Active development with 130+ releases past v0.1.0; see the [changelog](CHANGELOG.md). Includes the web app, shared native mobile (Android & iOS) and Android TV apps, [Home Assistant integration](https://github.com/sinoop/ha-iwanttowatch), Radarr integration, Library Declutter Assistant, Acquisition Radar, multi-provider AI routing, and Outlier calibration.

![Discover: films picked for you, with sidebar navigation, radial match percentages, IMDb badges, streaming chips, and frosted glass reaction capsules](docs/images/discover.webp)

## Features

### Discover & Tailored Feed
- **Only what you can watch:** Pick your country and the streaming services you subscribe to (Netflix, Prime Video, JioHotstar, Apple TV+, Max, …); the feed shows films available on them or already in your Jellyfin library, with platform badges on each card. Free and ad-supported services wait behind their own filter.
- **Unified sidebar navigation & poster capsules:** Android-style drill-down sidebar navigation shared across web, mobile, and TV (with server version and optional GitHub update notifications). Radial circular progress rings show match percentages on a dark disc alongside color-coded glassmorphic IMDb badges (with live vote counts) and floating frosted-glass reaction capsules (Watched / Didn't like 👎 / Liked 👍 / Loved ❤️).
- **Rich filtering, scoped shelves & sorting:** Switch between **Available to me**, **In Theatres**, and **Recently added** streaming windows, plus an optional **Continue Watching on Jellyfin** shelf. Filter by personal shortlist, content type (defaulting to "Movies only", excluding stand-up specials, live concerts, and shorts), language, genre, era, and cumulative regional age ratings (e.g. "Rated PG-13 & under"). Sort by Recommended diversity, Highest match, IMDb score, Newest, Oldest, or Shortest runtime.
- **Combined Search & Ask AI:** Persistent header bar with segmented toggles to instantly search films and actors in the catalogue or submit natural-language requests (such as *"a light Malayalam comedy under 2 hours"*).
- **Instant feedback loop:** React directly on any card to refine recommendations in seconds; bookmark to shortlists, assign to child profiles, or snooze/dismiss titles.

![Film Details: wide backdrop fade header, YouTube trailer button, Real story chip, left-rail tabs, Hook & Caveat critique, and Themes & Values](docs/images/title.webp)

### Unified Film Details & "What People Say"
- **Cinematic movie popup:** Wide header with backdrop fade, compact right dock (shortlist, mark for deletion, quick rate, and streaming/Radarr logos), one-click **YouTube trailer** button, and **Real story** / **Remake** header badges when applicable.
- **Left-rail tabbed dossier:**
  - **Details:** Grounded "How it fits you" personal critique combining algorithmic match reasons with AI-generated Hook + Caveat evaluations, plus **Values** and clickable links to the director's other famous films.
  - **What People Say:** Spoiler-free audience reception grounded in IMDb and web search (with automatic TMDb user reviews fallback when AI is disabled), highlighting consensus, **What People Loved**, **Common Criticisms**, and **Best For**.
  - **Family Watchability:** 1–10 family viewing score, recommended age, and objective content advisories (sex/nudity, violence/gore, profanity, substances, frightening scenes).
  - **Cast & Crew:** Dynamic circular portrait tiles grid with click-to-zoom photo lightbox and clickable creator dossiers.
  - **Remake & Original:** Cross-language originals and remakes sourced from Wikidata (with optional AI fallback verified against TMDb).
  - **Tags:** Focused tag picker with film-fit hints across 30+ craft and critique tags.
  - **Where to Watch:** Direct playback links for Jellyfin, streaming offers, live Radarr status and manual download triggers, shortlist, child assignment, and **Delete later** marking.

![What People Say: spoiler-free audience reception with consensus badge, praised highlights, common criticisms, and Best For](docs/images/reception.webp)

### Person Details & Creator Affinity
- **25/75 Creator Dossier:** Click any director, writer, or actor to view their circular portrait, biography, personal **Taste Affinity** score and reaction breakdown, and explicit favourites toggle.
- **Multi-role filmography & Watch badges:** Filter multi-role creators by role (Director, Writer, Producer, Actor) in the left sidebar, search across their complete filmography, spot popular hits framed in gold, and see live **Watch** badges and streaming icons on every poster tile.

![Person Details: 25/75 creator dossier with circular avatar, taste affinity, left-sidebar role filter, and filmography poster tiles](docs/images/person.webp)

### Taste Engine & Calibration
- **Criticker-style taste scoring:** Nearest-neighbour and ridge regression models over cast, directors, keywords, genres, languages, and decades, calibrated per user against held-out ratings.
- **Standardized 3-point reaction scale:** Discrete reaction percentiles (Loved: 95%, Liked: 70%, Didn't like: 15%) across imported ratings and in-app reactions, eliminating score compression.
- **Review Outliers Calibration Assistant:** A glowing beacon button alerts you to ratings that strongly diverged from predicted taste. Verify unexpected ratings, confirm rewatchability, or clear stale ratings while keeping watched status. Confirmed dislikes gain an elevated 1.5× weight in future modeling.
- **Expanded tags & mixed sentiment caveats:** Highlight strengths and caveats from 30+ craft and critique tags (such as *great music*, *epic scale*, *cozy comfort watch*, *pacing issues*, or *flat characters*).
- **"Against the grain" (Hot takes):** AI analysis of films where your rating clashed with general audience consensus, explaining why your taste diverged.
- **Regional cinema first-class:** Multilingual metadata and per-language quality norms ensure regional films (Malayalam, Hindi, Tamil, Korean, Japanese) aren't crowded out by Hollywood blockbusters.

![My Taste: 3-point reaction ratings, leave-one-out match scores, craft tags, personal notes, Marked for deletion filter, and Review Outliers assistant](docs/images/taste.webp)

### Smart Media Lifecycle: Acquisition Radar & Declutter Assistant
- **Acquisition Radar & Theatrical Tracking:**
  - *Missing from Streaming:* Surfaces high-match recommendations currently unavailable on any subscribed streaming platform or Jellyfin, ready for Radarr download.
  - *Now in Theaters:* Tracks upcoming theatrical releases, automatically monitoring them in Radarr for future digital/physical release while avoiding low-quality CAM rips.
  - *Optional background auto-downloads:* Configurable match-percentage threshold, weekly cap, vote floor, released-only toggle, and HDD free-space floor.
- **Library Declutter Assistant:**
  - *Taste-driven prune detection:* Scans Jellyfin and Radarr to identify reclaimable disk space across automated categories (**Low Quality <720p / CAM**, **Watched & Disliked**, **Abandoned Play**, **Cold Hoard / Low Match**, **Streaming Redundant**, and **Unplayable in Jellyfin**) alongside a household **Marked for Deletion** queue.
  - *Household deletion workflow:* Any household member can mark a watched film for deletion from My Taste or the movie popup; admins review marked titles together in Declutter.
  - *Household Protection Guardrails:* Automatically shields titles from deletion if another household member or child has shortlisted, favorited, rated $\ge 7/10$, or scored a high unwatched match ($\ge 70\%$).
  - *Combinable multi-category filters:* Multi-select category chips with ALL/ANY boolean modes, whitelist status filtering, and safe batch deletion via Radarr API.

![Library Declutter Assistant: reclaim disk space with multi-category filters, household Marked for Deletion queue, and protection guardrails](docs/images/declutter.webp)

### Radarr & Home Assistant Integrations
- **Radarr two-way integration:** Connects to Radarr via API to monitor download status, quality profiles, and free disk space, with **language-specific root folders** (routing Malayalam, Tamil, Hindi, English, etc. automatically) and one-click batch queuing from personal or group shortlists.
- **Home Assistant integration ([`ha-iwanttowatch`](https://github.com/sinoop/ha-iwanttowatch)):** Dedicated Home Assistant API key in **Settings → Integrations → Home Assistant**, exposing top recommendations, shortlists, movie search, Ask AI, and rating/Radarr actions as sensors and a built-in Home Assistant sidebar panel.

### Household & Watch Together
- **Watch together:** Picks scored for everyone watching, algorithmically weighted to minimize group misery so nobody dislikes the selection.
- **Friend taste cards & links:** Share revocable taste links or static taste card files with friends on other servers to blend tastes without shared logins.
- **Guest phone voting:** Host starts a guest session with a QR code; guests vote Yes, Maybe, or No from their phones without needing an account.
- **Child profiles:** Parent-managed profiles with birth-year certificate limits (e.g. U/A 7+, PG), removable age restriction filters, and parental film assignment.

### Native Mobile, Android TV & PWA
- **Shared native UI (`packages/native`):** Every web screen — Discover, Film & Person popups, Search & Ask AI, Watch together, My taste, and Settings — is shared across the **Android / iOS mobile app** (`mobile/`, with streaming-app deep links and offline cache) and the **10-foot Android TV / Google TV app** (`tv/`, with D-pad navigation and native Jellyfin / streaming launching), with automated GitHub Actions APK builds.
- **Installable web app (PWA):** Add to home screen from Safari, Chrome, or Edge for a full-screen, standalone experience.

<img src="docs/images/discover-mobile.webp" alt="Discover feed on mobile screen" width="340">

### Optional AI, Privacy & Under the Hood
- **Multi-provider AI Models & Per-Feature Routing:** Connect **Ollama** (local), **Google Gemini**, **Anthropic Claude**, and one or more **OpenAI-compatible endpoints** (OpenRouter, Groq, LM Studio, vLLM, …) with ordered fallback, optional SearXNG / web search grounding, and a live **Fetch available models** picker annotated with color-coded **Light**, **Medium**, and **Heavy** tiers.
- **Granular AI Features controls:** Enable or disable each AI capability independently (*Why this?*, *Family watchability*, *What people say*, *Themes note*, *Remakes*, *Opinion clash*, *Ask*, *Feed ideas*, *Mood tags*) and assign the best model tier to each query — plus inspect every prompt, reply, and latency in **AI Activity**. Everything works completely without AI, and prompts carry only film metadata and aggregated taste summaries — never usernames or server details.
- **Your data stays yours:** Single container, SQLite (WAL mode); runs alongside Jellyfin on a NAS or home server. Automatic daily database backups, pre-upgrade snapshots, live in-app **Server Logs**, database compaction (`VACUUM`), and a built-in read-only **Model Context Protocol (MCP)** server for debugging.

![AI Features: per-feature toggles, color-coded Light/Medium/Heavy tier badges, per-feature model routing, and auto-analyze toggle](docs/images/ai-features.webp)

## Quick Start (Docker)

```sh
git clone https://github.com/sinoop/iwanttowatch.git
cd iwanttowatch
docker compose up -d
```

Open `http://<your-server>:8080` to complete the quick setup wizard and create the admin account. In Settings, add a free [TMDb API key](https://www.themoviedb.org/settings/api). Connect Jellyfin, Radarr, Home Assistant, streaming subscriptions, or optional AI directly in the Settings sidebar.

See the [installation guide](docs/install.md) for full instructions, reverse proxy setup (Caddy/Nginx), and Jellyfin webhook configuration.

### Updating

```sh
git pull
docker compose pull
docker compose up -d
```

The server automatically makes a database backup before applying migrations on startup.

## Project Structure

| Path | Description |
| --- | --- |
| `server/` | Python API server (FastAPI, SQLAlchemy 2, Alembic, SQLite, APScheduler) |
| `web/` | Web application (React 19, TypeScript, Vite, Tailwind CSS, TanStack Query) |
| `mobile/` | Native app for Android and iOS (React Native, Expo, `@iwanttowatch/native`) |
| `tv/` | Native Android TV / Google TV 10-foot client (React Native, Expo, `@iwanttowatch/native`) |
| `packages/native/` | The web app's screens in React Native, shared by the mobile and TV apps so all three match |
| `packages/api-client/` | Shared TypeScript API client generated from server OpenAPI schema |
| `Dockerfile`, `docker-compose.yml` | Multi-architecture container deployment (amd64, arm64) |

**Cross-platform parity:** Keep all platforms (web, mobile, and TV) aligned as close as possible in features and appearance. Changes to `web/` should be mirrored in `packages/native/` (and vice versa), leaving only true platform differences such as TV D-pad focus and native app launching.

See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) for local development workflows.

## Roadmap & Progress

- [x] **Phase 0–4:** Core catalog (TMDb), IMDb/Letterboxd/Netflix imports, Jellyfin live sync, streaming availability, Criticker-style taste models, and discovery feed.
- [x] **Phase 5a–b:** Feedback loop, Watch together group scoring, taste links/cards, and guest phone voting.
- [x] **Phase 5c:** Household child profiles with birth-year certificate limits, profile switching, and parental film assignment.
- [x] **Phase 5d:** Shortlists, Discover filter controls, stacked platform chips, and adult certificate filters.
- [x] **Phase 5e:** Radarr connector, language-based root folders, and shortlist batch download sync.
- [x] **Phase 5f:** Smart Media Lifecycle: Acquisition Radar (Missing from Streaming + Theatrical Tracking + auto-downloads) and Library Declutter Assistant with household protection guardrails and household deletion marking.
- [x] **Phase 5g:** Cast & Director Affinity, redesigned 25/75 PersonDialog dossier with role filters, explicit favorite people, and My Taste people tab.
- [x] **Taste, AI & UI Polish:** Android-style sidebar navigation, wide backdrop Film Details popup with left-rail tabs, What People Say spoiler-free reception, Remake & Original links, Real story & trailer header controls, multi-provider AI Models & per-feature tier routing, and Review Outliers calibration.
- [x] **Mobile, TV & Smart Home:** Shared `@iwanttowatch/native` UI powering Android/iOS mobile and Android TV / Google TV 10-foot clients, plus Home Assistant HACS integration.
- [ ] **Next:** Trakt connector and Apple TV client.

The complete implementation plan is in [docs/plan.md](docs/plan.md).

## Licence and Trademark

iWantToWatch is free software: you can redistribute it and/or modify it under the terms of the [GNU Affero General Public License v3.0 or later](LICENSE).

The iWantToWatch name and logo are trademarks; see [TRADEMARK.md](TRADEMARK.md) for usage policies.
