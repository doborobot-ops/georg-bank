import { NextRequest, NextResponse } from 'next/server'
import { pool } from '@/lib/db'
import { resolveDatabaseUrl } from '@/lib/db/resolve-database-url'
import { getGuestConfig, isDedicatedGuestEmail } from '@/lib/guest-auth'
import { isAppPinConfigured } from '@/lib/app-pin'
import { computeHealthOk } from '@/lib/health-readiness'
import { getAccessEnabled } from '@/lib/access-flow'
import { hasSession } from '@/lib/api-auth'
import { sanitizeErrorDetail } from '@/lib/debug-error'

export const dynamic = 'force-dynamic'

/**
 * Liveness probe for uptime monitors: public, 200 while the app is serving.
 * It intentionally touches no database and exposes no configuration, so it
 * cannot leak secrets and cannot flip to an error because Postgres is down.
 * Detailed readiness (DB probe, env presence) is only returned to callers with
 * a better-auth session.
 */
export async function GET(request: NextRequest) {
  if (!(await hasSession(request))) {
    return NextResponse.json({ ok: true, status: 'ok' })
  }

  const hasDatabaseUrl = Boolean(resolveDatabaseUrl())
  const hasBetterAuthSecret = Boolean(process.env.BETTER_AUTH_SECRET?.trim())
  const betterAuthUrl = process.env.BETTER_AUTH_URL?.trim() || null
  const guestConfig = getGuestConfig()
  const guestEmailConfigured = Boolean(process.env.GUEST_USER_EMAIL?.trim())
  const guestPasswordConfigured = Boolean(process.env.GUEST_USER_PASSWORD?.trim())
  const rawGuestEmail = process.env.GUEST_USER_EMAIL?.trim() || null
  const rawGuestEmailOk = rawGuestEmail ? isDedicatedGuestEmail(rawGuestEmail) : false

  let database: 'ok' | 'unreachable' | 'unconfigured' = 'unconfigured'
  let databaseError: string | null = null
  let databaseErrorDetail: string | null = null
  let databaseTables: number | null = null

  if (hasDatabaseUrl) {
    try {
      await pool.query('SELECT 1')
      database = 'ok'
      const tables = await pool.query<{ c: number }>(
        "SELECT count(*)::int AS c FROM information_schema.tables WHERE table_schema = 'public'"
      )
      databaseTables = tables.rows[0]?.c ?? 0
    } catch (error) {
      database = 'unreachable'
      // Credentials-free diagnostic: the shared sanitizer strips user:pass@
      // and password=… so the connection string is never echoed.
      const detail = sanitizeErrorDetail(error)
      console.error('[health] database probe failed:', detail.message)
      databaseError = 'connection_failed'
      databaseErrorDetail = detail.message
    }
  }

  const pinConfigured = isAppPinConfigured()

  const ok = computeHealthOk({
    database,
    hasBetterAuthSecret,
    betterAuthUrlConfigured: Boolean(betterAuthUrl),
    pinConfigured,
    guestConfigured: guestConfig.ok,
  })

  return NextResponse.json(
    {
      ok,
      status: ok ? 'ok' : 'error',
      database,
      databaseError,
      databaseErrorDetail,
      databaseTables,
      accessFlow: {
        enabled: getAccessEnabled(),
      },
      betterAuth: {
        secretConfigured: hasBetterAuthSecret,
        urlConfigured: Boolean(betterAuthUrl),
        // Host only — never echo full secrets
        urlHost: betterAuthUrl
          ? (() => {
              try {
                return new URL(betterAuthUrl).host
              } catch {
                return 'invalid'
              }
            })()
          : null,
      },
      guest: {
        configured: guestConfig.ok,
        emailConfigured: guestEmailConfigured,
        passwordConfigured: guestPasswordConfigured,
        emailIsLocalTest: rawGuestEmailOk,
        missingEnvKeys: guestConfig.ok ? [] : guestConfig.missingKeys,
        invalidEnvKeys: guestConfig.ok ? [] : guestConfig.invalidKeys,
      },
      pin: {
        configured: pinConfigured,
        missingEnvKeys: pinConfigured ? [] : ['APP_PIN'],
      },
      vercel: {
        env: process.env.VERCEL_ENV ?? null,
        url: process.env.VERCEL_URL ?? null,
        productionUrl: process.env.VERCEL_PROJECT_PRODUCTION_URL ?? null,
      },
    },
    { status: ok ? 200 : 503 }
  )
}