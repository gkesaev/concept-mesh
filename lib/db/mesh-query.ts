import { and, asc, gte, inArray, lte, type SQL } from 'drizzle-orm'
import { db } from '@/lib/db/client'
import { conceptEdges, concepts, nodePositions } from '@/lib/db/schema'
import type { Concept, ConceptEdge, MeshData, NodePosition } from '@/types/concept'

export const MAX_MESH_RADIUS = 10_000
export const MAX_MESH_COORD = 1_000_000
export const MAX_MESH_NODES = 500
export const MAX_MESH_EDGES = 2_000

export interface MeshViewport {
  x: number
  y: number
  radius: number
}

export const CONCEPT_PUBLIC_COLUMNS = {
  slug: concepts.slug,
  title: concepts.title,
  domain: concepts.domain,
  description: concepts.description,
  bestCardId: concepts.bestCardId,
  cardCount: concepts.cardCount,
  createdAt: concepts.createdAt,
  updatedAt: concepts.updatedAt,
} as const

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value)
}

function serializePositions(rows: (typeof nodePositions.$inferSelect)[]): NodePosition[] {
  return rows.map((p) => ({
    conceptSlug: p.conceptSlug,
    x: p.x,
    y: p.y,
    updatedAt: toIsoString(p.updatedAt),
  }))
}

/**
 * Fetches viewport-bounded concepts, edges, and positions directly from Postgres.
 * Shared by SSR (`app/page.tsx`) and `GET /api/mesh` so server-side rendering
 * never depends on an HTTP loopback call.
 */
export async function queryMeshData(viewport?: MeshViewport | null): Promise<MeshData> {
  let rawConcepts: {
    slug: string
    title: string
    domain: string
    description: string
    bestCardId: string | null
    cardCount: number
    createdAt: Date
    updatedAt: Date
  }[]
  let positions: NodePosition[]

  if (viewport) {
    const radius = Math.min(viewport.radius, MAX_MESH_RADIUS)
    const bbox: SQL | undefined = and(
      gte(nodePositions.x, viewport.x - radius),
      lte(nodePositions.x, viewport.x + radius),
      gte(nodePositions.y, viewport.y - radius),
      lte(nodePositions.y, viewport.y + radius),
    )
    const rawPositions = await db
      .select()
      .from(nodePositions)
      .where(bbox)
      .orderBy(asc(nodePositions.conceptSlug))
      .limit(MAX_MESH_NODES)

    const slugs = rawPositions.map((p) => p.conceptSlug)
    if (slugs.length === 0) {
      return { concepts: [], edges: [], positions: [] }
    }
    positions = serializePositions(rawPositions)
    rawConcepts = await db
      .select(CONCEPT_PUBLIC_COLUMNS)
      .from(concepts)
      .where(inArray(concepts.slug, slugs))
  } else {
    rawConcepts = await db
      .select(CONCEPT_PUBLIC_COLUMNS)
      .from(concepts)
      .orderBy(asc(concepts.slug))
      .limit(MAX_MESH_NODES)

    if (rawConcepts.length === 0) {
      return { concepts: [], edges: [], positions: [] }
    }

    const slugs = rawConcepts.map((c) => c.slug)
    const rawPositions = await db
      .select()
      .from(nodePositions)
      .where(inArray(nodePositions.conceptSlug, slugs))
    positions = serializePositions(rawPositions)
  }

  if (rawConcepts.length === 0) {
    return { concepts: [], edges: [], positions: [] }
  }

  const serializedConcepts: Concept[] = rawConcepts.map((c) => ({
    slug: c.slug,
    title: c.title,
    domain: c.domain,
    description: c.description,
    bestCardId: c.bestCardId,
    cardCount: c.cardCount,
    createdAt: toIsoString(c.createdAt),
    updatedAt: toIsoString(c.updatedAt),
  }))

  const conceptSlugs = serializedConcepts.map((c) => c.slug)
  const rawEdges = await db
    .select()
    .from(conceptEdges)
    .where(
      and(
        inArray(conceptEdges.sourceSlug, conceptSlugs),
        inArray(conceptEdges.targetSlug, conceptSlugs),
      ),
    )
    .limit(MAX_MESH_EDGES)

  const edges: ConceptEdge[] = rawEdges.map((e) => ({
    id: e.id,
    sourceSlug: e.sourceSlug,
    targetSlug: e.targetSlug,
    relationship: e.relationship,
    reason: e.reason,
    aiGenerated: e.aiGenerated,
    createdAt: toIsoString(e.createdAt),
  }))

  return { concepts: serializedConcepts, edges, positions }
}
