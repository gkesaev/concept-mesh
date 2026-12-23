import type { EdgeRelationship } from '@/types/concept'

export const MAX_SLUG_LENGTH = 100
export const MAX_TITLE_LENGTH = 200
export const MAX_DOMAIN_LENGTH = 100
export const MAX_DESCRIPTION_LENGTH = 2000
export const MAX_REASON_LENGTH = 1000
export const MAX_SEARCH_QUERY_LENGTH = 200

export const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/

export const VALID_RELATIONSHIPS: readonly EdgeRelationship[] = [
  'related',
  'prerequisite',
  'application',
  'contrast',
  'analogy',
]

const CREATE_CONCEPT_KEYS = new Set(['slug', 'title', 'domain', 'description'])
const UPDATE_CONCEPT_KEYS = new Set(['title', 'domain', 'description'])
const CREATE_CONNECTION_KEYS = new Set(['sourceSlug', 'targetSlug', 'relationship', 'reason', 'aiGenerated'])

const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/

export function isValidSlug(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_SLUG_LENGTH && SLUG_REGEX.test(value)
}

/**
 * Validates identifiers addressing existing concept rows so legacy non-kebab
 * slugs (e.g. "Quantum_Physics") remain addressable while rejecting empty,
 * overlong, control-character, or path-traversal values.
 */
export function isValidConceptId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.length === 0 || value.length > MAX_SLUG_LENGTH) return false
  if (CONTROL_CHAR_REGEX.test(value)) return false
  if (value.includes('..') || value.includes('/') || value.includes('\\')) return false
  return value.trim().length > 0
}

export function isRelationship(value: unknown): value is EdgeRelationship {
  return typeof value === 'string' && (VALID_RELATIONSHIPS as readonly string[]).includes(value)
}

type ValidationResult<T> = { ok: true; data: T } | { ok: false; error: string }

function unknownKeysError(obj: Record<string, unknown>, allowed: ReadonlySet<string>): string | null {
  const unknown = Object.keys(obj).filter((k) => !allowed.has(k))
  return unknown.length === 0 ? null : `Unexpected field(s): ${unknown.join(', ')}`
}

function validateRequiredString(
  value: unknown,
  field: string,
  maxLength: number,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof value !== 'string') return { ok: false, error: `${field} must be a string` }
  const trimmed = value.trim()
  if (trimmed.length === 0) return { ok: false, error: `${field} must be a non-empty string` }
  if (trimmed.length > maxLength) {
    return { ok: false, error: `${field} must be at most ${maxLength} characters` }
  }
  return { ok: true, value: trimmed }
}

export interface CreateConceptInput {
  slug: string
  title: string
  domain: string
  description: string
}

export function validateCreateConcept(body: Record<string, unknown>): ValidationResult<CreateConceptInput> {
  const unexpected = unknownKeysError(body, CREATE_CONCEPT_KEYS)
  if (unexpected) return { ok: false, error: unexpected }
  if (!isValidSlug(body.slug)) {
    return { ok: false, error: `slug must be 1-${MAX_SLUG_LENGTH} lowercase alphanumeric characters or hyphens` }
  }

  const title = validateRequiredString(body.title, 'title', MAX_TITLE_LENGTH)
  if (!title.ok) return title
  const domain = validateRequiredString(body.domain, 'domain', MAX_DOMAIN_LENGTH)
  if (!domain.ok) return domain
  const description = validateRequiredString(body.description, 'description', MAX_DESCRIPTION_LENGTH)
  if (!description.ok) return description

  return {
    ok: true,
    data: { slug: body.slug, title: title.value, domain: domain.value, description: description.value },
  }
}

export interface UpdateConceptInput {
  title?: string
  domain?: string
  description?: string
}

export function validateUpdateConcept(body: Record<string, unknown>): ValidationResult<UpdateConceptInput> {
  const unexpected = unknownKeysError(body, UPDATE_CONCEPT_KEYS)
  if (unexpected) return { ok: false, error: unexpected }

  const data: UpdateConceptInput = {}
  if (body.title !== undefined) {
    const title = validateRequiredString(body.title, 'title', MAX_TITLE_LENGTH)
    if (!title.ok) return title
    data.title = title.value
  }
  if (body.domain !== undefined) {
    const domain = validateRequiredString(body.domain, 'domain', MAX_DOMAIN_LENGTH)
    if (!domain.ok) return domain
    data.domain = domain.value
  }
  if (body.description !== undefined) {
    const description = validateRequiredString(body.description, 'description', MAX_DESCRIPTION_LENGTH)
    if (!description.ok) return description
    data.description = description.value
  }

  if (Object.keys(data).length === 0) {
    return { ok: false, error: 'At least one of title, domain, or description must be provided' }
  }
  return { ok: true, data }
}

export interface CreateConnectionInput {
  sourceSlug: string
  targetSlug: string
  relationship: EdgeRelationship
  reason: string | null
  aiGenerated: boolean
}

export function validateCreateConnection(body: Record<string, unknown>): ValidationResult<CreateConnectionInput> {
  const unexpected = unknownKeysError(body, CREATE_CONNECTION_KEYS)
  if (unexpected) return { ok: false, error: unexpected }

  if (!isValidConceptId(body.sourceSlug)) {
    return { ok: false, error: `sourceSlug must be a valid 1-${MAX_SLUG_LENGTH} character concept identifier` }
  }
  if (!isValidConceptId(body.targetSlug)) {
    return { ok: false, error: `targetSlug must be a valid 1-${MAX_SLUG_LENGTH} character concept identifier` }
  }
  if (body.sourceSlug === body.targetSlug) {
    return { ok: false, error: 'sourceSlug and targetSlug must be different' }
  }

  let relationship: EdgeRelationship = 'related'
  if (body.relationship !== undefined && body.relationship !== null) {
    if (!isRelationship(body.relationship)) {
      return { ok: false, error: `relationship must be one of: ${VALID_RELATIONSHIPS.join(', ')}` }
    }
    relationship = body.relationship
  }

  let reason: string | null = null
  if (body.reason !== undefined && body.reason !== null) {
    if (typeof body.reason !== 'string') return { ok: false, error: 'reason must be a string or null' }
    const trimmed = body.reason.trim()
    if (trimmed.length > MAX_REASON_LENGTH) {
      return { ok: false, error: `reason must be at most ${MAX_REASON_LENGTH} characters` }
    }
    reason = trimmed.length > 0 ? trimmed : null
  }

  let aiGenerated = false
  if (body.aiGenerated !== undefined) {
    if (typeof body.aiGenerated !== 'boolean') return { ok: false, error: 'aiGenerated must be a boolean' }
    aiGenerated = body.aiGenerated
  }

  return {
    ok: true,
    data: { sourceSlug: body.sourceSlug, targetSlug: body.targetSlug, relationship, reason, aiGenerated },
  }
}
