# iWantToWatch

Self-hosted movie recommender: unified TypeScript API server and recommendation engine, React web app, React Native mobile/TV apps, and shared generated TypeScript client.

## Layout

- `packages/core/` — Pure TypeScript domain logic & `fetch`-based clients shared by both the server and standalone mobile mode: fixed rating-tag vocabulary (`tags.ts`), mood tags (`moods.ts`), per-country age certificates (`certificates.ts`), title matching (`matching.ts`), IMDb/Letterboxd/Netflix importers (`importers.ts`), Watch Together helpers (`together.ts`), pure `Float32Array`/`Float64Array` taste scoring (`recommender.ts`), taste math & prompt parsers (`taste.ts`), and `fetch` clients (`tmdb.ts`, `wikidata.ts`, `llm.ts`, `jellyfin.ts`, `radarr.ts`).
- `packages/engine/` — Shared Drizzle ORM SQLite schema & DDL (`src/db/`), core services (`src/services/`: catalog, availability, llm, children, remakes, reception, taste, imports, feed, together), and core Hono + `@hono/zod-openapi` routes (`src/routes/`).
- `server/` — Node 26 Hono server (`@iwanttowatch/server`) mounting `@iwanttowatch/engine`, plus server-only household auth/invites/sessions (`auth.ts`, `invites.ts`, `session.ts`, `crypto.ts`), guest voting (`vote.ts`), background workers (`feedWorker.ts`, `importWorker.ts`, `jellyfinWorker.ts`, `backups.ts`), IMDb daily ratings index (`imdb.ts`), Radarr/Acquisition Radar & Declutter (`radarrService.ts`, `radar.ts`, `declutter.ts`), Home Assistant & MCP integrations (`routes/integrations.ts`, `routes/mcp.ts`), SPA static serving (`static.ts`), and CLI (`cli.ts`: `serve`, `openapi`, `eval`, `eval-llm`, `migrate-legacy-db`). Tests in `server/tests`.
- `web/` — React + Vite + Tailwind; talks to the API only through `@iwanttowatch/api-client`.
- `mobile/` — Expo / React Native phone app (Android and iOS); renders `@iwanttowatch/native` and adds streaming-app deep links and an offline cache.
- `tv/` — Expo / React Native Android TV app; renders `@iwanttowatch/native` with D-pad focus and native Jellyfin and streaming app launching.
- `packages/native/` — The web app's screens ported to React Native with its Tailwind theme (twrnc), shared by `mobile/` and `tv/` so all three match. `NativeApp` takes a `platform` object for what differs per device.
- `packages/api-client/` — `openapi.json` and `src/schema.d.ts` are generated; never edit them by hand.

## Git worktree workflow

Every change must be made in its own git worktree inside `.git_worktrees/<task-name>`, never in the main checkout. Keep the main checkout on `main` so multiple people or agents can work in parallel without colliding. Always complete the full workflow before finishing a task—commit and push the changes in the worktree, squash-merge them into `main`, push `main` to `origin` and to GitHub, and clean up the worktree and branch (unless the user explicitly asks to keep them on a separate branch).

1. **Create a worktree for each task** before touching any file:
   ```sh
   git worktree add .git_worktrees/<task-name> -b <task-name> main
   ```
2. **Edit and run checks only inside the worktree.** Every file path, editor action, and shell command must point at `.git_worktrees/<task-name>/...`. Before running checks in a new worktree, install its local dependencies (`pnpm install --frozen-lockfile` from the worktree root, or `./.agents/setup`) so workspace packages resolve inside the worktree rather than the main checkout.
3. **Stage, commit, and push selectively** from inside `.git_worktrees/<task-name>/`:
   - Never use `git add .`. Stage only the files you changed (`git add <file1> <file2>`) or specific hunks (`git add -p`).
   - Run `git add`, `git commit`, and `git push` as separate commands rather than chaining them with `&&`, and always push the worktree branch to `origin` after committing:
     ```sh
     git add <file1> <file2>
     git commit -m "short description"
     git push origin <task-name>
     ```
4. **Review the diff:**
   ```sh
   git diff main..<task-name>
   ```
5. **Land on `main` and push to `origin`** via a squashed pull request or squash-merge from the main checkout, always pushing `main` to `origin` right after committing (as separate commands):
   ```sh
   git checkout main
   git merge --squash <task-name>
   git commit -m "short description"
   git push origin main
   git push https://github.com/sinoop/iwanttowatch.git main
   ```
   The second push keeps the GitHub mirror in step with `origin`; if it is rejected, fetch GitHub's `main` and check it is behind `origin/main` before pushing again.
6. **Clean up** after the change lands on `main` and is pushed to `origin`:
   ```sh
   git worktree remove .git_worktrees/<task-name>
   git branch -D <task-name>
   git push origin --delete <task-name>
   ```
   Use `git worktree list` to inspect active worktrees and `git worktree prune` to clear stale entries.

## Commands

- Backend checks (from the repo root): `pnpm test:core && pnpm typecheck:core && pnpm lint:core && pnpm test:engine && pnpm typecheck:engine && pnpm lint:engine && pnpm test:server && pnpm typecheck:server && pnpm lint:server`
- Web & native checks (from the repo root): `pnpm lint:web && pnpm build:web && pnpm typecheck:mobile && pnpm typecheck:tv`
- After changing API routes or schemas: `pnpm gen:api` (from the repo root) and commit the generated files.
- Full stack: `docker compose up --build`.
- LLM features are optional: code must work when `providerFromSettings` returns `null`. Prompts carry taste data only, never usernames or server details.
- Tests fake TMDb/Jellyfin/Radarr/LLM via injected `fetchFn` stubs (see `packages/engine/tests/engine.test.ts` and `server/tests/*.test.ts`); `IWANTTOWATCH_TMDB_BASE_URL` points the server at a local stub for manual testing.

## Conventions

- Keep all platforms (web, mobile, TV, and Home Assistant) aligned as close as possible in functionality and look. When adding or changing a feature or visual design in `web/`, apply the same change in `packages/native/` (so `mobile/` and `tv/` stay in parity) and in the companion Home Assistant integration (`sinoop/ha-iwanttowatch`, when mounted in the workspace), or explicitly note why a platform differs (for example, TV remote focus or native app launching).
- Keep `README.md` and `docs/images/*.webp` up to date in the same change whenever user-facing features, settings, or UI change: keep `README.md` concise and plain-English, ensure every feature has its own matching screenshot directly alongside it, and spin up the server with demo data to recapture any affected screenshots (or add new ones for new features) and visually verify them before landing on `main`.
- Keep the runtime to one container and SQLite; no extra services unless optional.
- Keep `openapi-typescript` on TypeScript 5 in `packages/api-client`: TypeScript 7 has no compiler JS API.
- Source files are AGPL-3.0-or-later; don't add dependencies with incompatible licences.
- `docs/plan.md` is the implementation plan: update its milestones in the same commit as the work they describe.
