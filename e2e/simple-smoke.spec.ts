import { test, expect } from './fixtures'

test.describe('Simple Smoke Tests', () => {
  test('API Health endpoint (public liveness)', async ({ page }) => {
    const response = await page.request.get('/api/health')
    // Anonymous callers get the liveness probe: 200 and no diagnostics.
    expect(response.status()).toBe(200)
    const data = await response.json()
    expect(data).toEqual({ ok: true, status: 'ok' })
    expect(data).not.toHaveProperty('database')
    expect(data).not.toHaveProperty('betterAuth')
  })

  test('Main page loads (gate when enabled)', async ({ page }) => {
    await page.goto('/')
    const gateEnabled = process.env.SITE_GATE_ENABLED !== 'false'
    if (gateEnabled) {
      await expect(page).toHaveURL(/\/gate/)
    } else {
      // CI disables site gate — app redirects to dashboard2
      await expect(page).toHaveURL(/\/(dashboard2|gate)/)
    }
  })
})
