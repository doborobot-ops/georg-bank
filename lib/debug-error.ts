/**
 * Sanitized error text for public diagnostics (health / test-db / API errors).
 * Strips anything credential-like so a connection string is never echoed.
 */
export function sanitizeErrorDetail(err: unknown): {
  message: string
  code?: string
  cause?: string
} {
  const error = err as Error & { code?: string; cause?: unknown }
  const clean = (value: unknown): string =>
    String(value)
      .replace(/\/\/[^@\s/]*@/g, '//***@')
      .replace(/password=[^&\s]*/gi, 'password=***')
      .slice(0, 240)

  const cause = error?.cause as { message?: string; code?: string } | undefined

  return {
    message: clean(error?.message ?? err),
    code: error?.code ?? cause?.code,
    // Drizzle wraps driver errors as "Failed query: …" — the real reason is here.
    cause: cause?.message ? clean(cause.message) : undefined,
  }
}
