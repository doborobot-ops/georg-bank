import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'

/**
 * Returns a 401 response when the request has no valid better-auth session,
 * otherwise null. Shared by diagnostic routes that are closed to anonymous callers.
 */
export async function requireSession(request: NextRequest): Promise<NextResponse | null> {
  if (await hasSession(request)) {
    return null
  }
  return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
}

/**
 * True when the request carries a valid better-auth session. Used by routes
 * that expose a public, reduced response but full details to signed-in callers.
 */
export async function hasSession(request: NextRequest): Promise<boolean> {
  const session = await auth.api.getSession({ headers: request.headers })
  return Boolean(session?.user?.id)
}
