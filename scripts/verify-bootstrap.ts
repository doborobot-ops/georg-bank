/**
 * Proves the runtime bootstrap path (scripts/ensure-db.ts) really produced a
 * usable database: it drives the same HTTP endpoints the app does — the
 * superadmin access code, PIN verify, and reading/writing transactions.
 *
 * Expects an already-running app (BOOTSTRAP_BASE_URL) whose database was just
 * bootstrapped from empty. Exits non-zero on the first failed expectation set.
 */

const BASE_URL = (process.env.BOOTSTRAP_BASE_URL || 'http://localhost:3030').replace(/\/$/, '')
const APP_PIN = process.env.APP_PIN?.trim()
const SUPERADMIN_CODE = process.env.SUPERADMIN_CODE?.trim() || '1111111199999999'

const results: Array<{ name: string; ok: boolean; detail: string }> = []

function check(name: string, ok: boolean, detail: string): boolean {
  results.push({ name, ok, detail })
  console.log(`  ${ok ? '✅' : '❌'} ${name} — ${detail}`)
  return ok
}

function accessCookie(response: Response): string | null {
  const cookies: string[] =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie') ?? '']
  for (const cookie of cookies) {
    const match = cookie.match(/access_granted=([^;]+)/)
    if (match) return `access_granted=${match[1]}`
  }
  return null
}

async function json(response: Response): Promise<Record<string, unknown>> {
  return (await response.json().catch(() => ({}))) as Record<string, unknown>
}

async function main() {
  if (!APP_PIN) {
    throw new Error('APP_PIN is not set — the probe must use the same PIN the app was started with.')
  }

  console.log(`\n🔎 Bootstrap probe against ${BASE_URL}\n`)

  const health = await fetch(`${BASE_URL}/api/health`)
  const healthBody = await json(health)
  check('liveness', health.status === 200 && healthBody.ok === true, `${health.status} ${JSON.stringify(healthBody)}`)
  if (health.status !== 200) throw new Error('app is not serving /api/health — cannot continue')

  // 1. Superadmin access code writes access_request + access_session rows.
  const access = await fetch(`${BASE_URL}/api/access/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: SUPERADMIN_CODE }),
  })
  const accessBody = await json(access)
  const cookie = accessCookie(access)
  check(
    'access_request insert',
    access.status === 200 && accessBody.approved === true && Boolean(cookie),
    `${access.status} approved=${String(accessBody.approved)} cookie=${cookie ? 'set' : 'missing'}`
  )
  if (!cookie) throw new Error('no access cookie — the bootstrap DB is missing access_session?')

  // 2. PIN verify reads the app PIN and rewrites the payer's bank_account balance.
  const pin = await fetch(`${BASE_URL}/api/pin/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ pin: APP_PIN }),
  })
  const pinBody = await json(pin)
  check(
    'pin verify',
    pin.status === 200 && pinBody.ok === true && typeof pinBody.balanceCents === 'number',
    `${pin.status} ok=${String(pinBody.ok)} balanceCents=${String(pinBody.balanceCents)} ${pinBody.error ? `error=${String(pinBody.error)}` : ''}`
  )

  // 3. Transactions read path (Drizzle query on the bootstrapped tables).
  const listBefore = await fetch(`${BASE_URL}/api/transactions`, { headers: { Cookie: cookie } })
  const listBeforeBody = await json(listBefore)
  const beforeCount = Array.isArray(listBeforeBody.transactions) ? listBeforeBody.transactions.length : -1
  check(
    'transactions list',
    listBefore.status === 200 && listBeforeBody.success === true && beforeCount >= 0,
    `${listBefore.status} success=${String(listBeforeBody.success)} count=${beforeCount}`
  )

  // 4. Transactions write path (insert + balance update inside a DB transaction).
  const created = await fetch(`${BASE_URL}/api/transactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      recipient: 'Bootstrap Probe',
      iban: 'SK0509000032198244719283',
      amount: 5,
      note: 'bootstrap probe',
      type: 'outgoing',
    }),
  })
  const createdBody = await json(created)
  const transaction = createdBody.transaction as { id?: string } | undefined
  check(
    'transaction insert',
    created.status === 200 && createdBody.success === true && Boolean(transaction?.id),
    `${created.status} success=${String(createdBody.success)} id=${transaction?.id ?? 'none'} ${createdBody.error ? `error=${String(createdBody.error)}` : ''}`
  )

  if (transaction?.id) {
    const listAfter = await fetch(`${BASE_URL}/api/transactions`, { headers: { Cookie: cookie } })
    const listAfterBody = await json(listAfter)
    const ids = (listAfterBody.transactions as Array<{ id?: string }> | undefined)?.map((t) => t.id) ?? []
    check(
      'transaction persisted',
      listAfter.status === 200 && ids.includes(transaction.id),
      `${listAfter.status} visible=${ids.includes(transaction.id)} total=${ids.length}`
    )
  }

  const failed = results.filter((r) => !r.ok)
  if (failed.length > 0) {
    console.error(`\n❌ Bootstrap probe failed ${failed.length}/${results.length}: ${failed.map((f) => f.name).join(', ')}`)
    console.error('   The runtime bootstrap (ensure-db) did not leave the database in a usable state.')
    process.exit(1)
  }

  console.log(`\n✅ Bootstrap probe passed ${results.length}/${results.length} checks: the bootstrapped DB serves PIN verify and transactions.\n`)
}

main().catch((error) => {
  console.error('\n❌ Bootstrap probe crashed:', error instanceof Error ? error.message : error)
  process.exit(1)
})
