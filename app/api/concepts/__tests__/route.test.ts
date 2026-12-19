import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({
  auth: () => mockAuth(),
}))

const mockSelectLimit = vi.fn()
const mockSelectWhere = vi.fn(() => ({ limit: mockSelectLimit }))
const mockSelectChain = {
  where: mockSelectWhere,
  limit: mockSelectLimit,
}
const mockSelectFrom = vi.fn(() => ({
  ...mockSelectChain,
  $dynamic: () => mockSelectChain,
}))
const mockInsertReturning = vi.fn()
const mockFindFirst = vi.fn()

vi.mock('@/lib/db/client', () => ({
  db: {
    select: () => ({ from: mockSelectFrom }),
    insert: () => ({
      values: () => ({
        onConflictDoNothing: () => ({
          returning: mockInsertReturning,
        }),
      }),
    }),
    query: {
      concepts: {
        findFirst: (...args: unknown[]) => mockFindFirst(...args),
      },
    },
  },
}))

import { GET, POST } from '@/app/api/concepts/route'
import { MAX_DESCRIPTION_LENGTH, MAX_TITLE_LENGTH } from '@/lib/api/validation'

function postRequest(body: unknown): NextRequest {
  return new NextRequest('http://localhost:3000/api/concepts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('/api/concepts', () => {
  beforeEach(() => {
    mockAuth.mockReset()
    mockSelectLimit.mockReset()
    mockSelectWhere.mockClear()
    mockInsertReturning.mockReset()
    mockFindFirst.mockReset()
  })

  it('allows public GET without authentication', async () => {
    mockAuth.mockResolvedValue(null)
    const sample = [{ slug: 'binary-search', title: 'Binary Search', domain: 'CS' }]
    mockSelectLimit.mockResolvedValue(sample)

    const res = await GET(new NextRequest('http://localhost:3000/api/concepts'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(sample)
    expect(mockAuth).not.toHaveBeenCalled()
  })

  it('rejects overlong search query parameters on GET', async () => {
    const longQ = 'a'.repeat(201)
    const res = await GET(new NextRequest(`http://localhost:3000/api/concepts?q=${longQ}`))
    expect(res.status).toBe(400)
  })

  it('returns 401 on POST when unauthenticated', async () => {
    mockAuth.mockResolvedValue(null)
    const res = await POST(
      postRequest({
        slug: 'new-concept',
        title: 'New Concept',
        domain: 'Physics',
        description: 'A test concept.',
      }),
    )
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({
      error: 'Authentication required',
      code: 'UNAUTHORIZED',
    })
  })

  it('rejects invalid slugs, unknown fields, and overlong values on POST', async () => {
    mockAuth.mockResolvedValue({ user: { id: 'user-1' } })

    const badSlug = await POST(
      postRequest({
        slug: '../Bad Slug!',
        title: 'Valid',
        domain: 'Physics',
        description: 'Valid',
      }),
    )
    expect(badSlug.status).toBe(400)

    const extraField = await POST(
      postRequest({
        slug: 'valid-slug',
        title: 'Valid',
        domain: 'Physics',
        description: 'Valid',
        cardCount: 999,
      }),
    )
    expect(extraField.status).toBe(400)

    const longTitle = await POST(
      postRequest({
        slug: 'valid-slug',
        title: 'x'.repeat(MAX_TITLE_LENGTH + 1),
        domain: 'Physics',
        description: 'Valid',
      }),
    )
    expect(longTitle.status).toBe(400)

    const longDesc = await POST(
      postRequest({
        slug: 'valid-slug',
        title: 'Valid',
        domain: 'Physics',
        description: 'x'.repeat(MAX_DESCRIPTION_LENGTH + 1),
      }),
    )
    expect(longDesc.status).toBe(400)
  })

  it('creates a concept when authenticated with valid input', async () => {
    mockAuth.mockResolvedValue({ user: { id: 'user-1' } })
    const created = {
      slug: 'entropy',
      title: 'Entropy',
      domain: 'Physics',
      description: 'Measure of disorder.',
    }
    mockInsertReturning.mockResolvedValue([created])

    const res = await POST(postRequest(created))
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual(created)
  })
})
