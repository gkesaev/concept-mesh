import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({
  auth: () => mockAuth(),
}))

const mockQueryMeshData = vi.fn()
vi.mock('@/lib/db/mesh-query', () => ({
  MAX_MESH_COORD: 1_000_000,
  queryMeshData: (...args: unknown[]) => mockQueryMeshData(...args),
}))

import { GET } from '@/app/api/mesh/route'

describe('GET /api/mesh', () => {
  beforeEach(() => {
    mockAuth.mockReset()
    mockAuth.mockResolvedValue(null)
    mockQueryMeshData.mockReset()
  })

  it('serves mesh data publicly without requiring authentication', async () => {
    const sampleMesh = {
      concepts: [
        {
          slug: 'binary-search',
          title: 'Binary Search',
          domain: 'Computer Science',
          description: 'Halving search space',
          bestCardId: null,
          cardCount: 1,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      edges: [],
      positions: [
        { conceptSlug: 'binary-search', x: 10, y: 20, updatedAt: '2026-01-01T00:00:00.000Z' },
      ],
    }
    mockQueryMeshData.mockResolvedValue(sampleMesh)

    const res = await GET(new NextRequest('http://localhost:3000/api/mesh'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(sampleMesh)
    expect(mockQueryMeshData).toHaveBeenCalledWith(null)
    expect(mockAuth).not.toHaveBeenCalled()
  })

  it('forwards valid viewport parameters to queryMeshData', async () => {
    mockQueryMeshData.mockResolvedValue({ concepts: [], edges: [], positions: [] })

    const res = await GET(
      new NextRequest('http://localhost:3000/api/mesh?x=100&y=-50&radius=400'),
    )
    expect(res.status).toBe(200)
    expect(mockQueryMeshData).toHaveBeenCalledWith({ x: 100, y: -50, radius: 400 })
  })

  it('returns 400 for partial, empty, or non-positive viewport params', async () => {
    const partial = await GET(new NextRequest('http://localhost:3000/api/mesh?radius=100'))
    expect(partial.status).toBe(400)

    const emptyX = await GET(new NextRequest('http://localhost:3000/api/mesh?x=&y=0&radius=100'))
    expect(emptyX.status).toBe(400)

    const zeroRadius = await GET(
      new NextRequest('http://localhost:3000/api/mesh?x=0&y=0&radius=0'),
    )
    expect(zeroRadius.status).toBe(400)

    const extremeCoord = await GET(
      new NextRequest('http://localhost:3000/api/mesh?x=1e100&y=0&radius=100'),
    )
    expect(extremeCoord.status).toBe(400)
  })
})
