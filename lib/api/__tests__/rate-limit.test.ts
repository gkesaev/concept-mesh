import { NextRequest } from 'next/server'
import { describe, expect, it } from 'vitest'
import { createRateLimiter, getClientIp } from '@/lib/api/rate-limit'

describe('createRateLimiter', () => {
  it('blocks requests above maxRequests within the sliding window and recovers after windowMs', () => {
    const limiter = createRateLimiter({ maxRequests: 2, windowMs: 60_000 })

    expect(limiter.check(['user:a'], 1_000)).toEqual({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 0,
    })
    expect(limiter.check(['user:a'], 11_000)).toEqual({
      allowed: true,
      remaining: 0,
      retryAfterSeconds: 0,
    })

    const blocked = limiter.check(['user:a'], 21_000)
    expect(blocked.allowed).toBe(false)
    expect(blocked.remaining).toBe(0)
    expect(blocked.retryAfterSeconds).toBe(40)

    // After first hit expires at 61_000, a new request is allowed
    const recovered = limiter.check(['user:a'], 61_001)
    expect(recovered.allowed).toBe(true)
    expect(recovered.remaining).toBe(0)
  })

  it('checks multiple keys atomically without consuming sibling quota when blocked', () => {
    const limiter = createRateLimiter({ maxRequests: 1, windowMs: 60_000 })

    expect(limiter.check(['user:a', 'ip:1.1.1.1'], 1_000).allowed).toBe(true)
    // Blocked by user:a — should NOT consume ip:2.2.2.2
    expect(limiter.check(['user:a', 'ip:2.2.2.2'], 2_000).allowed).toBe(false)
    // Another user from ip:2.2.2.2 should still have full quota
    expect(limiter.check(['user:b', 'ip:2.2.2.2'], 3_000).allowed).toBe(true)
  })

  it('does not evict unrelated keys when updating an existing key at maxKeys capacity', () => {
    const limiter = createRateLimiter({ maxRequests: 2, windowMs: 60_000, maxKeys: 2 })

    expect(limiter.check(['k1'], 1_000).allowed).toBe(true)
    expect(limiter.check(['k2'], 2_000).allowed).toBe(true)
    // Updating existing key k2 must not evict k1
    expect(limiter.check(['k2'], 3_000).allowed).toBe(true)
    // k1 still has 1 hit recorded, so 2nd hit leaves remaining=0
    expect(limiter.check(['k1'], 4_000)).toEqual({
      allowed: true,
      remaining: 0,
      retryAfterSeconds: 0,
    })
  })

  it('evicts enough oldest keys when inserting multiple new keys at capacity', () => {
    const limiter = createRateLimiter({ maxRequests: 1, windowMs: 60_000, maxKeys: 2 })

    expect(limiter.check(['k1'], 1_000).allowed).toBe(true)
    expect(limiter.check(['k2'], 2_000).allowed).toBe(true)
    // Inserting two new keys must evict both k1 and k2 so size stays <= maxKeys
    expect(limiter.check(['k3', 'k4'], 3_000).allowed).toBe(true)
    expect(limiter.size()).toBe(2)
    expect(limiter.check(['k1'], 4_000).allowed).toBe(true)
    expect(limiter.size()).toBe(2)
  })

  it('excludes current-request keys from eviction and keeps final union within maxKeys', () => {
    const limiter = createRateLimiter({ maxRequests: 2, windowMs: 60_000, maxKeys: 2 })

    expect(limiter.check(['A'], 1_000).allowed).toBe(true)
    expect(limiter.check(['B'], 2_000).allowed).toBe(true)
    // A is oldest, B is newer; check(['A', 'C']) must evict B (not A) and stay at size 2
    const mixed = limiter.check(['A', 'C'], 3_000)
    expect(mixed).toEqual({ allowed: true, remaining: 0, retryAfterSeconds: 0 })
    expect(limiter.size()).toBe(2)
    // A now has 2 hits so a 3rd hit is blocked, while evicted B was dropped
    expect(limiter.check(['A'], 4_000).allowed).toBe(false)
    expect(limiter.check(['B'], 5_000)).toEqual({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 0,
    })
    expect(limiter.size()).toBe(2)
  })

  it('caps stored keys when a single request supplies more keys than maxKeys', () => {
    const limiter = createRateLimiter({ maxRequests: 1, windowMs: 60_000, maxKeys: 2 })

    expect(limiter.check(['A', 'B', 'C'], 1_000).allowed).toBe(true)
    expect(limiter.size()).toBe(2)
  })
})

describe('getClientIp', () => {
  it('reads rightmost trusted proxy entry from x-forwarded-for to defeat leftmost spoofing', () => {
    const spoofed = new NextRequest('http://localhost/api/cards/validate', {
      headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.5' },
    })
    // Default 1 trusted hop (Cloud Run GFE): rightmost IP is the real client
    expect(getClientIp(spoofed)).toBe('203.0.113.5')
    // With 2 trusted proxy hops, picks second from right
    expect(getClientIp(spoofed, 2)).toBe('1.2.3.4')
  })

  it('validates IP syntax, normalizes IPv6 case, and does not fall back to x-real-ip when x-forwarded-for is present', () => {
    const ipv6 = new NextRequest('http://localhost/api/cards/validate', {
      headers: { 'x-forwarded-for': '2001:DB8::1' },
    })
    expect(getClientIp(ipv6)).toBe('2001:db8::1')

    const malformedWithRealIp = new NextRequest('http://localhost/api/cards/validate', {
      headers: { 'x-forwarded-for': 'not-an-ip', 'x-real-ip': '198.51.100.9' },
    })
    expect(getClientIp(malformedWithRealIp)).toBeNull()

    const realIpOnly = new NextRequest('http://localhost/api/cards/validate', {
      headers: { 'x-real-ip': '198.51.100.9' },
    })
    expect(getClientIp(realIpOnly)).toBe('198.51.100.9')

    const none = new NextRequest('http://localhost/api/cards/validate')
    expect(getClientIp(none)).toBeNull()
  })
})
