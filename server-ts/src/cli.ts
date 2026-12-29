#!/usr/bin/env node
/**
 * iWantToWatch Node server CLI:
 *   - serve
 *   - openapi
 *   - eval <username>
 *   - eval-llm <username> [--films 30] [--seed 0]
 *   - migrate-legacy-db <source.db> <target.db> [--overwrite]
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { serve } from '@hono/node-server'
import {
  LlmError,
  evaluate,
  pythonShuffle,
  ratingLabel,
  score,
  spearman,
  type TitleRecord,
} from '@iwanttowatch/core'
import {
  createEngineRuntime,
  getEffectiveRatingEntries,
  providerFromSettings,
  reviewFilms,
  rowToTitleRecord,
  titles,
  userLabels,
  users,
} from '@iwanttowatch/engine'
import { openNodeDatabase } from '@iwanttowatch/engine/node'
import { eq, inArray } from 'drizzle-orm'
import { createServerApp } from './app'
import { ServerConfig } from './config'
import { createNodeSecretCodec } from './crypto'
import { migrateLegacyDatabase } from './migrateLegacyDb'

function printUsage(): void {
  console.error(
    [
      'Usage: iwanttowatch <command> [args]',
      '',
      'Commands:',
      '  serve                                      Run the web server',
      '  openapi                                    Print the OpenAPI 3.1 schema as JSON',
      '  eval <username>                            Evaluate recommendations vs popularity baseline',
      '  eval-llm <username> [--films N] [--seed N] Compare LLM predictions against held-out ratings',
      '  migrate-legacy-db <src.db> <dst.db> [--overwrite]',
      '                                             Copy a legacy Python SQLite DB into Drizzle v1 format',
    ].join('\n'),
  )
}

function runServe(): void {
  const config = new ServerConfig()
  const handle = createServerApp({ config })
  const server = serve(
    {
      fetch: handle.app.fetch,
      hostname: config.host,
      port: config.port,
    },
    (info) => {
      const msg = `iWantToWatch ${config.version} listening on http://${info.address}:${info.port}`
      handle.logBuffer.info('iwanttowatch.server', msg)
      console.log(msg)
    },
  )

  const shutdown = () => {
    server.close(() => {
      handle.close()
      process.exit(0)
    })
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

function runOpenApi(): void {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iwanttowatch-openapi-'))
  try {
    const handle = createServerApp({
      config: new ServerConfig({ dataDir: tmpDir, secretKey: 'openapi-export', staticDir: null }),
      startWorkers: false,
    })
    try {
      process.stdout.write(`${JSON.stringify(handle.openApiDocument(), null, 2)}\n`)
    } finally {
      handle.close()
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

function loadTitleMap(
  db: ReturnType<typeof openNodeDatabase>['db'],
  ids: readonly number[],
): Map<number, TitleRecord> {
  const unique = [...new Set(ids)]
  const out = new Map<number, TitleRecord>()
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500)
    for (const row of db.select().from(titles).where(inArray(titles.tmdb_id, chunk)).all()) {
      out.set(row.tmdb_id, rowToTitleRecord(row))
    }
  }
  return out
}

function runEval(username: string): void {
  const config = new ServerConfig()
  const { db, close } = openNodeDatabase(config.databasePath)
  try {
    const user = db.select().from(users).where(eq(users.username, username)).get()
    if (!user) {
      console.error(`No user named ${JSON.stringify(username)}`)
      process.exit(1)
    }
    const labels = userLabels(db, user.id)
    const explicitCount = labels.filter((l) => l.explicit).length
    if (explicitCount < 10) {
      console.error('Rate at least 10 films first')
      process.exit(1)
    }
    const titleMap = loadTitleMap(
      db,
      labels.map((l) => l.tmdb_id),
    )
    const result = evaluate(titleMap, labels)
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } finally {
    close()
  }
}

async function runEvalLlm(username: string, films: number, seed: number): Promise<void> {
  const config = new ServerConfig()
  const secretCodec = createNodeSecretCodec(config.resolveSecretKey())
  const { db, close } = openNodeDatabase(config.databasePath)
  try {
    const user = db.select().from(users).where(eq(users.username, username)).get()
    if (!user) {
      console.error(`No user named ${JSON.stringify(username)}`)
      process.exit(1)
    }
    const runtime = createEngineRuntime({
      db,
      tmdbBaseUrl: config.tmdbBaseUrl,
      version: config.version,
      secrets: secretCodec,
      resolveUser: () => user,
    })
    const llm = providerFromSettings(runtime, 'check', user.id)
    if (!llm) {
      console.error('Connect Ollama or Gemini in Settings first')
      process.exit(1)
    }

    const eff = getEffectiveRatingEntries(db, user.id)
    const ratings = new Map<number, number>(
      eff.filter((e) => e.rating != null).map((e) => [e.tmdb_id, e.rating!]),
    )
    const labels = userLabels(db, user.id)
    const titleMap = loadTitleMap(
      db,
      labels.map((l) => l.tmdb_id),
    )
    const rated = [...ratings.keys()].filter((id) => titleMap.has(id)).sort((a, b) => a - b)
    if (rated.length < films + 10) {
      console.error(`Rate at least ${films + 10} films first`)
      process.exit(1)
    }

    const shuffled = [...rated]
    pythonShuffle(shuffled, seed)
    const held = shuffled.slice(0, films)
    const heldSet = new Set(held)
    const train = labels.filter((l) => !heldSet.has(l.tmdb_id))
    const modelScores = new Map(score(titleMap, train, held).map((s) => [s.tmdb_id, s.score]))

    const heldRows = db.select().from(titles).where(inArray(titles.tmdb_id, held)).all()
    let review: Awaited<ReturnType<typeof reviewFilms>>
    try {
      review = await reviewFilms(db, user.id, llm, heldRows, held)
    } catch (err) {
      console.error(err instanceof LlmError ? err.message : String(err))
      process.exit(1)
    }
    if (!review) {
      console.error('Too few ratings for the LLM')
      process.exit(1)
    }

    const truth = new Map(labels.filter((l) => l.explicit).map((l) => [l.tmdb_id, l.value]))
    const answered = held.filter((id) => review.ratings.has(id))
    const actual = Float64Array.from(answered.map((id) => truth.get(id) ?? 0.5))
    const ai = new Map(answered.map((id) => [id, ratingLabel(review.ratings.get(id)!.rating)]))

    const report = (predicted: number[]) => {
      const predArr = Float64Array.from(predicted)
      const meanErr =
        predicted.reduce((acc, p, idx) => acc + Math.abs(p - actual[idx]!), 0) /
        Math.max(1, predicted.length)
      return {
        spearman: Math.round(spearman(predArr, actual) * 1000) / 1000,
        mean_error: Math.round(meanErr * 1000) / 10,
      }
    }

    const aiRatingErr =
      answered.reduce(
        (acc, id) => acc + Math.abs(review.ratings.get(id)!.rating - (ratings.get(id) ?? 0)),
        0,
      ) / Math.max(1, answered.length)

    const output: Record<string, unknown> = {
      held_out: films,
      answered: answered.length,
      ai_rating_mean_error: Math.round(aiRatingErr * 100) / 100,
      recommender: report(answered.map((id) => modelScores.get(id) ?? 0.5)),
      ai: report(answered.map((id) => ai.get(id) ?? 0.5)),
      always_median: report(answered.map(() => 0.5)),
    }
    for (const weight of [0.25, 0.5, 0.75]) {
      output[`blend_ai_${weight}`] = report(
        answered.map(
          (id) => (1 - weight) * (modelScores.get(id) ?? 0.5) + weight * (ai.get(id) ?? 0.5),
        ),
      )
    }
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`)
  } finally {
    close()
  }
}

function runMigrateLegacyDb(args: string[]): void {
  let overwrite = false
  const positional: string[] = []
  for (const arg of args) {
    if (arg === '--overwrite') {
      overwrite = true
    } else {
      positional.push(arg)
    }
  }
  const [sourcePath, targetPath] = positional
  if (!sourcePath || !targetPath) {
    console.error('Usage: iwanttowatch migrate-legacy-db <source.db> <target.db> [--overwrite]')
    process.exit(1)
  }
  const report = migrateLegacyDatabase(sourcePath, targetPath, { overwrite })
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  if (report.foreignKeyErrors > 0 || report.mismatchedTables.length > 0) {
    process.exit(2)
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2)
  if (!command || command === '-h' || command === '--help') {
    printUsage()
    process.exit(command ? 0 : 1)
  }

  switch (command) {
    case 'serve':
      runServe()
      break
    case 'openapi':
      runOpenApi()
      break
    case 'eval': {
      const username = rest[0]
      if (!username) {
        console.error('Usage: iwanttowatch eval <username>')
        process.exit(1)
      }
      runEval(username)
      break
    }
    case 'eval-llm': {
      const username = rest[0]
      if (!username) {
        console.error('Usage: iwanttowatch eval-llm <username> [--films N] [--seed N]')
        process.exit(1)
      }
      let films = 30
      let seed = 0
      for (let i = 1; i < rest.length; i++) {
        if (rest[i] === '--films' && rest[i + 1]) {
          films = Number.parseInt(rest[++i]!, 10)
        } else if (rest[i] === '--seed' && rest[i + 1]) {
          seed = Number.parseInt(rest[++i]!, 10)
        }
      }
      await runEvalLlm(username, films, seed)
      break
    }
    case 'migrate-legacy-db':
      runMigrateLegacyDb(rest)
      break
    default:
      console.error(`Unknown command: ${command}`)
      printUsage()
      process.exit(1)
  }
}

void main()
