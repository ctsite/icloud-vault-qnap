/**
 * Serves a build the way QTS does: under `/IcloudVault/`, as static files,
 * with the package's Apache headers (docs/api.md, "Security headers").
 *
 *   node scripts/serve.ts [dist-e2e] [--port 4190]
 *
 * The end-to-end tests run against it, so an absolute URL or anything the
 * policy blocks fails a test instead of passing unnoticed. The API is not
 * served here: in the test build the page answers it itself (the mock).
 */
import { createReadStream, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize, resolve, sep } from 'node:path'

import { apachePolicy } from '../csp.ts'

const args = process.argv.slice(2)
const portIndex = args.indexOf('--port')
const port = portIndex >= 0 ? Number(args[portIndex + 1]) : 4190
const root = resolve(
  args.find((arg, index) => !arg.startsWith('--') && index !== portIndex + 1) ?? 'dist-e2e',
)
const prefix = '/IcloudVault/'

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost')
  if (url.pathname === '/' || url.pathname === '/IcloudVault') {
    response.writeHead(301, { Location: prefix + url.search })
    response.end()
    return
  }
  if (!url.pathname.startsWith(prefix) || url.pathname.startsWith(`${prefix}api/`)) {
    response.writeHead(404, { 'Content-Type': 'text/plain' })
    response.end('Not found')
    return
  }
  const relative = decodeURIComponent(url.pathname.slice(prefix.length)) || 'index.html'
  const file = normalize(join(root, relative))
  if (!file.startsWith(root + sep)) {
    response.writeHead(403).end()
    return
  }
  let size: number
  try {
    const stat = statSync(file)
    if (!stat.isFile()) throw new Error('not a file')
    size = stat.size
  } catch {
    response.writeHead(404, { 'Content-Type': 'text/plain' })
    response.end('Not found')
    return
  }
  const type = types[extname(file)] ?? 'application/octet-stream'
  response.writeHead(200, {
    'Content-Type': type,
    'Content-Length': size,
    'Content-Security-Policy': apachePolicy,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Cache-Control': 'no-cache',
  })
  createReadStream(file).pipe(response)
})

server.listen(port, '127.0.0.1', () => {
  console.log(`Serving ${root} at http://127.0.0.1:${port}${prefix}`)
})
