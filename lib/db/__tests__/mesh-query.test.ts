import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockConceptsLimit = vi.fn()
const mockConceptsWhere = vi.fn()
const mockPositionsLimit = vi.fn()
const mockPositionsWhere = vi.fn()
const mockEdgesLimit = vi.fn()

let selectCall = 0
vi.mock('@/lib/db/client', () => ({
  db: {
    select: () => ({
      from: () => {
        selectCall += 1
        return {
          orderBy: () => ({ limit: selectCall === 1 ? mockConceptsLimit : mockPositionsLimit }),
          where: (...args: unknown[]) => {
            if (selectCall === 1) {
              // Viewport mode: positions query first with where -> orderBy -> limit
              return { orderBy: () => ({ limit: mockPositionsLimit }) }
            }
            if (selectCall === 2) {
              // Second query: positions (unfiltered) or concepts (viewport)
              const res = mockPositionsWhere(...args)
              return res !== undefined ? res : mockConceptsWhere(...args)
            }
            return { limit: mockEdgesLimit }
          },
        }
      },
    }),
  },
}))

import { queryMeshData } from '@/lib/db/mesh-query'

describe('queryMeshData', () => {
  beforeEach(() => {
    selectCall = 0
    mockConceptsLimit.mockReset()
    mockConceptsWhere.mockReset()
    mockPositionsLimit.mockReset()
    mockPositionsWhere.mockReset()
    mockEdgesLimit.mockReset()
  })

  it('serializes Dates to ISO strings and aligns positions to fetched concepts', async () => {
    const ts = new Date('2026-06-01T12:00:00.000Z')
    mockConceptsLimit.mockResolvedValue([
      {
        slug: 'binary-search',
        title: 'Binary Search',
        domain: 'Computer Science',
        description: 'Halves search space.',
        bestCardId: null,
        cardCount: 1,
        createdAt: ts,
        updatedAt: ts,
      },
    ])
    mockPositionsWhere.mockResolvedValue([
      { conceptSlug: 'binary-search', x: 12, y: -4, updatedAt: ts },
    ])
    mockEdgesLimit.mockResolvedValue([
      {
        id: 'edge-1',
        sourceSlug: 'binary-search',
        targetSlug: 'binary-search',
        relationship: 'related',
        reason: null,
        aiGenerated: false,
        createdAt: ts,
      },
    ])

    const result = await queryMeshData()
    expect(result.concepts[0]?.createdAt).toBe('2026-06-01T12:00:00.000Z')
    expect(result.positions[0]?.updatedAt).toBe('2026-06-01T12:00:00.000Z')
    expect(result.edges[0]?.createdAt).toBe('2026-06-01T12:00:00.000Z')
  })

  it('short-circuits concept and edge queries when viewport has no positions', async () => {
    mockPositionsLimit.mockResolvedValue([])

    const result = await queryMeshData({ x: 0, y: 0, radius: 500 })
    expect(result).toEqual({ concepts: [], edges: [], positions: [] })
    expect(mockConceptsWhere).not.toHaveBeenCalled()
    expect(mockEdgesLimit).not.toHaveBeenCalled()
  })
})
