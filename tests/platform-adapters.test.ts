import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fetchMem0Platform } from '../src/adapters/mem0.js'
import { fetchSuperMemory } from '../src/adapters/supermemory.js'

let server: Server
let baseUrl = ''

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const send = (body: unknown) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (url.pathname === '/v1/entities/') {
      return send({ results: [{ type: 'user', name: 'alice' }], next: null })
    }
    if (url.pathname === '/v3/memories/') {
      return send({
        count: 1,
        next: null,
        results: [{
          id: 'm1',
          memory: 'User prefers dark mode.',
          metadata: { topic: 'ui' },
          categories: ['preferences'],
          created_at: '2026-01-15T10:30:00Z',
          updated_at: '2026-01-16T10:30:00Z',
          user_id: 'alice',
          agent_id: 'bot',
          session_id: 'run-1',
        }],
      })
    }
    if (url.pathname === '/namespaces') {
      return send({ namespaces: [{ namespace: 'user_123' }], pagination: { totalPages: 1 } })
    }
    if (url.pathname === '/ns/user_123/list/memories') {
      return send({
        memories: [{
          id: 'sm1',
          memory: 'User prefers TypeScript.',
          metadata: { source: 'chat' },
          isStatic: false,
          isInference: true,
          isLatest: true,
          isForgotten: false,
          version: 3,
          system: { createdAt: '2026-01-15T10:00:00Z', updatedAt: '2026-02-01T09:30:00Z' },
        }, {
          id: 'sm2',
          memory: 'Forgotten.',
          isForgotten: true,
          isLatest: true,
          version: 1,
          system: { createdAt: '2026-01-01T00:00:00Z' },
        }],
        pagination: { totalPages: 1 },
      })
    }
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no address')
  baseUrl = `http://127.0.0.1:${address.port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('platform adapters', () => {
  it('fetches Mem0 platform memories with entity fallback and run normalization', async () => {
    const records = await fetchMem0Platform({ apiKey: 'mem0-key', baseUrl })
    expect(records).toHaveLength(1)
    expect(records[0].text).toBe('User prefers dark mode.')
    expect(records[0].scope.user_id).toBe('alice')
    expect(records[0].scope.run_id).toBe('run-1')
    expect(records[0].metadata.mem0_categories).toEqual(['preferences'])
  })

  it('fetches latest SuperMemory memories and skips forgotten records', async () => {
    const records = await fetchSuperMemory({ apiKey: 'sm-key', baseUrl })
    expect(records).toHaveLength(1)
    expect(records[0].text).toBe('User prefers TypeScript.')
    expect(records[0].scope.namespace).toBe('user_123')
    expect(records[0].metadata.supermemory_version).toBe(3)
  })
})
