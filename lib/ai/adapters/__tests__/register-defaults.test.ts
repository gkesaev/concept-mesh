import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { anthropicAdapter } from '@/lib/ai/adapters/anthropic'
import { openaiAdapter } from '@/lib/ai/adapters/openai'
import { ensureDefaultProvidersRegistered } from '@/lib/ai/adapters/register-defaults'
import { clearProviders, getProvider, hasProvider, registerProvider } from '@/lib/ai/adapters/registry'
import { ProviderError, type ProviderAdapter } from '@/lib/ai/adapters/types'
import { resolveProvider } from '@/lib/ai/resolve-provider'

describe('ensureDefaultProvidersRegistered and resolveProvider integration', () => {
  beforeEach(() => clearProviders())
  afterEach(() => clearProviders())

  it('registers Anthropic and OpenAI adapters idempotently and resolves via resolveProvider', async () => {
    expect(hasProvider('anthropic')).toBe(false)
    expect(hasProvider('openai')).toBe(false)

    ensureDefaultProvidersRegistered()
    ensureDefaultProvidersRegistered()
    expect(hasProvider('anthropic')).toBe(true)
    expect(hasProvider('openai')).toBe(true)
    expect(getProvider('anthropic')).toBe(anthropicAdapter)
    expect(getProvider('openai')).toBe(openaiAdapter)

    const resolved = await resolveProvider({
      env: { NODE_ENV: 'test', ANTHROPIC_API_KEY: 'sk-ant-env-key' },
    })
    expect(resolved.adapter).toBe(anthropicAdapter)
    expect(resolved.providerId).toBe('anthropic')
    expect(resolved.model).toBe('claude-sonnet-4-20250514')
    expect(resolved.source).toBe('env-anthropic')

    const withEnvModel = await resolveProvider({
      env: {
        NODE_ENV: 'test',
        ANTHROPIC_API_KEY: 'sk-ant-env-key',
        ANTHROPIC_MODEL: 'claude-haiku-4-5-20251001',
      },
    })
    expect(withEnvModel.model).toBe('claude-haiku-4-5-20251001')

    const openaiResolved = await resolveProvider({
      env: {
        NODE_ENV: 'test',
        DEFAULT_PROVIDER: 'openai',
        DEFAULT_API_KEY: 'sk-openai-env-key',
      },
    })
    expect(openaiResolved.adapter).toBe(openaiAdapter)
    expect(openaiResolved.providerId).toBe('openai')
    expect(openaiResolved.model).toBe('gpt-4o')
    expect(openaiResolved.source).toBe('env-default')

    const openaiRequest = await resolveProvider({
      requestConfig: { providerId: 'openai', apiKey: 'sk-openai-req', model: 'gpt-4o-mini' },
      env: { NODE_ENV: 'test' },
    })
    expect(openaiRequest.adapter).toBe(openaiAdapter)
    expect(openaiRequest.model).toBe('gpt-4o-mini')
    expect(openaiRequest.source).toBe('request')
  })

  it('preserves an existing custom registration and blocks browser execution', () => {
    const custom: ProviderAdapter = { ...anthropicAdapter, name: 'Custom Override' }
    registerProvider(custom)
    ensureDefaultProvidersRegistered()
    expect(getProvider('anthropic').name).toBe('Custom Override')
    expect(getProvider('openai')).toBe(openaiAdapter)

    const globalRef = globalThis as Record<string, unknown>
    globalRef.window = {}
    try {
      expect(() => ensureDefaultProvidersRegistered()).toThrowError(ProviderError)
    } finally {
      delete globalRef.window
    }
  })
})
