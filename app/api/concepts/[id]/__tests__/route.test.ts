import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({
  auth: () => mockAuth(),
}))

const mockConceptFindFirst = vi.fn()
const mockCardFindFirst = vi.fn()
const mockUpdateReturning = vi.fn()
const mockDeleteReturning = vi.fn()

vi.mock('@/lib/db/client', () => ({
  db: {
    query: {
      concepts: {
        findFirst: (...args: unknown[]) => mockConceptFindFirst(...args),
      },
      conceptCards: {
        findFirst: (...args: unknown[]) => mockCardFindFirst(...args),
      },
    },
    update: () => ({
      set: () => ({
        where: () => ({
          returning: mockUpdateReturning,
        }),
      }),
    }),
    delete: () => ({
      where: () => ({
        returning: mockDeleteReturning,
      }),
    }),
  },
}))

import { DELETE, GET, PUT } from '@/app/api/concepts/[id]/route'
import { MAX_DOMAIN_LENGTH } from '@/lib/api/validation'

function makeParams(id: string) {
  return { params: Promise.resolve({ id }) }
}

describe('/api/concepts/[id]', () => {
  beforeEach(() => {
    mockAuth.mockReset()
    mockConceptFindFirst.mockReset()
    mockCardFindFirst.mockReset()
    mockUpdateReturning.mockReset()
    mockDeleteReturning.mockReset()
  })

  it('allows public GET without authentication', async () => {
    mockAuth.mockResolvedValue(null)
    const concept = {
      slug: 'binary-search',
      title: 'Binary Search',
      domain: 'Computer Science',
      description: 'Halves the search space.',
      bestCardId: 'card-1',
      cardCount: 1,
    }
    const card = { id: 'card-1', slug: 'binary-search', status: 'published', html: '<html/>' }
    mockConceptFindFirst.mockResolvedValue(concept)
    mockCardFindFirst.mockResolvedValue(card)

    const res = await GET(
      new NextRequest('http://localhost:3000/api/concepts/binary-search'),
      makeParams('binary-search'),
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ...concept, bestCard: card })
    expect(mockAuth).not.toHaveBeenCalled()
  })

  it('preserves lookup compatibility for legacy identifiers while rejecting unsafe ids', async () => {
    const legacyConcept = { slug: 'Quantum_Physics', title: 'Quantum Physics', bestCardId: null }
    mockConceptFindFirst.mockResolvedValue(legacyConcept)
    mockCardFindFirst.mockResolvedValue(null)

    const legacyRes = await GET(
      new NextRequest('http://localhost:3000/api/concepts/Quantum_Physics'),
      makeParams('Quantum_Physics'),
    )
    expect(legacyRes.status).toBe(200)

    const traversal = await GET(
      new NextRequest('http://localhost:3000/api/concepts/bad'),
      makeParams('../etc/passwd'),
    )
    expect(traversal.status).toBe(400)

    const overlong = await GET(
      new NextRequest('http://localhost:3000/api/concepts/bad'),
      makeParams('a'.repeat(101)),
    )
    expect(overlong.status).toBe(400)
  })

  it('returns 401 on PUT and DELETE when unauthenticated', async () => {
    mockAuth.mockResolvedValue(null)

    const putRes = await PUT(
      new NextRequest('http://localhost:3000/api/concepts/binary-search', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Updated' }),
      }),
      makeParams('binary-search'),
    )
    expect(putRes.status).toBe(401)
    expect(await putRes.json()).toEqual({
      error: 'Authentication required',
      code: 'UNAUTHORIZED',
    })

    const delRes = await DELETE(
      new NextRequest('http://localhost:3000/api/concepts/binary-search', {
        method: 'DELETE',
      }),
      makeParams('binary-search'),
    )
    expect(delRes.status).toBe(401)
    expect(await delRes.json()).toEqual({
      error: 'Authentication required',
      code: 'UNAUTHORIZED',
    })
  })

  it('enforces strict validation on authenticated PUT', async () => {
    mockAuth.mockResolvedValue({ user: { id: 'user-1' } })

    const emptyRes = await PUT(
      new NextRequest('http://localhost:3000/api/concepts/binary-search', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }),
      makeParams('binary-search'),
    )
    expect(emptyRes.status).toBe(400)

    const unknownField = await PUT(
      new NextRequest('http://localhost:3000/api/concepts/binary-search', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Ok', bestCardId: 'hijack' }),
      }),
      makeParams('binary-search'),
    )
    expect(unknownField.status).toBe(400)

    const longDomain = await PUT(
      new NextRequest('http://localhost:3000/api/concepts/binary-search', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ domain: 'd'.repeat(MAX_DOMAIN_LENGTH + 1) }),
      }),
      makeParams('binary-search'),
    )
    expect(longDomain.status).toBe(400)
  })

  it('updates and deletes when authenticated with valid input', async () => {
    mockAuth.mockResolvedValue({ user: { id: 'user-1' } })
    const updated = { slug: 'binary-search', title: 'Binary Search v2' }
    mockUpdateReturning.mockResolvedValue([updated])

    const putRes = await PUT(
      new NextRequest('http://localhost:3000/api/concepts/binary-search', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Binary Search v2' }),
      }),
      makeParams('binary-search'),
    )
    expect(putRes.status).toBe(200)
    expect(await putRes.json()).toEqual(updated)

    mockDeleteReturning.mockResolvedValue([{ slug: 'binary-search' }])
    const delRes = await DELETE(
      new NextRequest('http://localhost:3000/api/concepts/binary-search', {
        method: 'DELETE',
      }),
      makeParams('binary-search'),
    )
    expect(delRes.status).toBe(200)
    expect(await delRes.json()).toEqual({ success: true })
  })
})
