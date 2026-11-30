import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { Pool as NeonPool } from '@neondatabase/serverless'
import { neonConfig } from '@neondatabase/serverless'
import * as schema from './schema'
import { resolveDatabaseUrl } from './resolve-database-url'

// Strip query params the drivers must not see: `sslmode` overrides our explicit
// ssl object, and `channel_binding` is not understood by every driver — left in
// place it leaks into the database name (e.g. `neondb&channel_binding=require`).
function buildConnectionString(raw?: string): string | undefined {
  if (!raw) return undefined
  try {
    const url = new URL(raw)
    url.searchParams.delete('sslmode')
    url.searchParams.delete('channel_binding')
    return url.toString()
  } catch {
    return raw
      .replace(/[?&]sslmode=[^&]*/g, '')
      .replace(/[?&]channel_binding=[^&]*/g, '')
      .replace(/[?&]$/, '')
  }
}

const rawUrl = resolveDatabaseUrl() || process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
// Detect Cloudflare Workers. `navigator.userAgent` is the runtime's own marker
// on Workers (it is "Node.js" under plain Node), so OR it with the env markers.
const isCloudflareRuntime =
  !rawUrl?.includes('127.0.0.1') &&
  ((typeof process !== 'undefined' &&
    (process.env.CF_WORKERS_ENV !== undefined ||
      process.env.NEXT_WORKER_ENV !== undefined)) ||
    (typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers'))

// Cloudflare Workers cannot keep a raw TCP socket alive between requests — a
// module-level `pg` pool reuses sockets that belong to an earlier request, which
// throws "Cannot perform I/O on behalf of a different request" / connect
// timeouts and kills the worker (502). On Workers we use Neon's WebSocket pool
// instead (same query/transaction API, no cross-request socket reuse).
if (isCloudflareRuntime) {
  // Send plain queries over stateless HTTP fetch; only transactions use a
  // WebSocket. Workers must not reuse a socket/socket-like object across requests.
  neonConfig.poolQueryViaFetch = true
}

const hasSsl = rawUrl?.includes('sslmode=') ?? false
const connectionString = buildConnectionString(rawUrl)

export const pool = isCloudflareRuntime
  ? new NeonPool({ connectionString, max: 1, idleTimeoutMillis: 5_000 })
  : new Pool({
      connectionString,
      // Always allow self-signed certs on VPS; set to true only when you have
      // a proper CA-signed certificate.
      ssl: hasSsl ? { rejectUnauthorized: false } : undefined,
    }) as unknown as Pool

// Without a listener, an idle-client socket error is emitted as an unhandled
// 'error' event — on Cloudflare Workers that kills the whole request (502).
pool.on?.('error', (error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error('[db] idle client error:', message)
})

export const db = drizzle(pool, { schema }) as unknown as ReturnType<typeof drizzle>