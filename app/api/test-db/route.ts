import { NextRequest, NextResponse } from 'next/server'
import { db, pool } from '@/lib/db'
import { sql } from 'drizzle-orm'
import { sanitizeErrorDetail as sanitize } from '@/lib/debug-error'
import { resolveTransactionsPayer } from '@/lib/transactions-payer'
import { requireSession } from '@/lib/api-auth'

export const dynamic = 'force-dynamic'

const PROBES: Array<{ name: string; query: string }> = [
  { name: 'ping', query: 'SELECT 1 AS ok' },
  { name: 'user_count', query: 'SELECT count(*)::int AS c FROM "user"' },
  { name: 'account_count', query: 'SELECT count(*)::int AS c FROM bank_account' },
  { name: 'transaction_count', query: 'SELECT count(*)::int AS c FROM "transaction"' },
  { name: 'session_count', query: 'SELECT count(*)::int AS c FROM "session"' },
  {
    name: 'account_select',
    query: 'SELECT id, "accountNumber", balance FROM bank_account LIMIT 1',
  },
]

export async function GET(request: NextRequest) {
  const unauthorized = await requireSession(request)
  if (unauthorized) return unauthorized

  // ?deep=1 also runs the real application query path (read-only) so a failing
  // route can be diagnosed on a deployed worker.
  if (request.nextUrl.searchParams.get('deep') === '1') {
    const steps: Array<Record<string, unknown>> = []

    // ?ensure=1 runs the same idempotent schema bootstrap guest login uses.
    if (request.nextUrl.searchParams.get('ensure') === '1') {
      try {
        const { ensureDatabase } = await import('@/scripts/ensure-db')
        await ensureDatabase()
        steps.push({ name: 'ensureDatabase', ok: true })
      } catch (err) {
        steps.push({ name: 'ensureDatabase', ok: false, error: sanitize(err) })
      }
    }

    try {
      const payer = await resolveTransactionsPayer()
      steps.push({
        name: 'resolveTransactionsPayer',
        ok: true,
        userId: payer.userId,
        hasAccount: Boolean(payer.account),
      })
    } catch (err) {
      steps.push({ name: 'resolveTransactionsPayer', ok: false, error: sanitize(err) })
    }

    try {
      const rows = await db.query.transaction.findMany({ limit: 1 })
      steps.push({ name: 'transaction.findMany', ok: true, rows: rows.length })
    } catch (err) {
      steps.push({ name: 'transaction.findMany', ok: false, error: sanitize(err) })
    }

    try {
      const rows = await db.query.bankAccount.findMany({ limit: 1 })
      steps.push({ name: 'bankAccount.findMany', ok: true, rows: rows.length })
    } catch (err) {
      steps.push({ name: 'bankAccount.findMany', ok: false, error: sanitize(err) })
    }

    return NextResponse.json({ deep: true, steps })
  }

  try {
    // db.execute already proves connectivity through this same pool.
    const res = await db.execute(sql`SELECT 1 as success`)
    return NextResponse.json({ success: true, dbResponse: res })
  } catch (err) {
    // Probe each table so a single broken query/table is identifiable in production.
    const probes: Array<Record<string, unknown>> = []
    for (const probe of PROBES) {
      try {
        const result = await pool.query(probe.query)
        probes.push({
          name: probe.name,
          ok: true,
          rows: result.rowCount,
          value: result.rows[0]?.c ?? null,
        })
      } catch (probeError) {
        probes.push({ name: probe.name, ok: false, error: sanitize(probeError) })
      }
    }

    const { message, code } = sanitize(err)
    console.error('[test-db] probe failed:', message, code)
    return NextResponse.json(
      { success: false, error: message, code, probes },
      { status: 500 }
    )
  }
}