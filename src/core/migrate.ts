import path from 'node:path'
import type {
  ImportMemoryPayload,
  ManifestEntry,
  ProjectMapFile,
  RunSummary,
  SourceMemory,
  SourceName,
} from '../types.js'
import { AudaxicClient } from '../audaxic/client.js'
import { RunStore } from './run-store.js'
import { mem0Scope, resolveTarget, supermemoryScope } from './project-map.js'
import { textHash } from './hash.js'

export interface MigrationOptions {
  source: SourceName
  records: SourceMemory[]
  singleKey: string | null
  projectMap: ProjectMapFile | null
  apply: boolean
  stateDir: string
  audaxicBaseUrl?: string
  batchSize?: number
  concurrency?: number
  resumeDir?: string
}

export interface MigrationOutcome {
  store: RunStore
  summary: RunSummary
  errors: string[]
}

function scopeForRecord(record: SourceMemory): string {
  if (record.source === 'mem0') {
    return mem0Scope({
      userId: record.scope.user_id,
      agentId: record.scope.agent_id,
      appId: record.scope.app_id,
      runId: record.scope.run_id,
    })
  }
  return supermemoryScope(record.scope.namespace ?? null)
}

function payloadFor(record: SourceMemory): ImportMemoryPayload {
  return {
    text: record.text,
    metadata: record.metadata,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    import_key: record.importKey,
    source_id: record.sourceId,
  }
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

function targetFor(record: SourceMemory, options: MigrationOptions) {
  const scope = scopeForRecord(record)
  const target = resolveTarget(options.source, scope, options.singleKey, options.projectMap)
  return {
    scope,
    target: options.singleKey ? { key: target.key, label: 'default' } : target,
  }
}

export async function executeMigration(options: MigrationOptions): Promise<MigrationOutcome> {
  const errors: string[] = []
  const valid: SourceMemory[] = []
  const invalid: Array<{ record: SourceMemory; error: string }> = []

  for (const record of options.records) {
    if (record.text.length > 15_000) {
      invalid.push({ record, error: `text is ${record.text.length} chars; maximum is 15,000` })
      continue
    }
    if (JSON.stringify(record.metadata).length > 10_000) {
      invalid.push({ record, error: 'metadata exceeds 10,000 characters as JSON' })
      continue
    }
    valid.push(record)
  }

  const store = options.resumeDir ? RunStore.open(options.resumeDir) : RunStore.create(options.stateDir, options.source)
  if (!options.resumeDir) store.writeSnapshot(valid)

  const dryRun = !options.apply
  const byScope: Record<string, number> = {}
  const byProject: Record<string, number> = {}
  const groups = new Map<string, { key: string; label: string; records: SourceMemory[] }>()

  for (const record of valid) {
    const { scope, target } = targetFor(record, options)
    byScope[scope] = (byScope[scope] || 0) + 1
    byProject[target.label] = (byProject[target.label] || 0) + 1
    const groupKey = `${target.label}\0${target.key}`
    if (!groups.has(groupKey)) groups.set(groupKey, { key: target.key, label: target.label, records: [] })
    groups.get(groupKey)!.records.push(record)
  }

  let imported = 0
  let skipped = 0
  let changed = 0
  let failed = invalid.length
  const startedAt = new Date().toISOString()
  const manifest: ManifestEntry[] = []
  const batchId = path.basename(store.dir)

  for (const failure of invalid) {
    manifest.push({
      importKey: failure.record.importKey,
      sourceId: failure.record.sourceId,
      source: failure.record.source,
      scopeLabel: scopeForRecord(failure.record),
      projectLabel: scopeForRecord(failure.record),
      status: 'failed',
      destinationId: null,
      error: failure.error,
      updatedAt: new Date().toISOString(),
    })
  }

  if (dryRun) {
    for (const group of groups.values()) {
      for (const record of group.records) {
        manifest.push({
          importKey: record.importKey,
          sourceId: record.sourceId,
          source: record.source,
          scopeLabel: scopeForRecord(record),
          projectLabel: group.label,
          status: 'dry_run',
          destinationId: null,
          error: null,
          updatedAt: new Date().toISOString(),
        })
      }
    }
    store.appendManifest(manifest)
    const summary: RunSummary = {
      runId: batchId,
      source: options.source,
      mode: 'dry-run',
      startedAt,
      finishedAt: new Date().toISOString(),
      fetched: options.records.length,
      unique: options.records.length,
      selected: valid.length,
      imported: 0,
      skipped: 0,
      changed: 0,
      failed: invalid.length,
      byScope,
      byProject,
    }
    store.writeSummary(summary)
    return { store, summary, errors }
  }

  for (const group of groups.values()) {
    const client = new AudaxicClient({ apiKey: group.key, baseUrl: options.audaxicBaseUrl })
    let existing = new Map<string, { id: string; importHash: string | null }>()
    try {
      const rows = await client.listAllMemories()
      existing = new Map(rows.map((row) => [row.importKey, { id: row.id, importHash: row.importHash }]))
    } catch (error) {
      errors.push(`Could not read existing memories for ${group.label}: ${error instanceof Error ? error.message : String(error)}`)
      for (const record of group.records) {
        manifest.push({
          importKey: record.importKey,
          sourceId: record.sourceId,
          source: record.source,
          scopeLabel: group.label,
          projectLabel: group.label,
          status: 'failed',
          destinationId: null,
          error: 'Could not read destination catalog; refusing to write without idempotency check',
          updatedAt: new Date().toISOString(),
        })
        failed++
      }
      store.appendManifest(manifest)
      manifest.length = 0
      continue
    }

    const fresh: SourceMemory[] = []
    for (const record of group.records) {
      const previous = existing.get(record.importKey)
      if (previous) {
        if (previous.importHash === record.sourceHash) {
          skipped++
          manifest.push({
            importKey: record.importKey,
            sourceId: record.sourceId,
            source: record.source,
            scopeLabel: group.label,
            projectLabel: group.label,
            status: 'skipped',
            destinationId: previous.id,
            error: null,
            updatedAt: new Date().toISOString(),
          })
        } else {
          changed++
          manifest.push({
            importKey: record.importKey,
            sourceId: record.sourceId,
            source: record.source,
            scopeLabel: group.label,
            projectLabel: group.label,
            status: 'changed',
            destinationId: previous.id,
            error: 'Destination already has this import key with different content; skipped',
            updatedAt: new Date().toISOString(),
          })
        }
        continue
      }
      fresh.push(record)
    }

    for (const batch of chunk(fresh, options.batchSize ?? 50)) {
      try {
        const response = await client.importMemories(options.source, batchId, batch.map(payloadFor))
        const byKey = new Map((response.results || []).map((item) => [item.import_key || '', item]))
        for (const record of batch) {
          const result = byKey.get(record.importKey)
          if (!result) {
            failed++
            manifest.push({
              importKey: record.importKey,
              sourceId: record.sourceId,
              source: record.source,
              scopeLabel: group.label,
              projectLabel: group.label,
              status: 'failed',
              destinationId: null,
              error: 'Destination response did not include this import key',
              updatedAt: new Date().toISOString(),
            })
            continue
          }
          if (result.status === 'imported') imported++
          else if (result.status === 'skipped') skipped++
          else if (result.status === 'changed') changed++
          else failed++
          manifest.push({
            importKey: record.importKey,
            sourceId: record.sourceId,
            source: record.source,
            scopeLabel: group.label,
            projectLabel: group.label,
            status: result.status,
            destinationId: result.id ?? null,
            error: result.error ?? null,
            updatedAt: new Date().toISOString(),
          })
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        errors.push(`Import failed for ${group.label}: ${message}`)
        for (const record of batch) {
          failed++
          manifest.push({
            importKey: record.importKey,
            sourceId: record.sourceId,
            source: record.source,
            scopeLabel: group.label,
            projectLabel: group.label,
            status: 'failed',
            destinationId: null,
            error: message.slice(0, 500),
            updatedAt: new Date().toISOString(),
          })
        }
      }
      store.appendManifest(manifest)
      manifest.length = 0
    }
  }

  const summary: RunSummary = {
    runId: batchId,
    source: options.source,
    mode: 'apply',
    startedAt,
    finishedAt: new Date().toISOString(),
    fetched: options.records.length,
    unique: options.records.length,
    selected: valid.length,
    imported,
    skipped,
    changed,
    failed,
    byScope,
    byProject,
  }
  store.writeSummary(summary)
  return { store, summary, errors }
}

export async function verifyRun(
  runDir: string,
  source: SourceName,
  singleKey: string | null,
  projectMap: ProjectMapFile | null,
  audaxicBaseUrl?: string,
): Promise<{ checked: number; missing: string[]; projects: number }> {
  const store = RunStore.open(runDir)
  const manifest = store.readManifest().filter((entry) => entry.status === 'imported' && entry.destinationId)
  const byProject = new Map<string, { key: string; ids: Map<string, string> }>()
  for (const entry of manifest) {
    const target = resolveTarget(source, entry.projectLabel, singleKey, projectMap)
    if (!byProject.has(entry.projectLabel)) byProject.set(entry.projectLabel, { key: target.key, ids: new Map() })
    byProject.get(entry.projectLabel)!.ids.set(entry.destinationId!, entry.importKey)
  }

  const missing: string[] = []
  let checked = 0
  for (const [label, group] of byProject) {
    const client = new AudaxicClient({ apiKey: group.key, baseUrl: audaxicBaseUrl })
    const rows = await client.listAllMemories()
    const ids = new Set(rows.map((row) => row.id))
    for (const [id, importKey] of group.ids) {
      checked++
      if (!ids.has(id)) missing.push(`${label}: ${importKey}`)
    }
  }
  return { checked, missing, projects: byProject.size }
}

export async function rollbackRun(
  runDir: string,
  source: SourceName,
  singleKey: string | null,
  projectMap: ProjectMapFile | null,
  audaxicBaseUrl?: string,
): Promise<{ deleted: number; errors: string[] }> {
  const store = RunStore.open(runDir)
  const manifest = store.readManifest().filter((entry) => entry.status === 'imported' && entry.destinationId)
  const byProject = new Map<string, { key: string; ids: string[] }>()
  for (const entry of manifest) {
    const target = resolveTarget(source, entry.projectLabel, singleKey, projectMap)
    if (!byProject.has(entry.projectLabel)) byProject.set(entry.projectLabel, { key: target.key, ids: [] })
    byProject.get(entry.projectLabel)!.ids.push(entry.destinationId!)
  }

  let deleted = 0
  const errors: string[] = []
  for (const [label, group] of byProject) {
    const client = new AudaxicClient({ apiKey: group.key, baseUrl: audaxicBaseUrl })
    for (const id of group.ids) {
      try {
        await client.deleteMemory(id)
        deleted++
      } catch (error) {
        errors.push(`${label}: ${id}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  return { deleted, errors }
}

export function summarizeByProject(records: SourceMemory[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const record of records) {
    const scope = scopeForRecord(record)
    out[scope] = (out[scope] || 0) + 1
  }
  return out
}
