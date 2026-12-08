import { afterEach, describe, expect, it } from 'vitest'
import { mem0Scope, resolveTarget, supermemoryScope } from '../src/core/project-map.js'

const original = process.env.TEST_AUDAXIC_KEY
afterEach(() => {
  if (original === undefined) delete process.env.TEST_AUDAXIC_KEY
  else process.env.TEST_AUDAXIC_KEY = original
})

describe('scope mapping', () => {
  it('uses the Mem0 user scope by default', () => {
    expect(mem0Scope({ userId: 'alice', agentId: 'bot' })).toBe('user:alice')
    expect(mem0Scope({ userId: null, agentId: 'bot' })).toBe('agent:bot')
    expect(mem0Scope({})).toBe('default')
  })

  it('uses the SuperMemory namespace scope', () => {
    expect(supermemoryScope('user_123')).toBe('namespace:user_123')
  })

  it('resolves flat and project-mapped targets', () => {
    process.env.TEST_AUDAXIC_KEY = 'ak_test'
    expect(resolveTarget('mem0', 'user:alice', 'ak_flat', null)).toEqual({ key: 'ak_flat', label: 'user:alice' })
    expect(resolveTarget('mem0', 'user:alice', null, { mem0: { 'user:alice': 'env:TEST_AUDAXIC_KEY' } })).toEqual({
      key: 'ak_test',
      label: 'user:alice',
    })
    expect(() => resolveTarget('mem0', 'user:bob', null, { mem0: { 'user:alice': 'ak_test' } })).toThrow(/No Audaxic project mapped/)
  })
})
