import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({
  auth: () => mockAuth(),
}))

const mockSelectLimit = vi.fn()
const mockSelectWhere = vi.fn()
const mockInsertReturning = vi.fn()

vi.mock('@/lib/db/client', () => ({
  db: {
    select: () => ({
      from: () => {
        const chain = {
          where: (...args: unknown[]) => {
            const result = mockSelectWhere(...args)
            return result !== undefined ? result : { limit: mockSelectLimit }
          },
          limit: mockSelectLimit,
        }
        return { ...chain, $dynamic: () => chain }
      },
    }),
    insert: () => ({
      values: () => ({
        onConflictDoNothing: () => ({
          returning: mockInsertReturning,
        }),
      }),
    }),
  },
}))

import { GET, POST } from '@/app/api/connections/route'
import { MAX_REASON_LENGTH } from '@/lib/api/validation'

function postRequest(body: unknown): NextRequest {
  return new NextRequest('http://localhost:3000/api/connections', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('/api/connections', () => {
  beforeEach(() => {
    mockAuth.mockReset()
    mockSelectLimit.mockReset()
    mockSelectWhere.mockReset()
    mockInsertReturning.mockReset()
  })

  it('allows public GET without authentication', async () => {
    mockAuth.mockResolvedValue(null)
    const edges = [
      { id: 'e1', sourceSlug: 'binary-search', targetSlug: 'recursion', relationship: 'related' },
    ]
    mockSelectLimit.mockResolvedValue(edges)

    const res = await GET(new NextRequest('http://localhost:3000/api/connections'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(edges)
    expect(mockAuth).not.toHaveBeenCalled()
  })

  it('returns 401 on POST when unauthenticated', async () => {
    mockAuth.mockResolvedValue(null)
    const res = await POST(
      postRequest({
        sourceSlug: 'binary-search',
        targetSlug: 'recursion',
        relationship: 'related',
      }),
    )
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({
      error: 'Authentication required',
      code: 'UNAUTHORIZED',
    })
  })

  it('rejects self-loops, unknown fields, invalid relationships, and overlong reasons on POST', async () => {
    mockAuth.mockResolvedValue({ user: { id: 'user-1' } })

    const selfLoop = await POST(
      postRequest({ sourceSlug: 'binary-search', targetSlug: 'binary-search' }),
    )
    expect(selfLoop.status).toBe(400)

    const unknownField = await POST(
      postRequest({
        sourceSlug: 'binary-search',
        targetSlug: 'recursion',
        unexpected: true,
      }),
    )
    expect(unknownField.status).toBe(400)

    const badRelationship = await POST(
      postRequest({
        sourceSlug: 'binary-search',
        targetSlug: 'recursion',
        relationship: 'invalid-rel',
      }),
    )
    expect(badRelationship.status).toBe(400)

    const longReason = await POST(
      postRequest({
        sourceSlug: 'binary-search',
        targetSlug: 'recursion',
        reason: 'r'.repeat(MAX_REASON_LENGTH + 1),
      }),
    )
    expect(longReason.status).toBe(400)
  })

  it('creates an edge when authenticated with valid payload', async () => {
    mockAuth.mockResolvedValue({ user: { id: 'user-1' } })
    mockSelectWhere.mockResolvedValue([{ slug: 'binary-search' }, { slug: 'recursion' }])
    const edge = {
      id: 'edge-1',
      sourceSlug: 'binary-search',
      targetSlug: 'recursion',
      relationship: 'application',
      reason: 'Divide and conquer',
      aiGenerated: false,
    }
    mockInsertReturning.mockResolvedValue([edge])

    const res = await POST(
      postRequest({
        sourceSlug: 'binary-search',
        targetSlug: 'recursion',
        relationship: 'application',
        reason: 'Divide and conquer',
      }),
    )
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual(edge)
  })
})
