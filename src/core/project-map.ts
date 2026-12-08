import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ProjectMapFile, ResolvedTarget, SourceName } from '../types.js'

export const AUDAXIC_CONFIG = path.join(os.homedir(), '.config', 'audaxic', 'config.json')

export function resolveAudaxicKey(explicit?: string): string | null {
  if (explicit) return explicit
  if (process.env.AUDAXIC_API_KEY) return process.env.AUDAXIC_API_KEY
  try {
    if (existsSync(AUDAXIC_CONFIG)) {
      const data = JSON.parse(readFileSync(AUDAXIC_CONFIG, 'utf8')) as { apiKey?: string }
      if (data.apiKey) return data.apiKey
    }
  } catch {
    // Fall through.
  }
  return null
}

export function loadProjectMap(file: string): ProjectMapFile {
  if (!existsSync(file)) throw new Error(`Project map not found: ${file}`)
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as ProjectMapFile
  if (!parsed || typeof parsed !== 'object') throw new Error('Project map must be a JSON object')
  return parsed
}

function resolveMapValue(value: string): string {
  if (value.startsWith('env:')) {
    const name = value.slice(4)
    const resolved = process.env[name]
    if (!resolved) throw new Error(`Project map references missing environment variable ${name}`)
    return resolved
  }
  return value
}

export function mem0Scope(record: { userId?: string | null; agentId?: string | null; appId?: string | null; runId?: string | null }): string {
  if (record.userId) return `user:${record.userId}`
  if (record.agentId) return `agent:${record.agentId}`
  if (record.appId) return `app:${record.appId}`
  if (record.runId) return `run:${record.runId}`
  return 'default'
}

export function supermemoryScope(namespace: string | null): string {
  return namespace ? `namespace:${namespace}` : 'default'
}

export function resolveTarget(
  source: SourceName,
  scope: string,
  singleKey: string | null,
  map: ProjectMapFile | null,
): ResolvedTarget {
  if (singleKey) return { key: singleKey, label: scope }
  if (!map) throw new Error('Provide --audaxic-key or --project-map')
  const raw = map[source]?.[scope]
  if (!raw) throw new Error(`No Audaxic project mapped for ${source} scope "${scope}"`)
  return { key: resolveMapValue(raw), label: scope }
}

export function projectMapScopes(map: ProjectMapFile | null, source: SourceName): string[] {
  if (!map) return []
  return Object.keys(map[source] || {})
}
