import { readFileSync } from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({
  auth: () => mockAuth(),
}))

import { POST } from '@/app/api/cards/validate/route'
import {
  CARD_VALIDATE_MAX_REQUESTS,
  cardValidateRateLimiter,
} from '@/lib/api/rate-limit'
import { closeValidationBrowser } from '@/lib/cards/browser'
import { MAX_CARD_BYTES } from '@/lib/cards/static-checks'

function buildRequest(body: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('http://localhost:3000/api/cards/validate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  })
}

describe('POST /api/cards/validate', () => {
  beforeEach(() => {
    mockAuth.mockReset()
    mockAuth.mockResolvedValue({ user: { id: 'user-1' } })
    cardValidateRateLimiter.reset()
  })

  afterAll(async () => {
    await closeValidationBrowser()
  })

  it('returns 401 when unauthenticated', async () => {
    mockAuth.mockResolvedValue(null)
    const res = await POST(buildRequest(JSON.stringify({ html: '<html></html>' })))
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({
      error: 'Authentication required',
      code: 'UNAUTHORIZED',
    })
  })

  it('returns 429 with Retry-After after exceeding per-minute rate limit', async () => {
    for (let i = 0; i < CARD_VALIDATE_MAX_REQUESTS; i++) {
      // Invalid JSON still counts against rate limit without spawning Chromium
      const res = await POST(
        buildRequest('{bad-json', { 'x-forwarded-for': '203.0.113.10' }),
      )
      expect(res.status).toBe(400)
    }

    const blocked = await POST(
      buildRequest('{bad-json', { 'x-forwarded-for': '203.0.113.10' }),
    )
    expect(blocked.status).toBe(429)
    const retryAfter = Number(blocked.headers.get('Retry-After'))
    expect(Number.isFinite(retryAfter)).toBe(true)
    expect(retryAfter).toBeGreaterThanOrEqual(1)
    expect(await blocked.json()).toEqual({
      error: 'Too many validation requests. Please try again later.',
      code: 'RATE_LIMITED',
    })
  })

  it('enforces rate limit by IP even across distinct authenticated users', async () => {
    for (let i = 0; i < CARD_VALIDATE_MAX_REQUESTS; i++) {
      mockAuth.mockResolvedValue({ user: { id: `user-${i}` } })
      const res = await POST(
        buildRequest('{bad-json', { 'x-forwarded-for': '198.51.100.7' }),
      )
      expect(res.status).toBe(400)
    }

    mockAuth.mockResolvedValue({ user: { id: 'user-extra' } })
    const blocked = await POST(
      buildRequest('{bad-json', { 'x-forwarded-for': '198.51.100.7' }),
    )
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('Retry-After')).toBeTruthy()
  })

  it('returns 400 for invalid JSON, missing html string, or unexpected fields', async () => {
    const badJson = await POST(buildRequest('{not-json'))
    expect(badJson.status).toBe(400)

    const missingHtml = await POST(buildRequest(JSON.stringify({ html: 123 })))
    expect(missingHtml.status).toBe(400)

    const extraField = await POST(
      buildRequest(JSON.stringify({ html: '<html></html>', extra: true })),
    )
    expect(extraField.status).toBe(400)
  })

  it('returns 413 for payloads exceeding the size cap', async () => {
    const huge = JSON.stringify({ html: 'a'.repeat(MAX_CARD_BYTES + 70_000) })
    const res = await POST(buildRequest(huge))
    expect(res.status).toBe(413)
  })

  it('validates a known-good reference card and returns base64 thumbnail', async () => {
    const html = readFileSync(
      path.join(process.cwd(), 'docs/examples/card-sliders.html'),
      'utf8',
    )
    const res = await POST(buildRequest(JSON.stringify({ html })))
    expect(res.status).toBe(200)

    const data = await res.json()
    expect(data.renders).toBe(true)
    expect(data.errors).toEqual([])
    expect(data.hasInteractivity).toBe(true)
    expect(typeof data.thumbnail).toBe('string')
    expect(data.thumbnail.length).toBeGreaterThan(100)
    expect(data.screenshotHash).toMatch(/^[a-f0-9]{64}$/)
  })
})
