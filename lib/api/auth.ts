import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'

export type AuthResult =
  | { ok: true; userId: string }
  | { ok: false; response: NextResponse }

/**
 * Verifies a valid NextAuth session on protected API routes.
 * Returns a standardized 401 response when unauthenticated.
 */
export async function requireAuth(): Promise<AuthResult> {
  const session = await auth()
  const userId = session?.user?.id
  if (!userId) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Authentication required', code: 'UNAUTHORIZED' },
        { status: 401 },
      ),
    }
  }
  return { ok: true, userId }
}
