/**
 * Removes connection-string params the drivers must not see: `sslmode`
 * overrides our explicit ssl object, and `channel_binding` is not understood by
 * every driver — left in place it leaks into the database name (e.g.
 * `neondb&channel_binding=require`).
 *
 * Shared by the runtime pool (lib/db) and the migration script
 * (scripts/ensure-db) so both talk to the same database.
 */
export function buildConnectionString(raw?: string): string | undefined {
  if (!raw) return undefined
  try {
    const url = new URL(raw)
    url.searchParams.delete('sslmode')
    url.searchParams.delete('channel_binding')
    return url.toString()
  } catch {
    // Not a parseable URL: pass it through unchanged so the driver reports the
    // real problem instead of this helper masking it.
    return raw
  }
}
