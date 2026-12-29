/**
 * Static SPA file serving and GZip response compression middleware,
 * matching _serve_web_app and GZipMiddleware(minimum_size=1000) in main.py.
 */

import fs from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import type { OpenAPIHono } from '@hono/zod-openapi'
import type { MiddlewareHandler } from 'hono'

export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable'
const GZIP_MIN_BYTES = 1000

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
}

function contentTypeFor(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  return MIME_TYPES[ext] ?? 'application/octet-stream'
}

export function gzipMiddleware(minimumSize = GZIP_MIN_BYTES): MiddlewareHandler {
  return async (c, next) => {
    await next()
    const accept = c.req.header('accept-encoding') ?? ''
    if (!accept.toLowerCase().includes('gzip')) return
    const res = c.res
    if (!res || res.status === 204 || res.status === 304) return
    if (res.headers.get('content-encoding')) return

    const contentType = res.headers.get('content-type') ?? ''
    if (
      contentType.startsWith('image/') &&
      !contentType.includes('svg')
    ) {
      return
    }

    const body = Buffer.from(await res.arrayBuffer())
    if (body.byteLength < minimumSize) {
      const headers = new Headers(res.headers)
      c.res = new Response(body, { status: res.status, headers })
      return
    }

    const compressed = gzipSync(body)
    const headers = new Headers(res.headers)
    headers.set('Content-Encoding', 'gzip')
    headers.set('Content-Length', String(compressed.byteLength))
    const vary = headers.get('Vary')
    if (!vary) {
      headers.set('Vary', 'Accept-Encoding')
    } else if (!vary.toLowerCase().includes('accept-encoding')) {
      headers.set('Vary', `${vary}, Accept-Encoding`)
    }
    c.res = new Response(compressed, { status: res.status, headers })
  }
}

export function mountStaticSpa(app: OpenAPIHono, staticDir: string): void {
  const rootDir = path.resolve(staticDir)
  const indexPath = path.join(rootDir, 'index.html')

  app.get('*', (c) => {
    const rawPath = c.req.path
    const rel = rawPath.replace(/^\/+/, '')

    // MCP clients look under .well-known for OAuth; unknown /api/* must also 404.
    if (
      rel === 'api' ||
      rel.startsWith('api/') ||
      rel === '.well-known' ||
      rel.startsWith('.well-known/')
    ) {
      return c.json({ detail: 'Not Found' }, 404)
    }

    let decoded = rel
    try {
      decoded = decodeURIComponent(rel)
    } catch {
      // fall through to index.html
    }

    if (decoded) {
      const candidate = path.resolve(rootDir, decoded)
      if (
        candidate.startsWith(`${rootDir}${path.sep}`) &&
        fs.existsSync(candidate) &&
        fs.statSync(candidate).isFile()
      ) {
        const bytes = fs.readFileSync(candidate)
        const headers: Record<string, string> = {
          'Content-Type': contentTypeFor(candidate),
        }
        if (decoded.startsWith('assets/')) {
          headers['Cache-Control'] = IMMUTABLE_CACHE_CONTROL
        }
        return c.body(bytes, 200, headers)
      }
    }

    if (fs.existsSync(indexPath)) {
      const html = fs.readFileSync(indexPath)
      return c.body(html, 200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      })
    }

    return c.json({ detail: 'Not Found' }, 404)
  })
}
