# Contributing to iWantToWatch

Thanks for helping! The roadmap is in the [README](README.md#roadmap), and the detailed plan in [docs/plan.md](docs/plan.md).

## How changes land

Everyone works in this repository, in parallel, on branches; `main` only changes through pull requests.

1. **Start from an issue** for anything bigger than a small fix, so two people don't build the same thing and the approach is agreed before the code.
2. **Make a branch from the latest `main`.** With write access, push it to this repository; otherwise fork it and push to your fork. Name it after the change, such as `trakt-import` or `fix-webhook-token`.
3. **Keep each pull request to one change.** Smaller pull requests are reviewed sooner and conflict less with others' work. When `main` moves on, update your branch from it.
4. **Open a pull request** early as a draft if you want feedback. Its title becomes the commit message on `main`, so describe what changes for the people using iWantToWatch.
5. **Merge once the checks pass and a maintainer approves.** Pull requests are squashed into one commit and the branch is deleted.

`main` is always releasable: every merge automatically increments the patch version, creates a `vX.Y.Z` GitHub release, and publishes the matching Docker image (`latest`, `X.Y.Z`, and `X.Y`). To bump the minor or major version, update `version` in `server/package.json` in your pull request.

### Working in git worktrees

Make every change in its own git worktree under `.git_worktrees/` rather than in the main checkout, so multiple people or AI agents can work in parallel without sharing a working directory:

```sh
# 1. Create a worktree from main before touching any file
git worktree add .git_worktrees/<task-name> -b <task-name> main
cd .git_worktrees/<task-name>

# 2. Install dependencies inside the worktree and make your change
pnpm install --frozen-lockfile

# 3. Stage only the files you changed (never `git add .`), commit, and push
git add <file1> <file2>
git commit -m "Describe the change"
git push origin <task-name>

# 4. Review the diff against main
git diff main..<task-name>

# 5. Once merged to main (via a squashed pull request or `git merge --squash <task-name>`),
#    clean up from the main checkout:
cd ../..
git worktree remove .git_worktrees/<task-name>
git branch -D <task-name>
```

## Development setup

Requirements: Node.js 22+ (Docker/CI uses Node.js 26) and pnpm 12.

```sh
pnpm install

# API server on http://localhost:8080 (data in server/data/)
pnpm dev:server

# Web app on http://localhost:5173, proxying /api to the server
pnpm dev:web
```

## Checks

Run these before opening a pull request; CI runs the same ones on every pull request.

```sh
pnpm test:core && pnpm typecheck:core && pnpm lint:core
pnpm test:engine && pnpm typecheck:engine && pnpm lint:engine
pnpm test:server && pnpm typecheck:server && pnpm lint:server
pnpm lint:web && pnpm build:web
pnpm typecheck:mobile && pnpm typecheck:tv
```

## Changing the API

The TypeScript client in `packages/api-client` is generated from the server's OpenAPI 3.1 schema. After changing an endpoint or schema, run `pnpm gen:api` and commit the result.

## Changing the database

Update the Drizzle ORM schema and DDL bootstrap in `packages/engine/src/db/` (and keep `server/src/migrateLegacyDb.ts` compatible if migrating existing SQLite databases). Tables and columns are applied automatically on startup.

## Updating the plan

`docs/plan.md` lists each phase's milestones. Tick off or add the milestone your change delivers in the same pull request.

## Licence

By contributing, you agree that your contributions are licensed under the [AGPL-3.0-or-later](LICENSE), the same licence as the project. See [TRADEMARK.md](TRADEMARK.md) for use of the iWantToWatch name and logo.
