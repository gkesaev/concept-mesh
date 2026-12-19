import { NextRequest, NextResponse } from 'next/server'
import { and, ilike, or, type SQL } from 'drizzle-orm'
import { requireAuth } from '@/lib/api/auth'
import { readBoundedJson } from '@/lib/api/body'
import { MAX_SEARCH_QUERY_LENGTH, validateCreateConcept } from '@/lib/api/validation'
import { db } from '@/lib/db/client'
import { CONCEPT_PUBLIC_COLUMNS } from '@/lib/db/mesh-query'
import { concepts } from '@/lib/db/schema'

const MAX_CONCEPTS_LIMIT = 500

function escapeLikePattern(input: string): string {
  return input.replace(/[%_\\]/g, '\\$&')
}

// GET /api/concepts?q=&domain= — public list/search
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url)
  const q = searchParams.get('q')
  const domain = searchParams.get('domain')

  if (q && q.length > MAX_SEARCH_QUERY_LENGTH) {
    return NextResponse.json(
      { error: `q must be at most ${MAX_SEARCH_QUERY_LENGTH} characters`, code: 'INVALID_INPUT' },
      { status: 400 },
    )
  }
  if (domain && domain.length > MAX_SEARCH_QUERY_LENGTH) {
    return NextResponse.json(
      { error: `domain must be at most ${MAX_SEARCH_QUERY_LENGTH} characters`, code: 'INVALID_INPUT' },
      { status: 400 },
    )
  }

  try {
    let query = db.select(CONCEPT_PUBLIC_COLUMNS).from(concepts).$dynamic()

    const filters: SQL[] = []

    if (q) {
      const escaped = escapeLikePattern(q)
      const condition = or(
        ilike(concepts.title, `%${escaped}%`),
        ilike(concepts.description, `%${escaped}%`),
        ilike(concepts.domain, `%${escaped}%`),
      )
      if (condition) filters.push(condition)
    }

    if (domain) {
      const escapedDomain = escapeLikePattern(domain)
      filters.push(ilike(concepts.domain, `%${escapedDomain}%`))
    }

    if (filters.length > 0) {
      const combined = filters.length === 1 ? filters[0] : and(...filters)
      if (combined) query = query.where(combined)
    }

    const results = await query.limit(MAX_CONCEPTS_LIMIT)
    return NextResponse.json(results)
  } catch (error) {
    console.error('GET /api/concepts error:', error)
    return NextResponse.json({ error: 'Failed to fetch concepts' }, { status: 500 })
  }
}

// POST /api/concepts — create a new concept (authenticated)
export async function POST(req: NextRequest) {
  const authResult = await requireAuth()
  if (!authResult.ok) return authResult.response

  const bodyResult = await readBoundedJson(req)
  if (!bodyResult.ok) return bodyResult.response

  const validated = validateCreateConcept(bodyResult.body)
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error, code: 'INVALID_INPUT' }, { status: 400 })
  }

  const { slug, title, domain, description } = validated.data

  try {
    // TODO: generate embedding vector for semantic search once embedding pipeline is built
    const [concept] = await db
      .insert(concepts)
      .values({ slug, title, domain, description })
      .onConflictDoNothing()
      .returning(CONCEPT_PUBLIC_COLUMNS)

    if (!concept) {
      const existing = await db.query.concepts.findFirst({
        where: (c, { eq }) => eq(c.slug, slug),
        columns: { embedding: false },
      })
      if (!existing) {
        return NextResponse.json(
          { error: 'Concept conflict — please retry', code: 'CONFLICT' },
          { status: 409 },
        )
      }
      return NextResponse.json(existing, { status: 200 })
    }

    return NextResponse.json(concept, { status: 201 })
  } catch (error) {
    console.error('POST /api/concepts error:', error)
    return NextResponse.json({ error: 'Failed to create concept' }, { status: 500 })
  }
}
