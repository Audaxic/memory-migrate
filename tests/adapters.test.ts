import { describe, expect, it } from 'vitest'
import { readMem0File } from '../src/adapters/mem0.js'
import { readSuperMemoryFile } from '../src/adapters/supermemory.js'

describe('source file adapters', () => {
  it('normalizes Mem0 export records', () => {
    const records = readMem0File('tests/fixtures/mem0-export.json')
    expect(records).toHaveLength(2)
    expect(records[0].text).toBe('User prefers Rust for systems work.')
    expect(records[0].scope.user_id).toBe('alice')
    expect(records[0].metadata.import_source).toBe('mem0')
    expect(records[0].metadata.topic).toBe('languages')
    expect(records[0].importKey).toBeTruthy()
  })

  it('normalizes SuperMemory exports and skips forgotten memories', () => {
    const records = readSuperMemoryFile('tests/fixtures/supermemory-export.json')
    expect(records).toHaveLength(1)
    expect(records[0].text).toBe('User prefers dark mode.')
    expect(records[0].scope.namespace).toBe('user_123')
    expect(records[0].metadata.import_source).toBe('supermemory')
    expect(records[0].metadata.supermemory_version).toBe(2)
  })
})
