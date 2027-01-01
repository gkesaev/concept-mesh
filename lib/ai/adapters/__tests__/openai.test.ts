import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatCompletion, ChatCompletionChunk } from 'openai/resources/chat/completions/completions'

const mockCreate = vi.fn()
const mockConstructor = vi.fn()

vi.mock('openai', () => {
  class MockOpenAI {
    chat = {
      completions: {
        create: (...args: unknown[]) => mockCreate(...args),
      },
    }

    constructor(opts: unknown) {
      mockConstructor(opts)
    }
  }
  return { default: MockOpenAI }
})

import {
  OPENAI_BASE_URL,
  OPENAI_MODELS,
  OPENAI_PROVIDER_ID,
  createOpenAIAdapter,
  openaiAdapter,
} from '@/lib/ai/adapters/openai'
import { ProviderError } from '@/lib/ai/adapters/types'

const SAMPLE_HTML =
  '<!doctype html><html lang="en"><head><title>Entropy</title></head><body><main aria-label="Entropy"></main></body></html>'

function makeCompletion(): ChatCompletion {
  return {
    id: 'chatcmpl-123',
    object: 'chat.completion',
    created: 1_700_000_000,
    model: 'gpt-4o-mini',
    choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: 'ok', refusal: null } }],
    usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
  }
}

function makeFakeStream(
  deltas: string[],
  options: {
    model?: string
    finishReason?: ChatCompletionChunk.Choice['finish_reason']
    refusal?: string
    usage?: ChatCompletionChunk['usage']
    failAfterDeltas?: unknown
    onAfterFinish?: () => void
  } = {},
): AsyncIterable<ChatCompletionChunk> {
  const model = options.model ?? 'gpt-4o-2024-08-06'
  const finishReason = 'finishReason' in options ? (options.finishReason ?? null) : 'stop'
  const usage = options.usage !== undefined ? options.usage : { prompt_tokens: 420, completion_tokens: 580, total_tokens: 1000 }

  return {
    async *[Symbol.asyncIterator]() {
      for (const content of deltas) {
        yield {
          id: 'chatcmpl-stream',
          object: 'chat.completion.chunk',
          created: 1_700_000_000,
          model,
          choices: [{ index: 0, delta: { content }, finish_reason: null, logprobs: null }],
        }
      }
      if (options.refusal) {
        yield {
          id: 'chatcmpl-stream',
          object: 'chat.completion.chunk',
          created: 1_700_000_000,
          model,
          choices: [{ index: 0, delta: { refusal: options.refusal }, finish_reason: null, logprobs: null }],
        }
      }
      if (options.failAfterDeltas !== undefined) throw options.failAfterDeltas
      if (finishReason !== null) {
        yield {
          id: 'chatcmpl-stream',
          object: 'chat.completion.chunk',
          created: 1_700_000_000,
          model,
          choices: [{ index: 0, delta: {}, finish_reason: finishReason, logprobs: null }],
        }
      }
      options.onAfterFinish?.()
      if (usage && finishReason !== null) {
        yield {
          id: 'chatcmpl-stream',
          object: 'chat.completion.chunk',
          created: 1_700_000_000,
          model,
          choices: [],
          usage,
        }
      }
    },
  }
}

describe('openaiAdapter', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => vi.unstubAllEnvs())

  it('exposes ProviderAdapter metadata with required OpenAI models', () => {
    expect(openaiAdapter.id).toBe(OPENAI_PROVIDER_ID)
    expect(openaiAdapter.name).toBe('OpenAI')
    expect(OPENAI_MODELS.map((m) => m.id)).toEqual(['gpt-4o', 'gpt-4o-mini'])
    expect(OPENAI_MODELS.find((m) => m.isDefault)?.id).toBe('gpt-4o')
  })

  it('validateApiKey pins client options, makes 1-token ping, and handles auth/rate-limit/abort cleanly', async () => {
    mockCreate.mockResolvedValueOnce(makeCompletion())
    await expect(openaiAdapter.validateApiKey('sk-openai-secret-key')).resolves.toBe(true)
    expect(mockConstructor).toHaveBeenCalledWith({
      apiKey: 'sk-openai-secret-key',
      organization: null,
      project: null,
      baseURL: OPENAI_BASE_URL,
      maxRetries: 0,
      defaultHeaders: {
        Authorization: 'Bearer sk-openai-secret-key',
        'OpenAI-Organization': null,
        'OpenAI-Project': null,
      },
    })
    expect(mockCreate).toHaveBeenCalledWith(
      { model: 'gpt-4o-mini', max_completion_tokens: 1, messages: [{ role: 'user', content: 'ping' }] },
      undefined,
    )

    mockCreate.mockResolvedValueOnce(makeCompletion())
    await expect(openaiAdapter.validateApiKey('sk-openai-secret-key', { model: 'gpt-4o' })).resolves.toBe(true)
    expect(mockCreate).toHaveBeenLastCalledWith(
      { model: 'gpt-4o', max_completion_tokens: 1, messages: [{ role: 'user', content: 'ping' }] },
      undefined,
    )

    mockCreate.mockRejectedValueOnce({ status: 401 })
    await expect(openaiAdapter.validateApiKey('sk-bad')).resolves.toBe(false)
    mockCreate.mockRejectedValueOnce({ status: 403 })
    await expect(openaiAdapter.validateApiKey('sk-forbidden')).resolves.toBe(false)
    mockCreate.mockRejectedValueOnce({ code: 'invalid_api_key' })
    await expect(openaiAdapter.validateApiKey('sk-invalid-code')).resolves.toBe(false)

    expect(await openaiAdapter.validateApiKey('   ')).toBe(false)
    expect(await openaiAdapter.validateApiKey('sk-bad\nkey')).toBe(false)
    expect(mockCreate).toHaveBeenCalledTimes(5)

    mockCreate.mockRejectedValueOnce({ status: 429, message: 'rate limit for sk-openai-secret-key' })
    await expect(openaiAdapter.validateApiKey('sk-openai-secret-key')).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ProviderError && err.code === 'RATE_LIMITED' && !err.message.includes('sk-openai-secret-key'),
    )

    const controller = new AbortController()
    controller.abort()
    await expect(
      openaiAdapter.validateApiKey('sk-openai-secret-key', { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('streams chunks in OpenAI message format, strips fences, falls back to card spec prompt, and tracks tokens & duration', async () => {
    const ticks = [2000, 2650]
    const adapter = createOpenAIAdapter({ now: () => ticks.shift() ?? 2650 })
    const received: string[] = []
    mockCreate.mockResolvedValueOnce(
      makeFakeStream(['```html\n', SAMPLE_HTML.slice(0, 40), SAMPLE_HTML.slice(40), '\n```']),
    )

    const result = await adapter.generateVisualization({
      concept: { title: 'Entropy', domain: 'physics', description: 'Measure of disorder' },
      model: 'gpt-4o',
      apiKey: 'sk-valid',
      systemPrompt: '   ',
      onChunk: (chunk) => received.push(chunk),
    })

    expect(received.join('')).toContain('<!doctype html>')
    expect(result).toEqual({
      html: SAMPLE_HTML,
      tokensUsed: 1000,
      model: 'gpt-4o-2024-08-06',
      duration: 650,
    })

    const [callBody] = mockCreate.mock.calls[0] as [
      {
        model: string
        max_completion_tokens: number
        stream: boolean
        stream_options: { include_usage: boolean }
        messages: Array<{ role: string; content: string }>
      },
    ]
    expect(callBody.model).toBe('gpt-4o')
    expect(callBody.stream).toBe(true)
    expect(callBody.stream_options).toEqual({ include_usage: true })
    expect(callBody.messages[0]?.role).toBe('system')
    expect(callBody.messages[0]?.content).toContain('docs/card-spec.md')
    expect(callBody.messages[1]?.role).toBe('user')
    expect(callBody.messages[1]?.content).toContain('<concept_data>')
  })

  it('retries transient 429/5xx with backoff & Retry-After, skips retry on insufficient_quota, and never retries mid-stream', async () => {
    const sleeps: number[] = []
    const adapter = createOpenAIAdapter({
      retry: { maxRetries: 2, baseDelayMs: 100, maxDelayMs: 2000, random: () => 0, sleep: async (ms) => { sleeps.push(ms) } },
    })
    const params = {
      concept: { title: 'Entropy', domain: 'physics', description: 'Disorder' },
      model: 'gpt-4o',
      apiKey: 'sk-valid',
      systemPrompt: 'Custom prompt',
    }

    mockCreate
      .mockRejectedValueOnce({ status: 429, headers: new Headers({ 'retry-after': '1' }) })
      .mockResolvedValueOnce(makeFakeStream([], { failAfterDeltas: { status: 500 } }))
      .mockResolvedValueOnce(makeFakeStream([SAMPLE_HTML]))

    expect((await adapter.generateVisualization(params)).html).toBe(SAMPLE_HTML)
    expect(sleeps).toEqual([1000, 100])

    mockCreate.mockReset()
    mockCreate.mockRejectedValue({ status: 429, code: 'insufficient_quota', type: 'insufficient_quota' })
    await expect(adapter.generateVisualization(params)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      statusCode: 429,
    })
    expect(mockCreate).toHaveBeenCalledTimes(1)

    mockCreate.mockReset()
    mockCreate.mockResolvedValueOnce(makeFakeStream(['<!doctype '], { failAfterDeltas: { status: 503 } }))
    await expect(adapter.generateVisualization(params)).rejects.toMatchObject({
      code: 'UPSTREAM_ERROR',
      statusCode: 502,
    })
    expect(mockCreate).toHaveBeenCalledTimes(1)
  })

  it('rejects custom baseUrl, invalid config, truncated/filtered/empty output, and browser execution', async () => {
    const params = {
      concept: { title: 'Entropy', domain: 'physics', description: 'Disorder' },
      model: 'gpt-4o',
      apiKey: 'sk-valid',
      systemPrompt: 'Prompt',
    }

    await expect(openaiAdapter.generateVisualization({ ...params, baseUrl: 'https://proxy.example/v1' })).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    await expect(openaiAdapter.generateVisualization({ ...params, apiKey: '   ' })).rejects.toMatchObject({ code: 'MISSING_API_KEY' })
    await expect(openaiAdapter.generateVisualization({ ...params, maxTokens: 0 })).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    await expect(openaiAdapter.validateApiKey('sk-valid', { model: 123 as unknown as string })).rejects.toMatchObject({ code: 'INVALID_CONFIG' })

    mockCreate.mockResolvedValueOnce(makeFakeStream(['<!doctype html><html>'], { finishReason: 'length' }))
    await expect(openaiAdapter.generateVisualization(params)).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', statusCode: 502 })

    mockCreate.mockResolvedValueOnce(makeFakeStream([], { finishReason: 'content_filter' }))
    await expect(openaiAdapter.generateVisualization(params)).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', statusCode: 502 })

    mockCreate.mockResolvedValueOnce(makeFakeStream([], { refusal: 'Cannot generate this content.' }))
    await expect(openaiAdapter.generateVisualization(params)).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', statusCode: 502 })

    mockCreate.mockResolvedValueOnce(makeFakeStream(['<!doctype html><html>'], { finishReason: null }))
    await expect(openaiAdapter.generateVisualization(params)).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', statusCode: 502 })

    mockCreate.mockResolvedValueOnce(makeFakeStream(['   ']))
    await expect(openaiAdapter.generateVisualization(params)).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', statusCode: 502 })

    // Cancellation ending stream iteration without throwing (mid-stream partial content)
    const midAbort = new AbortController()
    mockCreate.mockResolvedValueOnce(
      makeFakeStream([SAMPLE_HTML.slice(0, 40)], { finishReason: null, onAfterFinish: () => midAbort.abort() }),
    )
    await expect(
      openaiAdapter.generateVisualization({ ...params, signal: midAbort.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })

    // Cancellation occurring after a terminal finish chunk before returning
    const postFinishAbort = new AbortController()
    mockCreate.mockResolvedValueOnce(
      makeFakeStream([SAMPLE_HTML], { finishReason: 'stop', onAfterFinish: () => postFinishAbort.abort() }),
    )
    await expect(
      openaiAdapter.generateVisualization({ ...params, signal: postFinishAbort.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })

    const globalRef = globalThis as Record<string, unknown>
    globalRef.window = {}
    try {
      await expect(openaiAdapter.validateApiKey('sk-valid')).rejects.toMatchObject({ code: 'SERVER_ONLY' })
      await expect(openaiAdapter.generateVisualization(params)).rejects.toMatchObject({ code: 'SERVER_ONLY' })
    } finally {
      delete globalRef.window
    }
  })
})
