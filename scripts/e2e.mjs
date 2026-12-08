import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'

const run = promisify(execFile)
const root = process.cwd()
const stateDir = mkdtempSync(path.join(os.tmpdir(), 'audaxic-migrate-e2e-'))
const stored = new Map()
let nextId = 1

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const send = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  if (req.method === 'GET' && url.pathname === '/list') {
    const limit = Number(url.searchParams.get('limit') || 100)
    const offset = Number(url.searchParams.get('offset') || 0)
    return send(200, { memories: [...stored.values()].slice(offset, offset + limit) })
  }
  if (req.method === 'POST' && url.pathname === '/import') {
    const chunks = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const results = body.memories.map((memory) => {
      const existing = [...stored.values()].find((row) => row.metadata.import_key === memory.import_key)
      if (existing) return { import_key: memory.import_key, source_id: memory.source_id, id: existing.id, status: 'skipped' }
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
    return send(200, { success: stored.delete(id), deleted_count: 1 })
  }
  return send(404, { error: 'not found' })
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
assert(address && typeof address !== 'string')
const baseUrl = `http://127.0.0.1:${address.port}`

const cli = path.join(root, 'dist', 'cli.js')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const version = await run(process.execPath, [cli, '--version'], { cwd: root })
assert.equal(version.stdout.trim(), pkg.version)

const common = [
  cli,
  'mem0',
  '--file', path.join(root, 'tests', 'fixtures', 'mem0-export.json'),
  '--audaxic-key', 'ak_test',
  '--audaxic-base-url', baseUrl,
  '--state-dir', stateDir,
]

try {
  const dry = await run(process.execPath, [...common, '--json'], { cwd: root })
  const drySummary = JSON.parse(dry.stdout)
  assert.equal(drySummary.imported, 0)
  assert.equal(stored.size, 0)

  const first = await run(process.execPath, [...common, '--apply', '--json'], { cwd: root })
  const firstSummary = JSON.parse(first.stdout)
  assert.equal(firstSummary.imported, 2)
  assert.equal(stored.size, 2)

  const second = await run(process.execPath, [...common, '--apply', '--json'], { cwd: root })
  const secondSummary = JSON.parse(second.stdout)
  assert.equal(secondSummary.imported, 0)
  assert.equal(secondSummary.skipped, 2)

  const runDir = path.join(stateDir, firstSummary.runId)
  const verified = await run(process.execPath, [
    cli, 'verify', '--run', runDir, '--audaxic-key', 'ak_test', '--audaxic-base-url', baseUrl, '--json',
  ], { cwd: root })
  assert.equal(JSON.parse(verified.stdout).missing.length, 0)

  const rolled = await run(process.execPath, [
    cli, 'rollback', '--run', runDir, '--audaxic-key', 'ak_test', '--audaxic-base-url', baseUrl, '--confirm', '--json',
  ], { cwd: root })
  assert.equal(JSON.parse(rolled.stdout).deleted, 2)
  assert.equal(stored.size, 0)

  console.log('CLI e2e passed: dry run, apply, rerun skip, verify, rollback')
} finally {
  server.close()
  rmSync(stateDir, { recursive: true, force: true })
}
