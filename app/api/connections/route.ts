import { NextRequest, NextResponse } from 'next/server'
import { eq, inArray, or } from 'drizzle-orm'
import { requireAuth } from '@/lib/api/auth'
import { readBoundedJson } from '@/lib/api/body'
import { isValidConceptId, validateCreateConnection } from '@/lib/api/validation'
import { db } from '@/lib/db/client'
import { conceptEdges, concepts } from '@/lib/db/schema'

const MAX_CONNECTIONS_LIMIT = 1000

// GET /api/connections?conceptSlug= — public read of concept edges
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url)
  const conceptSlug = searchParams.get('conceptSlug')

  if (conceptSlug !== null && !isValidConceptId(conceptSlug)) {
    return NextResponse.json(
      { error: 'Invalid conceptSlug', code: 'INVALID_INPUT' },
      { status: 400 },
    )
  }

  try {
    let query = db.select().from(conceptEdges).$dynamic()

    if (conceptSlug) {
      query = query.where(
        or(eq(conceptEdges.sourceSlug, conceptSlug), eq(conceptEdges.targetSlug, conceptSlug)),
      )
    }

    const results = await query.limit(MAX_CONNECTIONS_LIMIT)
    return NextResponse.json(results)
  } catch (error) {
    console.error('GET /api/connections error:', error)
    return NextResponse.json({ error: 'Failed to fetch connections' }, { status: 500 })
  }
}

// POST /api/connections — create a concept edge (authenticated)
export async function POST(req: NextRequest) {
  const authResult = await requireAuth()
  if (!authResult.ok) return authResult.response

  const bodyResult = await readBoundedJson(req)
  if (!bodyResult.ok) return bodyResult.response

  const validated = validateCreateConnection(bodyResult.body)
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error, code: 'INVALID_INPUT' }, { status: 400 })
  }

  const { sourceSlug, targetSlug, relationship, reason, aiGenerated } = validated.data

  try {
    // Validate that both concepts exist before inserting
    const existing = await db
      .select({ slug: concepts.slug })
      .from(concepts)
      .where(inArray(concepts.slug, [sourceSlug, targetSlug]))
    const existingSlugs = new Set(existing.map((c) => c.slug))
    const missing = [sourceSlug, targetSlug].filter((s) => !existingSlugs.has(s))
    if (missing.length > 0) {
      return NextResponse.json(
        { error: `Concept(s) not found: ${missing.join(', ')}` },
        { status: 404 },
      )
    }

    const [edge] = await db
      .insert(conceptEdges)
      .values({
        sourceSlug,
        targetSlug,
        relationship,
        reason,
        aiGenerated,
      })
      .onConflictDoNothing()
      .returning()

    if (!edge) {
      return NextResponse.json({ error: 'Connection already exists' }, { status: 409 })
    }

    return NextResponse.json(edge, { status: 201 })
  } catch (error) {
    // pg foreign_key_violation — concept deleted between check and insert
    if (error && typeof error === 'object' && 'code' in error && (error as { code: unknown }).code === '23503') {
      return NextResponse.json({ error: 'Concept(s) not found' }, { status: 404 })
    }
    console.error('POST /api/connections error:', error)
    return NextResponse.json({ error: 'Failed to create connection' }, { status: 500 })
  }
}
