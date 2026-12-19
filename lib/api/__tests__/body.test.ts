import { NextRequest } from 'next/server'
import { describe, expect, it } from 'vitest'
import { readBoundedJson } from '@/lib/api/body'

describe('readBoundedJson', () => {
  it('parses a valid JSON object within byte limits', async () => {
    const req = new NextRequest('http://localhost/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'entropy' }),
    })
    const res = await readBoundedJson(req, 1024)
    expect(res).toEqual({ ok: true, body: { slug: 'entropy' } })
  })

  it('returns 413 when content-length exceeds maxBytes', async () => {
    const req = new NextRequest('http://localhost/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': '2048' },
      body: JSON.stringify({ a: 1 }),
    })
    const res = await readBoundedJson(req, 100)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.response.status).toBe(413)
  })

  it('returns 413 when streamed body exceeds maxBytes even with spoofed small content-length', async () => {
    const payload = JSON.stringify({ data: 'x'.repeat(200) })
    const req = new NextRequest('http://localhost/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': '10' },
      body: payload,
    })
    const res = await readBoundedJson(req, 64)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.response.status).toBe(413)
  })

  it('returns 400 for null body, invalid JSON, or non-object JSON values', async () => {
    const emptyReq = new NextRequest('http://localhost/test', { method: 'POST' })
    const emptyRes = await readBoundedJson(emptyReq, 1024)
    expect(emptyRes.ok).toBe(false)
    if (!emptyRes.ok) expect(emptyRes.response.status).toBe(400)

    for (const badBody of ['[1,2,3]', 'null', '"hello"', '42', '{bad']) {
      const req = new NextRequest('http://localhost/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: badBody,
      })
      const res = await readBoundedJson(req, 1024)
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.response.status).toBe(400)
    }
  })
})
