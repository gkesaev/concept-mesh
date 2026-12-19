import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/api/auth'
import { readBoundedJson } from '@/lib/api/body'
import { cardValidateRateLimiter, getClientIp } from '@/lib/api/rate-limit'
import { MAX_CARD_BYTES } from '@/lib/cards/static-checks'
import { validateCard } from '@/lib/cards/validate'

// Allow slight JSON envelope overhead above the 500 KB HTML limit
const MAX_REQUEST_BYTES = MAX_CARD_BYTES + 64 * 1024
const MAX_CONCURRENT_VALIDATIONS = 3
let activeValidations = 0

export const runtime = 'nodejs'

// POST /api/cards/validate — validate self-contained HTML card and generate thumbnail (authenticated + rate-limited)
export async function POST(req: NextRequest) {
  const authResult = await requireAuth()
  if (!authResult.ok) return authResult.response

  const clientIp = getClientIp(req)
  const limitKeys = clientIp
    ? [`user:${authResult.userId}`, `ip:${clientIp}`]
    : [`user:${authResult.userId}`]
  const limit = cardValidateRateLimiter.check(limitKeys)

  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Too many validation requests. Please try again later.', code: 'RATE_LIMITED' },
      {
        status: 429,
        headers: { 'Retry-After': String(limit.retryAfterSeconds) },
      },
    )
  }

  const bodyResult = await readBoundedJson(req, MAX_REQUEST_BYTES)
  if (!bodyResult.ok) return bodyResult.response

  const keys = Object.keys(bodyResult.body)
  const unexpected = keys.filter((k) => k !== 'html')
  if (unexpected.length > 0) {
    return NextResponse.json(
      { error: `Unexpected field(s): ${unexpected.join(', ')}`, code: 'INVALID_INPUT' },
      { status: 400 },
    )
  }

  if (typeof bodyResult.body.html !== 'string') {
    return NextResponse.json(
      { error: 'Request body must include a string "html" field', code: 'INVALID_INPUT' },
      { status: 400 },
    )
  }

  if (activeValidations >= MAX_CONCURRENT_VALIDATIONS) {
    return NextResponse.json(
      { error: 'Validation service is busy. Please retry shortly.', code: 'SERVICE_BUSY' },
      { status: 503, headers: { 'Retry-After': '5' } },
    )
  }

  activeValidations += 1
  try {
    const result = await validateCard(bodyResult.body.html)
    return NextResponse.json({
      renders: result.renders,
      errors: result.errors,
      hasInteractivity: result.hasInteractivity,
      thumbnail: result.thumbnail ? result.thumbnail.toString('base64') : null,
      screenshotHash: result.screenshotHash,
    })
  } catch (error) {
    console.error('POST /api/cards/validate error:', error)
    return NextResponse.json(
      { error: 'Failed to validate card', code: 'VALIDATION_ERROR' },
      { status: 500 },
    )
  } finally {
    activeValidations -= 1
  }
}
