import { readFileSync } from 'node:fs'
import type { SourceMemory } from '../types.js'
import { importKey, sha256, textHash } from '../core/hash.js'
import { asRecord, asString, normalizeIso, normalizeText } from '../core/normalize.js'
import { mem0Scope } from '../core/project-map.js'
import { fetchJson } from '../core/retry.js'

export interface Mem0PlatformOptions {
  apiKey: string
  baseUrl?: string
  userIds?: string[]
  agentIds?: string[]
  appIds?: string[]
  runIds?: string[]
  limit?: number
  since?: string
}

interface Mem0Record {
  id?: string
  memory?: string
  data?: string
  metadata?: Record<string, unknown>
  categories?: string[]
  created_at?: string
  updated_at?: string
  user_id?: string | null
  agent_id?: string | null
  app_id?: string | null
  session_id?: string | null
  run_id?: string | null
  expiration_date?: string | null
  replaced_by?: string | null
  synthesized?: boolean | null
  structured_attributes?: Record<string, unknown> | null
}

interface Mem0Page {
  count?: number
  next?: string | null
  results?: Mem0Record[]
}

interface Mem0Entity {
  type?: string
  name?: string
}

function entityFilterKey(type: string): string {
  if (type === 'run') return 'run_id'
  if (type === 'user') return 'user_id'
  if (type === 'agent') return 'agent_id'
  if (type === 'app') return 'app_id'
  return `${type}_id`
}

function normalizeRecord(record: Mem0Record): SourceMemory | null {
  const text = normalizeText(record.memory ?? record.data)
  if (!text) return null
  const scope = mem0Scope({
    userId: record.user_id ?? null,
    agentId: record.agent_id ?? null,
    appId: record.app_id ?? null,
    runId: record.run_id ?? record.session_id ?? null,
  })
  const sourceId = asString(record.id) || sha256(`${scope}\0${text}\0${record.created_at || ''}`).slice(0, 40)
  const key = importKey('mem0', scope, sourceId)
  const metadata: Record<string, unknown> = {
    ...asRecord(record.metadata),
    import_source: 'mem0',
    import_source_id: sourceId,
    import_key: key,
    import_hash: textHash(text),
    import_scope: scope,
    mem0_user_id: record.user_id ?? null,
    mem0_agent_id: record.agent_id ?? null,
    mem0_app_id: record.app_id ?? null,
    mem0_run_id: record.run_id ?? record.session_id ?? null,
    mem0_categories: record.categories ?? [],
    mem0_expiration_date: record.expiration_date ?? null,
  }
  if (record.replaced_by) metadata.mem0_replaced_by = record.replaced_by
  if (record.synthesized !== undefined && record.synthesized !== null) metadata.mem0_synthesized = record.synthesized
  if (record.structured_attributes) metadata.mem0_structured_attributes = record.structured_attributes

  return {
    source: 'mem0',
    sourceId,
    importKey: key,
    sourceHash: textHash(text),
    text,
    metadata,
    createdAt: normalizeIso(record.created_at),
    updatedAt: normalizeIso(record.updated_at, normalizeIso(record.created_at)),
    scope: {
      user_id: record.user_id ?? null,
      agent_id: record.agent_id ?? null,
      app_id: record.app_id ?? null,
      run_id: record.run_id ?? record.session_id ?? null,
    },
  }
}

function entitiesFromFilters(options: Mem0PlatformOptions): Mem0Entity[] {
  const entities: Mem0Entity[] = []
  for (const name of options.userIds || []) entities.push({ type: 'user', name })
  for (const name of options.agentIds || []) entities.push({ type: 'agent', name })
  for (const name of options.appIds || []) entities.push({ type: 'app', name })
  for (const name of options.runIds || []) entities.push({ type: 'run', name })
  return entities
}

async function fetchEntities(baseUrl: string, apiKey: string): Promise<Mem0Entity[]> {
  const entities: Mem0Entity[] = []
  let page = 1
  while (true) {
    let data: { results?: Mem0Entity[]; next?: string | null }
    try {
      data = await fetchJson(
        `${baseUrl}/v1/entities/?page=${page}&page_size=100`,
        { headers: { Authorization: `Token ${apiKey}` } },
        { label: 'Mem0 /v1/entities' },
      )
    } catch (error) {
      throw new Error(
        `Mem0 entity enumeration failed. Pass --user-id/--agent-id/--app-id/--run-id explicitly. ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const rows = data.results || []
    entities.push(...rows.filter((row) => row.name && row.type))
    if (!data.next || !rows.length) break
    page++
  }
  return entities
}

export async function fetchMem0Platform(options: Mem0PlatformOptions): Promise<SourceMemory[]> {
  const baseUrl = (options.baseUrl || process.env.MEM0_BASE_URL || 'https://api.mem0.ai').replace(/\/+$/, '')
  const filters = entitiesFromFilters(options)
  const entities = filters.length ? filters : await fetchEntities(baseUrl, options.apiKey)
  if (!entities.length) throw new Error('Mem0 returned no users, agents, apps, or runs to export.')

  const records = new Map<string, SourceMemory>()
  const limit = options.limit && options.limit > 0 ? options.limit : Infinity
  const since = options.since ? new Date(options.since).getTime() : null

  for (const entity of entities) {
    if (records.size >= limit) break
    const filterKey = entityFilterKey(String(entity.type))
    let url: string | null = `${baseUrl}/v3/memories/?page=1&page_size=200`
    while (url && records.size < limit) {
      const data: Mem0Page = await fetchJson(
        url,
        {
          method: 'POST',
          headers: {
            Authorization: `Token ${options.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            filters: { AND: [{ [filterKey]: entity.name }] },
            show_expired: false,
          }),
        },
        { label: `Mem0 memories for ${entity.type}:${entity.name}` },
      )
      for (const row of data.results || []) {
        const normalized = normalizeRecord(row)
        if (!normalized) continue
        if (since !== null && normalized.createdAt && new Date(normalized.createdAt).getTime() < since) continue
        if (!records.has(normalized.importKey)) records.set(normalized.importKey, normalized)
        if (records.size >= limit) break
      }
      url = data.next ? new URL(data.next, baseUrl).toString() : null
    }
  }

  return [...records.values()]
}

export function readMem0File(file: string): SourceMemory[] {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
  let rows: unknown[] = []
  if (Array.isArray(parsed)) rows = parsed
  else if (parsed && typeof parsed === 'object') {
    const object = parsed as Record<string, unknown>
    if (Array.isArray(object.records)) rows = object.records
    else if (Array.isArray(object.results)) rows = object.results
    else if (Array.isArray(object.memories)) rows = object.memories
  }
  if (!rows.length) throw new Error('Mem0 file did not contain records, results, or memories')

  const out: SourceMemory[] = []
  for (const value of rows) {
    if (!value || typeof value !== 'object') continue
    const raw = value as Record<string, unknown>
    const payload = asRecord(raw.payload)
    const text = normalizeText(raw.memory ?? raw.data ?? payload.data)
    if (!text) continue
    const user_id = asString(raw.user_id ?? payload.user_id)
    const agent_id = asString(raw.agent_id ?? payload.agent_id)
    const app_id = asString(raw.app_id ?? payload.app_id)
    const run_id = asString(raw.run_id ?? raw.session_id ?? payload.run_id ?? payload.session_id)
    const scope = mem0Scope({
      userId: user_id,
      agentId: agent_id,
      appId: app_id,
      runId: run_id,
    })
    const sourceId = asString(raw.id ?? payload.id) || sha256(`${scope}\0${text}\0${raw.created_at || payload.created_at || ''}`).slice(0, 40)
    const key = importKey('mem0', scope, sourceId)
    const metadata: Record<string, unknown> = {
      ...asRecord(raw.metadata),
      ...asRecord(payload.metadata),
      import_source: 'mem0',
      import_source_id: sourceId,
      import_key: key,
      import_hash: textHash(text),
      import_scope: scope,
      mem0_user_id: user_id,
      mem0_agent_id: agent_id,
      mem0_app_id: app_id,
      mem0_run_id: run_id,
      mem0_hash: asString(raw.hash ?? payload.hash),
    }
    out.push({
      source: 'mem0',
      sourceId,
      importKey: key,
      sourceHash: textHash(text),
      text,
      metadata,
      createdAt: normalizeIso(raw.created_at ?? payload.created_at),
      updatedAt: normalizeIso(raw.updated_at ?? payload.updated_at, normalizeIso(raw.created_at ?? payload.created_at)),
      scope: { user_id, agent_id, app_id, run_id },
    })
  }
  return out
}
