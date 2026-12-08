import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { executeMigration, rollbackRun, verifyRun } from '../src/core/migrate.js'
import { readMem0File } from '../src/adapters/mem0.js'
import { AudaxicClient } from '../src/audaxic/client.js'

interface StoredMemory {
  id: string
  memory: string
  metadata: Record<string, unknown>
}

let server: Server
let baseUrl = ''
let nextId = 1
let importedCalls = 0
const stored = new Map<string, StoredMemory>()

function readBody(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    if (req.method === 'GET' && url.pathname === '/list') {
      const limit = Number(url.searchParams.get('limit') || 100)
      const offset = Number(url.searchParams.get('offset') || 0)
      const all = [...stored.values()]
      return send(200, { memories: all.slice(offset, offset + limit) })
    }

    if (req.method === 'POST' && url.pathname === '/import') {
      importedCalls++
      const body = JSON.parse(await readBody(req)) as {
        dry_run?: boolean
        memories: Array<{ text: string; metadata: Record<string, unknown>; import_key: string; source_id: string }>
      }
      if (body.dry_run) {
        return send(200, {
          imported: 0,
          skipped: 0,
          changed: 0,
          failed: 0,
          results: body.memories.map((memory) => ({ import_key: memory.import_key, id: null, status: 'dry_run' })),
        })
      }
      const results = body.memories.map((memory) => {
        const existing = [...stored.values()].find((row) => row.metadata.import_key === memory.import_key)
        if (existing) {
          return { import_key: memory.import_key, source_id: memory.source_id, id: existing.id, status: 'skipped' }
        }
        const id = `dest_${nextId++}`
        stored.set(id, { id, memory: memory.text, metadata: memory.metadata })
        return { import_key: memory.import_key, source_id: memory.source_id, id, status: 'imported' }
      })
      return send(200, {
        imported: results.filter((row) => row.status === 'imported').length,
        skipped: results.filter((row) => row.status === 'skipped').length,
        changed: 0,
        failed: 0,
        results,
      })
    }

    if (req.method === 'DELETE' && url.pathname.startsWith('/delete/')) {
      const id = decodeURIComponent(url.pathname.slice('/delete/'.length))
      const existed = stored.delete(id)
      return send(200, { success: existed, deleted_count: existed ? 1 : 0 })
    }

    return send(404, { error: 'not found' })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no server address')
  baseUrl = `http://127.0.0.1:${address.port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('import retries', () => {
  it('does not retry a failed import request', async () => {
    let calls = 0
    const failing = createServer((_req, res) => {
      calls++
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'server error' }))
    })
    await new Promise<void>((resolve) => failing.listen(0, '127.0.0.1', () => resolve()))
    const address = failing.address()
    if (!address || typeof address === 'string') throw new Error('no server address')
    try {
      const client = new AudaxicClient({
        apiKey: 'ak_test',
        baseUrl: `http://127.0.0.1:${address.port}`,
      })
      await expect(client.importMemories('mem0', 'batch', [])).rejects.toThrow()
      expect(calls).toBe(1)
    } finally {
      await new Promise<void>((resolve) => failing.close(() => resolve()))
    }
  })
})

describe('migration lifecycle', () => {
  it('dry-runs without writing, applies, skips on rerun, verifies, and rolls back', async () => {
    const stateDir = mkdtempSync(path.join(os.tmpdir(), 'audaxic-migrate-test-'))
    const records = readMem0File('tests/fixtures/mem0-export.json')
    try {
      const dry = await executeMigration({
        source: 'mem0',
        records,
        singleKey: 'ak_test',
        projectMap: null,
        apply: false,
        stateDir,
        audaxicBaseUrl: baseUrl,
      })
      expect(dry.summary.imported).toBe(0)
      expect(dry.summary.failed).toBe(0)
      expect(importedCalls).toBe(0)
      expect(stored.size).toBe(0)

      const applied = await executeMigration({
        source: 'mem0',
        records,
        singleKey: 'ak_test',
        projectMap: null,
        apply: true,
        stateDir,
        audaxicBaseUrl: baseUrl,
        batchSize: 1,
      })
      expect(applied.summary.imported).toBe(2)
      expect(applied.summary.failed).toBe(0)
      expect(stored.size).toBe(2)

      const rerun = await executeMigration({
        source: 'mem0',
        records,
        singleKey: 'ak_test',
        projectMap: null,
        apply: true,
        stateDir,
        audaxicBaseUrl: baseUrl,
      })
      expect(rerun.summary.imported).toBe(0)
      expect(rerun.summary.skipped).toBe(2)

      const verified = await verifyRun(applied.store.dir, 'mem0', 'ak_test', null, baseUrl)
      expect(verified.checked).toBe(2)
      expect(verified.missing).toEqual([])

      const rolledBack = await rollbackRun(applied.store.dir, 'mem0', 'ak_test', null, baseUrl)
      expect(rolledBack.deleted).toBe(2)
      expect(rolledBack.errors).toEqual([])
      expect(stored.size).toBe(0)
    } finally {
      rmSync(stateDir, { recursive: true, force: true })
    }
  })
})
