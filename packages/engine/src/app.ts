import { OpenAPIHono } from '@hono/zod-openapi'
import { LlmError, TmdbAuthError, TmdbError, TmdbNotFound } from '@iwanttowatch/core'
import { HTTPException } from 'hono/http-exception'
import type { EngineRuntime } from './context'
import { createBackupRouter } from './routes/backup'
import { createChildrenRouter } from './routes/children'
import { createFeedRouter } from './routes/feed'
import { createImportsRouter } from './routes/imports'
import { createLibraryRouter } from './routes/library'
import { createPeopleRouter } from './routes/people'
import { createReactionsRouter } from './routes/reactions'
import { createEngineSettingsRouter } from './routes/settings'
import { createStreamingRouter } from './routes/streaming'
import { createTogetherRouter } from './routes/together'

export function createEngineApp(runtime: EngineRuntime): OpenAPIHono {
  const app = new OpenAPIHono()

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return c.json({ detail: err.message }, err.status)
    }
    if (err instanceof TmdbAuthError) {
      return c.json({ detail: err.message }, 401)
    }
    if (err instanceof TmdbNotFound) {
      return c.json({ detail: `Not found on TMDb: ${err.message}` }, 404)
    }
    if (err instanceof TmdbError || err instanceof LlmError) {
      return c.json({ detail: err.message }, 502)
    }
    return c.json({ detail: err instanceof Error ? err.message : 'Internal server error' }, 500)
  })

  app.route('/', createFeedRouter(runtime))
  app.route('/', createReactionsRouter(runtime))
  app.route('/', createLibraryRouter(runtime))
  app.route('/', createPeopleRouter(runtime))
  app.route('/', createStreamingRouter(runtime))
  app.route('/', createImportsRouter(runtime))
  app.route('/', createChildrenRouter(runtime))
  app.route('/', createTogetherRouter(runtime))
  app.route('/', createBackupRouter(runtime))
  app.route('/', createEngineSettingsRouter(runtime))

  return app
}

export function getEngineOpenApiDocument(app: OpenAPIHono, version = '0.1.1') {
  return app.getOpenAPI31Document({
    openapi: '3.1.0',
    info: {
      title: 'iWantToWatch',
      version,
    },
  })
}
