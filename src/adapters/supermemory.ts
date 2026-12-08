import { readFileSync } from 'node:fs'
import type { SourceMemory } from '../types.js'
import { importKey, sha256, textHash } from '../core/hash.js'
import { asRecord, asString, normalizeIso, normalizeText } from '../core/normalize.js'
import { supermemoryScope } from '../core/project-map.js'
import { fetchJson } from '../core/retry.js'

export interface SuperMemoryOptions {
  apiKey: string
  baseUrl?: string
  namespaces?: string[]
  limit?: number
  since?: string
}

interface SuperMemoryNamespace {
  namespace?: string
}

interface SuperMemoryMemory {
  id?: string
  memory?: string
  metadata?: Record<string, unknown>
  isStatic?: boolean | null
  isInference?: boolean | null
  isLatest?: boolean | null
  isForgotten?: boolean | null
  version?: number | null
  containerTag?: string | null
  namespace?: string | null
  system?: { createdAt?: string; updatedAt?: string }
  createdAt?: string
  updatedAt?: string
}

function normalizeRecord(record: SuperMemoryMemory, namespace: string): SourceMemory | null {
  if (record.isForgotten === true) return null
  if (record.isLatest === false) return null
  const text = normalizeText(record.memory)
  if (!text) return null
  const scope = supermemoryScope(namespace)
  const sourceId = asString(record.id) || sha256(`${scope}\0${text}\0${record.system?.createdAt || ''}`).slice(0, 40)
  const key = importKey('supermemory', scope, sourceId)
  const createdAt = normalizeIso(record.system?.createdAt ?? record.createdAt)
  const updatedAt = normalizeIso(record.system?.updatedAt ?? record.updatedAt, createdAt)
  const metadata: Record<string, unknown> = {
    ...asRecord(record.metadata),
    import_source: 'supermemory',
    import_source_id: sourceId,
    import_key: key,
    import_hash: textHash(text),
    import_scope: scope,
    supermemory_namespace: namespace,
    supermemory_is_static: record.isStatic ?? null,
    supermemory_is_inference: record.isInference ?? null,
    supermemory_version: record.version ?? null,
  }
  return {
    source: 'supermemory',
    sourceId,
    importKey: key,
    sourceHash: textHash(text),
    text,
    metadata,
    createdAt,
    updatedAt,
    scope: { namespace },
  }
}

export async function fetchSuperMemory(options: SuperMemoryOptions): Promise<SourceMemory[]> {
  const baseUrl = (options.baseUrl || process.env.SUPERMEMORY_BASE_URL || 'https://api.supermemory.ai').replace(/\/+$/, '')
  const headers = {
    Authorization: `Bearer ${options.apiKey}`,
    'Content-Type': 'application/json',
  }
  const limit = options.limit && options.limit > 0 ? options.limit : Infinity
  const since = options.since ? new Date(options.since).getTime() : null
  const records = new Map<string, SourceMemory>()

  let namespaces = options.namespaces || []
  if (!namespaces.length) {
    let page = 1
    while (true) {
      const data = await fetchJson<{
        namespaces?: SuperMemoryNamespace[]
        pagination?: { totalPages?: number }
      }>(
        `${baseUrl}/namespaces?page=${page}&limit=100`,
        { headers },
        { label: 'SuperMemory /namespaces' },
      )
      const rows = data.namespaces || []
      namespaces.push(...rows.map((row) => String(row.namespace || '')).filter(Boolean))
      const totalPages = Number(data.pagination?.totalPages || page)
      if (page >= totalPages || !rows.length) break
      page++
    }
  }
  if (!namespaces.length) throw new Error('SuperMemory returned no namespaces. Pass --namespace explicitly.')

  for (const namespace of [...new Set(namespaces)]) {
    if (records.size >= limit) break
    let page = 1
    while (records.size < limit) {
      const data = await fetchJson<{
        memories?: SuperMemoryMemory[]
        pagination?: { totalPages?: number; hasMore?: boolean }
      }>(
        `${baseUrl}/ns/${encodeURIComponent(namespace)}/list/memories?page=${page}&limit=100&sort=createdAt&order=asc`,
        { method: 'POST', headers, body: '{}' },
        { label: `SuperMemory memories for ${namespace}` },
      )
      const rows = data.memories || []
      for (const row of rows) {
        const normalized = normalizeRecord(row, namespace)
        if (!normalized) continue
        if (since !== null && normalized.createdAt && new Date(normalized.createdAt).getTime() < since) continue
        if (!records.has(normalized.importKey)) records.set(normalized.importKey, normalized)
        if (records.size >= limit) break
      }
      const totalPages = Number(data.pagination?.totalPages || page)
      if (page >= totalPages || !rows.length) break
      page++
    }
  }

  return [...records.values()]
}

export function readSuperMemoryFile(file: string): SourceMemory[] {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
  let rows: unknown[] = []
  if (Array.isArray(parsed)) rows = parsed
  else if (parsed && typeof parsed === 'object') {
    const object = parsed as Record<string, unknown>
    if (Array.isArray(object.memories)) rows = object.memories
    else if (Array.isArray(object.memoryEntries)) rows = object.memoryEntries
    else if (object.memories && typeof object.memories === 'object') {
      const memories = object.memories as Record<string, unknown>
      if (Array.isArray(memories.items)) rows = memories.items
    }
  }
  if (!rows.length) throw new Error('SuperMemory file did not contain memories or memoryEntries')

  const out: SourceMemory[] = []
  for (const value of rows) {
    if (!value || typeof value !== 'object') continue
    const raw = value as Record<string, unknown>
    const namespace = asString(raw.namespace ?? raw.containerTag) || 'default'
    const normalized = normalizeRecord(raw as SuperMemoryMemory, namespace)
    if (normalized) out.push(normalized)
  }
  return out
}
