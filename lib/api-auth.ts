import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'

/**
 * Returns a 401 response when the request has no valid better-auth session,
 * otherwise null. Shared by diagnostic routes that are closed to anonymous callers.
 */
export async function requireSession(request: NextRequest): Promise<NextResponse | null> {
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }
  return null
}
