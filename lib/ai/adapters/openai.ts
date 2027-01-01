import OpenAI from 'openai'
import type {
  ChatCompletion, ChatCompletionChunk, ChatCompletionCreateParamsNonStreaming, ChatCompletionCreateParamsStreaming,
} from 'openai/resources/chat/completions/completions'
import { getRetryAfterFromError, isAuthStatusError, isTransientProviderError, mapProviderApiError } from '@/lib/ai/adapters/errors'
import { createAbortError, withRetry, type RetryOptions } from '@/lib/ai/adapters/retry'
import {
  ProviderError, assertServerOnly, isValidModelId, sanitizeApiKey,
  type GenerateParams, type GenerateResult, type ModelOption, type ProviderAdapter, type ValidateApiKeyOptions,
} from '@/lib/ai/adapters/types'
import { buildCardSystemPrompt, buildCardUserPrompt, extractHtmlFromResponse } from '@/lib/ai/prompts'

export const OPENAI_PROVIDER_ID = 'openai'
export const DEFAULT_OPENAI_MAX_TOKENS = 8192
export const OPENAI_BASE_URL = 'https://api.openai.com/v1'
const VALIDATION_FALLBACK_MODEL = 'gpt-4o-mini'

export const OPENAI_MODELS: readonly ModelOption[] = [
  {
    id: 'gpt-4o',
    name: 'GPT-4o',
    description: 'High-quality visual design, interactivity, and reasoning',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    isDefault: true,
  },
  {
    id: 'gpt-4o-mini',
    name: 'GPT-4o mini',
    description: 'Fast, low-cost generation for quick iterations',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
  },
]

export interface OpenAIClientLike {
  chat: {
    completions: {
      create(body: ChatCompletionCreateParamsNonStreaming, options?: { signal?: AbortSignal }): Promise<ChatCompletion>
      create(body: ChatCompletionCreateParamsStreaming, options?: { signal?: AbortSignal }): Promise<AsyncIterable<ChatCompletionChunk>>
    }
  }
}

export interface OpenAIAdapterOptions {
  /** Custom SDK client factory (defaults to official OpenAI API with explicit apiKey only). */
  createClient?: (apiKey: string) => OpenAIClientLike
  /** Retry configuration for transient 429/5xx responses. */
  retry?: RetryOptions
  /** Monotonic clock in milliseconds (defaults to `performance.now`). */
  now?: () => number
}

function defaultCreateClient(apiKey: string): OpenAIClientLike {
  // Explicitly null org/project, pin baseURL, and override auth/routing defaultHeaders so ambient
  // OPENAI_ORG_ID / OPENAI_PROJECT_ID / OPENAI_BASE_URL / OPENAI_CUSTOM_HEADERS cannot bleed into per-user requests.
  return new OpenAI({
    apiKey,
    organization: null,
    project: null,
    baseURL: OPENAI_BASE_URL,
    maxRetries: 0,
    defaultHeaders: {
      Authorization: `Bearer ${apiKey}`,
      'OpenAI-Organization': null,
      'OpenAI-Project': null,
    },
  })
}

function computeTokensUsed(usage: ChatCompletionChunk['usage']): number {
  if (!usage) return 0
  if (typeof usage.total_tokens === 'number' && Number.isFinite(usage.total_tokens)) return usage.total_tokens
  return (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0)
}

function assertValidRequestConfig(baseUrl: unknown, modelRaw: unknown): string {
  if (baseUrl !== undefined && baseUrl !== null) {
    if (typeof baseUrl !== 'string' || baseUrl.trim().length > 0) {
      throw new ProviderError('INVALID_CONFIG', 'Provider "openai" does not accept a custom baseUrl', OPENAI_PROVIDER_ID)
    }
  }
  const model = typeof modelRaw === 'string' ? modelRaw.trim() : ''
  if (!model || !isValidModelId(model)) {
    throw new ProviderError('INVALID_CONFIG', 'Invalid model identifier for provider "openai"', OPENAI_PROVIDER_ID)
  }
  return model
}

/** Creates a `ProviderAdapter` backed by the official `openai` SDK. */
export function createOpenAIAdapter(options: OpenAIAdapterOptions = {}): ProviderAdapter {
  const createClient = options.createClient ?? defaultCreateClient
  const now = options.now ?? (() => performance.now())
  const retryDefaults = options.retry

  return {
    id: OPENAI_PROVIDER_ID,
    name: 'OpenAI',
    models: OPENAI_MODELS.map((m) => ({ ...m })),

    async validateApiKey(key: string, validateOptions?: ValidateApiKeyOptions): Promise<boolean> {
      assertServerOnly('openaiAdapter.validateApiKey')
      const optModel = validateOptions?.model
      if (optModel !== undefined && typeof optModel !== 'string') {
        throw new ProviderError('INVALID_CONFIG', 'Invalid model identifier for provider "openai"', OPENAI_PROVIDER_ID)
      }
      const model = assertValidRequestConfig(validateOptions?.baseUrl, optModel?.trim() || VALIDATION_FALLBACK_MODEL)
      if (validateOptions?.signal?.aborted) throw createAbortError(validateOptions.signal)

      let apiKey: string
      try {
        apiKey = sanitizeApiKey(key)
      } catch {
        return false
      }
      if (!apiKey) return false

      try {
        await createClient(apiKey).chat.completions.create(
          { model, max_completion_tokens: 1, messages: [{ role: 'user', content: 'ping' }] },
          validateOptions?.signal ? { signal: validateOptions.signal } : undefined,
        )
        return true
      } catch (error) {
        if (isAuthStatusError(error)) return false
        mapProviderApiError(OPENAI_PROVIDER_ID, 'OpenAI', error, validateOptions?.signal)
      }
    },

    async generateVisualization(params: GenerateParams): Promise<GenerateResult> {
      assertServerOnly('openaiAdapter.generateVisualization')
      const model = assertValidRequestConfig(params.baseUrl, params.model)
      const apiKey = sanitizeApiKey(params.apiKey)
      if (!apiKey) throw new ProviderError('MISSING_API_KEY', 'OpenAI API key is required', OPENAI_PROVIDER_ID)
      const maxTokens = params.maxTokens ?? DEFAULT_OPENAI_MAX_TOKENS
      if (!Number.isInteger(maxTokens) || maxTokens < 1) {
        throw new ProviderError('INVALID_CONFIG', 'maxTokens must be a positive integer', OPENAI_PROVIDER_ID)
      }
      if (params.signal?.aborted) throw createAbortError(params.signal)

      const systemPrompt = (params.systemPrompt ?? '').trim() || buildCardSystemPrompt()
      const userPrompt = buildCardUserPrompt(params.concept)
      const client = createClient(apiKey)
      const startedAt = now()
      let emittedChunks = false

      try {
        const { rawText, finishReason, refusal, tokensUsed, responseModel } = await withRetry(
          async () => {
            emittedChunks = false
            let streamedText = ''
            let refusalText = ''
            let lastFinishReason: string | null = null
            let lastModel = ''
            let lastUsage: ChatCompletionChunk['usage'] = null

            const stream = await client.chat.completions.create(
              {
                model,
                max_completion_tokens: maxTokens,
                stream: true,
                stream_options: { include_usage: true },
                messages: [
                  { role: 'system', content: systemPrompt },
                  { role: 'user', content: userPrompt },
                ],
              },
              params.signal ? { signal: params.signal } : undefined,
            )

            for await (const chunk of stream) {
              if (chunk.model) lastModel = chunk.model
              if (chunk.usage) lastUsage = chunk.usage
              const choice = chunk.choices?.[0]
              if (choice?.finish_reason) lastFinishReason = choice.finish_reason
              if (choice?.delta?.refusal) refusalText += choice.delta.refusal
              const delta = choice?.delta?.content
              if (typeof delta === 'string' && delta.length > 0) {
                emittedChunks = true
                streamedText += delta
                params.onChunk?.(delta)
              }
            }

            if (params.signal?.aborted) throw createAbortError(params.signal)

            return { rawText: streamedText, finishReason: lastFinishReason, refusal: refusalText, tokensUsed: computeTokensUsed(lastUsage), responseModel: lastModel }
          },
          {
            ...retryDefaults,
            signal: params.signal,
            shouldRetry: (error) =>
              emittedChunks || !isTransientProviderError(error)
                ? { retry: false }
                : { retry: true, retryAfterMs: getRetryAfterFromError(error) },
          },
        )

        if (params.signal?.aborted) throw createAbortError(params.signal)
        if (finishReason === 'length') {
          throw new ProviderError('UPSTREAM_ERROR', 'OpenAI API response was truncated at the token limit.', OPENAI_PROVIDER_ID)
        }
        if (finishReason === 'content_filter' || (refusal && !rawText.trim())) {
          throw new ProviderError('UPSTREAM_ERROR', 'OpenAI API refused or filtered the visualization request.', OPENAI_PROVIDER_ID)
        }
        if (!finishReason) {
          throw new ProviderError('UPSTREAM_ERROR', 'OpenAI API stream ended unexpectedly before completion.', OPENAI_PROVIDER_ID)
        }

        const html = extractHtmlFromResponse(rawText)
        if (!html) {
          throw new ProviderError('UPSTREAM_ERROR', 'OpenAI API returned an empty visualization.', OPENAI_PROVIDER_ID)
        }
        return { html, tokensUsed, model: responseModel || model, duration: Math.max(0, Math.round(now() - startedAt)) }
      } catch (error) {
        mapProviderApiError(OPENAI_PROVIDER_ID, 'OpenAI', error, params.signal)
      }
    },
  }
}

export const openaiAdapter: ProviderAdapter = createOpenAIAdapter()
