export type SourceName = 'mem0' | 'supermemory'

export interface SourceMemory {
  source: SourceName
  sourceId: string
  importKey: string
  sourceHash: string
  text: string
  metadata: Record<string, unknown>
  createdAt: string | null
  updatedAt: string | null
  scope: Record<string, string | null>
}

export interface ImportMemoryPayload {
  text: string
  metadata: Record<string, unknown>
  created_at: string | null
  updated_at: string | null
  import_key: string
  source_id: string
}

export type ImportStatus = 'imported' | 'skipped' | 'changed' | 'failed' | 'dry_run'

export interface ImportItemResult {
  import_key?: string | null
  source_id?: string | null
  id?: string | null
  status: ImportStatus
  error?: string | null
}

export interface ImportResponse {
  imported: number
  skipped: number
  changed: number
  failed: number
  results: ImportItemResult[]
}

export interface ExistingMemory {
  id: string
  importKey: string
  importHash: string | null
  text: string
}

export interface ManifestEntry {
  importKey: string
  sourceId: string
  source: SourceName
  scopeLabel: string
  projectLabel: string
  status: ImportStatus
  destinationId: string | null
  error: string | null
  updatedAt: string
}

export interface RunSummary {
  runId: string
  source: SourceName
  mode: 'dry-run' | 'apply'
  startedAt: string
  finishedAt: string | null
  fetched: number
  unique: number
  selected: number
  imported: number
  skipped: number
  changed: number
  failed: number
  byScope: Record<string, number>
  byProject: Record<string, number>
}

export interface ProjectMapFile {
  mem0?: Record<string, string>
  supermemory?: Record<string, string>
}

export interface ResolvedTarget {
  key: string
  label: string
}
