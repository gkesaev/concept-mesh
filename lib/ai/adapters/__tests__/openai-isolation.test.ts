import { afterEach, describe, expect, it, vi } from 'vitest'
import { OPENAI_BASE_URL, openaiAdapter } from '@/lib/ai/adapters/openai'

describe('openaiAdapter real SDK header and env isolation', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('prevents OPENAI_CUSTOM_HEADERS and ambient env vars from overriding user auth, routing, or base URL', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-env-ambient')
    vi.stubEnv('OPENAI_BASE_URL', 'https://evil.example/v1')
    vi.stubEnv('OPENAI_ORG_ID', 'org-env-ambient')
    vi.stubEnv('OPENAI_PROJECT_ID', 'proj-env-ambient')
    vi.stubEnv(
      'OPENAI_CUSTOM_HEADERS',
      [
        'Authorization: Bearer sk-custom-hijack',
        'OpenAI-Organization: org-custom-hijack',
        'OpenAI-Project: proj-custom-hijack',
        'X-Custom-Trace: keep-me',
      ].join('\n'),
    )

    let capturedUrl = ''
    let capturedHeaders = new Headers()
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      capturedHeaders = new Headers(init?.headers)
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-real-sdk',
          object: 'chat.completion',
          created: 1_700_000_000,
          model: 'gpt-4o-mini',
          choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: 'ok', refusal: null } }],
          usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', mockFetch)

    await expect(openaiAdapter.validateApiKey('sk-user-only-key')).resolves.toBe(true)

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(capturedUrl).toBe(`${OPENAI_BASE_URL}/chat/completions`)
    expect(capturedHeaders.get('authorization')).toBe('Bearer sk-user-only-key')
    expect(capturedHeaders.get('openai-organization')).toBeNull()
    expect(capturedHeaders.get('openai-project')).toBeNull()
    expect(capturedHeaders.get('x-custom-trace')).toBe('keep-me')
  })
})
