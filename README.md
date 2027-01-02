# iWantToWatch

Self-hosted movie recommender that learns your taste from Jellyfin, IMDb, Letterboxd, and Netflix, and only suggests films you haven't seen and can actually watch tonight.

> **Status:** Active development (130+ releases past v0.1.0 — see [CHANGELOG.md](CHANGELOG.md)). Runs as a single Docker container with web, Android/iOS, Android TV, and [Home Assistant](https://github.com/sinoop/ha-iwanttowatch) clients.

## Features

### Discover
- Shows unseen **Movies**, scripted **Web Series**, **Documentaries** / docuseries, **Stand-up**, and **Concerts** available on your Jellyfin server or streaming subscriptions, ranked by your personal match percentage with color-coded type badges on every poster.
- Clean two-dropdown toolbar (**Type** + **Filters**) housing streaming platforms, **In Theatres**, **Recently added**, sort order, genres, languages, decades, age ratings, and shortlists, plus a unified **Search / Ask AI** bar.
- React right on any poster (**Watched**, **Didn't like**, **Okay**, **Liked**, **Loved**) to update your feed in seconds, or toggle **Select** on any movie list (Discover, My Taste, Watch Together, and Person filmographies) to bulk **Rate**, **Shortlist**, **Mark for deletion**, or **Download in Radarr**.

![Discover feed](docs/images/discover.webp)

### Film Details
- Full movie details with backdrop header, **YouTube trailer** button, **Real story** / **Remake** / **Movie Series** badges, and streaming or Radarr links.
- Explains **how a film fits your taste**, lists core values and related films, and links to cross-language **Remakes & Originals** (via Wikidata and optional AI).

![Film Details popup](docs/images/title.webp)

### Movie Series
- Shows every film in a franchise or collection (like **Harry Potter**) in chronological order, highlighting the film you're viewing.
- Tracks how many installments you've watched alongside your reactions, personal match %, IMDb ratings, shortlists, and Jellyfin or streaming availability, and lets you jump straight into any other movie in the series.

![Movie Series tab](docs/images/movie-series.webp)

### What People Say
- Spoiler-free summary of audience and critic reception grounded in IMDb and web search (falls back to TMDb reviews when AI is off).
- Breaks down the overall consensus, **What People Loved**, **Common Criticisms**, and who the film is **Best For**.

![What People Say tab](docs/images/reception.webp)

### Family Watchability
- Gives every film a 1–10 family viewing score, recommended age, and regional certificate.
- Clear breakdowns for sex & nudity, violence & gore, language, substances, and scary scenes.

![Family Watchability tab](docs/images/family-watchability.webp)

### Directors, Cast & Filmographies
- Click any director, writer, or actor to see your personal **Taste Affinity** with their work and save favourites.
- Filter multi-role filmographies by role (Director, Writer, Producer, Actor), spot popular hits framed in gold, and see which films are ready to **Watch**.

![Person Details dossier](docs/images/person.webp)

### My Taste & Outlier Calibration
- Rate films on a 4-point rewatchability scale (**Didn't like**, **Okay** — one-time watch, **Liked** — watch once more, **Loved** — rewatch anytime) with positive and negative craft tags and personal notes; import history from IMDb, Letterboxd, Netflix, or Jellyfin.
- **Review Outliers** flags ratings that clash with your usual taste so you can fine-tune your model, and **Against the grain** explores your hot takes.
- Built for regional cinema (Malayalam, Hindi, Tamil, Korean, Japanese, and more) with per-language norms.

![My Taste ratings and outlier review](docs/images/taste.webp)

### Watch Together & Guest Voting
- Pick who's watching from your household or friends on other servers (via taste links or taste cards) to find films everyone will enjoy.
- Start a **Guest vote** link or QR code so friends without an account can vote Yes, Maybe, or No from their phone.

![Watch Together group picks](docs/images/together.webp)

### Radarr, Sonarr & Acquisition Radar
- Connects to **Radarr** (movies) and **Sonarr** (web series & docuseries, whole-series monitoring) to route downloads into language-specific root folders and auto-sync unstreamable shortlists.
- **Acquisition Radar** surfaces high-match films missing from your streaming services, with optional background auto-downloads guarded by match %, free disk space, and a weekly cap.

![Radarr and Acquisition Radar](docs/images/radarr.webp)

### Library Declutter Assistant
- Finds movies taking up disk space in Jellyfin and Radarr — disliked, low-quality (`<720p` / CAM), abandoned, cold unwatched, streaming-redundant, or **Marked for Deletion** by household members.
- Automatically protects films that someone else in the household shortlisted, liked, or matches strongly with, and lets you **Upgrade in Radarr** (individually or in bulk) for low-quality releases instead of deleting them.

![Library Declutter Assistant](docs/images/declutter.webp)

### Child Profiles & Household
- Create parent-managed child profiles using birth year to set automatic regional age-certificate limits (e.g. `U/A 7+`, `U/A 13+`, `PG`).
- Switch profiles from the sidebar, assign films to kids, and invite adults with one-time links or Jellyfin sign-in.

![Child Profiles settings](docs/images/household.webp)

### Optional AI & Per-Feature Routing
- Works completely without AI. When enabled, connect **Ollama**, **Google Gemini**, **Anthropic Claude**, or **OpenAI-compatible** endpoints (OpenRouter, Groq, LM Studio, …) with fallback order and live model fetching.
- Toggle each AI feature individually and assign **Light**, **Medium**, or **Heavy** models per task. Prompts only share film metadata and taste summaries — never usernames or server details.

![AI Features and per-feature model routing](docs/images/ai-features.webp)

### Mobile (Server or Standalone Local Mode), Android TV, PWA & Home Assistant
- Shared native app (`packages/native`) for **Android & iOS** (`mobile/`) and **Android TV / Google TV** (`tv/`, with D-pad navigation and native playback), plus an installable **PWA**.
- **Standalone Local Mode (phone):** run iWantToWatch directly on your phone with **no Docker server** — your SQLite database, taste engine, streaming filters, IMDb/Letterboxd/Netflix imports, **Pass & Play** single-phone group voting, **encrypted cloud/file backups** (iCloud Drive / Google Drive / local), **streaming availability notifications**, Android **"Tonight's Picks" home-screen widget**, and optional cloud or **on-device AI** stay privately on-device with just a free TMDb API key, and you can move to a self-hosted server anytime from Settings.
- **Server Mode:** connect phone or TV to your self-hosted container with streaming deep links, offline feed browsing when the server restarts or is unreachable, and dedicated **[Home Assistant integration](https://github.com/sinoop/ha-iwanttowatch)** sensors and sidebar panel.
- **Downloads:** prebuilt `iWantToWatch.apk` (Android), `iWantToWatch-TV.apk` (Android TV), and unsigned `iWantToWatch.ipa` (iOS — install on iPhone/iPad via [AltStore](https://altstore.io/), [SideStore](https://sidestore.io/), or [Sideloadly](https://sideloadly.io/), or build locally with Xcode) are attached to [GitHub Releases](https://github.com/sinoop/iwanttowatch/releases).

<img src="docs/images/mobile-local-mode.webp" alt="Mobile app choosing between Standalone Local Mode and connecting to a server" width="320"> <img src="docs/images/discover-mobile.webp" alt="Discover feed on mobile" width="320">

## Quick Start (Docker)

```sh
git clone https://github.com/sinoop/iwanttowatch.git
cd iwanttowatch
docker compose up -d
```

Open `http://<your-server>:8080` to create your admin account, then add a free [TMDb API key](https://www.themoviedb.org/settings/api) and connect Jellyfin, Radarr, streaming services, optional [Watchmode](https://api.watchmode.com/requestApiKey) (for exact **Recently added** streaming drop dates), or optional AI in Settings.

![Setup Wizard](docs/images/setup.webp)

See [docs/install.md](docs/install.md) for reverse proxy setup (Caddy/Nginx) and Jellyfin webhooks.

### Updating

```sh
git pull
docker compose pull
docker compose up -d
```

Database backups run daily and automatically before each upgrade.

## Project Structure

| Path | Description |
| --- | --- |
| `server/` | TypeScript API server (Node 26, Hono, Drizzle ORM, SQLite) |
| `packages/core/` | Shared recommendation math, importers, and API clients |
| `packages/engine/` | Shared SQLite schema, core services, and Hono routes |
| `web/` | Web app (React 19, TypeScript, Vite, Tailwind CSS) |
| `mobile/` | Android & iOS app (React Native, Expo, `@iwanttowatch/native`, on-device `expo-sqlite` Local mode) |
| `tv/` | Android TV / Google TV app (React Native, Expo, `@iwanttowatch/native`) |
| `packages/native/` | Shared React Native UI matching the web app |
| `packages/api-client/` | Generated TypeScript API client |
| `Dockerfile`, `docker-compose.yml` | Single-container deployment (`amd64`, `arm64`) |

See [CONTRIBUTING.md](CONTRIBUTING.md), [AGENTS.md](AGENTS.md), and [docs/plan.md](docs/plan.md) for development workflows and the full roadmap.

## Licence and Trademark

Licensed under the [GNU Affero General Public License v3.0 or later](LICENSE). The iWantToWatch name and logo are trademarks; see [TRADEMARK.md](TRADEMARK.md).
