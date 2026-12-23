import { isIP } from 'node:net'
import type { NextRequest } from 'next/server'

export interface RateLimitResult {
  allowed: boolean
  remaining: number
  retryAfterSeconds: number
}

export interface RateLimiterOptions {
  maxRequests: number
  windowMs: number
  maxKeys?: number
}

export interface RateLimiter {
  check: (keys: readonly string[], now?: number) => RateLimitResult
  reset: () => void
  size: () => number
}

const DEFAULT_MAX_KEYS = 10_000
const DEFAULT_TRUSTED_PROXY_HOPS = 1

function parseTrustedProxyHops(): number {
  const raw = process.env.TRUSTED_PROXY_HOPS
  if (!raw) return DEFAULT_TRUSTED_PROXY_HOPS
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : DEFAULT_TRUSTED_PROXY_HOPS
}

function normalizeValidIp(candidate: string | undefined): string | null {
  if (!candidate) return null
  const trimmed = candidate.trim()
  if (trimmed.length === 0 || isIP(trimmed) === 0) return null
  return trimmed.toLowerCase()
}

/**
 * Extracts the client IP from proxy headers safely.
 * Behind Cloud Run / GFE and standard reverse proxies, client-supplied
 * X-Forwarded-For entries appear on the left and the trusted proxy appends the
 * real client IP on the right. Reading from the right by TRUSTED_PROXY_HOPS
 * (default 1) prevents leftmost-header spoofing.
 */
export function getClientIp(req: NextRequest, trustedHops = parseTrustedProxyHops()): string | null {
  const forwarded = req.headers.get('x-forwarded-for')
  if (forwarded !== null) {
    const parts = forwarded
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
    if (parts.length === 0) return null
    const idx = Math.max(0, parts.length - Math.max(1, trustedHops))
    return normalizeValidIp(parts[idx])
  }

  return normalizeValidIp(req.headers.get('x-real-ip') ?? undefined)
}

/**
 * Lightweight per-instance in-memory sliding-window rate limiter with bounded
 * key capacity. Effective throughput scales with replica count on multi-instance
 * deployments (e.g. Cloud Run). Checks all supplied keys atomically before
 * recording a hit so a blocked request never consumes sibling key quota.
 */
export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const { maxRequests, windowMs, maxKeys = DEFAULT_MAX_KEYS } = options
  if (maxRequests < 1 || !Number.isFinite(maxRequests)) {
    throw new RangeError('maxRequests must be a finite number >= 1')
  }
  if (windowMs <= 0 || !Number.isFinite(windowMs)) {
    throw new RangeError('windowMs must be a finite number > 0')
  }
  if (maxKeys < 1 || !Number.isFinite(maxKeys)) {
    throw new RangeError('maxKeys must be a finite number >= 1')
  }

  const buckets = new Map<string, number[]>()

  function pruneExpired(now: number): void {
    const cutoff = now - windowMs
    for (const [key, timestamps] of buckets) {
      const active = timestamps.filter((ts) => ts > cutoff)
      if (active.length === 0) {
        buckets.delete(key)
      } else {
        buckets.set(key, active)
      }
    }
  }

  function check(keys: readonly string[], now = Date.now()): RateLimitResult {
    const cutoff = now - windowMs
    const uniqueKeys = [...new Set(keys.filter((k) => k.length > 0))]
    if (uniqueKeys.length === 0) {
      return { allowed: true, remaining: maxRequests, retryAfterSeconds: 0 }
    }

    const activeByKey = new Map<string, number[]>()
    let maxRetryAfterSeconds = 0

    for (const key of uniqueKeys) {
      const existing = buckets.get(key)
      const active = existing ? existing.filter((ts) => ts > cutoff) : []
      activeByKey.set(key, active)

      if (active.length >= maxRequests) {
        const oldest = active[0] ?? now
        const retryMs = Math.max(1000, oldest + windowMs - now)
        const retrySeconds = Math.ceil(retryMs / 1000)
        if (retrySeconds > maxRetryAfterSeconds) {
          maxRetryAfterSeconds = retrySeconds
        }
      }
    }

    if (maxRetryAfterSeconds > 0) {
      for (const [key, active] of activeByKey) {
        if (active.length === 0) buckets.delete(key)
        else buckets.set(key, active)
      }
      return { allowed: false, remaining: 0, retryAfterSeconds: maxRetryAfterSeconds }
    }

    // Cap stored keys to maxKeys so a single multi-key call can never exceed capacity.
    const keysToStore = uniqueKeys.slice(0, maxKeys)
    const newKeyCount = keysToStore.filter((k) => !buckets.has(k)).length
    if (newKeyCount > 0 && buckets.size + newKeyCount > maxKeys) {
      pruneExpired(now)
    }

    // Remove current-request keys before eviction so eviction candidates exclude
    // them and remaining capacity reflects the exact final union.
    for (const key of keysToStore) {
      buckets.delete(key)
    }

    while (buckets.size + keysToStore.length > maxKeys) {
      const oldestKey = buckets.keys().next().value
      if (oldestKey === undefined) break
      buckets.delete(oldestKey)
    }

    let minRemaining = maxRequests
    for (const key of keysToStore) {
      const active = activeByKey.get(key) ?? []
      active.push(now)
      buckets.set(key, active)
      const remaining = Math.max(0, maxRequests - active.length)
      if (remaining < minRemaining) minRemaining = remaining
    }

    return { allowed: true, remaining: minRemaining, retryAfterSeconds: 0 }
  }

  function reset(): void {
    buckets.clear()
  }

  function size(): number {
    return buckets.size
  }

  return { check, reset, size }
}

export const CARD_VALIDATE_MAX_REQUESTS = 10
export const CARD_VALIDATE_WINDOW_MS = 60_000

export const cardValidateRateLimiter = createRateLimiter({
  maxRequests: CARD_VALIDATE_MAX_REQUESTS,
  windowMs: CARD_VALIDATE_WINDOW_MS,
})
