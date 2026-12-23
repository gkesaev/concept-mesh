import { NextRequest, NextResponse } from 'next/server'
import { and, desc, eq } from 'drizzle-orm'
import { requireAuth } from '@/lib/api/auth'
import { readBoundedJson } from '@/lib/api/body'
import { isValidConceptId, validateUpdateConcept } from '@/lib/api/validation'
import { db } from '@/lib/db/client'
import { CONCEPT_PUBLIC_COLUMNS } from '@/lib/db/mesh-query'
import { conceptCards, concepts } from '@/lib/db/schema'

type Params = { params: Promise<{ id: string }> }

// GET /api/concepts/[id] — public concept detail plus its best published card
export async function GET(_req: NextRequest, { params }: Params) {
  const { id } = await params
  if (!isValidConceptId(id)) {
    return NextResponse.json({ error: 'Invalid concept identifier', code: 'INVALID_INPUT' }, { status: 400 })
  }

  try {
    const concept = await db.query.concepts.findFirst({
      where: (c, { eq }) => eq(c.slug, id),
      columns: { embedding: false },
    })

    if (!concept) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }

    let bestCard = null
    if (concept.bestCardId) {
      bestCard = await db.query.conceptCards.findFirst({
        where: and(
          eq(conceptCards.id, concept.bestCardId),
          eq(conceptCards.status, 'published'),
        ),
      }) ?? null
    }
    if (!bestCard) {
      bestCard = await db.query.conceptCards.findFirst({
        where: and(
          eq(conceptCards.slug, concept.slug),
          eq(conceptCards.status, 'published'),
        ),
        orderBy: [desc(conceptCards.upvotes), desc(conceptCards.version)],
      }) ?? null
    }

    return NextResponse.json({ ...concept, bestCard })
  } catch (error) {
    console.error(`GET /api/concepts/${id} error:`, error)
    return NextResponse.json({ error: 'Failed to fetch concept' }, { status: 500 })
  }
}

// PUT /api/concepts/[id] — update concept (authenticated)
export async function PUT(req: NextRequest, { params }: Params) {
  const authResult = await requireAuth()
  if (!authResult.ok) return authResult.response

  const { id } = await params
  if (!isValidConceptId(id)) {
    return NextResponse.json({ error: 'Invalid concept identifier', code: 'INVALID_INPUT' }, { status: 400 })
  }

  const bodyResult = await readBoundedJson(req)
  if (!bodyResult.ok) return bodyResult.response

  const validated = validateUpdateConcept(bodyResult.body)
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error, code: 'INVALID_INPUT' }, { status: 400 })
  }

  try {
    const [updated] = await db
      .update(concepts)
      .set({
        ...validated.data,
        updatedAt: new Date(),
      })
      .where(eq(concepts.slug, id))
      .returning(CONCEPT_PUBLIC_COLUMNS)

    if (!updated) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }

    return NextResponse.json(updated)
  } catch (error) {
    console.error(`PUT /api/concepts/${id} error:`, error)
    return NextResponse.json({ error: 'Failed to update concept' }, { status: 500 })
  }
}

// DELETE /api/concepts/[id] — delete concept (authenticated)
export async function DELETE(_req: NextRequest, { params }: Params) {
  const authResult = await requireAuth()
  if (!authResult.ok) return authResult.response

  const { id } = await params
  if (!isValidConceptId(id)) {
    return NextResponse.json({ error: 'Invalid concept identifier', code: 'INVALID_INPUT' }, { status: 400 })
  }

  try {
    const deleted = await db
      .delete(concepts)
      .where(eq(concepts.slug, id))
      .returning({ slug: concepts.slug })
    if (deleted.length === 0) {
      return NextResponse.json({ error: 'Concept not found' }, { status: 404 })
    }
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error(`DELETE /api/concepts/${id} error:`, error)
    return NextResponse.json({ error: 'Failed to delete concept' }, { status: 500 })
  }
}
