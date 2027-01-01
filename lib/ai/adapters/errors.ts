import { createAbortError, isAbortError, parseRetryAfterMs } from '@/lib/ai/adapters/retry'
import { ProviderError } from '@/lib/ai/adapters/types'

/**
 * Extracts a numeric HTTP status code from SDK error instances or error-like objects.
 */
export function getErrorStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('status' in error)) {
    return undefined
  }
  const status = (error as { status?: unknown }).status
  return typeof status === 'number' && Number.isFinite(status) ? status : undefined
}

function getErrorField(error: unknown, field: 'type' | 'code'): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  if ('error' in error) {
    const body = (error as { error?: unknown }).error
    if (typeof body === 'object' && body !== null) {
      if ('error' in body) {
        const nested = (body as { error?: unknown }).error
        if (typeof nested === 'object' && nested !== null && field in nested) {
          const val = (nested as Record<string, unknown>)[field]
          if (typeof val === 'string') return val
        }
      }
      if (field in body) {
        const val = (body as Record<string, unknown>)[field]
        if (typeof val === 'string') return val
      }
    }
  }
  if (field in error) {
    const val = (error as Record<string, unknown>)[field]
    if (typeof val === 'string') return val
  }
  return undefined
}

/**
 * Extracts a structured provider error type from nested or top-level SDK error payloads
 * (for example, Anthropic SSE `overloaded_error` or OpenAI `APIError.type`).
 */
export function getProviderErrorType(error: unknown): string | undefined {
  return getErrorField(error, 'type')
}

/**
 * Extracts a structured provider error code from nested or top-level SDK error payloads
 * (for example, OpenAI `invalid_api_key`, `insufficient_quota`, `rate_limit_exceeded`, `model_not_found`).
 */
export function getProviderErrorCode(error: unknown): string | undefined {
  return getErrorField(error, 'code')
}

/**
 * Case-insensitively reads a header value from a `Headers` instance or plain record.
 */
export function getHeaderValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined
  if ('get' in headers && typeof (headers as { get?: unknown }).get === 'function') {
    const value: unknown = (headers as { get: (key: string) => unknown }).get(name)
    return typeof value === 'string' ? value : undefined
  }
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() !== target) continue
    if (typeof value === 'string') return value
    if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  }
  return undefined
}

/**
 * Extracts a retry delay in milliseconds from `retry-after-ms` or `retry-after` error headers.
 */
export function getRetryAfterFromError(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('headers' in error)) {
    return undefined
  }
  const headers = (error as { headers?: unknown }).headers
  const rawMs = getHeaderValue(headers, 'retry-after-ms')?.trim()
  if (rawMs && /^\d+(?:\.\d+)?$/.test(rawMs)) {
    const ms = Math.round(Number(rawMs))
    if (Number.isFinite(ms) && ms >= 0) return ms
  }
  return parseRetryAfterMs(getHeaderValue(headers, 'retry-after'))
}

/**
 * Returns true if the error indicates exhausted account billing/quota (HTTP 429 `insufficient_quota`),
 * which should surface as `RATE_LIMITED` without wasting backoff retries.
 */
export function isQuotaExhaustedError(error: unknown): boolean {
  return getProviderErrorType(error) === 'insufficient_quota' || getProviderErrorCode(error) === 'insufficient_quota'
}

/**
 * Returns true if the error represents an HTTP 401/403 or provider auth error payload.
 */
export function isAuthStatusError(error: unknown): boolean {
  const status = getErrorStatus(error)
  if (status === 401 || status === 403) return true
  const type = getProviderErrorType(error)
  if (type === 'authentication_error' || type === 'permission_error') return true
  const code = getProviderErrorCode(error)
  return code === 'invalid_api_key' || code === 'account_deactivated'
}

/**
 * Returns true if the error represents a rate-limit, overload, or quota condition
 * (HTTP 429/529 or provider `rate_limit_error` / `overloaded_error` / `rate_limit_exceeded` / `insufficient_quota`).
 */
export function isRateLimitStatusError(error: unknown): boolean {
  const status = getErrorStatus(error)
  if (status === 429 || status === 529) return true
  const type = getProviderErrorType(error)
  if (type === 'rate_limit_error' || type === 'overloaded_error' || type === 'insufficient_quota') return true
  const code = getProviderErrorCode(error)
  return code === 'rate_limit_exceeded' || code === 'insufficient_quota'
}

/**
 * Returns true if the error is a transient pre-stream failure safe to retry
 * (rate limits except exhausted quota, 5xx server errors, SSE `api_error`/`server_error`, or SDK connection/timeout errors).
 */
export function isTransientProviderError(error: unknown): boolean {
  if (isQuotaExhaustedError(error)) return false
  if (isRateLimitStatusError(error)) return true
  const status = getErrorStatus(error)
  if (status !== undefined && status >= 500 && status < 600) return true
  const type = getProviderErrorType(error)
  if (type === 'api_error' || type === 'server_error') return true
  if (error instanceof Error) {
    const names = [error.name, error.constructor?.name]
    if (names.includes('APIConnectionError') || names.includes('APIConnectionTimeoutError')) {
      return true
    }
  }
  return false
}

/**
 * Maps an upstream provider SDK error to a sanitized `ProviderError` without leaking secrets
 * or raw stack/header internals. Propagates abort errors and existing `ProviderError`s unchanged.
 */
export function mapProviderApiError(
  providerId: string,
  providerLabel: string,
  error: unknown,
  signal?: AbortSignal,
): never {
  if (signal?.aborted) {
    throw createAbortError(signal)
  }
  if (isAbortError(error)) {
    throw error
  }
  if (error instanceof ProviderError) {
    throw error
  }

  const status = getErrorStatus(error)
  const errorType = getProviderErrorType(error)
  const errorCode = getProviderErrorCode(error)
  if (isAuthStatusError(error)) {
    throw new ProviderError(
      'AUTH_FAILED',
      `${providerLabel} API authentication failed. Check your API key.`,
      providerId,
    )
  }
  if (isRateLimitStatusError(error)) {
    const message = isQuotaExhaustedError(error)
      ? `${providerLabel} API quota exceeded. Check your plan and billing details.`
      : status === 529 || errorType === 'overloaded_error'
        ? `${providerLabel} API is temporarily overloaded. Please try again shortly.`
        : `${providerLabel} API rate limit exceeded. Please try again shortly.`
    throw new ProviderError('RATE_LIMITED', message, providerId)
  }
  if (status === 404 || errorType === 'not_found_error' || errorCode === 'model_not_found') {
    throw new ProviderError(
      'INVALID_CONFIG',
      `Requested ${providerLabel} model was not found.`,
      providerId,
    )
  }
  if (status === 400 || status === 422 || errorType === 'invalid_request_error') {
    throw new ProviderError(
      'INVALID_CONFIG',
      `${providerLabel} API rejected the request configuration.`,
      providerId,
    )
  }

  throw new ProviderError('UPSTREAM_ERROR', `${providerLabel} API request failed.`, providerId)
}
