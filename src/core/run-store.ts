import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ManifestEntry, RunSummary, SourceMemory, SourceName } from '../types.js'
import { safeRunId } from './hash.js'

export class RunStore {
  readonly dir: string
  readonly snapshotPath: string
  readonly manifestPath: string
  readonly summaryPath: string

  constructor(dir: string) {
    this.dir = dir
    this.snapshotPath = path.join(dir, 'snapshot.jsonl')
    this.manifestPath = path.join(dir, 'manifest.jsonl')
    this.summaryPath = path.join(dir, 'summary.json')
  }

  static create(stateDir: string, source: SourceName): RunStore {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const suffix = Math.random().toString(36).slice(2, 8)
    const dir = path.join(stateDir, `${safeRunId(stamp)}-${source}-${suffix}`)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    try { chmodSync(dir, 0o700) } catch { /* Windows */ }
    return new RunStore(dir)
  }

  static open(dir: string): RunStore {
    if (!existsSync(dir)) throw new Error(`Run directory not found: ${dir}`)
    return new RunStore(dir)
  }

  writeSnapshot(records: SourceMemory[]): void {
    const lines = records.map((record) => JSON.stringify(record)).join('\n')
    writeFileSync(this.snapshotPath, lines ? `${lines}\n` : '', { encoding: 'utf8', mode: 0o600 })
    try { chmodSync(this.snapshotPath, 0o600) } catch { /* Windows */ }
  }

  readSnapshot(): SourceMemory[] {
    if (!existsSync(this.snapshotPath)) throw new Error(`Snapshot not found: ${this.snapshotPath}`)
    return readFileSync(this.snapshotPath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as SourceMemory)
  }

  appendManifest(entries: ManifestEntry[]): void {
    if (!entries.length) return
    const body = entries.map((entry) => JSON.stringify(entry)).join('\n')
    appendFileSync(this.manifestPath, `${body}\n`, { encoding: 'utf8', mode: 0o600 })
    try { chmodSync(this.manifestPath, 0o600) } catch { /* Windows */ }
  }

  readManifest(): ManifestEntry[] {
    if (!existsSync(this.manifestPath)) return []
    return readFileSync(this.manifestPath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as ManifestEntry)
  }

  writeSummary(summary: RunSummary): void {
    writeFileSync(this.summaryPath, `${JSON.stringify(summary, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  }
}
