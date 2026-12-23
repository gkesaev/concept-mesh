import { NextRequest, NextResponse } from 'next/server'

export const MAX_JSON_BODY_BYTES = 16 * 1024

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export async function readBoundedText(
  req: NextRequest,
  maxBytes: number,
): Promise<string | 'TOO_LARGE'> {
  const contentLengthHeader = req.headers.get('content-length')
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader)
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return 'TOO_LARGE'
    }
  }

  if (!req.body) return ''
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return 'TOO_LARGE'
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  return Buffer.concat(chunks, total).toString('utf8')
}

export type BoundedJsonResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; response: NextResponse }

export async function readBoundedJson(
  req: NextRequest,
  maxBytes = MAX_JSON_BODY_BYTES,
): Promise<BoundedJsonResult> {
  let rawText: string | 'TOO_LARGE'
  try {
    rawText = await readBoundedText(req, maxBytes)
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Unable to read request body', code: 'BAD_REQUEST' },
        { status: 400 },
      ),
    }
  }

  if (rawText === 'TOO_LARGE') {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: `Request payload exceeds maximum size (${maxBytes} bytes)`,
          code: 'PAYLOAD_TOO_LARGE',
        },
        { status: 413 },
      ),
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Invalid JSON body', code: 'INVALID_JSON' },
        { status: 400 },
      ),
    }
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Request body must be a JSON object', code: 'INVALID_INPUT' },
        { status: 400 },
      ),
    }
  }

  return { ok: true, body: parsed }
}
