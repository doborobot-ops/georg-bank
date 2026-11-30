import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { Pool as NeonPool, neonConfig } from '@neondatabase/serverless'
import * as schema from './schema'
import { resolveDatabaseUrl } from './resolve-database-url'
import { buildConnectionString } from './connection-string'

const rawUrl = resolveDatabaseUrl() || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'

// workerd reports itself only through `navigator.userAgent`; Node, Deno and Bun
// keep it as "Node.js/…" (or leave navigator undefined), so this is false
// there. A loopback address means a local Postgres the Workers pool cannot
// reach, so it keeps the plain `pg` pool even under workerd.
const isCloudflareRuntime =
  typeof navigator !== 'undefined' &&
  navigator.userAgent === 'Cloudflare-Workers' &&
  !rawUrl.includes('127.0.0.1')

// Cloudflare Workers cannot keep a raw TCP socket alive between requests — a
// module-level `pg` pool reuses sockets that belong to an earlier request, which
// throws "Cannot perform I/O on behalf of a different request" / connect
// timeouts and kills the worker (502). On Workers we use Neon's pool instead
// (same query/transaction API, no cross-request socket reuse).
if (isCloudflareRuntime) {
  // Send plain queries over stateless HTTP fetch; only transactions use a
  // WebSocket. Workers must not reuse a socket-like object across requests.
  neonConfig.poolQueryViaFetch = true
}

const hasSsl = rawUrl.includes('sslmode=')
const connectionString = buildConnectionString(rawUrl)

export const pool: Pool = isCloudflareRuntime
  ? (new NeonPool({ connectionString, max: 1, idleTimeoutMillis: 5_000 }) as unknown as Pool)
  : new Pool({
      connectionString,
      // Always allow self-signed certs on VPS; set to true only when you have
      // a proper CA-signed certificate.
      ssl: hasSsl ? { rejectUnauthorized: false } : undefined,
    })

// Without a listener, an idle-client socket error is emitted as an unhandled
// 'error' event — on Cloudflare Workers that kills the whole request (502).
pool.on('error', (error: Error) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error('[db] idle client error:', message)
})

export const db = drizzle(pool, { schema })
